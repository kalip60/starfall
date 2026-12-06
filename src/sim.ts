// World simulation — independent of rendering (design doc §19.2)
import {
  BackgroundId, FACTIONS, FactionId, SHIP_NAMES, Good, GOOD_IDS, GOODS, HOSTILE_REP, MAX_MODULE_LEVEL, MODULES, ModuleId,
  ROLE_SKILLS, SHIP_CLASSES, ShipClass, SkillId, STATION_CELL, STATION_GRID_R, STATION_TYPES, TURRET_GUNS, TURRETS, WEAPONS, WeaponId,
} from './data';
import {
  Cargo, cargoUsed, Character, clamp, dist, GameState, Gate, log, makeCharacter, makeShip, NPC_TARGETS,
  Pilot, pick, rand, randi, Ship, spawnAsteroid, spawnNpc, spawnWreck, Station,
} from './state';
import { missionTick, onShipDestroyed } from './missions';
import { factionTick } from './factionAI';
import {
  addFunds, canTradeAt, cellAtPoint, cellPos, chargeStationUpkeep, constructionNeed, funds, hitStation, inbound, isCharter, isOwned, openNeed, ORDER_MARGIN,
  recordTrade, hasModule, ownedStationTick, OwnStation, ownPriceFactor, shotHits, stationDef, stationDefenseTick, stationLoad, stationRoom, stationSize,
  stationSurplus, stationUnload,
} from './stations';

export interface Input {
  /** Forward (+1) / reverse (-1) main engine. */
  thrust: number;
  /** Lateral thrusters: +1 slides to starboard (right of the nose), -1 to port. */
  strafe: number;
  /** Thrusters kill velocity. */
  brake: boolean;
  fire: boolean; use: boolean;
  /** World point the nose turns toward (the mouse cursor). Null holds the current heading. */
  aim?: { x: number; y: number } | null;
  /** Selected ship: guns lead it and missiles home on it. */
  targetId?: number | null;
  /** Station under the cursor (or one you opened fire on): shots that land on it count, even on a friendly one. */
  atStation?: number | null;
}
export type Fx =
  | { kind: 'explosion'; sector: number; x: number; y: number; size: number; cls?: ShipClass }
  | { kind: 'hit'; sector: number; x: number; y: number; shield: boolean; owner?: number; cls?: ShipClass; weapon?: WeaponId }
  | { kind: 'jump'; sector: number; x: number; y: number; owner?: number; cls?: ShipClass }
  /** cls: the hull that fired (absent for station guns), so each class sounds and flashes its own way. */
  | { kind: 'fire'; sector: number; x: number; y: number; weapon: WeaponId; owner: number; turret?: boolean; cls?: ShipClass };
export const fxQueue: Fx[] = [];

// ---------- lookups ----------
export const shipById = (s: GameState, id: number | null | undefined) => id == null ? undefined : s.ships.find(x => x.id === id);
export const charById = (s: GameState, id: number | null | undefined) => id == null ? undefined : s.chars.find(x => x.id === id);
export const stationById = (s: GameState, id: number | null | undefined) => id == null ? undefined : s.stations.find(x => x.id === id);
export const playerShip = (s: GameState) => shipById(s, s.playerShipId);
export const playerChar = (s: GameState) => charById(s, s.playerCharId);
export const ownedShips = (s: GameState) => s.ships.filter(x => x.faction === 'player');

// ---------- co-op pilots ----------
/** Host ids while a guest's action runs with the player ids swapped to theirs (see asPilot). */
let hostIds: { charId: number; shipId: number | null } | null = null;
/** True when a human flies this ship: the local player, or a connected co-op guest. */
export const isPiloted = (s: GameState, id: number) =>
  id === s.playerShipId || (hostIds != null && id === hostIds.shipId) || !!s.pilots?.some(p => p.online && p.shipId === id);
/** Character ids of every human captain: the host's and each co-op guest's. */
export function captainIds(s: GameState): Set<number> {
  const ids = new Set<number>([hostIds ? hostIds.charId : s.playerCharId]);
  for (const p of s.pilots ?? []) ids.add(p.charId);
  return ids;
}
/** Ship flown by another human player (not the one acting right now). */
export const isOtherPilotShip = (s: GameState, id: number) => id !== s.playerShipId && isPiloted(s, id);
/** The human flying a ship, for labels. */
export function pilotName(s: GameState, id: number): string | null {
  const hs = hostIds ? hostIds.shipId : s.playerShipId, hc = hostIds ? hostIds.charId : s.playerCharId;
  const p = s.pilots?.find(p => p.online && p.shipId === id);
  if (p) return p.name;
  return id === hs ? charById(s, hc)?.name ?? null : null;
}
/**
 * Run fn as a co-op guest: every player-action function (playerShip, tryDock, boardShip...) then acts for them.
 * Whatever fn does to the player ids (boarding another ship, dying) is written back to the pilot.
 */
export function asPilot<T>(s: GameState, p: Pilot, fn: () => T): T {
  const saved = { charId: s.playerCharId, shipId: s.playerShipId };
  hostIds = saved;
  s.playerCharId = p.charId; s.playerShipId = p.shipId;
  try { return fn(); } finally {
    p.charId = s.playerCharId; p.shipId = s.playerShipId;
    s.playerCharId = saved.charId; s.playerShipId = saved.shipId;
    hostIds = null;
  }
}
/** A new captain for a co-op player, in their own ship near the first friendly station. */
export function spawnCaptain(s: GameState, name: string, bg: BackgroundId, cls: ShipClass = 'corvette'): { charId: number; shipId: number } {
  const home = s.stations.find(st => !hostile(s, 'player', st.faction)) ?? s.stations[0];
  const pc = makeCharacter(s, bg, name);
  pc.role = 'captain'; pc.wage = 0;
  const a = rand(0, Math.PI * 2);
  const ship = makeShip(s, cls, 'player', 'owned', home.sector, home.x + Math.cos(a) * 280, home.y + Math.sin(a) * 280);
  ship.name = `${name.split(' ')[0]}'s ${pick(SHIP_NAMES)}`.slice(0, 28);
  ship.crew = [pc.id]; pc.shipId = ship.id;
  s.chars.push(pc); s.ships.push(ship);
  return { charId: pc.id, shipId: ship.id };
}
/** Co-op session: true while other humans are connected (on a guest, the host counts as one). */
export const inCoop = (s: GameState) => !!s.pilots?.some(p => p.online);
/**
 * Co-op: a captain who lost their ship launches a free fighter from the station they're at (or the first
 * friendly one), so nobody sits out the session stranded and broke.
 */
export function respawnPilot(s: GameState): string | null {
  if (!inCoop(s)) return 'Respawning is only available in co-op.';
  if (playerShip(s)) return 'You already have a ship.';
  const pc = playerChar(s); if (!pc) return null;
  const at = stationById(s, pc.stationId);
  const home = at && !hostile(s, 'player', at.faction) ? at : s.stations.find(st => !hostile(s, 'player', st.faction)) ?? s.stations[0];
  const a = rand(0, Math.PI * 2);
  const ship = makeShip(s, 'fighter', 'player', 'owned', home.sector, home.x + Math.cos(a) * 280, home.y + Math.sin(a) * 280);
  ship.name = `${pc.name.split(' ')[0]}'s ${pick(SHIP_NAMES)}`.slice(0, 28);
  ship.crew = [pc.id]; pc.shipId = ship.id; pc.stationId = null;
  s.ships.push(ship);
  s.playerShipId = ship.id;
  log(s, `${pc.name} launches from ${home.name} in a replacement fighter, the ${ship.name}.`, 'event');
  return null;
}

export function hostile(s: GameState, a: FactionId, b: FactionId): boolean {
  if (a === b) return false;
  if (a === 'player') return s.rep[b as 'terran'] < HOSTILE_REP;
  if (b === 'player') return s.rep[a as 'terran'] < HOSTILE_REP;
  return (a === 'syndicate') !== (b === 'syndicate');
}
function canAttack(s: GameState, a: Ship, b: Ship) {
  if (b.dockedAt != null || a.faction === b.faction) return false;
  if (hostile(s, a.faction, b.faction)) return true;
  return !!(a.aggro && a.aggro.id === b.id && s.time - a.aggro.t < 25);
}

// ---------- crew & stats ----------
export function crewSkill(s: GameState, ship: Ship, skill: SkillId): number {
  if (ship.faction !== 'player') return ship.npcSkill;
  let best = 0;
  for (const id of ship.crew) {
    const c = charById(s, id); if (!c) continue;
    const v = c.skills[skill] * (ROLE_SKILLS[c.role].includes(skill) ? 1 : 0.5) * (c.health < 30 ? 0.6 : 1);
    if (v > best) best = v;
  }
  return best;
}
function trainer(s: GameState, ship: Ship, skill: SkillId): Character | undefined {
  let best: Character | undefined, bv = -1;
  for (const id of ship.crew) {
    const c = charById(s, id); if (!c) continue;
    const v = c.skills[skill] * (ROLE_SKILLS[c.role].includes(skill) ? 2 : 1);
    if (v > bv) { bv = v; best = c; }
  }
  return best;
}
export function train(s: GameState, c: Character | undefined, skill: SkillId, amt: number) {
  if (!c) return;
  const before = c.skills[skill];
  c.skills[skill] = Math.min(100, before + amt * (1 - before / 120) * (1 + c.attrs.intelligence / 40));
  if (Math.floor(c.skills[skill] / 5) > Math.floor(before / 5)) log(s, `${c.name}'s ${skill} improved to ${Math.floor(c.skills[skill])}.`, 'good');
}
function trainShip(s: GameState, ship: Ship, skill: SkillId, amt: number) {
  if (ship.faction === 'player') train(s, trainer(s, ship, skill), skill, amt);
}

export interface Stats { speed: number; accel: number; turn: number; hullMax: number; shieldMax: number; regen: number; cargoMax: number; mining: number; dmgMult: number }
export function shipStats(s: GameState, ship: Ship): Stats {
  const d = SHIP_CLASSES[ship.cls], m = ship.modules;
  const pil = crewSkill(s, ship, 'piloting'), eng = crewSkill(s, ship, 'engineering');
  const gun = crewSkill(s, ship, 'gunnery'), min = crewSkill(s, ship, 'mining');
  const hullMax = d.hull * (1 + 0.2 * m.armor);
  const damaged = ship.hull / hullMax < 0.35 ? 0.75 : 1;
  return {
    speed: d.speed * (1 + 0.12 * m.engine) * (1 + pil / 400) * damaged,
    accel: d.accel * (1 + 0.12 * m.engine) * (1 + pil / 300) * damaged,
    turn: d.turn * (1 + pil / 300),
    hullMax, shieldMax: d.shield * (1 + 0.25 * m.shield),
    regen: d.shieldRegen * (1 + 0.25 * m.shield) * (1 + eng / 200),
    cargoMax: Math.round(d.cargo * (1 + 0.25 * m.cargo)),
    mining: d.mining * (1 + 0.4 * m.mining) * (1 + min / 100),
    dmgMult: (1 + gun / 150) * (ship.cls === 'freighter' || ship.cls === 'miner' ? 0.6 : 1),
  };
}
export const isCrewed = (s: GameState, ship: Ship) => ship.faction !== 'player' || ship.crew.some(id => charById(s, id));

