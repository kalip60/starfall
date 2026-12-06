// NPC faction strategy: each faction runs a treasury, founds modular stations with the same module system as
// the player (stations.ts), grows them along a build plan, and spends their metals and components on warships
// that hunt the faction's enemies (warshipAI in sim.ts).
import { FactionId, FACTIONS, FOUND_COST, Good, GOODS, SHIP_CLASSES, ShipClass, STATION_GRID_R, STATION_MODULES, StationModuleId } from './data';
import { canBuildShip, hostile } from './sim';
import {
  addFunds, assemblyCost, bank, canPlace, createModularStation, FOUND_MAX_R, funds, hasModule, OwnStation, queueModule, siteProblem,
  stationStatus,
} from './stations';
import { GameState, log, makeShip, pick, rand } from './state';

export const AI_FACTIONS: FactionId[] = ['terran', 'colonies', 'syndicate'];

/** Most modular stations a faction keeps, and seconds between foundings. */
const MAX_STATIONS = 5, FOUND_EVERY = 240;
/** Treasury income per in-game hour: a base plus a share per station the faction holds. */
const INCOME_BASE: Record<string, number> = { terran: 5000, colonies: 4500, syndicate: 7000 };
const INCOME_PER_STATION = 800, TREASURY_CAP = 400000;
/** Credits a faction keeps back from module orders so it can still pay suppliers and build ships. */
const RESERVE = 8000;
/** Once a station has its Shipyard module it only grows from surplus: the treasury goes to warships first. */
const SURPLUS = 90000;
/** Credits kept for warships when deciding to found another station while the fleet is short. */
const FLEET_FUND = 30000;
/** Order in which a faction grows a station. Solar arrays are added on top whenever power runs short. */
const PLAN: StationModuleId[] = [
  'storage', 'drones', 'smelter', 'fuelcell', 'tradeport', 'fab', 'assembly', 'turret', 'cracker', 'storage',
  'turret', 'repair', 'habitat', 'turret', 'smelter', 'drones', 'storage', 'turret', 'fab', 'turret',
];
/** What a faction station buys from traders (stock limit). Construction materials are always bought on top. */
const BUYS: Partial<Record<Good, number>> = { ore: 300, silicon: 300, ice: 200, hydrogen: 200, energy: 200, metals: 200, components: 120 };
/** What it sells to traders once stock is above this. */
const SELLS: Partial<Record<Good, number>> = { energy: 250, metals: 350, components: 220 };
/** Materials a station waits for before the faction pays a premium to have them shipped in. */
const PROCURE_AFTER = 60, PROCURE_MARKUP = 1.6;

const NAMES: Record<string, string[]> = {
  terran: ['Bastion', 'Citadel', 'Aegis Station', 'Vanguard Post', 'Sentinel Works', 'Bulwark'],
  colonies: ['Homestead', 'Waypoint', 'Harbor', 'Landing', 'Commons', 'Freehold'],
  syndicate: ['Hideout', 'Roost', 'Lair', 'Nest', 'Smugglers\' Rest', 'Warren'],
};

/** Stations the faction founded itself and runs from its treasury (its charter stations look after themselves). */
const factionStations = (s: GameState, f: FactionId) => s.stations.filter(st => st.own && st.type === 'custom' && st.faction === f) as OwnStation[];
const matsCost = (m: Partial<Record<Good, number>>) => (Object.entries(m) as [Good, number][]).reduce((a, [g, n]) => a + GOODS[g].base * n, 0);

