// Procedural audio (Web Audio API, design doc §19.1). No asset files: every sound is synthesized.
import { SHIP_CLASSES, SHIP_FX, ShipClass, WeaponId } from './data';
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
  private engine?: {
    src: AudioBufferSourceNode; gain: GainNode; filter: BiquadFilterNode;
    osc: OscillatorNode; toneGain: GainNode; chug: OscillatorNode; chugDepth: GainNode; cls: ShipClass | undefined;
  };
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
  /** A shot. The hull that fired (cls) sets the pitch, and big hulls add a low body thump under it. */
  weapon(w: WeaponId, vol: number, pan: number, cls?: ShipClass, turret = false) {
    if (!this.canPlay()) return;
    const fx = cls ? SHIP_FX[cls] : undefined;
    const p = (fx?.pitch ?? 1) * (turret ? 1.08 : 1);
    const v = (0.9 + Math.random() * 0.2) * p;
    switch (w) {
      case 'light_laser': this.tone('square', 1400 * v, 260 * p, 0.11 / Math.sqrt(p), vol * 0.18, pan); break;
      case 'heavy_laser': this.tone('sawtooth', 700 * v, 90 * p, 0.26 / Math.sqrt(p), vol * 0.22, pan); this.tone('sine', 220 * p, 60 * p, 0.2, vol * 0.25, pan); break;
      case 'cannon': this.burst(0.12 / Math.sqrt(p), vol * 0.6, pan, 'bandpass', 1800 * p, 400 * p, 1.5); this.tone('triangle', 160 * p, 50 * p, 0.1 / p, vol * 0.4, pan); break;
      case 'missile': this.burst(0.7, vol * 0.45, pan, 'bandpass', 600 * p, 2500 * p, 2); break;
      case 'plasma':
        // charge whine, then a heavy discharge with a sub-bass kick
        this.tone('sine', 300 * v, 1400 * v, 0.12, vol * 0.12, pan);
        this.tone('sawtooth', 420 * v, 38, 0.55, vol * 0.3, pan, 0.08);
        this.burst(0.45, vol * 0.55, pan, 'lowpass', 2400, 120, 1.2, 0.08);
        this.tone('sine', 90, 24, 0.6, vol * 0.6, pan, 0.08);
        break;
    }
    if (fx?.thump && !turret) this.tone('sine', 70 * p, 30, 0.25 + fx.thump * 0.3, vol * 0.45 * fx.thump, pan);
  }
  /** Impact on a ship of class cls: shields ring higher on small hulls; big hulls clang deep. */
  hit(shield: boolean, vol: number, pan: number, cls?: ShipClass, w?: WeaponId) {
    if (!this.canPlay(12)) return;
    const size = cls ? SHIP_CLASSES[cls].size : 20;
    const p = Math.max(0.45, Math.min(1.4, 22 / size));
    const heavy = w === 'plasma' ? 1.8 : 1;
    if (shield) {
      this.tone('sine', (2200 + Math.random() * 400) * p, 900 * p, 0.09 / p, vol * 0.12 * heavy, pan);
      if (size >= 34) this.tone('triangle', 330 * p, 160 * p, 0.25, vol * 0.08, pan); // capital shields hum as they take it
    } else {
      this.burst(0.14 / p, vol * 0.5 * heavy, pan, 'lowpass', 1600 * p, 200 * p);
      this.tone('square', 140 * p, 60 * p, 0.08 / p, vol * 0.12, pan);
      if (size >= 34) this.tone('triangle', 95 + Math.random() * 30, 55, 0.4, vol * 0.18, pan); // armour plate ringing
    }
  }
  /** Each hull class dies differently; see SHIP_FX[cls].boom. */
  explosion(size: number, vol: number, pan: number, cls?: ShipClass) {
    if (!this.canPlay(24)) return;
    const style = cls ? SHIP_FX[cls].boom : 'standard';
    const dur = 0.7 + size / 25;
    switch (style) {
      case 'pop': // fighter: a sharp, bright crack that's over fast
        this.burst(0.5, vol * 0.8, pan, 'bandpass', 3200, 300, 0.9);
        this.tone('sine', 220, 50, 0.4, vol * 0.45, pan);
        this.burst(0.18, vol * 0.5, pan, 'highpass', 5000, 1500, 0.5);
        return;
      case 'rocky': // miner: crunching rock and ore hoppers rattling apart
        this.burst(dur, vol * 0.85, pan, 'lowpass', 1800, 60, 0.9);
        this.tone('sine', 95, 26, dur * 0.9, vol * 0.65, pan);
        for (let i = 0; i < 5; i++) this.burst(0.08, vol * 0.35, pan, 'bandpass', 900 + Math.random() * 1600, 400, 4, 0.12 + i * 0.09 + Math.random() * 0.05);
        return;
      case 'cargo': // freighter: big rumble, then the hold cooks off in pops
        this.burst(dur * 1.3, vol * 0.9, pan, 'lowpass', 2000, 50, 0.7);
        this.tone('sine', 80, 22, dur * 1.2, vol * 0.75, pan);
        for (let i = 0; i < 4; i++) this.burst(0.25, vol * 0.4, pan + (Math.random() - 0.5) * 0.2, 'lowpass', 3000, 300, 0.8, 0.35 + i * 0.22 + Math.random() * 0.1);
        return;
      case 'chain': // frigate: main blast plus two secondaries as the magazines go
        this.burst(dur, vol, pan, 'lowpass', 2500, 50, 0.7);
        this.tone('sine', 90, 22, dur, vol * 0.8, pan);
        this.burst(0.6, vol * 0.6, pan, 'lowpass', 2200, 80, 0.7, 0.4);
        this.burst(0.8, vol * 0.7, pan, 'lowpass', 1800, 60, 0.7, 0.85);
        this.tone('sine', 70, 20, 1.2, vol * 0.6, pan, 0.85);
        return;
      case 'capital': { // battleship: rolling chain of detonations, a groan of failing structure, then the reactor
        for (let i = 0; i < 6; i++) {
          const d = 0.1 + i * 0.28 + Math.random() * 0.1;
          this.burst(0.5, vol * 0.55, pan + (Math.random() - 0.5) * 0.4, 'lowpass', 2600, 120, 0.8, d);
          this.tone('sine', 120, 40, 0.4, vol * 0.35, pan, d);
        }
        this.tone('sawtooth', 70, 28, 2.2, vol * 0.18, pan, 0.2);
        this.burst(3.2, vol, pan, 'lowpass', 1400, 30, 0.7, 1.9);
        this.tone('sine', 55, 16, 3.2, vol, pan, 1.9);
        this.burst(0.6, vol * 0.5, pan, 'highpass', 3000, 600, 0.5, 1.95);
        return;
      }
    }
    this.burst(dur, vol * 0.9, pan, 'lowpass', 2500, 60, 0.7);
    this.tone('sine', 110, 28, dur * 0.9, vol * 0.7, pan);
    this.burst(0.4, vol * 0.4, pan, 'highpass', 3000, 800, 0.5, 0.05);
  }
  jump(vol: number, pan: number, cls?: ShipClass) {
    if (!this.canPlay()) return;
    const p = cls ? SHIP_FX[cls].pitch : 1, len = 1 / Math.sqrt(p);
    this.tone('sine', 120 * p, 1600 * p, 0.6 * len, vol * 0.3, pan);
    this.tone('triangle', 240 * p, 3200 * p, 0.5 * len, vol * 0.12, pan, 0.08);
    this.burst(0.8 * len, vol * 0.25, pan, 'bandpass', 400 * p, 4000 * p, 3);
    if (p < 0.85) this.tone('sine', 45, 180, 0.9 * len, vol * 0.35, pan); // capital ships drag space with them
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
      if (e.kind === 'fire') this.weapon(e.weapon, vol * (mine ? 1 : 0.7) * (e.turret ? 0.45 : 1), pan, e.cls, e.turret);
      else if (e.kind === 'hit') this.hit(e.shield, vol, pan, e.cls, e.weapon);
      else if (e.kind === 'explosion') this.explosion(e.size, vol, pan, e.cls);
      else if (e.kind === 'jump') this.jump(vol, pan, e.cls);
    }
  }

  /** Continuous sounds: engine rumble, mining beam, ambient drone. Call every frame. */
  update(state: { thrust: number; speed: number; beam: boolean; sector: number; inGame: boolean; danger: boolean; cls?: ShipClass }) {
    const ctx = this.ctx; if (!ctx) return;
    const t = ctx.currentTime;
    // engine: filtered noise plus a tonal layer; each hull class has its own voice (SHIP_FX[cls].engine)
    if (!this.engine) {
      const src = ctx.createBufferSource(); src.buffer = this.noise; src.loop = true;
      const filter = ctx.createBiquadFilter(); filter.type = 'lowpass'; filter.frequency.value = 200; filter.Q.value = 3;
      const gain = ctx.createGain(); gain.gain.value = 0;
      const osc = ctx.createOscillator(); osc.frequency.value = 100;
      const toneGain = ctx.createGain(); toneGain.gain.value = 0;
      const toneFilter = ctx.createBiquadFilter(); toneFilter.type = 'lowpass'; toneFilter.frequency.value = 900;
      // chug: a slow amplitude wobble for the heavy haulers
      const chug = ctx.createOscillator(); chug.frequency.value = 0;
      const chugDepth = ctx.createGain(); chugDepth.gain.value = 0;
      const wob = ctx.createGain(); wob.gain.value = 1;
      chug.connect(chugDepth).connect(wob.gain);
      src.connect(filter).connect(wob);
      osc.connect(toneFilter).connect(toneGain).connect(wob);
      wob.connect(gain).connect(this.sfx);
      src.start(); osc.start(); chug.start();
      this.engine = { src, gain, filter, osc, toneGain, chug, chugDepth, cls: undefined };
    }
    const e = this.engine;
    const prof = SHIP_FX[state.cls ?? 'corvette'].engine;
    if (e.cls !== state.cls) {
      e.cls = state.cls;
      e.osc.type = prof.wave;
      e.filter.Q.setTargetAtTime(prof.q, t, 0.2);
      e.chug.frequency.setTargetAtTime(prof.chug, t, 0.2);
      e.chugDepth.gain.setTargetAtTime(prof.chug ? 0.35 : 0, t, 0.2);
    }
    const eg = state.inGame ? 0.05 + state.thrust * 0.3 + Math.min(1, state.speed / 400) * 0.05 : 0;
    e.gain.gain.setTargetAtTime(eg, t, 0.12);
    e.filter.frequency.setTargetAtTime(prof.noise * 0.6 + state.thrust * prof.noise * 1.5 + state.speed * 0.6, t, 0.15);
    e.osc.frequency.setTargetAtTime(prof.tone * (1 + state.thrust * 0.35 + Math.min(1, state.speed / 400) * 0.15), t, 0.2);
    e.toneGain.gain.setTargetAtTime(state.inGame ? prof.mix * (0.4 + state.thrust) : 0, t, 0.15);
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
