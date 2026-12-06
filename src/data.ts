// Data-driven definitions for Starfall (design doc §19.3)

export type Good =
  | 'ore' | 'silicon' | 'ice' | 'hydrogen' | 'helium' | 'rare'
  | 'energy' | 'metals' | 'components';

export const GOODS: Record<Good, { name: string; base: number; color: number }> = {
  ore: { name: 'Ore', base: 12, color: 0xb08060 },
  silicon: { name: 'Silicon', base: 16, color: 0x9aa7b8 },
  ice: { name: 'Ice', base: 9, color: 0xaee6ff },
  hydrogen: { name: 'Hydrogen', base: 11, color: 0xffb3e0 },
  helium: { name: 'Helium', base: 30, color: 0xffe28a },
  rare: { name: 'Rare Metals', base: 85, color: 0xc78bff },
  energy: { name: 'Energy Cells', base: 15, color: 0x7dffb0 },
  metals: { name: 'Refined Metals', base: 42, color: 0xd0d6de },
  components: { name: 'Components', base: 75, color: 0x6fd3ff },
};
export const GOOD_IDS = Object.keys(GOODS) as Good[];
export const RAW_GOODS: Good[] = ['ore', 'silicon', 'ice', 'hydrogen', 'helium', 'rare'];

export type FactionId = 'player' | 'terran' | 'colonies' | 'syndicate';
export const FACTIONS: Record<FactionId, { name: string; short: string; color: number }> = {
  player: { name: 'Your Organization', short: 'YOU', color: 0x4fd1ff },
  terran: { name: 'Terran Directorate', short: 'TD', color: 0x7a8fff },
  colonies: { name: 'Free Colonies', short: 'FC', color: 0x62e08f },
  syndicate: { name: 'Outer Rim Syndicate', short: 'ORS', color: 0xff5a4f },
};
export const HOSTILE_REP = -25;

export type ShipClass = 'fighter' | 'corvette' | 'miner' | 'freighter' | 'frigate' | 'battleship';
export interface ShipClassDef {
  name: string; hull: number; shield: number; shieldRegen: number;
  speed: number; accel: number; turn: number; cargo: number; mining: number;
  guns: number; size: number; price: number; crewMax: number; upkeep: number;
  weapon: WeaponId; desc: string;
  /** Materials a shipyard needs in storage to build one; taken from its stock when the ship is bought or built. */
  mats: Partial<Record<Good, number>>;
}
export const SHIP_CLASSES: Record<ShipClass, ShipClassDef> = {
  fighter: { name: 'Fighter', hull: 120, shield: 90, shieldRegen: 9, speed: 340, accel: 300, turn: 3.4, cargo: 20, mining: 0, guns: 1, size: 12, price: 9000, crewMax: 1, upkeep: 2, weapon: 'light_laser', desc: 'Small, fast combat vessel. Patrol & escort.', mats: { metals: 15, components: 6, energy: 10 } },
  corvette: { name: 'Corvette', hull: 280, shield: 170, shieldRegen: 12, speed: 260, accel: 190, turn: 2.4, cargo: 80, mining: 1.5, guns: 1, size: 18, price: 28000, crewMax: 4, upkeep: 5, weapon: 'light_laser', desc: 'Balanced multi-purpose vessel.', mats: { metals: 40, components: 18, energy: 20 } },
  miner: { name: 'Mining Vessel', hull: 240, shield: 90, shieldRegen: 7, speed: 190, accel: 120, turn: 1.7, cargo: 240, mining: 5, guns: 1, size: 20, price: 22000, crewMax: 3, upkeep: 4, weapon: 'light_laser', desc: 'Resource extraction specialist.', mats: { metals: 35, components: 14, energy: 15 } },
  freighter: { name: 'Freighter', hull: 320, shield: 130, shieldRegen: 8, speed: 185, accel: 95, turn: 1.4, cargo: 420, mining: 0, guns: 1, size: 24, price: 34000, crewMax: 3, upkeep: 5, weapon: 'light_laser', desc: 'Large cargo hold, built for trade.', mats: { metals: 55, components: 18, energy: 20 } },
  frigate: { name: 'Frigate', hull: 950, shield: 520, shieldRegen: 22, speed: 170, accel: 95, turn: 1.1, cargo: 120, mining: 0, guns: 2, size: 34, price: 110000, crewMax: 6, upkeep: 14, weapon: 'heavy_laser', desc: 'Heavy warship for fleet protection.', mats: { metals: 120, components: 50, rare: 12, energy: 40 } },
  battleship: { name: 'Battleship', hull: 3400, shield: 1700, shieldRegen: 45, speed: 112, accel: 48, turn: 0.5, cargo: 300, mining: 0, guns: 2, size: 80, price: 420000, crewMax: 14, upkeep: 42, weapon: 'plasma', desc: 'Huge capital ship: plasma siege guns, triple-cannon batteries and broadside heavies.', mats: { metals: 320, components: 140, rare: 45, energy: 110 } },
};