// ---------- economy ----------
export function midPrice(st: Station, g: Good) {
  const r = st.stock[g] / Math.max(1, st.target[g]);
  return GOODS[g].base * clamp(1.6 - 0.6 * r, 0.45, 1.6) * (st.faction === 'syndicate' && (g === 'rare' || g === 'components') ? 1.25 : 1);
}
export const stationSells = (st: Station, g: Good) => st.own ? stationSurplus(st, g) >= 1 : STATION_TYPES[st.type].sells.includes(g) && st.stock[g] >= 1;
export const stationBuys = (st: Station, g: Good) => st.own ? stationRoom(st, g) >= 1 : STATION_TYPES[st.type].buys.includes(g) && st.stock[g] < st.target[g] * 2;
function tradeBonus(s: GameState, ship: Ship | undefined) { return ship && ship.faction === 'player' ? crewSkill(s, ship, 'trading') / 1000 : 0; }
export function priceToBuy(s: GameState, st: Station, g: Good, ship?: Ship) { return Math.max(1, Math.round(midPrice(st, g) * 1.06 * (1 - tradeBonus(s, ship)) * ownPriceFactor(s, st, 'sell'))); }
export function priceToSell(s: GameState, st: Station, g: Good, ship?: Ship) { return Math.max(1, Math.round(midPrice(st, g) * 0.94 * (1 + tradeBonus(s, ship)) * ownPriceFactor(s, st, 'buy'))); }

export function buyFromStation(s: GameState, ship: Ship, st: Station, g: Good, qty: number): number {
  if (!stationSells(st, g)) return 0;
  const p = priceToBuy(s, st, g, ship);
  const free = shipStats(s, ship).cargoMax - cargoUsed(ship.cargo);
  // between your own ship and your own station it's a transfer: no money changes hands
  if (ship.faction === 'player' && isOwned(st)) return stationLoad(s, ship, st, g, Math.min(qty, stationSurplus(st, g)));
  qty = Math.floor(Math.min(qty, free, st.own ? stationSurplus(st, g) : st.stock[g]));
  if (ship.faction === 'player') qty = Math.min(qty, Math.floor(s.credits / p));
  if (qty <= 0) return 0;
  st.stock[g] -= qty;
  ship.cargo[g] = (ship.cargo[g] || 0) + qty;
  // a founded station's sales go to its owner: you, or an NPC faction's treasury (charter stations keep their own books)
  if (st.own) { if (!isCharter(st)) addFunds(s, st.faction, p * qty); st.own.fin.inc += p * qty; recordTrade(s, st, ship.name, g, qty, p * qty, 'out'); }
  if (ship.faction === 'player') {
    s.credits -= p * qty; s.stats.spent += p * qty; s.stats.trades++;
    trainShip(s, ship, 'trading', 0.25);
    if (st.faction !== 'player') s.rep[st.faction as 'terran'] = Math.min(100, s.rep[st.faction as 'terran'] + 0.2);
  }
  return qty;
}
export function sellToStation(s: GameState, ship: Ship, st: Station, g: Good, qty: number): number {
  if (!stationBuys(st, g)) return 0;
  const p = priceToSell(s, st, g, ship);
  if (ship.faction === 'player' && isOwned(st)) return stationUnload(s, ship, st, g, Math.min(qty, stationRoom(st, g)));
  qty = Math.floor(Math.min(qty, ship.cargo[g] || 0, stationRoom(st, g)));
  // a founded station pays its suppliers out of its owner's credits
  if (st.own && !isCharter(st)) qty = Math.min(qty, Math.floor(Math.max(0, funds(s, st.faction)) / p));
  if (qty <= 0) return 0;
  if (st.own) { if (!isCharter(st)) addFunds(s, st.faction, -p * qty); st.own.fin.exp += p * qty; recordTrade(s, st, ship.name, g, qty, p * qty, 'in'); }
  st.stock[g] += qty;
  ship.cargo[g] = (ship.cargo[g] || 0) - qty;
  if (!ship.cargo[g]) delete ship.cargo[g];
  if (ship.faction === 'player') {
    s.credits += p * qty; s.stats.earned += p * qty; s.stats.trades++;
    trainShip(s, ship, 'trading', 0.25);
    if (st.faction !== 'player') s.rep[st.faction as 'terran'] = Math.min(100, s.rep[st.faction as 'terran'] + 0.3);
  }
  return qty;
}

function economyTick(s: GameState, dt: number) {
  for (const st of s.stations) {
    if (!st.own) continue;
    ownedStationTick(s, st as OwnStation, dt);
    // a Trade Port draws job seekers; the big charter stations draw more
    if (!hasModule(st, 'tradeport')) { st.recruits = []; continue; }
    st.recruitTimer -= dt;
    if (st.recruitTimer <= 0) { st.recruitTimer = 300; st.recruits = Array.from({ length: isCharter(st) ? randi(2, 4) : randi(1, 3) }, () => makeCharacter(s)); }
  }
}

// ---------- movement ----------
function wrapAngle(a: number) { while (a > Math.PI) a -= Math.PI * 2; while (a < -Math.PI) a += Math.PI * 2; return a; }
function rotateToward(ship: Ship, target: number, maxStep: number) {
  const d = wrapAngle(target - ship.angle);
  ship.angle += clamp(d, -maxStep, maxStep);
  return Math.abs(d);
}
/** Velocity-steering toward a point. Optionally face a different angle (combat). Returns distance. */
function moveToward(ship: Ship, st: Stats, tx: number, ty: number, dt: number, stopR: number, face?: number): number {
  const dx = tx - ship.x, dy = ty - ship.y, d = Math.hypot(dx, dy) || 0.001;
  const remain = Math.max(0, d - stopR);
  const desired = remain < 1 ? 0 : Math.min(st.speed, Math.sqrt(2 * st.accel * 0.7 * remain));
  const dvx = (dx / d) * desired - ship.vx, dvy = (dy / d) * desired - ship.vy;
  const off = rotateToward(ship, face ?? (desired > 15 ? Math.atan2(dy, dx) : ship.angle), st.turn * dt);
  const dvl = Math.hypot(dvx, dvy);
  const eff = face != null ? 0.8 : 0.35 + 0.65 * Math.max(0, Math.cos(off));
  const a = Math.min(dvl, st.accel * eff * dt);
  if (dvl > 0.01) { ship.vx += (dvx / dvl) * a; ship.vy += (dvy / dvl) * a; }
  ship.thrust = desired > 15 ? 1 : 0;
  return d;
}
function brake(ship: Ship, st: Stats, dt: number) {
  const v = Math.hypot(ship.vx, ship.vy); if (v < 0.1) return;
  const a = Math.min(v, st.accel * dt);
  ship.vx -= (ship.vx / v) * a; ship.vy -= (ship.vy / v) * a;
  ship.thrust = 0;
}

const sectorPathCache = new Map<string, number>();
export function nextSector(s: GameState, from: number, to: number): number {
  const key = s.sectors.length + ':' + from + ':' + to;
  if (sectorPathCache.has(key)) return sectorPathCache.get(key)!;
  const prev = new Map<number, number>([[from, -1]]); const q = [from];
  while (q.length) {
    const c = q.shift()!; if (c === to) break;
    for (const g of s.sectors[c].gates) if (!prev.has(g.to)) { prev.set(g.to, c); q.push(g.to); }
  }
  let cur = to; while (prev.get(cur) !== from && prev.get(cur) !== -1 && prev.has(cur)) cur = prev.get(cur)!;
  sectorPathCache.set(key, cur);
  return cur;
}
export function hops(s: GameState, from: number, to: number) {
  let n = 0, c = from; while (c !== to && n < 40) { c = nextSector(s, c, to); n++; } return n;
}
function jump(s: GameState, ship: Ship, gate: Gate) {
  const from = ship.sector;
  const dest = s.sectors[gate.to].gates.find(g => g.to === from)!;
  fxQueue.push({ kind: 'jump', sector: from, x: ship.x, y: ship.y, cls: ship.cls });
  const len = Math.hypot(dest.x, dest.y) || 1;
  ship.sector = gate.to;
  ship.x = dest.x - (dest.x / len) * 200; ship.y = dest.y - (dest.y / len) * 200;
  const sp = Math.hypot(ship.vx, ship.vy);
  ship.vx = (-dest.x / len) * sp * 0.5; ship.vy = (-dest.y / len) * sp * 0.5;
  ship.angle = Math.atan2(-dest.y, -dest.x);
  fxQueue.push({ kind: 'jump', sector: ship.sector, x: ship.x, y: ship.y, owner: ship.id, cls: ship.cls });
  trainShip(s, ship, 'navigation', 0.3);
  if (isPiloted(s, ship.id)) log(s, `Jumped to ${s.sectors[ship.sector].name}.`, 'info');
}
/** Navigate across sectors. Returns true when arrived. */
function navTo(s: GameState, ship: Ship, st: Stats, sector: number, x: number, y: number, dt: number, stopR: number): boolean {
  if (ship.sector !== sector) {
    const next = nextSector(s, ship.sector, sector);
    const gate = s.sectors[ship.sector].gates.find(g => g.to === next);
    if (!gate) return false;
    const d = moveToward(ship, st, gate.x, gate.y, dt, 0);
    if (d < 70) jump(s, ship, gate);
    return false;
  }
  return moveToward(ship, st, x, y, dt, stopR) <= stopR + 25;
}

// ---------- combat ----------
/** Where to aim so a shot from `ship` meets `tgt`. Projectiles inherit half the shooter's velocity. */
export function leadPoint(ship: Ship, tgt: Ship, speed: number) {
  const rvx = tgt.vx - ship.vx * 0.5, rvy = tgt.vy - ship.vy * 0.5;
  let lx = tgt.x, ly = tgt.y;
  for (let i = 0; i < 3; i++) { const t = dist(ship.x, ship.y, lx, ly) / speed; lx = tgt.x + rvx * t; ly = tgt.y + rvy * t; }
  return { x: lx, y: ly };
}
/** Half-angle the guns can swing off the nose. Gunnery skill widens it, up to double at 100. */
export function gimbalCone(s: GameState, ship: Ship) {
  const w = WEAPONS[ship.weapon];
  return w ? w.gimbal * (1 + crewSkill(s, ship, 'gunnery') / 100) : 0;
}
/** The ship the player's guns work against: the selection if it's a valid ship, else the attackable ship nearest the nose. */
export function aimTarget(s: GameState, ship: Ship, selId: number | null | undefined): Ship | undefined {
  const w = WEAPONS[ship.weapon]; if (!w) return undefined;
  const ok = (o: Ship | undefined): o is Ship => !!o && o !== ship && o.sector === ship.sector && o.dockedAt == null && o.faction !== ship.faction;
  const sel = shipById(s, selId);
  if (ok(sel)) return sel;
  const maxOff = Math.max(0.5, gimbalCone(s, ship) * 2);
  let best: Ship | undefined, bs = Infinity;
  for (const o of s.ships) {
    if (!ok(o) || !canAttack(s, ship, o)) continue;
    const d = dist(ship.x, ship.y, o.x, o.y); if (d > w.range * 1.2) continue;
    const off = Math.abs(wrapAngle(Math.atan2(o.y - ship.y, o.x - ship.x) - ship.angle)); if (off > maxOff) continue;
    const score = off + (d / w.range) * 0.3;
    if (score < bs) { bs = score; best = o; }
  }
  return best;
}
/** Firing solution against `tgt`: the angle to shoot at and whether the guns can swing that far. */
export function firingSolution(s: GameState, ship: Ship, tgt: Ship) {
  const w = WEAPONS[ship.weapon];
  const lp = leadPoint(ship, tgt, w.speed);
  const angle = Math.atan2(lp.y - ship.y, lp.x - ship.x);
  const inCone = Math.abs(wrapAngle(angle - ship.angle)) <= gimbalCone(s, ship);
  const inRange = dist(ship.x, ship.y, lp.x, lp.y) <= w.range;
  return { lead: lp, angle, inCone, inRange };
}

