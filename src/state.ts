import {
  ATTRS, AttrId, BACKGROUNDS, BackgroundId, CHARTER_MODULES, FactionId, FIRST_NAMES, Good, GOOD_IDS, LAST_NAMES,
  ModuleId, Role, SHIP_CLASSES, SHIP_NAMES, ShipClass, SKILLS, SkillId, STATION_GRID_R, StationModuleId, STATION_TYPES, StationType, WeaponId,
} from './data';

export const SAVE_VERSION = 3;
export const SECTOR_RADIUS = 3200;

export type Cargo = Partial<Record<Good, number>>;

export interface Gate { id: number; x: number; y: number; to: number }
export interface Field { x: number; y: number; r: number; goods: Good[]; count: number }
export interface Sector {
  id: number; name: string; desc: string; faction: FactionId; hue: number; gates: Gate[]; fields: Field[];
  /** Position on the galaxy map. */ gx: number; gy: number;
  /** 0 policed, 1 contested, 2 lawless. */ danger: number;
}

export interface Character {
  id: number; name: string; background: BackgroundId;
  attrs: Record<AttrId, number>; skills: Record<SkillId, number>;
  health: number; role: Role; shipId: number | null; stationId: number | null;
  wage: number; hireCost: number; kills: number;
}

export interface Station {
  id: number; name: string; type: StationType; faction: FactionId; sector: number;
  x: number; y: number; stock: Record<Good, number>; target: Record<Good, number>;
  recipeTimers: number[]; recruits: Character[]; recruitTimer: number; buildTimer: number;
  /** Its modules, trade rules and books. Every station has one (older saves are converted on load, see modularize). */
  own?: OwnedStation;
}

/** One module slot of a player station's grid. Grid (0,0) is the core; +x is east, +y south. */
export interface StationCell {
  x: number; y: number; mod: StationModuleId;
  /** Finished and working. Unbuilt cells form the construction queue, in array order. */
  built: boolean;
  /** Construction: materials taken from storage, and seconds of work done. */
  paid: boolean; progress: number;
  /** Switched on (production priority: off modules draw no power or workers). */
  on: boolean;
  /** Production cycle timer. */ timer: number;
  /** Turret barrel angle (world) and cooldown. */ a?: number; cd?: number;
  /** Hit points left after battle damage; absent while undamaged. */ hp?: number;
}
/** What the station trades: buys while stock is under `limit`, sells stock above `keep`. */
export interface TradeRule { buy: boolean; sell: boolean; limit: number; keep: number }
export interface OwnedStation {
  cells: StationCell[];
  trade: Partial<Record<Good, TradeRule>>;
  /** Price adjustments in percent: what it pays when buying, and asks when selling. */
  buyAdj: number; sellAdj: number;
  /** Staff member who manages the station (engineering speeds work, trading improves prices). */
  manager: number | null;
  /** Credits in and out this hour, and over the last full hour. */
  fin: { inc: number; exp: number; lastInc: number; lastExp: number };
  /** Recent deliveries and sales, newest last. */
  hist?: StationTrade[];
  /** Faction AI: seconds this station has waited on materials for its next ship. */
  aiWait?: number;
  /** Game time of the last hit taken (repairs wait for a lull), and the ship that fired it (its turrets answer). */
  hitT?: number; aggro?: { id: number; t: number };
  /** When the owner was last warned that the station is under attack. */
  warnT?: number;
}
export interface StationTrade { t: number; who: string; good: Good; qty: number; cr: number; dir: 'in' | 'out' }

export interface Asteroid { id: number; sector: number; field: number; x: number; y: number; good: Good; amount: number; max: number; seed: number }
export interface Wreck { id: number; sector: number; x: number; y: number; cargo: Cargo; credits: number; ttl: number; name: string; seed: number }

export type Order =
  | { type: 'idle' }
  | { type: 'follow'; id: number }
  | { type: 'mine' }
  | { type: 'trade' }
  | { type: 'patrol' }
  | { type: 'dock'; stationId: number }
  | { type: 'goto'; sector: number; x: number; y: number }
  | { type: 'attack'; id: number }
  /** Haul for one of your stations: bring in what it buys, carry off what it sells. */
  | { type: 'supply'; stationId: number }
  /** Attack a station until it is destroyed. */
  | { type: 'siege'; stationId: number };