/** Per-hull sound and effect character: each class looks and sounds different in flight, in a fight and when it dies. */
export type BoomStyle = 'pop' | 'standard' | 'rocky' | 'cargo' | 'chain' | 'capital';
export interface ShipFxDef {
  /** Engine plume tint and how fast it flickers (0 = steady). */
  plume: number; flicker: number;
  /** Exhaust left behind while thrusting: none, dirty smoke, or hot sparks. */
  exhaust: 'none' | 'smoke' | 'sparks';
  /** Pitch multiplier for this hull's guns, and a low body thump layered under each shot (0 = none). */
  pitch: number; thump: number;
  /** Engine sound: noise filter centre and Q, a tonal layer (Hz, waveform, mix) and a chug rate (0 = smooth). */
  engine: { noise: number; q: number; tone: number; wave: OscillatorType; mix: number; chug: number };
  boom: BoomStyle;
}
export const SHIP_FX: Record<ShipClass, ShipFxDef> = {
  fighter: { plume: 0x5fd8ff, flicker: 40, exhaust: 'none', pitch: 1.35, thump: 0, engine: { noise: 420, q: 4, tone: 310, wave: 'sawtooth', mix: 0.10, chug: 0 }, boom: 'pop' },
  corvette: { plume: 0x7fb0ff, flicker: 25, exhaust: 'none', pitch: 1.1, thump: 0, engine: { noise: 260, q: 3, tone: 150, wave: 'triangle', mix: 0.12, chug: 0 }, boom: 'standard' },
  miner: { plume: 0xffa040, flicker: 18, exhaust: 'smoke', pitch: 0.95, thump: 0, engine: { noise: 180, q: 2, tone: 72, wave: 'square', mix: 0.08, chug: 7 }, boom: 'rocky' },
  freighter: { plume: 0xffd27a, flicker: 10, exhaust: 'smoke', pitch: 0.9, thump: 0, engine: { noise: 140, q: 2.5, tone: 58, wave: 'sawtooth', mix: 0.10, chug: 3.5 }, boom: 'cargo' },
  frigate: { plume: 0xc68bff, flicker: 14, exhaust: 'sparks', pitch: 0.8, thump: 0.35, engine: { noise: 120, q: 3.5, tone: 46, wave: 'sawtooth', mix: 0.16, chug: 0 }, boom: 'chain' },
  battleship: { plume: 0xbff4ff, flicker: 6, exhaust: 'sparks', pitch: 0.6, thump: 0.8, engine: { noise: 80, q: 5, tone: 31, wave: 'sawtooth', mix: 0.24, chug: 1.2 }, boom: 'capital' },
};