/** NPC gunners aren't perfect: an aim error that wanders every second or so and shrinks with skill.
 *  Skill 10 is off by up to ~0.15 rad, skill 40 ~0.11, a skill-55 boss ~0.09. Player ships are unaffected. */
function npcAimError(s: GameState, ship: Ship): number {
  if (ship.faction === 'player') return 0;
  if (ship.aimErr == null || ship.aimErrUntil == null || s.time >= ship.aimErrUntil) {
    const max = 0.16 * (1 - Math.min(ship.npcSkill, 80) / 120);
    ship.aimErr = rand(-max, max);
    ship.aimErrUntil = s.time + rand(0.6, 1.4);
  }
  return ship.aimErr;
}

/** atStation: the station the shot is aimed at, so it lands there even if the shooter isn't at war with it. */
function fire(s: GameState, ship: Ship, st: Stats, targetId: number | null, aim = ship.angle, atStation?: number) {
  if (ship.cd > 0) return;
  const w = WEAPONS[ship.weapon], guns = SHIP_CLASSES[ship.cls].guns;
  ship.cd = w.cd * (1 - crewSkill(s, ship, 'gunnery') / 400);
  fxQueue.push({ kind: 'fire', sector: ship.sector, x: ship.x, y: ship.y, weapon: ship.weapon, owner: ship.id, cls: ship.cls });
  const size = SHIP_CLASSES[ship.cls].size;
  for (let i = 0; i < guns; i++) {
    const off = guns > 1 ? (i - (guns - 1) / 2) * 14 : 0;
    const px = ship.x + Math.cos(ship.angle) * size + Math.cos(ship.angle + Math.PI / 2) * off;
    const py = ship.y + Math.sin(ship.angle) * size + Math.sin(ship.angle + Math.PI / 2) * off;
    const spread = w.homing ? 0 : rand(-0.03, 0.03);
    s.projectiles.push({
      sector: ship.sector, x: px, y: py,
      vx: Math.cos(aim + spread) * w.speed + ship.vx * 0.5, vy: Math.sin(aim + spread) * w.speed + ship.vy * 0.5,
      dmg: w.dmg * st.dmgMult, life: w.range / w.speed, owner: ship.id, faction: ship.faction, weapon: ship.weapon,
      target: w.homing ? targetId : null, st: atStation,
    });
  }
}

/** Turrets pick their own target: the ship's (player selection / AI combat target) if it may be attacked,
 *  else the nearest ship it may attack (hostile faction or a recent attacker) within turret reach. */
function turretTarget(s: GameState, ship: Ship, selId: number | null | undefined, reach: number): Ship | undefined {
  const ok = (o: Ship | undefined): o is Ship => !!o && o !== ship && o.sector === ship.sector && canAttack(s, ship, o) && dist(ship.x, ship.y, o.x, o.y) < reach;
  const pref = shipById(s, ship.faction === 'player' && selId != null ? selId : ship.ai.mode === 'combat' ? ship.ai.targetId : undefined);
  if (ok(pref)) return pref;
  let best: Ship | undefined, bd = Infinity;
  for (const o of s.ships) {
    if (o.sector !== ship.sector || !ok(o)) continue;
    const d = dist(ship.x, ship.y, o.x, o.y); if (d < bd) { bd = d; best = o; }
  }
  return best;
}

function updateTurrets(s: GameState, ship: Ship, st: Stats, selId: number | null | undefined, dt: number) {
  const mounts = TURRETS[ship.cls];
  if (!mounts.length) return;
  if (!ship.turrets || ship.turrets.length !== mounts.length) ship.turrets = mounts.map(m => ({ a: m.rest, cd: Math.random() }));
  const reach = Math.max(...mounts.map(m => TURRET_GUNS[m.kind].range)) + 40;
  ship.turretScan = (ship.turretScan ?? 0) - dt;
  let tgt = shipById(s, ship.turretTgt);
  if (ship.turretScan <= 0 || !tgt || tgt.sector !== ship.sector || tgt.dockedAt != null) {
    ship.turretScan = 0.4 + Math.random() * 0.2;
    tgt = turretTarget(s, ship, selId, reach);
    ship.turretTgt = tgt?.id ?? null;
  }
  const c = Math.cos(ship.angle), sn = Math.sin(ship.angle);
  const skill = 1 - crewSkill(s, ship, 'gunnery') / 400;
  mounts.forEach((m, i) => {
    const t = ship.turrets![i], g = TURRET_GUNS[m.kind];
    t.cd = Math.max(0, t.cd - dt);
    const mx = ship.x + m.x * c - m.y * sn, my = ship.y + m.x * sn + m.y * c;
    let want = m.rest, fireOk = false;
    if (tgt) {
      // lead the target from the mount
      const rvx = tgt.vx - ship.vx * 0.5, rvy = tgt.vy - ship.vy * 0.5;
      let lx = tgt.x, ly = tgt.y;
      for (let k = 0; k < 3; k++) { const tt = dist(mx, my, lx, ly) / g.speed; lx = tgt.x + rvx * tt; ly = tgt.y + rvy * tt; }
      const rel = wrapAngle(Math.atan2(ly - my, lx - mx) - ship.angle);
      if (Math.abs(wrapAngle(rel - m.rest)) <= m.arc && dist(mx, my, lx, ly) < g.range) { want = rel; fireOk = true; }
    }
    // swing toward `want` the short way; a limited arc never swings through its blind side
    const da = m.arc < Math.PI
      ? clamp(wrapAngle(want - m.rest), -m.arc, m.arc) - clamp(wrapAngle(t.a - m.rest), -m.arc, m.arc)
      : wrapAngle(want - t.a);
    t.a = wrapAngle(t.a + clamp(da, -g.turn * dt, g.turn * dt));
    if (fireOk && Math.abs(wrapAngle(want - t.a)) < 0.09 && t.cd <= 0) {
      t.cd = g.cd * skill;
      const aw = ship.angle + t.a;
      const px = mx + Math.cos(aw) * g.barrel, py = my + Math.sin(aw) * g.barrel;
      const sp = aw + rand(-0.025, 0.025) + npcAimError(s, ship) * 0.8;
      s.projectiles.push({
        sector: ship.sector, x: px, y: py,
        vx: Math.cos(sp) * g.speed + ship.vx * 0.5, vy: Math.sin(sp) * g.speed + ship.vy * 0.5,
        dmg: g.dmg * st.dmgMult, life: g.range / g.speed, owner: ship.id, faction: ship.faction, weapon: g.weapon, target: null,
      });
      fxQueue.push({ kind: 'fire', sector: ship.sector, x: px, y: py, weapon: g.weapon, owner: ship.id, turret: true, cls: ship.cls });
    }
  });
}

function applyDamage(s: GameState, t: Ship, dmg: number, weapon: WeaponId, attackerId: number) {
  const w = WEAPONS[weapon];
  const attacker = shipById(s, attackerId);
  t.regenDelay = 3;
  // a stray shot from an NPC ally hurts, but doesn't start a fight
  if (!attacker || attacker.faction === 'player' || t.faction === 'player' || hostile(s, attacker.faction, t.faction)) t.aggro = { id: attackerId, t: s.time };
  let shieldDmg = dmg * w.vsShield;
  const absorbed = Math.min(t.shield, shieldDmg);
  t.shield -= absorbed;
  const leftover = (shieldDmg - absorbed) / w.vsShield;
  const hullDmg = leftover * w.vsHull;
  fxQueue.push({ kind: 'hit', sector: t.sector, x: t.x, y: t.y, shield: hullDmg <= 0, owner: attackerId, cls: t.cls, weapon });
  if (hullDmg > 0) {
    t.hull -= hullDmg;
    if (t.faction === 'player' && t.crew.length && Math.random() < 0.06) {
      const c = charById(s, pick(t.crew));
      if (c) {
        const inj = rand(5, 22) * (1 - c.attrs.constitution / 30);
        c.health -= inj;
        if (c.health <= 0) killChar(s, c, `${c.name} was killed when a hull breach tore through the ${t.name}.`);
        else log(s, `${c.name} was injured aboard the ${t.name} (${Math.round(c.health)}% health).`, 'bad');
      }
    }
  }
  if (attacker?.faction === 'player') {
    trainShip(s, attacker, 'gunnery', 0.03);
    if (t.faction !== 'player') {
      const before = s.rep[t.faction as 'terran'];
      s.rep[t.faction as 'terran'] = Math.max(-100, before - dmg * (t.faction === 'syndicate' ? 0.01 : 0.05));
      if (before >= HOSTILE_REP && s.rep[t.faction as 'terran'] < HOSTILE_REP) log(s, `The ${FACTIONS[t.faction].name} now considers you hostile!`, 'bad');
    }
  }
  if (t.hull <= 0) destroyShip(s, t, attacker);
}

function destroyShip(s: GameState, ship: Ship, killer?: Ship) {
  const def = SHIP_CLASSES[ship.cls];
  fxQueue.push({ kind: 'explosion', sector: ship.sector, x: ship.x, y: ship.y, size: def.size, cls: ship.cls });
  const loot: Cargo = {};
  for (const [g, n] of Object.entries(ship.cargo) as [Good, number][]) if (n * 0.5 >= 1) loot[g] = Math.floor(n * 0.5);
  if (Math.random() < 0.4) loot.metals = (loot.metals || 0) + randi(5, 20);
  if (ship.cls !== 'fighter' && Math.random() < 0.3) loot.components = (loot.components || 0) + randi(2, 10);
  spawnWreck(s, ship.sector, ship.x, ship.y, `Wreck of ${ship.name}`, loot, Math.round(def.price * rand(0.01, 0.04)));
  s.ships = s.ships.filter(x => x !== ship);
  onShipDestroyed(s, ship, killer);
  for (const o of s.ships) {
    if ((o.order.type === 'follow' || o.order.type === 'attack') && o.order.id === ship.id) o.order = { type: 'idle' };
    if (o.ai.targetId === ship.id) { o.ai.targetId = undefined; o.ai.mode = 'decide'; }
  }

  if (killer?.faction === 'player' && ship.faction !== 'player') {
    s.stats.kills++;
    const k = trainer(s, killer, 'gunnery'); if (k) k.kills++;
    trainShip(s, killer, 'leadership', 0.3);
    if (ship.faction === 'syndicate') {
      s.rep.terran = Math.min(100, s.rep.terran + 3); s.rep.colonies = Math.min(100, s.rep.colonies + 3); s.rep.syndicate = Math.max(-100, s.rep.syndicate - 4);
      const bounty = s.rep.terran >= 0 ? Math.round(def.price * 0.06) : 0;
      s.credits += bounty; s.stats.earned += bounty;
      log(s, `Destroyed pirate ${ship.name}.${bounty ? ` Directorate bounty: ${bounty} cr.` : ''}`, 'good');
    } else {
      s.rep[ship.faction as 'terran'] = Math.max(-100, s.rep[ship.faction as 'terran'] - 15);
      log(s, `You destroyed the ${FACTIONS[ship.faction].name} vessel ${ship.name}. Reputation suffers.`, 'bad');
    }
  }

  if (ship.faction === 'player') {
    log(s, `Your ship ${ship.name} (${def.name}) was destroyed in ${s.sectors[ship.sector].name}!`, 'bad');
    const wasPlayer = ship.id === s.playerShipId;
    if (wasPlayer) s.playerShipId = null;
    const haven = nearestFriendlyStation(s, ship.sector, ship.x, ship.y);
    for (const id of [...ship.crew]) {
      const c = charById(s, id); if (!c) continue;
      c.shipId = null;
      if (Math.random() < 0.35 + c.attrs.dexterity / 60 && haven) {
        c.stationId = haven.id; c.health = Math.max(5, c.health - rand(10, 40));
        log(s, `${c.name} reached an escape pod and was recovered at ${haven.name}.`, 'event');
      } else killChar(s, c, `${c.name} died with the ${ship.name}.`);
    }
    if (wasPlayer && !s.gameOver && s.playerShipId == null) {
      const pc = playerChar(s);
      if (pc?.stationId != null) log(s, `${pc.name} is stranded at ${stationById(s, pc.stationId)?.name}. Buy or board a ship to continue.`, 'event');
    }
  }
}

