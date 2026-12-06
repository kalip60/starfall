// Procedural audio (Web Audio API, design doc §19.1). No asset files: every sound is synthesized.
import { WeaponId } from './data';
import type { Fx } from './sim';

const PREF_KEY = 'starfall_audio';
type Prefs = { volume: number; muted: boolean; music: number };

// Root note per sector for the ambient drone (Hz)
const SECTOR_ROOTS = [55, 49, 41.2];

export class Audio {
  ctx: AudioContext | null = null;
  master!: GainNode; sfx!: GainNode; music!: GainNode;
  prefs: Prefs = { volume: 0.6, muted: false, music: 0.5 };
  private noise!: AudioBuffer;
  private engine?: { src: AudioBufferSourceNode; gain: GainNode; filter: BiquadFilterNode };
  private beam?: { osc: OscillatorNode; gain: GainNode; lfo: OscillatorNode };
  private drone?: { oscs: OscillatorNode[]; gain: GainNode; filter: BiquadFilterNode; sector: number };
  private voices: number[] = []; // start times of recent one-shots, for throttling
  private lastCue: Record<string, number> = {};

  constructor() {
    try { Object.assign(this.prefs, JSON.parse(localStorage.getItem(PREF_KEY) || '{}')); } catch { /* defaults */ }
  }