export interface AIState {
  mode: string; timer: number; decide: number;
  stationId?: number; asteroidId?: number; wreckId?: number; good?: Good;
  buyAt?: number; sellAt?: number; tx?: number; ty?: number; tsector?: number; targetId?: number;
  /** Delivering on one of your station's orders (sellAt), and how much was promised. */
  order?: boolean; qty?: number;
}

/** warship: built by a faction's modular station; hunts that faction's enemies near home. */
export type NpcRole = 'miner' | 'trader' | 'patrol' | 'pirate' | 'owned' | 'warship';

export interface Ship {
  id: number; name: string; cls: ShipClass; faction: FactionId; role: NpcRole;
  sector: number; x: number; y: number; vx: number; vy: number; angle: number;
  hull: number; shield: number; cargo: Cargo; modules: Record<ModuleId, number>;
  weapon: WeaponId; cd: number; crew: number[]; npcSkill: number;
  order: Order; ai: AIState; dockedAt: number | null;
  aggro: { id: number; t: number } | null; // last attacker
  /** The fleet this ship of yours belongs to, if any. */
  fleetId?: number | null;
  // transient-ish flags for rendering
  thrust: number; miningId: number | null; salvageId: number | null; autopilot: boolean;
  regenDelay: number;
  /** Turret state, one per TURRETS mount: barrel angle relative to the hull, and cooldown. Created lazily. */
  turrets?: { a: number; cd: number }[];
  /** Ship the turrets are working against, and seconds until they look for another. */
  turretTgt?: number | null; turretScan?: number;
  /** NPC gunners' current aim error (radians) and the game time it is re-rolled at. */
  aimErr?: number; aimErrUntil?: number;
  /** Station that built this warship: it repairs there and guards it when there's nothing to hunt. */
  home?: number;
}

export interface Projectile {
  sector: number; x: number; y: number; vx: number; vy: number; dmg: number; life: number;
  owner: number; faction: FactionId; weapon: WeaponId; target: number | null;
  /** Station this shot was aimed at: it hits that station even if the shooter isn't at war with its owner. */
  st?: number;
}

export interface LogEntry { t: number; msg: string; kind: 'info' | 'good' | 'bad' | 'event' }

export type MissionKind = 'delivery' | 'courier' | 'bounty' | 'hunt' | 'recover';
/** A contract posted on a station board ('offer') or taken by the player ('active'). Times are game minutes. */
export interface Mission {
  id: number; kind: MissionKind; status: 'offer' | 'active';
  giver: number; faction: Exclude<FactionId, 'player'>; title: string; desc: string;
  reward: number; rep: number; minRep: number;
  /** Offer leaves the board at this time. */ expires: number;
  /** Time allowed once accepted, and the resulting due time. */ duration: number; deadline: number;
  progress: number; need: number;
  good?: Good; dest?: number; sector?: number; target?: number; targetName?: string;
}

/** Treasury and planning timers of an NPC faction that builds its own modular stations and warships. */
export interface FactionAI { credits: number; foundTimer: number; payTimer: number }

/** A named group of your ships, with its number key (1-9). */
export interface Fleet { id: number; key: number; name: string }

/** A co-op guest's captain. The host's own captain is playerCharId / playerShipId. */
export interface Pilot { peer: number; name: string; online: boolean; charId: number; shipId: number | null }

export interface GameState {
  version: number; time: number; nextId: number; credits: number;
  playerCharId: number; playerShipId: number | null; gameOver: boolean;
  sectors: Sector[]; stations: Station[]; asteroids: Asteroid[]; wrecks: Wreck[];
  ships: Ship[]; chars: Character[]; projectiles: Projectile[];
  rep: Record<Exclude<FactionId, 'player'>, number>;
  log: LogEntry[]; timers: Record<string, number>;
  stats: { earned: number; spent: number; kills: number; mined: number; trades: number };
  /** Contract offers and active contracts. */
  missions: Mission[];
  /** Co-op guests (absent in single-player saves). */
  pilots?: Pilot[];
  /** Your named fleets (absent in older saves). */
  fleets?: Fleet[];
  /** NPC faction treasuries, created on first use (so older saves pick them up). */
  ai?: Partial<Record<FactionId, FactionAI>>;
}