export function killChar(s: GameState, c: Character, msg: string) {
  log(s, msg, 'bad');
  s.chars = s.chars.filter(x => x !== c);
  for (const sh of s.ships) sh.crew = sh.crew.filter(id => id !== c.id);
  if (c.id === s.playerCharId) succession(s, c);
}

function succession(s: GameState, dead: Character) {
  const others = captainIds(s);
  // crew aboard another player's ship can't inherit: the heir would take that ship from under them
  const cands = s.chars.filter(c => (c.shipId != null || c.stationId != null) && !others.has(c.id) && !(c.shipId != null && isOtherPilotShip(s, c.shipId)));
  if (!cands.length && s.pilots?.some(p => p.online)) {
    // co-op: the session goes on; the host loop gives this player a new captain
    s.playerShipId = null;
    log(s, `${dead.name} is dead. A new captain will take their place.`, 'bad');
    return;
  }
  if (!cands.length) {
    s.gameOver = true;
    log(s, `${dead.name} is dead. With no one left to carry on, your organization dissolves.`, 'bad');
    return;
  }
  cands.sort((a, b) => b.skills.leadership - a.skills.leadership);
  const heir = cands[0];
  s.playerCharId = heir.id;
  heir.role = 'captain';
  s.playerShipId = heir.shipId;
  const ship = playerShip(s);
  if (ship) { ship.autopilot = false; ship.order = { type: 'idle' }; }
  log(s, `${dead.name} is gone. ${heir.name} takes command of the organization.`, 'event');
}

export function nearestFriendlyStation(s: GameState, sector: number, x: number, y: number, ship?: Ship) {
  let best: Station | undefined, bd = Infinity;
  for (const st of s.stations) {
    if (ship ? !canTradeAt(s, ship, st) : hostile(s, 'player', st.faction)) continue;
    const d = (st.sector === sector ? dist(x, y, st.x, st.y) : 1e5 * hops(s, sector, st.sector));
    if (d < bd) { bd = d; best = st; }
  }
  return best;
}

// ---------- AI ----------
function findThreat(s: GameState, ship: Ship, range: number): Ship | undefined {
  let best: Ship | undefined, bd = range;
  for (const o of s.ships) {
    if (o.sector !== ship.sector || o === ship || !canAttack(s, ship, o)) continue;
    let d = dist(ship.x, ship.y, o.x, o.y);
    if (ship.role === 'pirate' && (o.role === 'trader' || o.role === 'miner')) d *= 0.7; // prefer soft targets
    if (d < bd) { bd = d; best = o; }
  }
  // also anyone who attacked us recently
  if (!best && ship.aggro && s.time - ship.aggro.t < 15) {
    const a = shipById(s, ship.aggro.id);
    if (a && a.sector === ship.sector && a.dockedAt == null) best = a;
  }
  return best;
}
function threatened(s: GameState, ship: Ship, range: number) {
  return s.ships.some(o => o.sector === ship.sector && o !== ship && o.dockedAt == null && canAttack(s, o, ship) && WEAPONS[o.weapon] && dist(ship.x, ship.y, o.x, o.y) < range);
}

function engage(s: GameState, ship: Ship, st: Stats, tgt: Ship, dt: number) {
  const w = WEAPONS[ship.weapon];
  const d = dist(ship.x, ship.y, tgt.x, tgt.y);
  const t = d / w.speed;
  const lx = tgt.x + (tgt.vx - ship.vx * 0.5) * t, ly = tgt.y + (tgt.vy - ship.vy * 0.5) * t;
  const aim = Math.atan2(ly - ship.y, lx - ship.x) + (w.homing ? 0 : npcAimError(s, ship));
  const orbit = Math.atan2(ship.y - tgt.y, ship.x - tgt.x) + (ship.id % 2 ? 0.5 : -0.5);
  const want = w.range * 0.55;
  moveToward(ship, st, tgt.x + Math.cos(orbit) * want, tgt.y + Math.sin(orbit) * want, dt, 30, d < w.range * 1.3 ? aim : undefined);
  const off = Math.abs(wrapAngle(aim - ship.angle));
  if (d < w.range * 0.95 && off < (w.homing ? 0.6 : 0.12)) fire(s, ship, st, tgt.id);
}

function dockAt(s: GameState, ship: Ship, stn: Station, stay: number) {
  ship.dockedAt = stn.id; ship.vx = ship.vy = 0; ship.x = stn.x; ship.y = stn.y;
  ship.ai.mode = 'docked'; ship.ai.timer = stay;
  ship.miningId = null; ship.salvageId = null;
}
function undock(ship: Ship, stn?: Station) {
  if (stn) { const a = rand(0, Math.PI * 2); ship.x = stn.x + Math.cos(a) * (stationSize(stn) + 50); ship.y = stn.y + Math.sin(a) * (stationSize(stn) + 50); ship.angle = a; }
  ship.dockedAt = null;
}

/** noOwn: skip your own stations (a hauler selling a station's surplus wants real buyers). */
function bestSellStation(s: GameState, ship: Ship, noOwn = false): { st: Station; value: number } | undefined {
  let best: { st: Station; value: number } | undefined;
  for (const st of s.stations) {
    if (!canTradeAt(s, ship, st) || (noOwn && !isCharter(st))) continue;
    if (ship.faction === 'syndicate' ? st.faction !== 'syndicate' : false) continue;
    let value = 0;
    for (const [g, n] of Object.entries(ship.cargo) as [Good, number][]) if (stationBuys(st, g)) value += priceToSell(s, st, g, ship) * Math.min(n, stationRoom(st, g));
    const h = hops(s, ship.sector, st.sector);
    value = value / (1 + h * 0.6) - (st.sector === ship.sector ? dist(ship.x, ship.y, st.x, st.y) * 0.05 : 0);
    if (value > 0 && (!best || value > best.value)) best = { st, value };
  }
  return best;
}

function chooseAsteroid(s: GameState, ship: Ship, st: Stats) {
  // value each good by best station buy price
  const val: Partial<Record<Good, number>> = {};
  for (const stn of s.stations) {
    if (!canTradeAt(s, ship, stn)) continue;
    for (const g of stationDef(stn).buys) if (stationBuys(stn, g)) val[g] = Math.max(val[g] || 0, priceToSell(s, stn, g, ship));
  }
  const allowed = ship.faction === 'player' ? [ship.sector] : [ship.sector, ...s.sectors[ship.sector].gates.map(g => g.to)];
  let best: number | undefined, bv = 0;
  const free = st.cargoMax - cargoUsed(ship.cargo);
  for (const a of s.asteroids) {
    if (!allowed.includes(a.sector)) continue;
    if (ship.faction !== 'syndicate' && ship.faction !== 'player' && s.sectors[a.sector].danger === 2 && Math.random() < 0.5) continue;
    const d = a.sector === ship.sector ? dist(ship.x, ship.y, a.x, a.y) : 6000;
    const v = (val[a.good] || 0) * Math.min(a.amount, free) / (d + 800);
    if (v > bv) { bv = v; best = a.id; }
  }
  return best;
}

function chooseTrade(s: GameState, ship: Ship, st: Stats) {
  let best: { buyAt: number; sellAt: number; good: Good; score: number } | undefined;
  const cap = st.cargoMax;
  for (const a of s.stations) {
    if (!canTradeAt(s, ship, a)) continue;
    for (const g of stationDef(a).sells) {
      if (stationSurplus(a, g) < 15) continue;
      const pb = priceToBuy(s, a, g, ship);
      for (const b of s.stations) {
        if (b === a || !canTradeAt(s, ship, b) || !stationBuys(b, g)) continue;
        const ps = priceToSell(s, b, g, ship);
        if (ps <= pb * 1.04) continue;
        let qty = Math.min(cap, stationSurplus(a, g) - 5, stationRoom(b, g));
        if (ship.faction === 'player') qty = Math.min(qty, s.credits / pb);
        if (qty < 10) continue;
        const trip = hops(s, ship.sector, a.sector) + hops(s, a.sector, b.sector) + 1;
        const score = (ps - pb) * qty / trip;
        if (!best || score > best.score) best = { buyAt: a.id, sellAt: b.id, good: g, score };
      }
    }
  }
  return best;
}

/** An order posted by one of your stations that this NPC trader can profitably fill. Orders are small, so they
 *  carry a flat bonus in the score: a trader takes them even when a bulk run elsewhere would pay a little more. */
function chooseOrder(s: GameState, ship: Ship, st: Stats) {
  let best: { buyAt: number; sellAt: number; good: Good; qty: number; score: number } | undefined;
  for (const home of s.stations) {
    if (!home.own || isCharter(home) || !canTradeAt(s, ship, home)) continue;
    const coming = inbound(s, home);
    for (const g of GOOD_IDS) {
      const need = Math.min(openNeed(s, home, g, coming), st.cargoMax);
      if (need < 1) continue;
      const ps = priceToSell(s, home, g, ship), wallet = funds(s, home.faction);
      if (wallet < ps * Math.min(need, 10)) continue;
      for (const o of s.stations) {
        if (o === home || !isCharter(o) || !canTradeAt(s, ship, o) || !stationSells(o, g)) continue;
        const qty = Math.floor(Math.min(need, stationSurplus(o, g) - 1, wallet / ps));
        if (qty < 1) continue;
        const pb = priceToBuy(s, o, g, ship);
        if (ps < pb * ORDER_MARGIN) continue;
        const trip = hops(s, ship.sector, o.sector) + hops(s, o.sector, home.sector) + 1;
        if (trip > 7) continue;
        const score = ((ps - pb) * qty + 600) / trip;
        if (!best || score > best.score) best = { buyAt: o.id, sellAt: home.id, good: g, qty, score };
      }
    }
  }
  return best;
}

function patrolPoint(s: GameState, ship: Ship) {
  let sector = ship.sector;
  if (ship.faction !== 'player') {
    const t = NPC_TARGETS.find(t => t.faction === ship.faction && t.role === ship.role && t.cls === ship.cls);
    if (t && (Math.random() < 0.2 || !t.sectors.includes(sector))) sector = pick(t.sectors);
    if (ship.role === 'pirate' && Math.random() < 0.06) { const raid = s.sectors[sector].gates.map(g => g.to).filter(id => s.sectors[id].danger < 2); if (raid.length) sector = pick(raid); }
  }
  const pts: [number, number][] = [
    ...s.stations.filter(x => x.sector === sector).map(x => [x.x, x.y] as [number, number]),
    ...s.sectors[sector].gates.map(g => [g.x, g.y] as [number, number]),
    ...s.sectors[sector].fields.map(f => [f.x, f.y] as [number, number]),
  ];
  const p = pick(pts);
  ship.ai.tsector = sector; ship.ai.tx = p[0] + rand(-400, 400); ship.ai.ty = p[1] + rand(-400, 400);
}