export type WeaponId = 'light_laser' | 'heavy_laser' | 'cannon' | 'missile' | 'plasma';
export interface WeaponDef {
  name: string; dmg: number; cd: number; speed: number; range: number;
  color: number; price: number; vsShield: number; vsHull: number; homing?: boolean;
  /** Half-angle (radians) the guns can swing off the nose toward a target's lead point. */
  gimbal: number;
}
export const WEAPONS: Record<WeaponId, WeaponDef> = {
  light_laser: { name: 'Light Laser', dmg: 9, cd: 0.25, speed: 950, range: 720, color: 0x6ff7ff, price: 0, vsShield: 1, vsHull: 1, gimbal: 0.16 },
  heavy_laser: { name: 'Heavy Laser', dmg: 24, cd: 0.6, speed: 900, range: 780, color: 0xff7af0, price: 7000, vsShield: 1.1, vsHull: 0.9, gimbal: 0.12 },
  cannon: { name: 'Projectile Cannon', dmg: 15, cd: 0.33, speed: 680, range: 620, color: 0xffd27a, price: 4500, vsShield: 0.6, vsHull: 1.6, gimbal: 0.08 },
  missile: { name: 'Missile Launcher', dmg: 70, cd: 2.6, speed: 420, range: 1150, color: 0xff9a4a, price: 11000, vsShield: 1, vsHull: 1, homing: true, gimbal: 0.6 },
  plasma: { name: 'Plasma Siege Cannon', dmg: 62, cd: 1.35, speed: 640, range: 1000, color: 0x8dff6a, price: 48000, vsShield: 1.25, vsHull: 1.2, gimbal: 0.1 },
};

/** Turret guns: fire on their own at the ship's target or any hostile in reach. */
export type TurretKind = 'light' | 'heavy' | 'battery';
export const TURRET_GUNS: Record<TurretKind, { dmg: number; cd: number; speed: number; range: number; turn: number; barrel: number; weapon: WeaponId }> = {
  light: { dmg: 5, cd: 0.55, speed: 950, range: 640, turn: 3.6, barrel: 7, weapon: 'light_laser' },
  heavy: { dmg: 11, cd: 0.95, speed: 900, range: 740, turn: 2.2, barrel: 9, weapon: 'heavy_laser' },
  battery: { dmg: 20, cd: 1.15, speed: 720, range: 860, turn: 1.1, barrel: 13, weapon: 'cannon' },
};
/** Turret mounts per hull, in the ship SVG's coordinates (+x = nose). `rest` is where the barrel points when idle,
 *  `arc` the half-angle it can swing away from `rest` (π = all round). */
export interface TurretMount { x: number; y: number; kind: TurretKind; rest: number; arc: number }
export const TURRETS: Record<ShipClass, TurretMount[]> = {
  fighter: [],
  corvette: [{ x: -3, y: 0, kind: 'light', rest: 0, arc: Math.PI }],
  miner: [{ x: -15, y: 0, kind: 'light', rest: Math.PI, arc: Math.PI }],
  freighter: [
    { x: 12, y: 0, kind: 'light', rest: 0, arc: Math.PI },
    { x: -17.5, y: 0, kind: 'light', rest: Math.PI, arc: Math.PI },
  ],
  frigate: [
    { x: 10, y: -6, kind: 'heavy', rest: 0, arc: 2.2 },
    { x: 10, y: 6, kind: 'heavy', rest: 0, arc: 2.2 },
    { x: -8, y: 0, kind: 'heavy', rest: 0, arc: Math.PI },
    { x: -14, y: -16, kind: 'light', rest: -Math.PI / 2, arc: 1.7 },
    { x: -14, y: 16, kind: 'light', rest: Math.PI / 2, arc: 1.7 },
  ],
  battleship: [
    { x: 54, y: 0, kind: 'battery', rest: 0, arc: 2.5 },
    { x: 30, y: 0, kind: 'battery', rest: 0, arc: 2.5 },
    { x: -44, y: 0, kind: 'battery', rest: Math.PI, arc: 2.5 },
    { x: 6, y: -31, kind: 'heavy', rest: -Math.PI / 2, arc: 1.6 },
    { x: 6, y: 31, kind: 'heavy', rest: Math.PI / 2, arc: 1.6 },
    { x: -30, y: -32, kind: 'heavy', rest: -Math.PI / 2, arc: 1.6 },
    { x: -30, y: 32, kind: 'heavy', rest: Math.PI / 2, arc: 1.6 },
    { x: 70, y: -8, kind: 'light', rest: -0.6, arc: 1.9 },
    { x: 70, y: 8, kind: 'light', rest: 0.6, arc: 1.9 },
    { x: -64, y: -22, kind: 'light', rest: -Math.PI / 2, arc: 1.8 },
    { x: -64, y: 22, kind: 'light', rest: Math.PI / 2, arc: 1.8 },
  ],
};