/** Every 5 s of game time. */
export function factionTick(s: GameState, dt: number) {
  for (const f of AI_FACTIONS) {
    const b = bank(s, f), mine = factionStations(s, f);
    // income and running costs, once per in-game hour
    b.payTimer -= dt;
    if (b.payTimer <= 0) {
      b.payTimer = 60;
      const held = s.stations.filter(st => st.faction === f).length;
      const upkeep = mine.reduce((a, st) => a + stationStatus(s, st).upkeep, 0)
        + s.ships.filter(sh => sh.faction === f && sh.role === 'warship').reduce((a, sh) => a + SHIP_CLASSES[sh.cls].upkeep, 0);
      b.credits = Math.min(TREASURY_CAP, b.credits + INCOME_BASE[f] + INCOME_PER_STATION * held - upkeep);
    }
    // found a new station now and then
    b.foundTimer -= dt;
    if (b.foundTimer <= 0) {
      // only once every station can build ships, and keeping enough back for the fleet; otherwise look again soon
      const price = FOUND_COST.credits + matsCost(FOUND_COST.mats);
      const ready = mine.every(st => hasModule(st, 'assembly', false));
      const keep = RESERVE + (fleetSize(s, f) < fleetCap(s, f) && mine.length ? FLEET_FUND : 0);
      b.foundTimer = ready && mine.length < MAX_STATIONS && b.credits >= price + keep && found(s, f, price) ? FOUND_EVERY * rand(0.8, 1.3) : 30;
    }
    for (const st of mine) { expand(s, st, dt); procure(s, st, dt); buildShips(s, st, dt); }
  }
}

function found(s: GameState, f: FactionId, price: number): boolean {
  // the faction's own space first, the fewest stations first; syndicate also settles the lawless void
  const secs = s.sectors.filter(x => x.faction === f || (f === 'syndicate' && x.danger === 2));
  if (!secs.length) return false;
  const crowd = (id: number) => s.stations.filter(st => st.sector === id).length + Math.random() * 1.5;
  secs.sort((a, b) => crowd(a.id) - crowd(b.id));
  for (const sec of secs.slice(0, 3)) {
    // near an asteroid field so its drones have something to mine
    for (let i = 0; i < 25; i++) {
      const fl = pick(sec.fields); if (!fl) break;
      const a = rand(0, Math.PI * 2), r = fl.r + rand(150, 700);
      let x = fl.x + Math.cos(a) * r, y = fl.y + Math.sin(a) * r;
      const d = Math.hypot(x, y); if (d > FOUND_MAX_R - 50) { x *= (FOUND_MAX_R - 50) / d; y *= (FOUND_MAX_R - 50) / d; }
      if (siteProblem(s, sec.id, x, y)) continue;
      const taken = new Set(s.stations.map(st => st.name));
      const name = NAMES[f].map(n => `${sec.name} ${n}`).find(n => !taken.has(n)) ?? `${sec.name} ${FACTIONS[f].short} Station ${s.nextId}`;
      const st = createModularStation(s, f, sec.id, x, y, name);
      for (const [g, limit] of Object.entries(BUYS) as [Good, number][]) st.own.trade[g] = { buy: true, sell: false, limit, keep: 0 };
      for (const [g, keep] of Object.entries(SELLS) as [Good, number][]) st.own.trade[g] = { buy: false, limit: 300, ...st.own.trade[g], sell: true, keep };
      st.own.buyAdj = 10;
      addFunds(s, f, -price);
      log(s, `${FACTIONS[f].name} has founded ${name} in ${sec.name}.`, 'event');
      return true;
    }
  }
  return false;
}

/** One module at a time: the next one in the plan, or a solar array first if it would run short of power. */
function expand(s: GameState, st: OwnStation, _dt: number) {
  const cells = st.own.cells;
  if (cells.some(c => !c.built)) return;
  const have = new Map<StationModuleId, number>();
  for (const c of cells) have.set(c.mod, (have.get(c.mod) ?? 0) + 1);
  const seen = new Map<StationModuleId, number>();
  let next: StationModuleId | undefined;
  for (const m of PLAN) {
    seen.set(m, (seen.get(m) ?? 0) + 1);
    if ((have.get(m) ?? 0) < seen.get(m)!) { next = m; break; }
  }
  if (!next) return;
  const stt = stationStatus(s, st);
  if (stt.powerOut - stt.powerUse + STATION_MODULES[next].power < 0) next = 'solar';
  const d = STATION_MODULES[next];
  if (funds(s, st.faction) < d.price + (hasModule(st, 'assembly', false) ? SURPLUS : RESERVE)) return;
  // close to the core, turrets out on the rim
  let best: [number, number] | undefined, bs = Infinity;
  for (let x = -STATION_GRID_R; x <= STATION_GRID_R; x++) for (let y = -STATION_GRID_R; y <= STATION_GRID_R; y++) {
    if (canPlace(st, x, y)) continue;
    const r = Math.abs(x) + Math.abs(y), score = (next === 'turret' ? -r : r) + Math.random() * 0.9;
    if (score < bs) { bs = score; best = [x, y]; }
  }
  if (best) { const [x, y] = best; queueModule(s, st, x, y, next); }
}