// ---------- helpers ----------
export const rand = (a: number, b: number) => a + Math.random() * (b - a);
export const randi = (a: number, b: number) => Math.floor(rand(a, b + 1));
export const pick = <T,>(arr: T[]): T => arr[Math.floor(Math.random() * arr.length)];
export const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
export const dist = (ax: number, ay: number, bx: number, by: number) => Math.hypot(ax - bx, ay - by);
export const emptyGoods = (v = 0) => Object.fromEntries(GOOD_IDS.map(g => [g, v])) as Record<Good, number>;
export const cargoUsed = (c: Cargo) => Object.values(c).reduce((a, b) => a + (b || 0), 0);
export const newId = (s: GameState) => s.nextId++;

export function makeCharacter(s: GameState, bg?: BackgroundId, name?: string): Character {
  const background = bg ?? pick(Object.keys(BACKGROUNDS) as BackgroundId[]);
  const def = BACKGROUNDS[background];
  const attrs = Object.fromEntries(ATTRS.map(a => [a, randi(3, 8) + (def.attrs[a] ?? 0)])) as Record<AttrId, number>;
  const skills = Object.fromEntries(SKILLS.map(k => [k, clamp(randi(4, 16) + (def.skills[k] ?? 0) + (Math.random() < 0.25 ? randi(5, 15) : 0), 1, 100)])) as Record<SkillId, number>;
  const total = SKILLS.reduce((a, k) => a + skills[k], 0);
  return {
    id: newId(s), name: name ?? `${pick(FIRST_NAMES)} ${pick(LAST_NAMES)}`, background, attrs, skills,
    health: 100, role: 'pilot', shipId: null, stationId: null,
    wage: Math.round(6 + total / 14), hireCost: Math.round(300 + total * 9), kills: 0,
  };
}

export function makeShip(s: GameState, cls: ShipClass, faction: FactionId, role: NpcRole, sector: number, x: number, y: number): Ship {
  const def = SHIP_CLASSES[cls];
  const prefix = faction === 'player' ? '' : faction === 'terran' ? 'TDS ' : faction === 'colonies' ? 'FC ' : '';
  const name = faction === 'syndicate' ? `${pick(['Raider', 'Reaver', 'Jackal', 'Cutthroat', 'Vulture'])} ${randi(10, 99)}` : prefix + pick(SHIP_NAMES);
  const ship: Ship = {
    id: newId(s), name, cls, faction, role, sector, x, y, vx: 0, vy: 0, angle: rand(0, Math.PI * 2),
    hull: def.hull, shield: def.shield, cargo: {}, modules: { engine: 0, shield: 0, armor: 0, cargo: 0, mining: 0 },
    weapon: def.weapon, cd: 0, crew: [], npcSkill: randi(10, 40), order: { type: 'idle' },
    ai: { mode: 'decide', timer: 0, decide: 0 }, dockedAt: null, aggro: null,
    thrust: 0, miningId: null, salvageId: null, autopilot: false, regenDelay: 0,
  };
  if (faction === 'syndicate' && Math.random() < 0.3) ship.weapon = 'cannon';
  if ((cls === 'frigate' || cls === 'battleship') && faction === 'terran') ship.modules.shield = 1;
  return ship;
}

function makeStation(s: GameState, name: string, type: StationType, faction: FactionId, sector: number, x: number, y: number): Station {
  const def = STATION_TYPES[type];
  const stock = emptyGoods(0), target = emptyGoods(0);
  for (const g of new Set([...def.buys, ...def.sells, ...Object.keys(def.passive) as Good[]])) {
    target[g] = 400;
    stock[g] = Math.round(rand(120, 380));
  }
  const st: Station = { id: newId(s), name, type, faction, sector, x, y, stock, target, recipeTimers: [], recruits: [], recruitTimer: 0, buildTimer: rand(30, 90) };
  modularize(st);
  return st;
}