export type ModuleId ='engine' | 'shield' | 'armor' | 'cargo' | 'mining';
export const MODULES: Record<ModuleId, { name: string; desc: string; basePrice: number }> = {
  engine: { name: 'Engine', desc: '+12% speed & acceleration / level', basePrice: 2500 },
  shield: { name: 'Shield Generator', desc: '+25% shield capacity / level', basePrice: 3000 },
  armor: { name: 'Armor Plating', desc: '+20% hull / level', basePrice: 3000 },
  cargo: { name: 'Cargo Expansion', desc: '+25% cargo / level', basePrice: 2000 },
  mining: { name: 'Mining Laser', desc: '+40% mining rate / level', basePrice: 2500 },
};
export const MAX_MODULE_LEVEL = 3;

/** Every station is built from modules (see stations.ts). 'custom' ones were founded during play, by you or a faction;
 *  the others are the factions' original charter stations, whose role sets their prebuilt modules, trade list and
 *  population demand (consumes / passive). Their production comes from their modules like any other station. */
export type StationType = 'outpost' | 'refinery' | 'hub' | 'shipyard' | 'custom';
export interface Recipe { input: Partial<Record<Good, number>>; output: Partial<Record<Good, number>>; time: number }
export interface StationTypeDef {
  name: string; size: number; buys: Good[]; sells: Good[]; recipes: Recipe[];
  consumes: Partial<Record<Good, number>>; // per second
  passive: Partial<Record<Good, number>>; // per second
  shipyard?: boolean;
}
export const STATION_TYPES: Record<StationType, StationTypeDef> = {
  outpost: {
    name: 'Mining Outpost', size: 60,
    buys: ['ore', 'silicon', 'ice', 'hydrogen', 'helium', 'rare'],
    sells: ['ore', 'silicon', 'ice', 'energy', 'helium', 'rare'],
    recipes: [{ input: { hydrogen: 1 }, output: { energy: 2 }, time: 2 }],
    consumes: { energy: 0.15 }, passive: {},
  },
  refinery: {
    name: 'Refinery', size: 75,
    buys: ['ore', 'silicon', 'energy'],
    sells: ['metals', 'components'],
    recipes: [
      { input: { ore: 3, energy: 1 }, output: { metals: 1 }, time: 2.5 },
      { input: { silicon: 3, energy: 1 }, output: { components: 1 }, time: 4 },
    ],
    consumes: {}, passive: {},
  },
  hub: {
    name: 'Trading Hub', size: 80,
    buys: ['ice', 'energy', 'metals', 'helium', 'components', 'hydrogen'],
    sells: ['hydrogen', 'ice', 'energy', 'metals'],
    recipes: [],
    consumes: { ice: 0.25, energy: 0.2, metals: 0.05, helium: 0.06, components: 0.03 },
    passive: { hydrogen: 0.5 },
  },
  shipyard: {
    name: 'Shipyard', size: 90,
    buys: ['metals', 'components', 'rare', 'energy'],
    sells: [],
    recipes: [],
    consumes: { metals: 0.12, components: 0.06, rare: 0.015, energy: 0.1 },
    passive: {}, shipyard: true,
  },
  custom: {
    name: 'Modular Station', size: 70, buys: [], sells: [], recipes: [], consumes: {}, passive: {},
  },
};