/** Construction stuck on materials for a while: the faction pays a premium to have them shipped in. */
function procure(s: GameState, st: OwnStation, dt: number) {
  const job = st.own.cells.find(c => !c.built);
  if (!job || job.paid) return;
  job.timer += dt;
  if (job.timer < PROCURE_AFTER) return;
  job.timer = 0;
  buyIn(s, st, STATION_MODULES[job.mod].mats);
}
/** Top up station stock to the given amounts at a markup, if the treasury can pay for all of it. */
function buyIn(s: GameState, st: OwnStation, need: Partial<Record<Good, number>>): boolean {
  const short: [Good, number][] = (Object.entries(need) as [Good, number][]).map(([g, n]) => [g, Math.max(0, Math.ceil(n - st.stock[g]))] as [Good, number]).filter(([, n]) => n > 0);
  const cost = Math.round(short.reduce((a, [g, n]) => a + GOODS[g].base * n * PROCURE_MARKUP, 0));
  if (!short.length) return true;
  if (funds(s, st.faction) < cost) return false;
  addFunds(s, st.faction, -cost); st.own.fin.exp += cost;
  for (const [g, n] of short) st.stock[g] += n;
  return true;
}

/** Warships the faction keeps flying: a few, plus more for every station with a Shipyard module. */
function fleetCap(s: GameState, f: FactionId) {
  return Math.min(24, 4 + 4 * factionStations(s, f).filter(st => hasModule(st, 'assembly')).length);
}
const fleetSize = (s: GameState, f: FactionId) => s.ships.filter(sh => sh.faction === f && sh.role === 'warship').length;
const SHIP_EVERY = 40;
function buildShips(s: GameState, st: OwnStation, dt: number) {
  if (!hasModule(st, 'assembly')) return;
  st.buildTimer -= dt;
  if (st.buildTimer > 0) return;
  st.buildTimer = SHIP_EVERY * rand(0.8, 1.2);
  const f = st.faction;
  if (fleetSize(s, f) >= fleetCap(s, f)) return;
  // more and bigger ships while enemies are about; frigates once the treasury is deep, and now and then a
  // battleship for a faction swimming in credits
  const rich = funds(s, f);
  const cls: ShipClass = rich > 600000 && Math.random() < 0.12 ? 'battleship'
    : rich > 150000 && Math.random() < 0.35 ? 'frigate' : Math.random() < 0.55 ? 'corvette' : 'fighter';
  const c = assemblyCost(cls), mats = c.mats;
  if (funds(s, f) < c.credits + RESERVE / 2) return;
  if (!canBuildShip(st, cls)) {
    // build from the station's own production; after waiting a while, buy the shortfall in
    st.own.aiWait = (st.own.aiWait ?? 0) + SHIP_EVERY;
    if (st.own.aiWait < SHIP_EVERY * 3 || !buyIn(s, st, mats)) return;
  }
  st.own.aiWait = 0;
  addFunds(s, f, -c.credits); st.own.fin.exp += c.credits;
  for (const [g, n] of Object.entries(mats) as [Good, number][]) st.stock[g] -= n;
  const ship = makeShip(s, cls, f, 'warship', st.sector, st.x, st.y);
  ship.home = st.id; ship.dockedAt = st.id; ship.npcSkill += 10;
  ship.ai = { mode: 'docked', timer: 2, decide: 0 };
  s.ships.push(ship);
  if (cls === 'frigate' || cls === 'battleship') log(s, `${st.name} launched the ${FACTIONS[f].short} ${SHIP_CLASSES[cls].name.toLowerCase()} ${ship.name}${hostile(s, 'player', f) ? ' — hostile to you' : ''}.`, 'event');
}