const NEAR = [[1, 0], [-1, 0], [0, 1], [0, -1]];
/** Give a charter station (one of the original faction stations) its modules and trade rules, unless it has them. */
export function modularize(st: Station) {
  if (st.own || st.type === 'custom') return;
  const def = STATION_TYPES[st.type];
  const cells: StationCell[] = [{ x: 0, y: 0, mod: 'core', built: true, paid: true, progress: 0, on: true, timer: 0 }];
  const at = (x: number, y: number) => cells.some(c => c.x === x && c.y === y);
  // a seeded layout: the same station always gets the same shape
  let seed = (st.id * 7919) % 233280;
  const rnd = () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; };
  const R = STATION_GRID_R;
  for (const mod of CHARTER_MODULES[st.type]) {
    let best: [number, number] | undefined, bs = Infinity;
    for (let x = -R; x <= R; x++) for (let y = -R; y <= R; y++) {
      if (at(x, y) || !NEAR.some(([dx, dy]) => at(x + dx, y + dy))) continue;
      const d = Math.abs(x) + Math.abs(y);
      // compact around the core; turrets spread out along the rim
      const guns = cells.filter(c => c.mod === 'turret' && Math.abs(c.x - x) + Math.abs(c.y - y) <= 2).length;
      const score = (mod === 'turret' ? -Math.min(d, 4) + guns * 3 : d) + rnd() * 0.9;
      if (score < bs) { bs = score; best = [x, y]; }
    }
    if (best) cells.push({ x: best[0], y: best[1], mod, built: true, paid: true, progress: 0, on: true, timer: 0 });
  }
  const trade: OwnedStation['trade'] = {};
  for (const g of def.buys) trade[g] = { buy: true, sell: def.sells.includes(g), limit: 800, keep: 0 };
  for (const g of def.sells) trade[g] ??= { buy: false, sell: true, limit: 300, keep: 0 };
  st.own = { cells, trade, buyAdj: 0, sellAdj: 0, manager: null, fin: { inc: 0, exp: 0, lastInc: 0, lastExp: 0 } };
}

export function spawnAsteroid(s: GameState, sectorId: number, fieldIdx: number) {
  const f = s.sectors[sectorId].fields[fieldIdx];
  const a = rand(0, Math.PI * 2), r = Math.sqrt(Math.random()) * f.r;
  const good = pick(f.goods);
  const max = Math.round(good === 'rare' ? rand(60, 160) : rand(150, 450));
  s.asteroids.push({ id: newId(s), sector: sectorId, field: fieldIdx, x: f.x + Math.cos(a) * r, y: f.y + Math.sin(a) * r, good, amount: max, max, seed: Math.random() * 1000 });
}

export function spawnWreck(s: GameState, sector: number, x: number, y: number, name: string, cargo: Cargo, credits: number, ttl = 600) {
  s.wrecks.push({ id: newId(s), sector, x, y, cargo, credits, ttl, name, seed: Math.random() * 1000 });
}

export function log(s: GameState, msg: string, kind: LogEntry['kind'] = 'info') {
  s.log.push({ t: s.time, msg, kind });
  if (s.log.length > 80) s.log.shift();
}

