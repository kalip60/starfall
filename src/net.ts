// Co-op multiplayer. One player hosts: their browser runs the simulation for everyone. Guests send flight input
// and button presses, and receive the world back as snapshots. Browsers talk peer-to-peer over WebRTC; see link.ts.
import { Link, OPEN } from './link';
import { BACKGROUNDS, BackgroundId, FIRST_NAMES, LAST_NAMES } from './data';
import { gameAction } from './actions';
import { asPilot, charById, Fx, fxQueue, Input, playerChar, shipById, spawnCaptain } from './sim';
import { GameState, log, Pilot, pick } from './state';
import { NetView, toast } from './ui';

/** Snapshot rate. Ships move at ~30 Hz on the host; guests interpolate between snapshots. */
const SNAP_DT = 1 / 20;
/** Everything else in the world (stations, asteroids, wrecks, sectors) is refreshed this often. */
const FULL_DT = 1;
/** Peer number used on the wire for the host's own captain. */
const HOST_PEER = 0;

type GuestMsg =
  | { t: 'hello'; name: string; bg: BackgroundId }
  | { t: 'in'; i: Input }
  | { t: 'act'; a: string; arg: string; x: string };
type HostMsg =
  | { t: 'full'; s: GameState; fx: Fx[] }
  | { t: 'dyn'; d: Partial<GameState>; fx: Fx[] }
  | { t: 'toast'; m: string; kind?: 'error' | 'info' };