// ---------- player-built modular stations ----------
export type StationModuleId =
  | 'core' | 'solar' | 'storage' | 'habitat' | 'smelter' | 'fab' | 'fuelcell' | 'cracker'
  | 'drones' | 'tradeport' | 'turret' | 'assembly' | 'repair';
export interface StationModuleDef {
  name: string; short: string; desc: string;
  /** Credits paid when the module is ordered, and materials taken from station storage when work starts. */
  price: number; mats: Partial<Record<Good, number>>;
  /** Seconds of work at full efficiency. */ time: number;
  /** Power produced (+) or drawn (-). */ power: number;
  /** Workers needed to run at full efficiency. */ crew: number;
  storage: number; berths: number; upkeep: number; color: number;
  /** Hit points of the finished module. Losing the core destroys the station. */ hull: number;
  recipe?: Recipe; unique?: boolean;
}
export const STATION_MODULES: Record<StationModuleId, StationModuleDef> = {
  core: { name: 'Command Core', short: 'CORE', desc: 'Docking, command and 300 storage. Every station is built around one.', price: 0, mats: {}, time: 0, power: 4, crew: 0, storage: 300, berths: 2, upkeep: 10, color: 0x6f8399, hull: 3000, unique: true },
  solar: { name: 'Solar Array', short: 'SOL', desc: '+6 power for the other modules.', price: 6000, mats: { metals: 10 }, time: 20, power: 6, crew: 0, storage: 0, berths: 0, upkeep: 1, color: 0x2f5fb0, hull: 500 },
  storage: { name: 'Cargo Bay', short: 'BAY', desc: '+800 storage.', price: 5000, mats: { metals: 15 }, time: 20, power: -1, crew: 0, storage: 800, berths: 0, upkeep: 1, color: 0x8a7350, hull: 800 },
  habitat: { name: 'Habitat Ring', short: 'HAB', desc: '+4 berths for station staff.', price: 9000, mats: { metals: 20, components: 5 }, time: 30, power: -2, crew: 0, storage: 0, berths: 4, upkeep: 2, color: 0x9aaab8, hull: 600 },
  smelter: { name: 'Smelter', short: 'SME', desc: 'Refines 3 Ore + 1 Energy Cell into 1 Refined Metals.', price: 14000, mats: { metals: 25, components: 8 }, time: 40, power: -4, crew: 1, storage: 0, berths: 0, upkeep: 3, color: 0xb8643a, hull: 750, recipe: { input: { ore: 3, energy: 1 }, output: { metals: 1 }, time: 2.5 } },
  fab: { name: 'Component Fab', short: 'FAB', desc: 'Turns 3 Silicon + 1 Energy Cell into 1 Component.', price: 20000, mats: { metals: 30, components: 12 }, time: 50, power: -5, crew: 2, storage: 0, berths: 0, upkeep: 4, color: 0x3a8fa8, hull: 750, recipe: { input: { silicon: 3, energy: 1 }, output: { components: 1 }, time: 4 } },
  fuelcell: { name: 'Fuel Cell Plant', short: 'FCP', desc: 'Packs 1 Hydrogen into 2 Energy Cells.', price: 8000, mats: { metals: 12, components: 4 }, time: 30, power: -1, crew: 1, storage: 0, berths: 0, upkeep: 2, color: 0x4fae6a, hull: 600, recipe: { input: { hydrogen: 1 }, output: { energy: 2 }, time: 2 } },
  cracker: { name: 'Ice Cracker', short: 'ICE', desc: 'Splits 2 Ice into 1 Hydrogen.', price: 7000, mats: { metals: 12, components: 3 }, time: 25, power: -2, crew: 1, storage: 0, berths: 0, upkeep: 2, color: 0x7cc4e0, hull: 600, recipe: { input: { ice: 2 }, output: { hydrogen: 1 }, time: 1.5 } },
  drones: { name: 'Mining Drone Bay', short: 'DRN', desc: 'Drones strip asteroids within 1,800 m of the station (0.6 units/s).', price: 16000, mats: { metals: 20, components: 10 }, time: 40, power: -3, crew: 1, storage: 0, berths: 0, upkeep: 3, color: 0xa89040, hull: 650 },
  tradeport: { name: 'Trade Port', short: 'PORT', desc: 'Opens the station to NPC traders and miners under your trade rules, and draws recruits.', price: 12000, mats: { metals: 20, components: 6 }, time: 30, power: -2, crew: 1, storage: 200, berths: 0, upkeep: 3, color: 0x4a6f9a, hull: 700, unique: true },
  turret: { name: 'Defense Turret', short: 'GUN', desc: 'Heavy laser that fires on hostile ships within 850 m.', price: 10000, mats: { metals: 20, components: 8 }, time: 25, power: -2, crew: 0, storage: 0, berths: 0, upkeep: 2, color: 0x9a4a4a, hull: 900 },
  assembly: { name: 'Shipyard', short: 'YARD', desc: 'Constructs ships purely from materials in station storage: no credits needed.', price: 30000, mats: { metals: 50, components: 20 }, time: 60, power: -6, crew: 3, storage: 0, berths: 0, upkeep: 6, color: 0xb0a860, hull: 1200, unique: true },
  repair: { name: 'Repair Bay', short: 'REP', desc: 'Repairs your docked ships for free, using 1 Refined Metals per 40 hull, and patches battle damage to the station three times faster.', price: 9000, mats: { metals: 15, components: 5 }, time: 25, power: -2, crew: 1, storage: 0, berths: 0, upkeep: 2, color: 0x5a9a6a, hull: 700, unique: true },
};
export const STATION_MODULE_IDS = Object.keys(STATION_MODULES) as StationModuleId[];
/** Modules a charter station of each role is built with (besides its core), placed around the core in this order. */
export const CHARTER_MODULES: Record<Exclude<StationType, 'custom'>, StationModuleId[]> = {
  outpost: ['storage', 'solar', 'fuelcell', 'tradeport', 'drones', 'storage', 'solar', 'habitat', 'storage', 'storage', 'solar', 'storage', 'turret', 'turret', 'turret'],
  refinery: ['storage', 'smelter', 'solar', 'fab', 'tradeport', 'solar', 'storage', 'solar', 'habitat', 'storage', 'solar', 'storage', 'turret', 'turret', 'turret'],
  hub: ['tradeport', 'storage', 'habitat', 'solar', 'storage', 'storage', 'habitat', 'solar', 'repair', 'storage', 'solar', 'storage', 'solar', 'storage', 'turret', 'turret', 'turret', 'turret'],
  shipyard: ['assembly', 'storage', 'solar', 'repair', 'tradeport', 'solar', 'storage', 'habitat', 'solar', 'storage', 'solar', 'storage', 'turret', 'turret', 'turret', 'turret'],
};
/** Charter stations are built heavier than anything founded since: module hull multiplier. */
export const CHARTER_HULL = 1.25;
/** Founding a station: credits, plus materials carried in the founding ship's hold. */
export const FOUND_COST = { credits: 35000, mats: { metals: 30, components: 10 } as Partial<Record<Good, number>> };
/** Grid spacing of station modules in world units, and how far from the core the grid reaches. */
export const STATION_CELL = 64;
export const STATION_GRID_R = 3;

