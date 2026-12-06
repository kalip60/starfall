// Co-op multiplayer. One player hosts: their browser runs the simulation for everyone. Guests send flight input
// and button presses, and receive the world back as snapshots. Browsers talk peer-to-peer over WebRTC; see link.ts.
import { Link, OPEN } from './link';
import { BACKGROUNDS, BackgroundId, FIRST_NAMES, LAST_NAMES } from './data';
import { gameAction } from './actions';
import { asPilot, charById, Fx, fxQueue, Input, playerChar, shipById, spawnCaptain } from './sim';
import { GameState, log, Pilot, pick, Projectile, Ship } from './state';
import { NetView, toast } from './ui';

/**
 * Snapshot rate. Ships move at ~30 Hz on the host; guests draw slightly in the past and interpolate between
 * snapshots. Most snapshots carry only ship motion (a few KB); bulkier state goes out on slower timers, because
 * the data channel is reliable and ordered: a big message that loses a packet holds up everything behind it.
 */
const SNAP_DT = 1 / 20;
/** Whole ship records (cargo, orders, ...), characters, missions and stats are refreshed this often. */
const SLOW_DT = 0.5;
/** Everything else in the world (stations, asteroids, wrecks, sectors) is refreshed this often, or right after an action. */
const FULL_DT = 3;
/** Peer number used on the wire for the host's own captain. */
const HOST_PEER = 0;

/** Ship motion on the wire: id, sector, x, y, vx, vy, angle, thrust, hull, shield, dockedAt, miningId, salvageId, autopilot, turret angles. */
type Motion = [number, number, number, number, number, number, number, number, number, number, number | null, number | null, number | null, 0 | 1, number[] | 0];
/** Projectile on the wire: sector, x, y, vx, vy, weapon. */
type WireShot = [number, number, number, number, number, Projectile['weapon']];
const r1 = (v: number) => Math.round(v * 10) / 10;
const r3 = (v: number) => Math.round(v * 1000) / 1000;

type GuestMsg =
  | { t: 'hello'; name: string; bg: BackgroundId }
  | { t: 'in'; i: Input }
  | { t: 'act'; a: string; arg: string; x: string };
type HostMsg =
  | { t: 'full'; s: GameState; fx: Fx[] }
  /** d: plain fields to merge; mo: motion of every ship (ships missing from it are gone); nw: whole records of ships new since the last slow update; pr: projectiles. */
  | { t: 'dyn'; d: Partial<GameState>; mo?: Motion[]; nw?: Ship[]; pr?: WireShot[]; fx: Fx[] }
  | { t: 'toast'; m: string; kind?: 'error' | 'info' };