const ZERO: Input = { thrust: 0, strafe: 0, brake: false, fire: false, use: false, aim: null, targetId: null };
const num = (v: unknown, lo: number, hi: number) => typeof v === 'number' && isFinite(v) ? Math.max(lo, Math.min(hi, v)) : 0;
function cleanInput(i: any): Input {
  if (!i || typeof i !== 'object') return { ...ZERO };
  return {
    thrust: num(i.thrust, -1, 1), strafe: num(i.strafe, -1, 1), brake: !!i.brake, fire: !!i.fire, use: !!i.use,
    aim: i.aim && typeof i.aim === 'object' ? { x: num(i.aim.x, -1e5, 1e5), y: num(i.aim.y, -1e5, 1e5) } : null,
    targetId: typeof i.targetId === 'number' ? i.targetId : null,
  };
}
const newCode = () => Array.from({ length: 4 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ'[Math.floor(Math.random() * 24)]).join('');

export interface NetHooks {
  /** Current game (host) or null. */
  getState(): GameState | null;
  /** Guest: the first world snapshot arrived. */
  onJoined(s: GameState): void;
  /** Guest: the session ended (host left, or the connection dropped). */
  onLeft(reason: string): void;
  /** Guest: a snapshot is about to replace ship positions (for render interpolation). */
  beforeSnapshot(s: GameState): void;
  changed(): void;
}

export class Net {
  view: NetView = { role: 'off', code: '', joinCode: '', players: [] };
  private ws: Link | null = null;
  constructor(private hooks: NetHooks) {}

  // ================= host =================
  private inputs = new Map<number, Input>();
  private fx: Fx[] = [];
  private snapT = 0;
  private fullT = 0;
  private fullDue = false;
  private logKey = '';

  host() {
    const s = this.hooks.getState(); if (!s || this.ws) return;
    const code = newCode();
    s.pilots ??= [];
    for (const p of s.pilots) p.online = false;
    const ws = this.ws = new Link(code, 'host');
    this.view = { ...this.view, role: 'connecting', code, players: [] };
    ws.onmessage = e => this.hostMessage(String(e.data));
    ws.onclose = () => {
      if (this.ws !== ws) return;
      const was = this.view.role;
      this.endHost();
      if (was === 'host') toast('Co-op session closed (lost the connection).');
      else toast('Could not start a co-op session. Check your internet connection and try again.');
      this.hooks.changed();
    };
  }

  stop() {
    if (this.view.role === 'guest' || (this.view.role === 'connecting' && !this.hooks.getState())) { this.leaveGuest(); return; }
    this.endHost();
  }

  private endHost() {
    const ws = this.ws; this.ws = null;
    ws?.close();
    const s = this.hooks.getState();
    if (s?.pilots) for (const p of s.pilots) if (p.online) {
      p.online = false;
      const sh = shipById(s, p.shipId); if (sh) { sh.autopilot = false; sh.order = { type: 'idle' }; }
    }
    this.inputs.clear();
    this.view = { ...this.view, role: 'off', code: '', players: [] };
  }

  private sendTo(peer: number | '*', msg: HostMsg) {
    if (this.ws?.readyState === OPEN) this.ws.send(`${peer}|${JSON.stringify(msg)}`);
  }

  private hostMessage(raw: string) {
    const s = this.hooks.getState(); if (!s) return;
    if (raw === '@ok') { this.view.role = 'host'; log(s, `Co-op session open. Code: ${this.view.code}`, 'event'); this.hooks.changed(); return; }
    if (raw.startsWith('@error:')) { toast(raw.slice(7)); return; }
    if (raw.startsWith('@leave:')) {
      const p = s.pilots?.find(p => p.peer === +raw.slice(7) && p.online); if (!p) return;
      p.online = false; this.inputs.delete(p.peer);
      const sh = shipById(s, p.shipId); if (sh) { sh.autopilot = false; sh.order = { type: 'idle' }; }
      log(s, `${p.name} left the session.`, 'event');
      this.refreshPlayers(s); return;
    }
    if (raw.startsWith('@')) return;
    const bar = raw.indexOf('|'); const peer = +raw.slice(0, bar);
    let m: GuestMsg; try { m = JSON.parse(raw.slice(bar + 1)); } catch { return; }
    if (m.t === 'hello') this.welcome(s, peer, m);
    const p = s.pilots?.find(p => p.peer === peer && p.online); if (!p) return;
    if (m.t === 'in') this.inputs.set(peer, cleanInput(m.i));
    else if (m.t === 'act' && typeof m.a === 'string') {
      const msg = asPilot(s, p, () => gameAction(s, m.a, String(m.arg ?? ''), String(m.x ?? '')));
      if (msg) this.sendTo(peer, { t: 'toast', m: msg });
      this.fullDue = true;
    }
  }

  private welcome(s: GameState, peer: number, m: { name: string; bg: BackgroundId }) {
    const pilots = s.pilots ??= [];
    let name = String(m.name ?? '').trim().slice(0, 24) || 'Captain';
    const bg = m.bg in BACKGROUNDS ? m.bg : 'military';
    // rejoining with the same name gets your captain back
    const back = pilots.find(p => !p.online && p.name.toLowerCase() === name.toLowerCase() && charById(s, p.charId));
    if (back) {
      back.peer = peer; back.online = true;
      log(s, `${back.name} rejoined the session.`, 'event');
    } else {
      const taken = new Set([playerChar(s)?.name.toLowerCase(), ...pilots.filter(p => p.online).map(p => p.name.toLowerCase())]);
      for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${name.replace(/ \d+$/, '')} ${n}`;
      const old = pilots.findIndex(p => p.name.toLowerCase() === name.toLowerCase());
      if (old >= 0) pilots.splice(old, 1);
      const ids = spawnCaptain(s, name, bg);
      pilots.push({ peer, name, online: true, ...ids });
      log(s, `${name} joined the organization with the ${shipById(s, ids.shipId)!.name}.`, 'event');
    }
    this.refreshPlayers(s);
    this.fullDue = true;
  }

  private refreshPlayers(s: GameState) {
    this.view.players = (s.pilots ?? []).filter(p => p.online).map(p => p.name);
    this.fullDue = true;
    this.hooks.changed();
  }

  /** Inputs for the guests' ships this sim step, by ship id. Flight input cancels a guest's autopilot. */
  guestInputs(s: GameState): Map<number, Input> | undefined {
    if (this.view.role !== 'host' || !s.pilots?.length) return undefined;
    const out = new Map<number, Input>();
    for (const p of s.pilots) {
      if (!p.online || p.shipId == null) continue;
      const i = this.inputs.get(p.peer) ?? ZERO;
      const sh = shipById(s, p.shipId);
      if (sh?.autopilot && (i.thrust || i.strafe || i.brake)) { sh.autopilot = false; sh.order = { type: 'idle' }; }
      out.set(p.shipId, i);
    }
    return out;
  }

  /** After sim steps: follow ships lost or left, and give a new captain to anyone whose captain died. */
  maintain(s: GameState) {
    if (this.view.role !== 'host') return;
    const bgs = Object.keys(BACKGROUNDS) as BackgroundId[];
    for (const p of s.pilots ?? []) {
      if (!p.online) continue;
      const c = charById(s, p.charId);
      if (!c) {
        Object.assign(p, spawnCaptain(s, p.name, pick(bgs), 'fighter'));
        log(s, `${p.name} returns as a new captain aboard the ${shipById(s, p.shipId)!.name}.`, 'event');
        this.fullDue = true;
      } else if (p.shipId !== c.shipId) { p.shipId = c.shipId; this.fullDue = true; }
    }
    // the host lost their captain with no heir while friends are still playing
    if (!s.gameOver && !playerChar(s)) {
      const name = `${pick(FIRST_NAMES)} ${pick(LAST_NAMES)}`;
      const ids = spawnCaptain(s, name, pick(bgs), 'fighter');
      s.playerCharId = ids.charId; s.playerShipId = ids.shipId;
      log(s, `A new captain, ${charById(s, ids.charId)!.name}, takes your place aboard the ${shipById(s, ids.shipId)!.name}.`, 'event');
      this.fullDue = true;
    } else if (s.playerShipId != null && !shipById(s, s.playerShipId)) s.playerShipId = null;
  }

  /** Host frame: queue this frame's effects and send snapshots on schedule. */
  hostFrame(s: GameState, dt: number, events: Fx[]) {
    if (this.view.role !== 'host') return;
    if (s.pilots?.some(p => p.online)) this.fx.push(...events);
    this.snapT -= dt; this.fullT -= dt;
    if (this.snapT > 0) return;
    this.snapT = SNAP_DT;
    if (!s.pilots?.some(p => p.online)) { this.fx = []; return; }
    const pilots = this.wirePilots(s);
    const fx = this.fx.splice(0, 200); this.fx = [];
    if (this.fullDue || this.fullT <= 0) {
      this.fullDue = false; this.fullT = FULL_DT;
      this.sendTo('*', { t: 'full', s: { ...s, pilots }, fx });
      return;
    }
    const last = s.log[s.log.length - 1], key = last ? last.t + last.msg + s.log.length : '';
    const d: Partial<GameState> = {
      time: s.time, credits: s.credits, gameOver: s.gameOver, rep: s.rep, stats: s.stats,
      ships: s.ships, projectiles: s.projectiles, chars: s.chars, pilots, missions: s.missions,
    };
    if (key !== this.logKey) { this.logKey = key; d.log = s.log; }
    this.sendTo('*', { t: 'dyn', d, fx });
  }

  /** Host changed something guests should see straight away (a purchase, say). */
  dirty() { if (this.view.role === 'host') this.fullDue = true; }

  /** The host's own captain travels as one more pilot, so guests can label their ship. */
  private wirePilots(s: GameState): Pilot[] {
    const me: Pilot = { peer: HOST_PEER, name: playerChar(s)?.name ?? 'Host', online: true, charId: s.playerCharId, shipId: s.playerShipId };
    return [me, ...(s.pilots ?? [])];
  }

  // ================= guest =================
  private myPeer = -1;
  private game: GameState | null = null;
  private lastSnap = 0;
  /** Measured seconds between snapshots. */
  interval = SNAP_DT;
  private sentAt = 0;

  join(code: string, name: string, bg: BackgroundId) {
    code = code.trim().toUpperCase();
    if (!code) { toast('Enter the session code.'); return; }
    if (this.ws) return;
    const ws = this.ws = new Link(code, 'guest');
    this.view = { ...this.view, role: 'connecting', code, players: [] };
    this.game = null;
    let reason = 'Could not connect to that session.';
    ws.onmessage = e => {
      const raw = String(e.data);
      if (raw.startsWith('@you:')) { this.myPeer = +raw.slice(5); this.send({ t: 'hello', name, bg }); return; }
      if (raw.startsWith('@error:')) { reason = raw.slice(7); return; }
      if (raw === '@closed') { reason = 'The host ended the session.'; return; }
      let m: HostMsg; try { m = JSON.parse(raw); } catch { return; }
      this.guestMessage(m);
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null; this.game = null;
      this.view = { ...this.view, role: 'off', code: '', players: [] };
      this.hooks.onLeft(reason);
    };
    this.hooks.changed();
  }

  private leaveGuest() {
    const ws = this.ws; this.ws = null; this.game = null;
    ws?.close();
    this.view = { ...this.view, role: 'off', code: '', players: [] };
  }

  private send(m: GuestMsg) { if (this.ws?.readyState === OPEN) this.ws.send(JSON.stringify(m)); }

  private guestMessage(m: HostMsg) {
    if (m.t === 'toast') { toast(m.m, m.kind); return; }
    const now = performance.now() / 1000;
    if (this.game) {
      this.hooks.beforeSnapshot(this.game);
      if (this.lastSnap) this.interval = Math.max(0.02, Math.min(0.25, this.interval * 0.8 + (now - this.lastSnap) * 0.2));
    }
    this.lastSnap = now;
    const fresh = !this.game;
    if (m.t === 'full') { if (this.game) Object.assign(this.game, m.s); else this.game = m.s; }
    else if (this.game) Object.assign(this.game, m.d);
    else return;
    const s = this.game;
    const me = s.pilots?.find(p => p.peer === this.myPeer);
    if (me) { s.playerCharId = me.charId; s.playerShipId = me.shipId; }
    this.view.players = (s.pilots ?? []).filter(p => p.online && p.peer !== this.myPeer).map(p => p.name);
    fxQueue.push(...m.fx);
    if (fresh) { this.view.role = 'guest'; this.hooks.onJoined(s); }
  }

  /** Guest: 0..1 between the previous snapshot and the latest one, for rendering. */
  alpha() { return Math.min(1, (performance.now() / 1000 - this.lastSnap) / this.interval); }

  sendInput(i: Input) {
    const now = performance.now();
    if (now - this.sentAt < 1000 / 30) return;
    this.sentAt = now;
    this.send({ t: 'in', i });
  }
  sendAct(a: string, arg: string, x: string) { this.send({ t: 'act', a, arg, x }); }
}