function updateAI(s: GameState, ship: Ship, st: Stats, dt: number) {
  const ai = ship.ai;
  ship.miningId = null; ship.salvageId = null; ship.thrust = 0;
  const owned = ship.faction === 'player';
  if (owned && !isCrewed(s, ship)) { if (ship.dockedAt == null) brake(ship, st, dt); return; }

  // Docked handling
  if (ship.dockedAt != null) {
    const stn = stationById(s, ship.dockedAt);
    if (owned && ship.hull < st.hullMax * 0.9 && s.credits > repairCost(s, ship) + 500) repairShip(s, ship);
    if (owned && ship.order.type === 'dock' && ship.order.stationId === ship.dockedAt) return;
    if (owned && ship.order.type === 'idle') return;
    ai.timer -= dt;
    if (ai.timer > 0 && ai.mode === 'docked') return;
    if (!owned && ship.hull < st.hullMax * 0.98 && ai.mode === 'docked') return;
    undock(ship, stn); ai.mode = 'decide';
  }

  // Role resolution
  let role: string = ship.role;
  if (owned) role = ship.order.type;

  // Periodic threat evaluation
  ai.decide -= dt;
  if (ai.decide <= 0) {
    ai.decide = rand(0.4, 0.8);
    if (role === 'pirate' || role === 'patrol' || role === 'warship' || role === 'follow' || role === 'idle' || role === 'goto' || role === 'attack' || role === 'siege') {
      if (ai.mode !== 'flee') {
        const sensor = role === 'idle' || role === 'goto' || role === 'siege' ? 700 : role === 'follow' ? 1100 : role === 'warship' ? 1500 : 1300;
        const th = role === 'attack' ? shipById(s, (ship.order as any).id) : findThreat(s, ship, sensor);
        if (th && th.sector === ship.sector) { ai.mode = 'combat'; ai.targetId = th.id; }
        else if (ai.mode === 'combat') ai.mode = 'decide';
      }
      if ((role === 'pirate' || role === 'patrol' || role === 'warship') && ship.hull < st.hullMax * 0.25 && ai.mode !== 'flee') {
        const base = role === 'warship' ? stationById(s, ship.home) : undefined;
        const home = s.stations.filter(x => canTradeAt(s, ship, x) && (ship.faction !== 'syndicate' || x.faction === 'syndicate'));
        if (base) { ai.mode = 'flee'; ai.stationId = base.id; }
        else if (home.length) { ai.mode = 'flee'; ai.stationId = pick(home).id; }
      }
    } else if ((role === 'miner' || role === 'trader' || role === 'mine' || role === 'trade' || role === 'supply') && ai.mode !== 'flee' && threatened(s, ship, 650)) {
      const home = nearestFriendlyStation(s, ship.sector, ship.x, ship.y, ship);
      if (home && (ship.faction === 'player' || !hostile(s, ship.faction, home.faction))) { ai.mode = 'flee'; ai.stationId = home.id; }
    }
  }

  if (ai.mode === 'combat') {
    const t = shipById(s, ai.targetId);
    if (!t || t.sector !== ship.sector || t.dockedAt != null || dist(ship.x, ship.y, t.x, t.y) > 2200) { ai.mode = 'decide'; ai.targetId = undefined; }
    else { engage(s, ship, st, t, dt); return; }
  }
  if (ai.mode === 'flee') {
    const stn = stationById(s, ai.stationId);
    if (!stn) { ai.mode = 'decide'; return; }
    if (navTo(s, ship, st, stn.sector, stn.x, stn.y, dt, stationSize(stn) + 30)) dockAt(s, ship, stn, rand(8, 16));
    return;
  }

  switch (role) {
    case 'idle': brake(ship, st, dt); return;
    case 'goto': {
      const o = ship.order as { sector: number; x: number; y: number };
      if (navTo(s, ship, st, o.sector, o.x, o.y, dt, 60)) { ship.order = { type: 'idle' }; if (isPiloted(s, ship.id)) { ship.autopilot = false; log(s, 'Autopilot: destination reached.'); } }
      return;
    }
    case 'dock': {
      const stn = stationById(s, (ship.order as { stationId: number }).stationId);
      if (!stn) { ship.order = { type: 'idle' }; return; }
      if (navTo(s, ship, st, stn.sector, stn.x, stn.y, dt, stationSize(stn) + 30)) {
        if (hostile(s, ship.faction, stn.faction)) { ship.order = { type: 'idle' }; log(s, `${stn.name} denied docking to ${ship.name}.`, 'bad'); return; }
        dockAt(s, ship, stn, 0);
        if (isPiloted(s, ship.id)) { ship.autopilot = false; ship.order = { type: 'idle' }; log(s, `Docked at ${stn.name}.`); }
      }
      return;
    }
    case 'follow': {
      const lead = shipById(s, (ship.order as { id: number }).id);
      if (!lead) { ship.order = { type: 'idle' }; return; }
      if (lead.dockedAt != null) {
        const stn = stationById(s, lead.dockedAt)!;
        if (navTo(s, ship, st, stn.sector, stn.x, stn.y, dt, stationSize(stn) + 30)) dockAt(s, ship, stn, 0.5);
        return;
      }
      const slot = (ship.id % 5) - 2;
      const fx = lead.x - Math.cos(lead.angle) * 110 + Math.cos(lead.angle + Math.PI / 2) * slot * 70;
      const fy = lead.y - Math.sin(lead.angle) * 110 + Math.sin(lead.angle + Math.PI / 2) * slot * 70;
      if (lead.sector !== ship.sector) navTo(s, ship, st, lead.sector, fx, fy, dt, 30);
      else { moveToward(ship, st, fx, fy, dt, 20); if (Math.hypot(ship.vx, ship.vy) < 30) rotateToward(ship, lead.angle, st.turn * dt); }
      return;
    }
    case 'patrol': case 'pirate': {
      if (ai.tx == null || ai.mode !== 'patrol') { patrolPoint(s, ship); ai.mode = 'patrol'; if (owned) ai.tsector = ship.sector; }
      if (navTo(s, ship, st, ai.tsector!, ai.tx!, ai.ty!, dt, 80)) { ai.tx = undefined; }
      return;
    }
    case 'warship': return warshipAI(s, ship, st, dt);
    case 'siege': {
      const stn = stationById(s, (ship.order as { stationId: number }).stationId);
      if (!siege(s, ship, st, stn, dt)) {
        ship.order = { type: 'idle' };
        if (isPiloted(s, ship.id)) { ship.autopilot = false; log(s, 'Autopilot: attack run over.'); }
      }
      return;
    }
    case 'miner': case 'mine': return minerAI(s, ship, st, dt);
    case 'trader': case 'trade': return traderAI(s, ship, st, dt);
    case 'supply': return supplyAI(s, ship, st, dt);
  }
}

/** Attack run on a station: close on its nearest module (turrets first, they shoot back) and shoot it to pieces.
 *  Returns false when there's nothing (left) to attack. */
function siege(s: GameState, ship: Ship, st: Stats, stn: Station | undefined, dt: number): boolean {
  const w = WEAPONS[ship.weapon];
  if (!stn?.own || !w || stn.faction === ship.faction) return false;
  if (ship.sector !== stn.sector) { navTo(s, ship, st, stn.sector, stn.x, stn.y, dt, 500); return true; }
  let tgt: { x: number; y: number } | undefined, bs = Infinity;
  for (const c of stn.own.cells) {
    const p = cellPos(stn, c), sc = dist(ship.x, ship.y, p.x, p.y) - (c.mod === 'turret' && c.built ? 350 : 0);
    if (sc < bs) { bs = sc; tgt = p; }
  }
  if (!tgt) return false;
  const d = dist(ship.x, ship.y, tgt.x, tgt.y);
  const aim = Math.atan2(tgt.y - ship.y, tgt.x - ship.x) + (w.homing ? 0 : npcAimError(s, ship) * 0.5);
  // circle at a stand-off distance, nose on the module
  const orbit = Math.atan2(ship.y - tgt.y, ship.x - tgt.x) + (ship.id % 2 ? 0.35 : -0.35), want = w.range * 0.6;
  moveToward(ship, st, tgt.x + Math.cos(orbit) * want, tgt.y + Math.sin(orbit) * want, dt, 30, d < w.range * 1.3 ? aim : undefined);
  if (d < w.range * 0.95 && Math.abs(wrapAngle(aim - ship.angle)) < 0.12) fire(s, ship, st, null, ship.angle, stn.id);
  return true;
}

/** How far from home (in jumps) a faction warship will go after an enemy. */
const HUNT_HOPS = 2;
/** Faction warships: hunt the nearest enemy ship within reach of home; with none about, lay siege to an enemy's
 *  founded station in reach; otherwise guard the home station.
 *  Combat itself is the shared threat logic in updateAI (sensor range, flee to home when badly hurt). */
function warshipAI(s: GameState, ship: Ship, st: Stats, dt: number) {
  const ai = ship.ai;
  const home = stationById(s, ship.home);
  const base = home?.sector ?? ship.sector;
  ai.timer -= dt;
  if ((ai.mode !== 'hunt' && ai.mode !== 'guard' && ai.mode !== 'siege') || ai.timer <= 0) {
    ai.timer = rand(3, 5);
    let best: Ship | undefined, bs = Infinity;
    for (const o of s.ships) {
      if (o.dockedAt != null || !hostile(s, ship.faction, o.faction) || hops(s, base, o.sector) > HUNT_HOPS) continue;
      // nearest first; enemy warships and raiders before soft targets
      let score = o.sector === ship.sector ? dist(ship.x, ship.y, o.x, o.y) : 3000 + hops(s, ship.sector, o.sector) * 4000;
      if (o.role === 'warship' || o.role === 'pirate' || o.role === 'patrol') score -= 1200;
      if (score < bs) { bs = score; best = o; }
    }
    // enemy stations founded during play are fair game too, scored like ships (charter stations are left alone:
    // they are the backbone of the economy)
    let prey: Station | undefined;
    for (const o of s.stations) {
      if (isCharter(o) || !hostile(s, ship.faction, o.faction) || hops(s, base, o.sector) > HUNT_HOPS) continue;
      const score = (o.sector === ship.sector ? dist(ship.x, ship.y, o.x, o.y) : 3000 + hops(s, ship.sector, o.sector) * 4000) - 600;
      if (score < bs) { bs = score; prey = o; }
    }
    if (prey) { ai.mode = 'siege'; ai.stationId = prey.id; }
    else if (best) { ai.mode = 'hunt'; ai.targetId = best.id; }
    else if (ai.mode !== 'guard') { ai.mode = 'guard'; ai.tx = undefined; }
  }
  if (ai.mode === 'siege') { if (!siege(s, ship, st, stationById(s, ai.stationId), dt)) ai.timer = 0; return; }
  if (ai.mode === 'hunt') {
    const t = shipById(s, ai.targetId);
    if (!t || t.dockedAt != null) { ai.timer = 0; return; }
    if (t.sector === ship.sector && dist(ship.x, ship.y, t.x, t.y) < 1800) { ai.mode = 'combat'; return; }
    navTo(s, ship, st, t.sector, t.x, t.y, dt, 300);
    return;
  }
  // guard: circle the home station
  if (ai.tx == null) {
    const a = rand(0, Math.PI * 2), r = rand(350, 900);
    ai.tsector = base; ai.tx = (home?.x ?? ship.x) + Math.cos(a) * r; ai.ty = (home?.y ?? ship.y) + Math.sin(a) * r;
  }
  if (navTo(s, ship, st, ai.tsector!, ai.tx!, ai.ty!, dt, 80)) ai.tx = undefined;
}