// ---------- galaxy ----------
/** One star system: its place on the galaxy map, what's in it, and how dangerous it is (0 policed … 2 lawless). */
interface SystemDef {
  name: string; desc: string; faction: FactionId; hue: number; gx: number; gy: number; danger: 0 | 1 | 2;
  fields: Field[];
  stations: [string, StationType, FactionId, number, number][];
  wrecks?: [number, number, string, Cargo, number][];
}
export const SYSTEMS: SystemDef[] = [
  { name: 'Frontier', desc: 'Starting region. Basic trade, common asteroids, light pirate activity.', faction: 'colonies', hue: 0x1b3a5a, gx: 300, gy: 330, danger: 0,
    fields: [{ x: -1400, y: -1300, r: 650, goods: ['ore', 'ore', 'ice', 'silicon'], count: 14 }, { x: 900, y: 1500, r: 550, goods: ['ice', 'ice', 'ore'], count: 10 }],
    stations: [['Haven Exchange', 'hub', 'colonies', 300, -200], ['Dust Hollow Outpost', 'outpost', 'colonies', -600, -1000]] },
  { name: 'Industrial Belt', desc: 'Refineries and shipyards. Heavy mining and commercial traffic.', faction: 'terran', hue: 0x3a2a14, gx: 480, gy: 260, danger: 1,
    fields: [{ x: 200, y: -1700, r: 800, goods: ['ore', 'silicon', 'silicon', 'hydrogen'], count: 16 }, { x: -900, y: 1600, r: 500, goods: ['hydrogen', 'ore'], count: 8 }],
    stations: [['Forge Prime Refinery', 'refinery', 'terran', 600, -400], ['Directorate Yards', 'shipyard', 'terran', -800, 500], ['Talus Outpost', 'outpost', 'colonies', -400, -1500], ['Meridian Market', 'hub', 'terran', 1400, 900]],
    wrecks: [[2300, -2100, 'Burned-out freighter', { metals: 60 }, 800]] },
  { name: 'Outer Rim', desc: 'Lawless. Pirates, rare resources, derelicts and opportunity.', faction: 'syndicate', hue: 0x3a1420, gx: 700, gy: 330, danger: 2,
    fields: [{ x: 1100, y: -900, r: 700, goods: ['helium', 'rare', 'helium', 'ice'], count: 12 }, { x: -300, y: 1800, r: 600, goods: ['rare', 'silicon', 'helium'], count: 9 }],
    stations: [['Blackwater Den', 'hub', 'syndicate', 200, 200], ['Cinder Reach Outpost', 'outpost', 'colonies', 1500, -1700]],
    wrecks: [[-1600, 2200, 'Derelict ore hauler', { rare: 25, metals: 40 }, 1500], [2400, 800, 'Abandoned survey ship', { components: 30, helium: 40 }, 2500]] },
  { name: 'Cradle', desc: 'Directorate capital. Dense patrols, a major shipyard and the busiest market in known space.', faction: 'terran', hue: 0x1a2a4a, gx: 470, gy: 100, danger: 0,
    fields: [{ x: -1500, y: 900, r: 600, goods: ['silicon', 'ice', 'hydrogen'], count: 10 }, { x: 1300, y: 1400, r: 500, goods: ['ore', 'silicon'], count: 8 }],
    stations: [['Cradle Central Exchange', 'hub', 'terran', 200, -300], ['Aurelian Shipworks', 'shipyard', 'terran', -900, -700], ['Cradle Foundry', 'refinery', 'terran', 1000, 300]] },
  { name: 'Verdant Drift', desc: 'Farming colonies among ice comets. Cheap water and hydrogen, friendly locals.', faction: 'colonies', hue: 0x143a2a, gx: 150, gy: 210, danger: 0,
    fields: [{ x: -600, y: 1200, r: 700, goods: ['ice', 'ice', 'hydrogen'], count: 14 }, { x: 1200, y: -1300, r: 500, goods: ['ice', 'silicon'], count: 8 }],
    stations: [['Greenhollow Market', 'hub', 'colonies', -200, -200], ['Rimefall Outpost', 'outpost', 'colonies', 400, 1000]] },
  { name: 'Ashen Veil', desc: 'A dim nebula of silicate dust. Good silicon, poor sensors, occasional raiders.', faction: 'colonies', hue: 0x2f2a3a, gx: 180, gy: 470, danger: 1,
    fields: [{ x: 900, y: -900, r: 750, goods: ['silicon', 'silicon', 'ore'], count: 14 }, { x: -1200, y: 800, r: 550, goods: ['silicon', 'helium'], count: 8 }],
    stations: [['Veilwatch Outpost', 'outpost', 'colonies', -300, 200]] },
  { name: 'Kessler Deep', desc: 'Syndicate stronghold in a shattered moon system. Black markets and heavy raiders.', faction: 'syndicate', hue: 0x3a1414, gx: 870, gy: 190, danger: 2,
    fields: [{ x: -800, y: -1200, r: 700, goods: ['rare', 'ore', 'helium'], count: 12 }, { x: 1300, y: 900, r: 600, goods: ['rare', 'helium', 'silicon'], count: 10 }],
    stations: [['Shatterport', 'hub', 'syndicate', 300, -100]] },
  { name: 'Halcyon', desc: 'Crossroads of four jump lanes. Traders, refiners and the odd opportunist.', faction: 'colonies', hue: 0x1a3a3a, gx: 430, gy: 470, danger: 1,
    fields: [{ x: -900, y: 1300, r: 600, goods: ['ore', 'ice', 'hydrogen'], count: 10 }, { x: 1300, y: -700, r: 500, goods: ['silicon', 'ore'], count: 8 }],
    stations: [['Halcyon Junction', 'hub', 'colonies', 0, 200], ['Lowlight Refinery', 'refinery', 'colonies', -700, -500]] },
  { name: 'Ironvault', desc: 'Directorate mining frontier. Ore-rich and contested by raiders out of Kessler Deep.', faction: 'terran', hue: 0x2a2a2a, gx: 660, gy: 80, danger: 1,
    fields: [{ x: -600, y: 1200, r: 800, goods: ['ore', 'ore', 'rare', 'silicon'], count: 16 }, { x: 900, y: -1100, r: 600, goods: ['ore', 'helium'], count: 10 }],
    stations: [['Ironvault Outpost', 'outpost', 'terran', -300, 0], ['Vault Smelter', 'refinery', 'terran', 800, 600]] },
  { name: 'The Shoals', desc: 'Graveyard of old battle fleets. Derelicts everywhere, and scavengers who shoot first.', faction: 'syndicate', hue: 0x2a1a3a, gx: 830, gy: 500, danger: 2,
    fields: [{ x: -700, y: -900, r: 650, goods: ['helium', 'ice', 'rare'], count: 10 }, { x: 1000, y: 1000, r: 500, goods: ['rare', 'silicon'], count: 8 }],
    stations: [['Driftwood Haven', 'outpost', 'colonies', -400, 400]],
    wrecks: [[1800, -600, 'Battleship hulk', { metals: 80, components: 20 }, 2000], [-1900, 1300, 'Gutted cruiser', { components: 40, rare: 15 }, 1800], [500, 2000, 'Lifeboat cluster', { energy: 30 }, 600]] },
  { name: 'Null Expanse', desc: 'Unclaimed void between the lanes. Rich, empty and unpoliced. No stations.', faction: 'syndicate', hue: 0x101820, gx: 620, gy: 570, danger: 2,
    fields: [{ x: 0, y: -1200, r: 800, goods: ['rare', 'helium', 'ice', 'silicon'], count: 16 }, { x: -1000, y: 1000, r: 600, goods: ['ore', 'rare'], count: 10 }],
    stations: [], wrecks: [[1500, 800, 'Silent survey probe', { components: 25 }, 1200]] },
];
/** Jump lanes between systems (indices into SYSTEMS). Each lane is a pair of gates. */
export const LANES: [number, number][] = [
  [0, 1], [1, 2], [0, 4], [0, 5], [0, 7], [1, 3], [1, 7], [3, 4], [3, 8], [5, 7], [8, 6], [2, 6], [2, 9], [7, 10], [10, 9],
];
const GATE_R = 2600;