export type SkillId =
  | 'piloting' | 'gunnery' | 'engineering' | 'navigation' | 'mining'
  | 'trading' | 'medical' | 'leadership' | 'electronics';
export const SKILLS: SkillId[] = ['piloting', 'gunnery', 'engineering', 'navigation', 'mining', 'trading', 'medical', 'leadership', 'electronics'];
export type AttrId = 'strength' | 'dexterity' | 'intelligence' | 'perception' | 'constitution' | 'willpower';
export const ATTRS: AttrId[] = ['strength', 'dexterity', 'intelligence', 'perception', 'constitution', 'willpower'];

export type Role = 'captain' | 'pilot' | 'engineer' | 'gunner' | 'specialist';
export const ROLES: Role[] = ['captain', 'pilot', 'engineer', 'gunner', 'specialist'];
export const ROLE_SKILLS: Record<Role, SkillId[]> = {
  captain: ['leadership'],
  pilot: ['piloting', 'navigation'],
  engineer: ['engineering', 'electronics'],
  gunner: ['gunnery'],
  specialist: ['mining', 'trading'],
};

export type BackgroundId = 'military' | 'engineer' | 'merchant' | 'scavenger' | 'drifter';
export const BACKGROUNDS: Record<BackgroundId, {
  name: string; desc: string; skills: Partial<Record<SkillId, number>>; attrs: Partial<Record<AttrId, number>>;
}> = {
  military: { name: 'Former Military Pilot', desc: 'High Piloting & Gunnery, moderate Leadership.', skills: { piloting: 25, gunnery: 25, leadership: 12 }, attrs: { perception: 2, constitution: 1 } },
  engineer: { name: 'Industrial Engineer', desc: 'High Engineering & Electronics, weak in combat.', skills: { engineering: 28, electronics: 25, mining: 10, gunnery: -5 }, attrs: { intelligence: 3 } },
  merchant: { name: 'Independent Merchant', desc: 'High Trading, moderate Navigation & Leadership.', skills: { trading: 30, navigation: 15, leadership: 12 }, attrs: { willpower: 2, intelligence: 1 } },
  scavenger: { name: 'Scavenger', desc: 'High Perception, moderate Engineering & Mining.', skills: { mining: 20, engineering: 14, gunnery: 8 }, attrs: { perception: 3, dexterity: 2 } },
  drifter: { name: 'Drifter', desc: 'A little of everything.', skills: { piloting: 6, mining: 6, trading: 6 }, attrs: {} },
};