function minerAI(s: GameState, ship: Ship, st: Stats, dt: number) {
  const ai = ship.ai;
  if (st.mining <= 0) { if (ship.faction === 'player') { ship.order = { type: 'idle' }; log(s, `${ship.name} has no mining equipment.`, 'bad'); } return; }
  if (ai.mode === 'decide' || ai.mode === 'docked' || ai.mode === 'patrol') {
    const used = cargoUsed(ship.cargo);
    if (used >= st.cargoMax * 0.9 || (used > 0 && ai.mode === 'decide' && Math.random() < 0.05)) {
      const b = bestSellStation(s, ship);
      if (b) { ai.mode = 'sell'; ai.stationId = b.st.id; return; }
    }
    const a = chooseAsteroid(s, ship, st);
    if (a != null) { ai.mode = 'mine'; ai.asteroidId = a; } else if (used > 0) { const b = bestSellStation(s, ship); if (b) { ai.mode = 'sell'; ai.stationId = b.st.id; } }
    else brake(ship, st, dt);
    return;
  }
  if (ai.mode === 'mine') {
    const a = s.asteroids.find(x => x.id === ai.asteroidId);
    if (!a || cargoUsed(ship.cargo) >= st.cargoMax - 0.5) { ai.mode = 'decide'; return; }
    if (navTo(s, ship, st, a.sector, a.x, a.y, dt, 110)) mineTick(s, ship, st, a.id, dt);
    return;
  }
  if (ai.mode === 'sell') {
    const stn = stationById(s, ai.stationId);
    if (!stn) { ai.mode = 'decide'; return; }
    if (navTo(s, ship, st, stn.sector, stn.x, stn.y, dt, stationSize(stn) + 30)) {
      dockAt(s, ship, stn, 3);
      let earned = 0;
      for (const g of Object.keys(ship.cargo) as Good[]) { const p = priceToSell(s, stn, g, ship); earned += p * sellToStation(s, ship, stn, g, 1e9); }
      if (ship.faction === 'player' && isOwned(stn)) log(s, `${ship.name} unloaded its haul at ${stn.name}.`);
      else if (ship.faction === 'player' && earned > 0) log(s, `${ship.name} sold cargo at ${stn.name} for ${earned} cr.`, 'good');
      if (cargoUsed(ship.cargo) > 0) { const b = bestSellStation(s, ship); ship.ai.mode = 'docked'; if (!b) ship.cargo = {}; }
    }
  }
}

function traderAI(s: GameState, ship: Ship, st: Stats, dt: number) {
  const ai = ship.ai;
  if (ai.mode === 'decide' || ai.mode === 'docked' || ai.mode === 'patrol') {
    if (cargoUsed(ship.cargo) > 0) {
      // a trader on one of your orders delivers it
      const home = ai.order ? stationById(s, ai.sellAt) : undefined;
      if (home && ai.good && stationBuys(home, ai.good) && (ship.cargo[ai.good] ?? 0) >= 1) { ai.mode = 'sell'; ai.stationId = home.id; return; }
      ai.order = false;
      const b = bestSellStation(s, ship);
      if (b) { ai.mode = 'sell'; ai.stationId = b.st.id; return; }
      if (ship.faction !== 'player') ship.cargo = {};
    }
    ai.order = false; ai.qty = undefined;
    // NPC traders check the order boards of your Trade Ports first
    const o = ship.faction !== 'player' && Math.random() < 0.7 ? chooseOrder(s, ship, st) : undefined;
    if (o) { ai.mode = 'buy'; ai.buyAt = o.buyAt; ai.sellAt = o.sellAt; ai.good = o.good; ai.qty = o.qty; ai.order = true; return; }
    const t = chooseTrade(s, ship, st);
    if (t) { ai.mode = 'buy'; ai.buyAt = t.buyAt; ai.sellAt = t.sellAt; ai.good = t.good; }
    else { ai.mode = 'wait'; ai.timer = 5; }
    return;
  }
  if (ai.mode === 'wait') { brake(ship, st, dt); ai.timer -= dt; if (ai.timer <= 0) ai.mode = 'decide'; return; }
  if (ai.mode === 'buy') {
    const stn = stationById(s, ai.buyAt);
    if (!stn) { ai.mode = 'decide'; return; }
    if (navTo(s, ship, st, stn.sector, stn.x, stn.y, dt, stationSize(stn) + 30)) {
      dockAt(s, ship, stn, 3);
      const before = s.credits;
      const n = buyFromStation(s, ship, stn, ai.good!, ai.order ? ai.qty ?? 1e9 : 1e9);
      if (ai.order && n <= 0) ai.order = false;
      if (ai.order) ai.qty = n;
      if (ship.faction === 'player' && n > 0) log(s, `${ship.name} bought ${n} ${GOODS[ai.good!].name} at ${stn.name} (${before - s.credits} cr).`);
      ship.ai.mode = 'docked';
      ai.stationId = ai.sellAt;
      // next decide will route to best seller (likely sellAt)
    }
    return;
  }
  if (ai.mode === 'sell') {
    const stn = stationById(s, ai.stationId);
    if (!stn) { ai.mode = 'decide'; return; }
    if (navTo(s, ship, st, stn.sector, stn.x, stn.y, dt, stationSize(stn) + 30)) {
      dockAt(s, ship, stn, 3);
      let earned = 0;
      for (const g of Object.keys(ship.cargo) as Good[]) { const p = priceToSell(s, stn, g, ship); earned += p * sellToStation(s, ship, stn, g, 1e9); }
      if (ship.faction === 'player' && earned > 0) log(s, `${ship.name} sold cargo at ${stn.name} for ${earned} cr.`, 'good');
      if (ai.order && stn.id === ai.sellAt) { ai.order = false; ai.qty = undefined; }
    }
  }
}

/** Station logistics: keep a player station supplied with what it buys and haul off what it sells.
 *  Modes: decide → buy (at a seller) → deliver (home), or fetch (home surplus) → sell (best buyer); wait docks at home. */
function supplyAI(s: GameState, ship: Ship, st: Stats, dt: number) {
  const ai = ship.ai;
  const home = stationById(s, (ship.order as { stationId: number }).stationId);
  if (!home?.own) { ship.order = { type: 'idle' }; return; }
  const rules = home.own.trade;
  const free = () => st.cargoMax - cargoUsed(ship.cargo);
  if (ai.mode === 'decide' || ai.mode === 'docked' || ai.mode === 'patrol') {
    const held = (Object.keys(ship.cargo) as Good[]).filter(g => (ship.cargo[g] ?? 0) >= 1);
    if (held.length) {
      // goods home wants (and isn't itself trying to get rid of) go home; the rest is sold
      if (held.some(g => !rules[g]?.sell && stationRoom(home, g) >= 1)) { ai.mode = 'deliver'; return; }
      const b = bestSellStation(s, ship, true);
      if (b) { ai.mode = 'sell'; ai.stationId = b.st.id; return; }
      ai.mode = 'wait'; return;
    }
    // what does home need most? buy it where it's cheapest
    let best: { g: Good; at: number; score: number } | undefined;
    for (const g of GOOD_IDS) {
      if (rules[g]?.sell) continue;
      const need = Math.min(stationRoom(home, g), st.cargoMax);
      // small loads are not worth a trip, unless construction is waiting on them
      if (need < 10 && !(need >= 1 && constructionNeed(home, g) > home.stock[g])) continue;
      for (const o of s.stations) {
        if (o === home || !isCharter(o) || !canTradeAt(s, ship, o) || !stationSells(o, g) || o.stock[g] < Math.min(10, need)) continue;
        const p = priceToBuy(s, o, g, ship);
        if (s.credits < p * 10) continue;
        // materials a queued module is waiting on come first
        const urgent = constructionNeed(home, g) > home.stock[g] ? 1000 : 1;
        const score = urgent * need / (p * (1 + hops(s, ship.sector, o.sector) * 0.4 + hops(s, o.sector, home.sector) * 0.4));
        if (!best || score > best.score) best = { g, at: o.id, score };
      }
    }
    if (best) { ai.mode = 'buy'; ai.buyAt = best.at; ai.good = best.g; ai.qty = Math.floor(Math.min(stationRoom(home, best.g), st.cargoMax)); return; }
    if (GOOD_IDS.some(g => stationSurplus(home, g) >= 10)) { ai.mode = 'fetch'; return; }
    ai.mode = 'wait'; return;
  }
  const arrive = (stn: Station) => navTo(s, ship, st, stn.sector, stn.x, stn.y, dt, stationSize(stn) + 30);
  if (ai.mode === 'wait') { if (arrive(home)) dockAt(s, ship, home, 8); return; }
  if (ai.mode === 'fetch') {
    if (!arrive(home)) return;
    dockAt(s, ship, home, 2);
    const got: string[] = [];
    for (const g of GOOD_IDS) { const n = stationLoad(s, ship, home, g, Math.min(stationSurplus(home, g), free())); if (n) { got.push(`${n} ${GOODS[g].name}`); recordTrade(s, home, ship.name, g, n, 0, 'out'); } }
    if (got.length) log(s, `${ship.name} loaded ${got.join(', ')} at ${home.name} for sale.`);
    return;
  }
  if (ai.mode === 'buy') {
    const stn = stationById(s, ai.buyAt);
    if (!stn || !ai.good) { ai.mode = 'decide'; return; }
    if (!arrive(stn)) return;
    dockAt(s, ship, stn, 2);
    const before = s.credits;
    const n = buyFromStation(s, ship, stn, ai.good, Math.min(stationRoom(home, ai.good), free()));
    if (n > 0) log(s, `${ship.name} bought ${n} ${GOODS[ai.good].name} at ${stn.name} for ${home.name} (${Math.round(before - s.credits)} cr).`);
    return;
  }
  if (ai.mode === 'deliver') {
    if (!arrive(home)) return;
    dockAt(s, ship, home, 2);
    const got: string[] = [];
    for (const g of Object.keys(ship.cargo) as Good[]) {
      if (rules[g]?.sell) continue;
      const n = stationUnload(s, ship, home, g, Math.min(ship.cargo[g] ?? 0, stationRoom(home, g)));
      if (n >= 1) { got.push(`${Math.floor(n)} ${GOODS[g].name}`); recordTrade(s, home, ship.name, g, n, 0, 'in'); }
    }
    if (got.length) log(s, `${ship.name} delivered ${got.join(', ')} to ${home.name}.`);
    return;
  }
  if (ai.mode === 'sell') {
    const stn = stationById(s, ai.stationId);
    if (!stn) { ai.mode = 'decide'; return; }
    if (!arrive(stn)) return;
    dockAt(s, ship, stn, 2);
    let earned = 0;
    for (const g of Object.keys(ship.cargo) as Good[]) { const p = priceToSell(s, stn, g, ship); earned += p * sellToStation(s, ship, stn, g, 1e9); }
    if (earned > 0) log(s, `${ship.name} sold ${home.name}'s goods at ${stn.name} for ${earned} cr.`, 'good');
    else if (cargoUsed(ship.cargo) > 0) ai.mode = 'docked';
    return;
  }
  ai.mode = 'decide';
}