/** Create every system missing from `s` (all of them for a new game, the new ones for an older save), then lay
 *  out each system's gates on the side facing its neighbour on the galaxy map. */
export function buildGalaxy(s: GameState) {
  SYSTEMS.forEach((d, id) => {
    const old = s.sectors[id];
    if (old) { Object.assign(old, { gx: d.gx, gy: d.gy, danger: d.danger }); return; }
    s.sectors[id] = { id, name: d.name, desc: d.desc, faction: d.faction, hue: d.hue, gx: d.gx, gy: d.gy, danger: d.danger, gates: [], fields: d.fields.map(f => ({ ...f })) };
    for (const [name, type, fac, x, y] of d.stations) {
      const st = makeStation(s, name, type, fac, id, x, y);
      // Syndicate dens: black-market prices for rare goods
      if (type === 'hub' && fac === 'syndicate') { st.target.rare = 250; st.stock.rare = 60; st.target.components = 300; }
      s.stations.push(st);
    }
    s.sectors[id].fields.forEach((f, i) => { for (let k = 0; k < f.count; k++) spawnAsteroid(s, id, i); });
    for (const [x, y, name, cargo, cr] of d.wrecks ?? []) spawnWreck(s, id, x, y, name, cargo, cr, 1e9);
  });
  for (const sec of s.sectors) {
    const keep = new Map(sec.gates.map(g => [g.to, g.id]));
    sec.gates = LANES.filter(l => l.includes(sec.id)).map(l => {
      const to = l[0] === sec.id ? l[1] : l[0], o = s.sectors[to];
      const a = Math.atan2(o.gy - sec.gy, o.gx - sec.gx);
      return { id: keep.get(to) ?? newId(s), x: Math.round(Math.cos(a) * GATE_R), y: Math.round(Math.sin(a) * GATE_R), to };
    });
  }
}
/** Systems at a given danger level. */
export const systemsAt = (s: GameState, ...danger: number[]) => s.sectors.filter(x => danger.includes(x.danger)).map(x => x.id);