export const FIRST_NAMES = ['Ari', 'Bex', 'Cato', 'Dara', 'Eli', 'Fenn', 'Gia', 'Hale', 'Ines', 'Jory', 'Kael', 'Lio', 'Mara', 'Nico', 'Oren', 'Pia', 'Quill', 'Rhea', 'Sol', 'Tamsin', 'Ulla', 'Vex', 'Wren', 'Yara', 'Zed', 'Odo', 'Sana', 'Ivo', 'Nell', 'Rook'];
export const LAST_NAMES = ['Achterberg', 'Brannigan', 'Castellan', 'Draven', 'Okafor', 'Faulk', 'Grieve', 'Hollis', 'Ishikawa', 'Juarez', 'Kovac', 'Lindqvist', 'Moreau', 'Nakamura', 'Orlov', 'Petrakis', 'Quint', 'Rourke', 'Sato', 'Tennant', 'Varga', 'Whitlock', 'Yilmaz', 'Zubiri'];
export const SHIP_NAMES = ['Brightwater', 'Kestrel', 'Long Haul', 'Margin Call', 'Dust Devil', 'Quiet Ember', 'Iron Psalm', 'Low Orbit', 'Saltmarsh', 'Copperhead', 'Night Heron', 'Tin Lantern', 'Far Shore', 'Rust Bucket', 'Wayfarer', 'Hollow Moon', 'Red Ledger', 'Second Wind', 'Gravel Song', 'Ashfall', 'Cinder', 'Vagrant', 'Polaris', 'Grey Mare'];