function mineTick(s: GameState, ship: Ship, st: Stats, asteroidId: number, dt: number) {
  const a = s.asteroids.find(x => x.id === asteroidId); if (!a) return;
  const free = st.cargoMax - cargoUsed(ship.cargo);
  if (free <= 0) return;
  ship.miningId = a.id;
  const amt = Math.min(st.mining * dt, a.amount, free);
  a.amount -= amt;
  ship.cargo[a.good] = (ship.cargo[a.good] || 0) + amt;
  if (ship.faction === 'player') { s.stats.mined += amt; trainShip(s, ship, 'mining', amt * 0.004); }
  if (a.amount <= 0.01) {
    s.asteroids = s.asteroids.filter(x => x !== a);
    if (isPiloted(s, ship.id)) log(s, `Asteroid depleted.`);
  }
  // normalize fractional cargo
  ship.cargo[a.good] = Math.round(ship.cargo[a.good]! * 1000) / 1000;
}

function salvageTick(s: GameState, ship: Ship, st: Stats, wreckId: number, dt: number) {
  const w = s.wrecks.find(x => x.id === wreckId); if (!w) return;
  ship.salvageId = w.id;
  if (w.credits > 0) {
    const c = Math.min(w.credits, 400 * dt); w.credits -= c;
    if (ship.faction === 'player') { s.credits += c; s.stats.earned += c; }
  }
  let free = st.cargoMax - cargoUsed(ship.cargo);
  let rate = 10 * dt * (1 + crewSkill(s, ship, 'engineering') / 100);
  for (const g of Object.keys(w.cargo) as Good[]) {
    if (free <= 0 || rate <= 0) break;
    const n = Math.min(w.cargo[g]!, free, rate);
    w.cargo[g]! -= n; ship.cargo[g] = (ship.cargo[g] || 0) + n; free -= n; rate -= n;
    if (w.cargo[g]! < 0.01) delete w.cargo[g];
  }
  if (cargoUsed(w.cargo) < 0.01 && w.credits < 1) {
    s.wrecks = s.wrecks.filter(x => x !== w);
    for (const g of Object.keys(ship.cargo) as Good[]) ship.cargo[g] = Math.round(ship.cargo[g]!);
    trainShip(s, ship, 'engineering', 0.5);
    if (isPiloted(s, ship.id)) log(s, `Salvaged ${w.name}.`, 'good');
  } else if (free <= 0 && isPiloted(s, ship.id) && Math.random() < dt) log(s, 'Cargo hold full.', 'bad');
}

// ---------- player actions ----------
export function nearestStation(s: GameState, ship: Ship, range: number) {
  let best: Station | undefined, bd = range;
  // big stations can be docked at from further out
  for (const st of s.stations) if (st.sector === ship.sector) { const d = dist(ship.x, ship.y, st.x, st.y) - Math.max(0, stationSize(st) - 80); if (d < bd) { bd = d; best = st; } }
  return best;
}
export function tryDock(s: GameState): string | null {
  const ship = playerShip(s); if (!ship) return 'No ship';
  if (ship.dockedAt != null) { undock(ship, stationById(s, ship.dockedAt)); ship.order = { type: 'idle' }; return null; }
  const st = nearestStation(s, ship, 260);
  if (!st) return 'No station in docking range (fly closer and press E).';
  if (hostile(s, 'player', st.faction)) return `${st.name} refuses docking: you are hostile to the ${FACTIONS[st.faction].name}.`;
  dockAt(s, ship, st, 0);
  ship.autopilot = false; ship.order = { type: 'idle' };
  log(s, `Docked at ${st.name}.`);
  return null;
}
export function undockPlayer(s: GameState) {
  const ship = playerShip(s); if (!ship || ship.dockedAt == null) return;
  undock(ship, stationById(s, ship.dockedAt)); ship.order = { type: 'idle' };
}
export function repairCost(s: GameState, ship: Ship) {
  const st = shipStats(s, ship);
  return Math.round((st.hullMax - ship.hull) * 3 * (1 - crewSkill(s, ship, 'engineering') / 250));
}
export function repairShip(s: GameState, ship: Ship): string | null {
  const c = repairCost(s, ship); if (c <= 0) return 'Hull is intact.';
  if (s.credits < c) return 'Not enough credits.';
  s.credits -= c; s.stats.spent += c; ship.hull = shipStats(s, ship).hullMax;
  trainShip(s, ship, 'engineering', 0.6);
  log(s, `${ship.name} repaired for ${c} cr.`);
  return null;
}
export function hire(s: GameState, stn: Station, idx: number, ship: Ship): string | null {
  const c = stn.recruits[idx]; if (!c) return 'Recruit gone.';
  if (s.credits < c.hireCost) return 'Not enough credits.';
  if (ship.crew.length >= SHIP_CLASSES[ship.cls].crewMax) return `${ship.name} has no free crew berths.`;
  s.credits -= c.hireCost; s.stats.spent += c.hireCost;
  stn.recruits.splice(idx, 1);
  c.shipId = ship.id; c.stationId = null;
  c.role = ship.crew.length === 0 ? 'captain' : bestRole(c);
  ship.crew.push(c.id); s.chars.push(c);
  log(s, `Hired ${c.name} (${c.role}) aboard the ${ship.name}.`, 'good');
  return null;
}
export function bestRole(c: Character) {
  const opts: [Character['role'], number][] = [['pilot', c.skills.piloting], ['engineer', c.skills.engineering], ['gunner', c.skills.gunnery], ['specialist', Math.max(c.skills.mining, c.skills.trading)]];
  return opts.sort((a, b) => b[1] - a[1])[0][0];
}
/** Materials the station is still short of to build this class; empty when it can build one now. */
export function shipMatsMissing(stn: Station, cls: ShipClass): Partial<Record<Good, number>> {
  const out: Partial<Record<Good, number>> = {};
  for (const [g, n] of Object.entries(SHIP_CLASSES[cls].mats) as [Good, number][]) if (stn.stock[g] < n) out[g] = Math.ceil(n - stn.stock[g]);
  return out;
}
export const canBuildShip = (stn: Station, cls: ShipClass) => Object.keys(shipMatsMissing(stn, cls)).length === 0;
const matsList = (m: Partial<Record<Good, number>>) => (Object.entries(m) as [Good, number][]).map(([g, n]) => `${n} ${GOODS[g].name}`).join(', ');
/** Take a ship's materials from the station and launch it docked there, crewed by a captain
 *  (or boarded by your own captain if they're stranded at this station without a ship). */
export function launchNewShip(s: GameState, stn: Station, cls: ShipClass): Ship {
  for (const [g, n] of Object.entries(SHIP_CLASSES[cls].mats) as [Good, number][]) stn.stock[g] -= n;
  const ship = makeShip(s, cls, 'player', 'owned', stn.sector, stn.x, stn.y);
  ship.dockedAt = stn.id; ship.order = { type: 'dock', stationId: stn.id };
  s.ships.push(ship);
  const pc = playerChar(s);
  if (pc && s.playerShipId == null && pc.stationId === stn.id && !boardShip(s, ship)) return ship;
  const cap = makeCharacter(s);
  cap.role = 'captain'; cap.shipId = ship.id;
  ship.crew.push(cap.id); s.chars.push(cap);
  return ship;
}
export function buyShip(s: GameState, stn: Station, cls: ShipClass): string | null {
  const def = SHIP_CLASSES[cls], price = def.price;
  if (!stationDef(stn).shipyard) return STATION_TYPES[stn.type].shipyard ? `${stn.name}'s Shipyard module is out of action.` : 'This station has no shipyard.';
  if (s.credits < price) return 'Not enough credits.';
  const missing = shipMatsMissing(stn, cls);
  if (Object.keys(missing).length) return `${stn.name} is short of ${matsList(missing)} to build a ${def.name}.`;
  s.credits -= price; s.stats.spent += price;
  const ship = launchNewShip(s, stn, cls);
  const cap = charById(s, ship.crew[0]);
  log(s, `Purchased ${def.name} "${ship.name}"${cap && cap.id !== s.playerCharId ? `, captained by ${cap.name}` : ''}.`, 'good');
  return null;
}
export function buyModule(s: GameState, ship: Ship, m: ModuleId): string | null {
  const lvl = ship.modules[m];
  if (lvl >= MAX_MODULE_LEVEL) return 'Already at max level.';
  const price = MODULES[m].basePrice * (lvl + 1);
  if (s.credits < price) return 'Not enough credits.';
  s.credits -= price; s.stats.spent += price;
  const oldStats = shipStats(s, ship);
  ship.modules[m]++;
  const ns = shipStats(s, ship);
  if (m === 'armor') ship.hull += ns.hullMax - oldStats.hullMax;
  log(s, `Installed ${MODULES[m].name} Mk${lvl + 2} on ${ship.name}.`, 'good');
  return null;
}
export function buyWeapon(s: GameState, ship: Ship, w: WeaponId): string | null {
  const price = WEAPONS[w].price;
  if (s.credits < price) return 'Not enough credits.';
  s.credits -= price; s.stats.spent += price; ship.weapon = w;
  log(s, `${ship.name} refitted with ${WEAPONS[w].name}.`, 'good');
  return null;
}
/** Move player character to another owned ship (must be docked at same station or within 400u). */
export function boardShip(s: GameState, target: Ship): string | null {
  const pc = playerChar(s); if (!pc) return 'No character';
  const cur = playerShip(s);
  const near = cur
    ? (cur.dockedAt != null && cur.dockedAt === target.dockedAt) || (cur.sector === target.sector && dist(cur.x, cur.y, target.x, target.y) < 400)
    : pc.stationId != null && target.dockedAt === pc.stationId;
  if (isOtherPilotShip(s, target.id)) return `${pilotName(s, target.id)} is in command of that ship.`;
  if (!near) return 'Too far away. Ships must be docked at the same station or within 400 m.';
  if (target.crew.length >= SHIP_CLASSES[target.cls].crewMax) return 'No free berth aboard.';
  if (cur) { cur.crew = cur.crew.filter(id => id !== pc.id); cur.autopilot = false; if (cur.order.type === 'idle' && cur.dockedAt != null) cur.order = { type: 'dock', stationId: cur.dockedAt }; }
  target.crew.unshift(pc.id); pc.shipId = target.id; pc.stationId = null;
  s.playerShipId = target.id; target.autopilot = false;
  if (target.dockedAt != null) target.order = { type: 'idle' };
  log(s, `${pc.name} transferred to the ${target.name}.`);
  return null;
}
export function transferCrew(s: GameState, c: Character, target: Ship): string | null {
  if (captainIds(s).has(c.id)) return `${c.name} is a captain and chooses their own ship.`;
  if (isOtherPilotShip(s, target.id)) return `${pilotName(s, target.id)} is in command of that ship.`;
  if (target.crew.length >= SHIP_CLASSES[target.cls].crewMax) return 'No free berth aboard.';
  const from = shipById(s, c.shipId);
  if (from) from.crew = from.crew.filter(id => id !== c.id);
  c.shipId = target.id; c.stationId = null; target.crew.push(c.id);
  log(s, `${c.name} transferred to the ${target.name}.`);
  return null;
}
export function dismiss(s: GameState, c: Character) {
  if (captainIds(s).has(c.id)) return;
  const from = shipById(s, c.shipId);
  if (from) from.crew = from.crew.filter(id => id !== c.id);
  s.chars = s.chars.filter(x => x !== c);
  log(s, `${c.name} left your service.`);
}
export function setOrder(s: GameState, ship: Ship, order: Ship['order']) {
  ship.order = order; ship.ai = { mode: 'decide', timer: 0, decide: 0 };
  if (isPiloted(s, ship.id)) ship.autopilot = order.type !== 'idle';
}