  /** Must be called from a user gesture (browser autoplay policy). Safe to call repeatedly. */
  unlock() {
    if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume(); return; }
    const AC = window.AudioContext || (window as any).webkitAudioContext;
    if (!AC) return;
    const ctx = this.ctx = new AC();
    this.master = ctx.createGain();
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14; comp.ratio.value = 4;
    this.master.connect(comp).connect(ctx.destination);
    this.sfx = ctx.createGain(); this.sfx.connect(this.master);
    this.music = ctx.createGain(); this.music.connect(this.master);
    this.noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    this.applyPrefs();
  }

  applyPrefs() {
    localStorage.setItem(PREF_KEY, JSON.stringify(this.prefs));
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.master.gain.setTargetAtTime(this.prefs.muted ? 0 : this.prefs.volume, t, 0.05);
    this.music.gain.setTargetAtTime(this.prefs.music * 0.5, t, 0.3);
  }
  toggleMute() { this.prefs.muted = !this.prefs.muted; this.applyPrefs(); }
  setVolume(v: number) { this.prefs.volume = Math.max(0, Math.min(1, v)); this.prefs.muted = false; this.applyPrefs(); }
  setMusic(v: number) { this.prefs.music = Math.max(0, Math.min(1, v)); this.applyPrefs(); }

  // ---------- building blocks ----------
  private canPlay(max = 18) {
    if (!this.ctx || this.prefs.muted) return false;
    const now = this.ctx.currentTime;
    this.voices = this.voices.filter(t => now - t < 0.15);
    if (this.voices.length >= max) return false;
    this.voices.push(now);
    return true;
  }
  /** gain + stereo pan output chain that disconnects itself */
  private out(vol: number, pan: number, dur: number): GainNode {
    const ctx = this.ctx!;
    const g = ctx.createGain(); g.gain.value = vol;
    const p = ctx.createStereoPanner(); p.pan.value = Math.max(-1, Math.min(1, pan));
    g.connect(p).connect(this.sfx);
    setTimeout(() => { g.disconnect(); p.disconnect(); }, (dur + 0.5) * 1000);
    return g;
  }
  private tone(type: OscillatorType, f0: number, f1: number, dur: number, vol: number, pan = 0, delay = 0) {
    const ctx = this.ctx!; const t = ctx.currentTime + delay;
    const o = ctx.createOscillator(); o.type = type;
    o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(Math.max(1, f1), t + dur);
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t); env.gain.exponentialRampToValueAtTime(1, t + 0.008); env.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(env).connect(this.out(vol, pan, dur + delay));
    o.start(t); o.stop(t + dur + 0.05);
  }
  private burst(dur: number, vol: number, pan: number, filter: BiquadFilterType, f0: number, f1: number, q = 1, delay = 0) {
    const ctx = this.ctx!; const t = ctx.currentTime + delay;
    const src = ctx.createBufferSource(); src.buffer = this.noise;
    src.playbackRate.value = 0.8 + Math.random() * 0.4;
    const bq = ctx.createBiquadFilter(); bq.type = filter; bq.Q.value = q;
    bq.frequency.setValueAtTime(f0, t); bq.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t); env.gain.exponentialRampToValueAtTime(1, t + 0.01); env.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(bq).connect(env).connect(this.out(vol, pan, dur + delay));
    src.start(t, Math.random()); src.stop(t + dur + 0.05);
  }

  // ---------- game sounds ----------
  weapon(w: WeaponId, vol: number, pan: number) {
    if (!this.canPlay()) return;
    const v = 0.9 + Math.random() * 0.2;
    switch (w) {
      case 'light_laser': this.tone('square', 1400 * v, 260, 0.11, vol * 0.18, pan); break;
      case 'heavy_laser': this.tone('sawtooth', 700 * v, 90, 0.26, vol * 0.22, pan); this.tone('sine', 220, 60, 0.2, vol * 0.25, pan); break;
      case 'cannon': this.burst(0.12, vol * 0.6, pan, 'bandpass', 1800, 400, 1.5); this.tone('triangle', 160, 50, 0.1, vol * 0.4, pan); break;
      case 'missile': this.burst(0.7, vol * 0.45, pan, 'bandpass', 600, 2500, 2); break;
    }
  }
  hit(shield: boolean, vol: number, pan: number) {
    if (!this.canPlay(12)) return;
    if (shield) this.tone('sine', 2200 + Math.random() * 400, 900, 0.09, vol * 0.12, pan);
    else { this.burst(0.14, vol * 0.5, pan, 'lowpass', 1600, 200); this.tone('square', 140, 60, 0.08, vol * 0.12, pan); }
  }
  explosion(size: number, vol: number, pan: number) {
    if (!this.canPlay(24)) return;
    const dur = 0.7 + size / 25;
    this.burst(dur, vol * 0.9, pan, 'lowpass', 2500, 60, 0.7);
    this.tone('sine', 110, 28, dur * 0.9, vol * 0.7, pan);
    this.burst(0.4, vol * 0.4, pan, 'highpass', 3000, 800, 0.5, 0.05);
  }
  jump(vol: number, pan: number) {
    if (!this.canPlay()) return;
    this.tone('sine', 120, 1600, 0.6, vol * 0.3, pan);
    this.tone('triangle', 240, 3200, 0.5, vol * 0.12, pan, 0.08);
    this.burst(0.8, vol * 0.25, pan, 'bandpass', 400, 4000, 3);
  }

  // UI cues (not spatial)
  cue(kind: 'click' | 'dock' | 'undock' | 'credits' | 'alert' | 'good' | 'event' | 'error' | 'death') {
    if (!this.ctx || this.prefs.muted) return;
    const now = this.ctx.currentTime;
    if (kind !== 'click' && now - (this.lastCue[kind] ?? -9) < 0.35) return;
    this.lastCue[kind] = now;
    switch (kind) {
      case 'click': this.tone('square', 900, 700, 0.03, 0.05); break;
      case 'dock': this.tone('sine', 440, 440, 0.18, 0.15); this.tone('sine', 660, 660, 0.3, 0.15, 0, 0.12); this.burst(0.4, 0.15, 0, 'lowpass', 600, 100); break;
      case 'undock': this.tone('sine', 660, 660, 0.15, 0.13); this.tone('sine', 440, 440, 0.25, 0.13, 0, 0.1); this.burst(0.6, 0.12, 0, 'bandpass', 300, 1200, 1); break;
      case 'credits': this.tone('triangle', 1318, 1318, 0.08, 0.12); this.tone('triangle', 1760, 1760, 0.18, 0.12, 0, 0.07); break;
      case 'good': this.tone('sine', 784, 784, 0.12, 0.1); this.tone('sine', 1046, 1046, 0.22, 0.1, 0, 0.1); break;
      case 'event': this.tone('sine', 523, 523, 0.25, 0.1); this.tone('sine', 784, 784, 0.25, 0.08, 0, 0.18); this.tone('sine', 659, 659, 0.4, 0.08, 0, 0.36); break;
      case 'alert': for (let i = 0; i < 2; i++) { this.tone('square', 880, 880, 0.12, 0.07, 0, i * 0.22); this.tone('square', 660, 660, 0.12, 0.07, 0, i * 0.22 + 0.11); } break;
      case 'error': this.tone('square', 200, 160, 0.15, 0.08); break;
      case 'death': this.tone('sawtooth', 220, 55, 2.5, 0.15); this.tone('sine', 110, 40, 3, 0.25); break;
    }
  }

  /** Route simulation events; positional relative to camera. */
  handleFx(events: Fx[], viewSector: number, camX: number, camY: number, zoom: number, playerShipId: number | null) {
    if (!this.ctx || this.prefs.muted) return;
    const hearing = 1800 / Math.max(0.4, zoom);
    for (const e of events) {
      if (e.sector !== viewSector) continue;
      const dx = e.x - camX, dy = e.y - camY, d = Math.hypot(dx, dy);
      const mine = (e.kind === 'fire' || e.kind === 'jump') && e.owner === playerShipId;
      if (d > hearing && !mine) continue;
      const vol = mine ? 1 : Math.pow(1 - d / hearing, 1.6);
      const pan = mine ? 0 : dx / hearing * 1.6;
      if (e.kind === 'fire') this.weapon(e.weapon, vol * (mine ? 1 : 0.7) * (e.turret ? 0.45 : 1), pan);
      else if (e.kind === 'hit') this.hit(e.shield, vol, pan);
      else if (e.kind === 'explosion') this.explosion(e.size, vol, pan);
      else if (e.kind === 'jump') this.jump(vol, pan);
    }
  }

  /** Continuous sounds: engine rumble, mining beam, ambient drone. Call every frame. */
  update(state: { thrust: number; speed: number; beam: boolean; sector: number; inGame: boolean; danger: boolean }) {
    const ctx = this.ctx; if (!ctx) return;
    const t = ctx.currentTime;
    // engine
    if (!this.engine) {
      const src = ctx.createBufferSource(); src.buffer = this.noise; src.loop = true;
      const filter = ctx.createBiquadFilter(); filter.type = 'lowpass'; filter.frequency.value = 200; filter.Q.value = 3;
      const gain = ctx.createGain(); gain.gain.value = 0;
      src.connect(filter).connect(gain).connect(this.sfx); src.start();
      this.engine = { src, gain, filter };
    }
    const eg = state.inGame ? 0.05 + state.thrust * 0.3 + Math.min(1, state.speed / 400) * 0.05 : 0;
    this.engine.gain.gain.setTargetAtTime(eg, t, 0.12);
    this.engine.filter.frequency.setTargetAtTime(160 + state.thrust * 380 + state.speed * 0.6, t, 0.15);
    // mining / salvage beam
    if (!this.beam) {
      const osc = ctx.createOscillator(); osc.type = 'sawtooth'; osc.frequency.value = 96;
      const lfo = ctx.createOscillator(); lfo.frequency.value = 9;
      const lfoG = ctx.createGain(); lfoG.gain.value = 18; lfo.connect(lfoG).connect(osc.frequency);
      const bq = ctx.createBiquadFilter(); bq.type = 'bandpass'; bq.frequency.value = 900; bq.Q.value = 2;
      const gain = ctx.createGain(); gain.gain.value = 0;
      osc.connect(bq).connect(gain).connect(this.sfx); osc.start(); lfo.start();
      this.beam = { osc, gain, lfo };
    }
    this.beam.gain.gain.setTargetAtTime(state.beam && state.inGame ? 0.12 : 0, t, 0.05);
    // ambient drone, retuned per sector, darker when hostiles are near
    if (!this.drone) {
      const gain = ctx.createGain(); gain.gain.value = 0;
      const filter = ctx.createBiquadFilter(); filter.type = 'lowpass'; filter.frequency.value = 400; filter.Q.value = 4;
      const lfo = ctx.createOscillator(); lfo.frequency.value = 0.05;
      const lfoG = ctx.createGain(); lfoG.gain.value = 250; lfo.connect(lfoG).connect(filter.frequency); lfo.start();
      const oscs = [1, 1.5, 2.003, 3.01].map((m, i) => {
        const o = ctx.createOscillator(); o.type = i % 2 ? 'triangle' : 'sawtooth';
        o.frequency.value = SECTOR_ROOTS[0] * m; o.detune.value = (i - 1.5) * 6;
        const g = ctx.createGain(); g.gain.value = [0.5, 0.25, 0.2, 0.08][i];
        o.connect(g).connect(filter); o.start();
        return o;
      });
      filter.connect(gain).connect(this.music);
      this.drone = { oscs, gain, filter, sector: -1 };
    }
    if (this.drone.sector !== state.sector) {
      this.drone.sector = state.sector;
      const root = SECTOR_ROOTS[state.sector] ?? 55;
      [1, 1.5, 2.003, 3.01].forEach((m, i) => this.drone!.oscs[i].frequency.setTargetAtTime(root * m, t, 2));
    }
    this.drone.gain.gain.setTargetAtTime(state.inGame ? 0.35 : 0.2, t, 1.5);
    this.drone.oscs[1].detune.setTargetAtTime(state.danger ? 100 : -2, t, 1); // fifth bends to a minor sixth: tension
  }
}

export const audio = new Audio();