const ZERO: Input = { thrust: 0, strafe: 0, brake: false, fire: false, use: false, aim: null, targetId: null };
const num = (v: unknown, lo: number, hi: number) => typeof v === 'number' && isFinite(v) ? Math.max(lo, Math.min(hi, v)) : 0;
function cleanInput(i: any): Input {
  if (!i || typeof i !== 'object') return { ...ZERO };
  return {
    thrust: num(i.thrust, -1, 1), strafe: num(i.strafe, -1, 1), brake: !!i.brake, fire: !!i.fire, use: !!i.use,
    aim: i.aim && typeof i.aim === 'object' ? { x: num(i.aim.x, -1e5, 1e5), y: num(i.aim.y, -1e5, 1e5) } : null,
    targetId: typeof i.targetId === 'number' ? i.targetId : null,
    atStation: typeof i.atStation === 'number' ? i.atStation : null,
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
  /** Guest: a snapshot was applied (for render interpolation). */
  afterSnapshot(s: GameState): void;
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
  private slowT = 0;
  private fullDue = false;
  private logKey = '';
  private missionsKey = '';
  /** Ships guests have whole records of; others travel whole in the next snapshot. */
  private known = new Set<number>();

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
    this.snapT -= dt; this.fullT -= dt; this.slowT -= dt;
    if (this.snapT > 0) return;
    // keep the cadence even: carry the overshoot instead of restarting the timer
    this.snapT = Math.max(0, this.snapT + SNAP_DT);
    if (!s.pilots?.some(p => p.online)) { this.fx = []; return; }
    const pilots = this.wirePilots(s);
    const fx = this.fx.splice(0, 200); this.fx = [];
    if (this.fullDue || this.fullT <= 0) {
      this.fullDue = false; this.fullT = FULL_DT; this.slowT = SLOW_DT;
      this.known = new Set(s.ships.map(sh => sh.id));
      this.missionsKey = JSON.stringify(s.missions);
      this.sendTo('*', { t: 'full', s: { ...s, pilots }, fx });
      return;
    }
    const last = s.log[s.log.length - 1], key = last ? last.t + last.msg + s.log.length : '';
    const d: Partial<GameState> = { time: s.time, credits: s.credits, gameOver: s.gameOver, pilots };
    if (key !== this.logKey) { this.logKey = key; d.log = s.log; }
    const msg: HostMsg & { t: 'dyn' } = { t: 'dyn', d, fx, pr: s.projectiles.map(p => [p.sector, r1(p.x), r1(p.y), r1(p.vx), r1(p.vy), p.weapon]) };
    if (this.slowT <= 0) {
      this.slowT = SLOW_DT;
      Object.assign(d, { ships: s.ships, chars: s.chars, rep: s.rep, stats: s.stats, fleets: s.fleets ?? [] });
      const mk = JSON.stringify(s.missions);
      if (mk !== this.missionsKey) { this.missionsKey = mk; d.missions = s.missions; }
      this.known = new Set(s.ships.map(sh => sh.id));
    } else {
      msg.mo = s.ships.map(sh => [
        sh.id, sh.sector, r1(sh.x), r1(sh.y), r1(sh.vx), r1(sh.vy), r3(sh.angle), sh.thrust, r1(sh.hull), r1(sh.shield),
        sh.dockedAt, sh.miningId, sh.salvageId, sh.autopilot ? 1 : 0, sh.turrets ? sh.turrets.map(t => r3(t.a)) : 0,
      ]);
      const nw = s.ships.filter(sh => !this.known.has(sh.id));
      if (nw.length) { msg.nw = nw; for (const sh of nw) this.known.add(sh.id); }
    }
    this.sendTo('*', msg);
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
  /** Host sim time minus local clock (seconds), tracked from the least-delayed snapshots. */
  private offset: number | null = null;
  /** How much later than the best case snapshots tend to arrive (seconds). */
  private jitter = 0.02;
  private lastHostT = 0;
  /** Measured host seconds between snapshots. */
  interval = SNAP_DT;
  private sentAt = 0;

  join(code: string, name: string, bg: BackgroundId) {
    code = code.trim().toUpperCase();
    if (!code) { toast('Enter the session code.'); return; }
    if (this.ws) return;
    const ws = this.ws = new Link(code, 'guest');
    this.view = { ...this.view, role: 'connecting', code, players: [] };
    this.game = null; this.offset = null; this.jitter = 0.02; this.lastHostT = 0; this.interval = SNAP_DT;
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
    const fresh = !this.game;
    if (m.t === 'full') { if (this.game) Object.assign(this.game, m.s); else this.game = m.s; }
    else if (this.game) this.applyDyn(this.game, m);
    else return;
    const s = this.game;
    const me = s.pilots?.find(p => p.peer === this.myPeer);
    if (me) { s.playerCharId = me.charId; s.playerShipId = me.shipId; }
    this.view.players = (s.pilots ?? []).filter(p => p.online && p.peer !== this.myPeer).map(p => p.name);
    fxQueue.push(...m.fx);
    this.trackClock(s.time);
    if (fresh) { this.view.role = 'guest'; this.hooks.onJoined(s); }
    this.hooks.afterSnapshot(s);
  }

  private applyDyn(g: GameState, m: HostMsg & { t: 'dyn' }) {
    Object.assign(g, m.d);
    if (m.pr) g.projectiles = m.pr.map(([sector, x, y, vx, vy, weapon]) =>
      ({ sector, x, y, vx, vy, weapon, dmg: 0, life: 1, owner: -1, faction: 'syndicate', target: null }) as Projectile);
    if (!m.mo) return;
    const byId = new Map(g.ships.map(sh => [sh.id, sh]));
    for (const sh of m.nw ?? []) byId.set(sh.id, sh);
    const ships: Ship[] = [];
    for (const [id, sector, x, y, vx, vy, angle, thrust, hull, shield, dockedAt, miningId, salvageId, ap, tur] of m.mo) {
      const sh = byId.get(id);
      if (!sh) continue; // a record we missed; the next slow update brings it
      Object.assign(sh, { sector, x, y, vx, vy, angle, thrust, hull, shield, dockedAt, miningId, salvageId, autopilot: !!ap });
      if (tur) sh.turrets = tur.map((a, i) => ({ a, cd: sh.turrets?.[i]?.cd ?? 0 }));
      ships.push(sh);
    }
    g.ships = ships;
  }

  private trackClock(hostT: number) {
    const now = performance.now() / 1000, sample = hostT - now;
    if (this.offset == null || Math.abs(sample - this.offset) > 2) { this.offset = sample; this.lastHostT = hostT; return; }
    const step = hostT - this.lastHostT; this.lastHostT = hostT;
    if (step > 0 && step < 0.5) this.interval = this.interval * 0.9 + step * 0.1;
    // the earliest arrivals show the true offset; later ones are just delayed. Rise fast, sink slowly (clock drift).
    const late = this.offset - sample;
    this.offset = late < 0 ? this.offset + (sample - this.offset) * 0.5 : this.offset - late * 0.02;
    this.jitter = this.jitter * 0.95 + Math.max(0, late) * 0.05;
  }

  /** Guest: the host sim time to draw now, a little behind the newest snapshot so there is one either side. */
  renderTime() {
    if (this.offset == null) return this.game?.time ?? 0;
    const delay = Math.max(0.06, Math.min(0.3, this.interval + this.jitter * 2.5 + 0.01));
    return performance.now() / 1000 + this.offset - delay;
  }

  sendInput(i: Input) {
    const now = performance.now();
    if (now - this.sentAt < 1000 / 30) return;
    this.sentAt = now;
    this.send({ t: 'in', i });
  }
  sendAct(a: string, arg: string, x: string) { this.send({ t: 'act', a, arg, x }); }
}