// ---------- main step ----------
const DRAG = 0.25;
/** others: inputs for co-op guests' ships, by ship id. */
export function step(s: GameState, dt: number, input: Input, others?: Map<number, Input>) {
  if (s.gameOver) return;
  s.time += dt;
  const ps = playerShip(s);

  for (const ship of [...s.ships]) {
    if (!s.ships.includes(ship)) continue;
    const st = shipStats(s, ship);
    ship.cd = Math.max(0, ship.cd - dt);
    ship.regenDelay -= dt;
    if (ship.dockedAt != null) {
      ship.shield = Math.min(st.shieldMax, ship.shield + st.regen * 3 * dt);
      if (ship.faction !== 'player') ship.hull = Math.min(st.hullMax, ship.hull + 25 * dt);
    } else if (ship.regenDelay <= 0 && ship.shield < st.shieldMax) {
      ship.shield = Math.min(st.shieldMax, ship.shield + st.regen * dt);
      trainShip(s, ship, 'engineering', 0.0015 * dt);
    }

    const inp = ship === ps ? input : others?.get(ship.id);
    if (inp && !ship.autopilot) {
      const input = inp;
      ship.miningId = null; ship.salvageId = null;
      if (ship.dockedAt == null) {
        if (input.aim) {
          // Mouse aim. With the cursor on or near the target, the nose tracks its lead point instead of the cursor.
          let face = Math.atan2(input.aim.y - ship.y, input.aim.x - ship.x);
          const t = WEAPONS[ship.weapon] && !WEAPONS[ship.weapon].homing ? aimTarget(s, ship, input.targetId) : undefined;
          if (t) {
            const sol = firingSolution(s, ship, t);
            const snap = Math.max(90, SHIP_CLASSES[t.cls].size * 3);
            if (dist(input.aim.x, input.aim.y, t.x, t.y) < snap || dist(input.aim.x, input.aim.y, sol.lead.x, sol.lead.y) < snap) face = sol.angle;
          }
          rotateToward(ship, face, st.turn * dt);
        }
        const a = input.thrust > 0 ? st.accel : st.accel * 0.6;
        ship.vx += Math.cos(ship.angle) * a * input.thrust * dt;
        ship.vy += Math.sin(ship.angle) * a * input.thrust * dt;
        // lateral thrusters: weaker than the main engine, push sideways relative to the nose
        const side = ship.angle + Math.PI / 2, sa = st.accel * 0.65;
        ship.vx += Math.cos(side) * sa * input.strafe * dt;
        ship.vy += Math.sin(side) * sa * input.strafe * dt;
        if (input.brake && !input.thrust && !input.strafe) brake(ship, st, dt);
        else if (input.thrust === 0 && input.strafe === 0) { ship.vx *= 1 - DRAG * dt; ship.vy *= 1 - DRAG * dt; }
        ship.thrust = Math.max(0, input.thrust);
        if (input.fire && WEAPONS[ship.weapon]) {
          // guns swing toward the target's lead point when it's inside the gimbal cone; missiles home on it
          const tgt = aimTarget(s, ship, input.targetId);
          let aim = ship.angle;
          if (tgt && !WEAPONS[ship.weapon].homing) {
            const sol = firingSolution(s, ship, tgt);
            if (sol.inCone) aim = sol.angle;
          }
          // a selected station takes the shots that land on it, friend or foe
          fire(s, ship, st, tgt?.id ?? null, aim, input.atStation ?? undefined);
        }
        if (input.use) {
          const w = s.wrecks.find(w => w.sector === ship.sector && dist(ship.x, ship.y, w.x, w.y) < 190);
          if (w) salvageTick(s, ship, st, w.id, dt);
          else {
            const a = s.asteroids.filter(a => a.sector === ship.sector && dist(ship.x, ship.y, a.x, a.y) < 210)
              .sort((p, q) => dist(ship.x, ship.y, p.x, p.y) - dist(ship.x, ship.y, q.x, q.y))[0];
            if (a && st.mining > 0) mineTick(s, ship, st, a.id, dt);
          }
        }
        if (Math.hypot(ship.vx, ship.vy) > 60) trainShip(s, ship, 'piloting', 0.003 * dt);
        for (const g of s.sectors[ship.sector].gates) if (dist(ship.x, ship.y, g.x, g.y) < 60) { jump(s, ship, g); break; }
      }
    } else {
      updateAI(s, ship, st, dt);
      if (ship.faction === 'player' && Math.hypot(ship.vx, ship.vy) > 60) trainShip(s, ship, 'piloting', 0.002 * dt);
    }

    if (ship.dockedAt == null) {
      if (WEAPONS[ship.weapon]) updateTurrets(s, ship, st, inp ? inp.targetId : null, dt);
      const v = Math.hypot(ship.vx, ship.vy);
      if (v > st.speed) { ship.vx *= st.speed / v; ship.vy *= st.speed / v; }
      ship.x += ship.vx * dt; ship.y += ship.vy * dt;
      // soft boundary
      const r = Math.hypot(ship.x, ship.y);
      if (r > 3400) { ship.vx -= (ship.x / r) * 200 * dt; ship.vy -= (ship.y / r) * 200 * dt; }
    }
  }

  stationDefenseTick(s, dt);

  // projectiles
  for (const p of s.projectiles) {
    if (p.target != null) {
      const t = shipById(s, p.target);
      if (t && t.sector === p.sector && t.dockedAt == null) {
        const sp = Math.hypot(p.vx, p.vy);
        const want = Math.atan2(t.y - p.y, t.x - p.x), cur = Math.atan2(p.vy, p.vx);
        const na = cur + clamp(wrapAngle(want - cur), -3 * dt, 3 * dt);
        p.vx = Math.cos(na) * sp; p.vy = Math.sin(na) * sp;
      }
    }
    p.x += p.vx * dt; p.y += p.vy * dt; p.life -= dt;
    for (const sh of s.ships) {
      if (sh.sector !== p.sector || sh.id === p.owner || sh.faction === p.faction || sh.dockedAt != null) continue;
      const r = SHIP_CLASSES[sh.cls].size + 8;
      if (Math.abs(sh.x - p.x) < r && Math.abs(sh.y - p.y) < r && dist(sh.x, sh.y, p.x, p.y) < r) {
        p.life = 0;
        applyDamage(s, sh, p.dmg, p.weapon, p.owner);
        break;
      }
    }
    // station modules stop shots from anyone at war with the owner, and shots aimed at the station itself
    if (p.life > 0) for (const stn of s.stations) {
      if (stn.sector !== p.sector || !stn.own) continue;
      const R = (STATION_GRID_R + 0.6) * STATION_CELL;
      if (Math.abs(stn.x - p.x) > R || Math.abs(stn.y - p.y) > R || !shotHits(s, stn, p.faction, p.st)) continue;
      const c = cellAtPoint(stn as OwnStation, p.x, p.y);
      if (!c) continue;
      p.life = 0;
      hitStation(s, stn as OwnStation, c, p.dmg, p.weapon, p.owner, p.x, p.y);
      break;
    }
  }
  s.projectiles = s.projectiles.filter(p => p.life > 0);

  // timers
  const T = s.timers;
  T.econ = (T.econ ?? 0) - dt;
  if (T.econ <= 0) { T.econ = 1; economyTick(s, 1); slowTick(s); }
}

function slowTick(s: GameState) {
  const T = s.timers;
  // wages & upkeep every in-game hour (60 s)
  T.wages -= 1;
  if (T.wages <= 0) {
    T.wages = 60;
    const caps = captainIds(s);
    const crew = s.chars.filter(c => !caps.has(c.id));
    const wages = crew.reduce((a, c) => a + c.wage, 0);
    const upkeep = ownedShips(s).reduce((a, sh) => a + SHIP_CLASSES[sh.cls].upkeep, 0) + chargeStationUpkeep(s);
    const total = wages + upkeep;
    s.credits -= total; s.stats.spent += total;
    if (s.credits < 0) {
      log(s, `Payroll of ${total} cr left you in debt! Unpaid crew may quit.`, 'bad');
      const q = crew.filter(() => Math.random() < 0.15);
      for (const c of q) { dismiss(s, c); }
    }
  }
  // healing
  for (const c of s.chars) {
    if (c.health >= 100) continue;
    const sh = shipById(s, c.shipId);
    const med = sh ? crewSkill(s, sh, 'medical') : 10;
    const rate = (sh?.dockedAt != null || c.stationId != null ? 1.5 : 0.08) * (1 + med / 40);
    c.health = Math.min(100, c.health + rate);
    if (sh && rate > 0.5) trainShip(s, sh, 'medical', 0.01);
  }
  // asteroid fields regrow
  T.fields = (T.fields ?? 20) - 1;
  if (T.fields <= 0) {
    T.fields = 15;
    s.sectors.forEach(sec => sec.fields.forEach((f, i) => {
      if (s.asteroids.filter(a => a.sector === sec.id && a.field === i).length < f.count) spawnAsteroid(s, sec.id, i);
    }));
  }
  // NPC population (immigration / pirate reinforcement) every 25 s
  T.respawn = (T.respawn ?? 10) - 1;
  if (T.respawn <= 0) {
    T.respawn = 10;
    spawnNpc(s);
  }
  // NPC factions found and grow modular stations and build warships
  T.factions = (T.factions ?? 5) - 1;
  if (T.factions <= 0) { T.factions = 5; factionTick(s, 5); }
  // wrecks decay
  for (const w of s.wrecks) w.ttl -= 1;
  s.wrecks = s.wrecks.filter(w => w.ttl > 0);
  // exploration events
  T.event -= 1;
  if (T.event <= 0) { T.event = randi(150, 280); worldEvent(s); }
  missionTick(s);
}

function worldEvent(s: GameState) {
  const r = Math.random();
  const ps = playerShip(s);
  if (r < 0.4) {
    const sec = pick(s.sectors.flatMap(x => Array(x.danger + 1).fill(x.id) as number[]));
    const a = rand(0, Math.PI * 2), d = rand(1800, 2900);
    const loot: Cargo = { [pick(['rare', 'components', 'metals', 'helium'] as Good[])]: randi(20, 60) };
    spawnWreck(s, sec, Math.cos(a) * d, Math.sin(a) * d, pick(['Unknown signal', 'Distress beacon', 'Derelict vessel']), loot, randi(500, 3000), 900);
    log(s, `Sensors pick up an unknown signal in ${s.sectors[sec].name}. Investigate for salvage.`, 'event');
  } else if (r < 0.7 && ps && ps.dockedAt == null && s.sectors[ps.sector].danger > 0) {
    const n = s.sectors[ps.sector].danger === 2 ? 3 : 2;
    for (let i = 0; i < n; i++) {
      const a = rand(0, Math.PI * 2);
      const sh = makeShip(s, 'fighter', 'syndicate', 'pirate', ps.sector, ps.x + Math.cos(a) * 1300, ps.y + Math.sin(a) * 1300);
      sh.ai = { mode: 'combat', timer: 0, decide: 1, targetId: ps.id };
      s.ships.push(sh);
    }
    log(s, `Pirate ambush! Hostile fighters closing on your position.`, 'bad');
  } else {
    const sec = pick(s.sectors);
    const fi = randi(0, sec.fields.length - 1);
    spawnAsteroid(s, sec.id, fi);
    const a = s.asteroids[s.asteroids.length - 1];
    a.good = 'rare'; a.max = a.amount = randi(250, 450);
    log(s, `Prospectors report a rich Rare Metals deposit in ${sec.name}.`, 'event');
  }
}

export function goodsList(c: Cargo) {
  return (Object.entries(c) as [Good, number][]).filter(([, n]) => n >= 0.5).map(([g, n]) => `${Math.floor(n)} ${GOODS[g].name}`).join(', ') || 'empty';
}
export { GOOD_IDS };