// ---------- world generation ----------
export function newGame(charName: string, bg: BackgroundId): GameState {
  const s: GameState = {
    version: SAVE_VERSION, time: 8 * 3600 / 60, nextId: 1, credits: 6000,
    playerCharId: 0, playerShipId: null, gameOver: false,
    sectors: [], stations: [], asteroids: [], wrecks: [], ships: [], chars: [], projectiles: [], missions: [],
    rep: { terran: 0, colonies: 10, syndicate: -60 }, log: [], timers: { wages: 60, autosave: 60, event: 150 },
    stats: { earned: 0, spent: 0, kills: 0, mined: 0, trades: 0 },
  };
  buildGalaxy(s);

  // Player
  const pc = makeCharacter(s, bg, charName || 'Captain');
  pc.role = 'captain';
  pc.wage = 0;
  s.playerCharId = pc.id;
  const ship = makeShip(s, 'corvette', 'player', 'owned', 0, 450, 150);
  ship.name = 'Starfall';
  ship.angle = -Math.PI / 2;
  const mate = makeCharacter(s, 'engineer');
  mate.role = 'engineer';
  ship.crew = [pc.id, mate.id];
  pc.shipId = ship.id; mate.shipId = ship.id;
  s.chars.push(pc, mate);
  s.ships.push(ship);
  s.playerShipId = ship.id;

  // NPC population
  for (let i = 0; i < 50; i++) spawnNpc(s);

  log(s, `${pc.name} takes command of the corvette Starfall in the Frontier.`, 'event');
  log(s, 'Tip: fly to Haven Exchange and press E to dock and trade.', 'info');
  log(s, 'Stations post paid contracts on their boards: check the Contracts tab when docked.', 'info');
  return s;
}

export const NPC_TARGETS: { faction: FactionId; role: NpcRole; cls: ShipClass; n: number; sectors: number[] }[] = [
  { faction: 'colonies', role: 'miner', cls: 'miner', n: 12, sectors: [0, 1, 2, 4, 5, 7, 8] },
  { faction: 'colonies', role: 'trader', cls: 'freighter', n: 8, sectors: [0, 1, 4, 5, 7] },
  { faction: 'terran', role: 'trader', cls: 'freighter', n: 5, sectors: [1, 3, 8] },
  { faction: 'terran', role: 'patrol', cls: 'fighter', n: 8, sectors: [0, 1, 3, 7, 8] },
  { faction: 'terran', role: 'patrol', cls: 'corvette', n: 4, sectors: [1, 3, 8] },
  { faction: 'terran', role: 'patrol', cls: 'frigate', n: 2, sectors: [1, 3] },
  { faction: 'terran', role: 'patrol', cls: 'battleship', n: 1, sectors: [1, 3] },
  { faction: 'syndicate', role: 'pirate', cls: 'fighter', n: 9, sectors: [2, 6, 9, 10] },
  { faction: 'syndicate', role: 'pirate', cls: 'corvette', n: 3, sectors: [2, 6, 9] },
];

/** Spawn one NPC to fill the most under-populated slot. Returns the ship or null. */
export function spawnNpc(s: GameState, atStation?: Station, factions?: FactionId[]): Ship | null {
  let best: typeof NPC_TARGETS[0] | null = null, bestGap = 0;
  for (const t of NPC_TARGETS) {
    if (factions && !factions.includes(t.faction)) continue;
    const have = s.ships.filter(sh => sh.faction === t.faction && sh.role === t.role && sh.cls === t.cls).length;
    const gap = (t.n - have) / t.n;
    if (gap > bestGap) { bestGap = gap; best = t; }
  }
  if (!best) return null;
  const sector = atStation ? atStation.sector : pick(best.sectors);
  let x: number, y: number;
  const homes = s.stations.filter(st => st.sector === sector && (st.faction === best!.faction || best!.faction === 'colonies'));
  if (atStation) { x = atStation.x; y = atStation.y; }
  else if (homes.length && Math.random() < 0.6) { const h = pick(homes); x = h.x + rand(-200, 200); y = h.y + rand(-200, 200); }
  else { const g = pick(s.sectors[sector].gates); x = g.x + rand(-150, 150); y = g.y + rand(-150, 150); }
  const ship = makeShip(s, best.cls, best.faction, best.role, sector, x, y);
  if (ship.role === 'trader' || ship.role === 'miner') {
    // start with some cargo so economy kicks in quickly
    if (ship.role === 'miner' && Math.random() < 0.5) ship.cargo = { [pick(['ore', 'silicon', 'ice'] as Good[])]: randi(40, 160) };
  }
  s.ships.push(ship);
  return ship;
}
