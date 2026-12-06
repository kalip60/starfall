// Modular stations (design doc §10): founding, module construction on a grid, power and staffing, production,
// trade rules, managers, defense turrets, ship assembly, upkeep, and battle damage.
// Every station is an ordinary Station with an `own` block holding its modules: yours (faction 'player'), an NPC
// faction's founded ones (type 'custom', see factionAI.ts), and the factions' original charter stations (type hub,
// outpost, refinery or shipyard), so docking, trading, NPC traffic and combat work the same for all of them.
import {
  CHARTER_HULL, FACTIONS, FactionId, FOUND_COST, Good, GOOD_IDS, GOODS, HOSTILE_REP, SHIP_CLASSES, ShipClass, STATION_CELL, STATION_GRID_R,
  STATION_MODULES, StationModuleId, STATION_TYPES, StationTypeDef, TURRET_GUNS, WEAPONS, WeaponId,
} from './data';
import {
  captainIds, charById, fxQueue, hostile, killChar, launchNewShip, nearestFriendlyStation, priceToBuy, priceToSell, shipById, shipMatsMissing,
  shipStats, stationById, stationSells,
} from './sim';
import {
  Cargo, cargoUsed, Character, dist, emptyGoods, FactionAI, GameState, log, newId, OwnedStation, rand, randi, Ship, spawnNpc,
  spawnWreck, Station, StationCell,
} from './state';

export type OwnStation = Station & { own: OwnedStation };
/** Built from modules on a grid: yours, or an NPC faction's (see factionAI.ts). */
export const isModular = (st: Station | undefined | null): st is OwnStation => !!st?.own;
/** One of your own modular stations. */
export const isOwned = (st: Station | undefined | null): st is OwnStation => !!st?.own && st.faction === 'player';
/** One of the factions' original stations (hub, outpost, refinery, shipyard), rather than one founded during play. */
export const isCharter = (st: Station) => st.type !== 'custom';
export const ownedStations = (s: GameState) => s.stations.filter(isOwned);

// ---------- treasuries: your credits, or an NPC faction's ----------
export function bank(s: GameState, f: FactionId): FactionAI {
  const ai = s.ai ??= {};
  return ai[f] ??= { credits: f === 'terran' ? 140000 : f === 'syndicate' ? 110000 : 120000, foundTimer: 20, payTimer: 60 };
}
export const funds = (s: GameState, f: FactionId) => f === 'player' ? s.credits : bank(s, f).credits;
/** Add (or with a negative amount, take) credits from the owner of a station. */
export function addFunds(s: GameState, f: FactionId, n: number) {
  if (f !== 'player') { bank(s, f).credits += n; return; }
  s.credits += n;
  if (n > 0) s.stats.earned += n; else s.stats.spent -= n;
}
export const cellAt = (st: OwnStation, x: number, y: number) => st.own.cells.find(c => c.x === x && c.y === y);
export const hasModule = (st: Station, m: StationModuleId, on = true) => !!st.own?.cells.some(c => c.built && c.mod === m && (!on || c.on));
/** World position of a module cell. Player stations are laid out on an unrotated grid around the core. */
export const cellPos = (st: Station, c: { x: number; y: number }) => ({ x: st.x + c.x * STATION_CELL, y: st.y + c.y * STATION_CELL });
const fmt = (n: number) => Math.round(n).toLocaleString('en-US');
export const matsText = (m: Partial<Record<Good, number>>) => (Object.entries(m) as [Good, number][]).map(([g, n]) => `${n} ${GOODS[g].name}`).join(', ') || 'nothing';

// ---------- shape & trade ----------
/** Radius used for docking, labels and selection. */
export function stationSize(st: Station): number {
  if (!st.own) return STATION_TYPES[st.type].size;
  return Math.max(...st.own.cells.map(c => Math.max(Math.abs(c.x), Math.abs(c.y)))) * STATION_CELL + STATION_CELL * 0.75;
}
/** What a station trades. Fixed for faction stations; for your own it follows your trade rules and construction needs. */
export function stationDef(st: Station): StationTypeDef {
  const base = STATION_TYPES[st.type];
  if (!st.own) return base;
  const o = st.own;
  return {
    ...base, size: stationSize(st),
    buys: GOOD_IDS.filter(g => o.trade[g]?.buy || constructionNeed(st, g) > 0),
    sells: GOOD_IDS.filter(g => o.trade[g]?.sell),
    recipes: [...new Set(o.cells.filter(c => c.built && c.on).map(c => STATION_MODULES[c.mod].recipe).filter(r => !!r))],
    // a charter shipyard sells ships only while its Shipyard module stands
    shipyard: base.shipyard && hasModule(st, 'assembly', false),
  };
}
export const storageCap = (st: Station) => st.own ? st.own.cells.reduce((a, c) => a + (c.built ? STATION_MODULES[c.mod].storage : 0), 0) : Infinity;
export const stored = (st: Station) => GOOD_IDS.reduce((a, g) => a + st.stock[g], 0);
/** Materials still to be taken for modules waiting in the construction queue. */
export function constructionNeed(st: Station, g: Good): number {
  if (!st.own) return 0;
  let n = 0;
  for (const c of st.own.cells) if (!c.built && !c.paid) n += STATION_MODULES[c.mod].mats[g] ?? 0;
  return n;
}
/** How much of a good the station will take in trade. */
export function stationRoom(st: Station, g: Good): number {
  if (!st.own) return Math.max(0, st.target[g] * 2 - st.stock[g]);
  const r = st.own.trade[g];
  const trade = r?.buy ? Math.min(r.limit - st.stock[g], storageCap(st) - stored(st)) : 0;
  // construction materials are always taken in, even into a full store, so a build never stalls on space
  return Math.max(0, trade, constructionNeed(st, g) - st.stock[g]);
}
/** How much of a good the station will part with in trade. */
export function stationSurplus(st: Station, g: Good): number {
  if (!st.own) return st.stock[g];
  const r = st.own.trade[g];
  return r?.sell ? Math.max(0, st.stock[g] - r.keep) : 0;
}
/** May this ship trade (and dock) here? Outsiders only use a modular station once its Trade Port is running. */
export function canTradeAt(s: GameState, ship: Ship, st: Station): boolean {
  if (hostile(s, ship.faction, st.faction)) return false;
  if (st.own && ship.faction !== st.faction) return hasModule(st, 'tradeport');
  return true;
}
/** Price factor at your station: your price settings and the manager's trading skill.
 *  side 'sell' = the station sells to a ship, 'buy' = the station buys from a ship. */
export function ownPriceFactor(s: GameState, st: Station, side: 'buy' | 'sell'): number {
  if (!st.own) return 1;
  const t = manager(s, st)?.skills.trading ?? 0;
  return side === 'sell' ? (1 + st.own.sellAdj / 100) * (1 + t / 1000) : (1 + st.own.buyAdj / 100) * (1 - t / 1000);
}

// ---------- orders: what the station wants and who is bringing it ----------
export function recordTrade(s: GameState, st: Station, who: string, good: Good, qty: number, cr: number, dir: 'in' | 'out') {
  if (!st.own || qty < 1) return;
  const h = st.own.hist ??= [];
  h.push({ t: s.time, who, good, qty: Math.floor(qty), cr: Math.round(cr), dir });
  if (h.length > 14) h.shift();
}
export interface Inbound { ship: Ship; good: Good; qty: number; stage: string; mine: boolean }
/** Ships working on this station's orders: NPC traders that took one, and your Supply haulers. */
export function inbound(s: GameState, st: Station): Inbound[] {
  const out: Inbound[] = [];
  for (const sh of s.ships) {
    const ai = sh.ai;
    const npc = sh.faction !== 'player' && ai.order && ai.sellAt === st.id;
    const mine = sh.faction === 'player' && sh.order.type === 'supply' && sh.order.stationId === st.id;
    if (!npc && !mine) continue;
    if (ai.mode === 'buy' && ai.good) out.push({ ship: sh, good: ai.good, qty: ai.qty ?? 0, stage: `buying at ${stationById(s, ai.buyAt)?.name ?? '?'}`, mine });
    else if (npc ? ai.good && (sh.cargo[ai.good] ?? 0) >= 1 : ai.mode === 'deliver') {
      for (const g of (npc ? [ai.good!] : Object.keys(sh.cargo) as Good[])) {
        if ((sh.cargo[g] ?? 0) < 1 || (mine && st.own?.trade[g]?.sell)) continue;
        out.push({ ship: sh, good: g, qty: Math.floor(sh.cargo[g]!), stage: sh.dockedAt != null ? 'loaded, departing' : `on the way${sh.sector !== st.sector ? ` (${s.sectors[sh.sector].name})` : ''}`, mine });
      }
    }
  }
  return out;
}
/** Amount of a good still wanted after counting what's already on its way. */
export function openNeed(s: GameState, st: Station, g: Good, all = inbound(s, st)): number {
  return stationRoom(st, g) - all.filter(i => i.good === g).reduce((a, i) => a + i.qty, 0);
}
/** Where an NPC trader could fill this order: the cheapest station with stock to spare. */
export function cheapestSource(s: GameState, st: Station, g: Good): { st: Station; price: number } | undefined {
  let best: { st: Station; price: number } | undefined;
  for (const o of s.stations) {
    if (o === st || !isCharter(o) || o.faction === 'syndicate' || !stationSells(o, g) || stationSurplus(o, g) < 1) continue;
    const p = priceToBuy(s, o, g);
    if (!best || p < best.price) best = { st: o, price: p };
  }
  return best;
}
/** Why an order isn't being taken, or null if it's open for traders. */
export function orderProblem(s: GameState, st: Station, g: Good): string | null {
  if (!hasModule(st, 'tradeport')) return 'No working Trade Port: only your own Supply haulers deliver.';
  const src = cheapestSource(s, st, g);
  if (!src) return `No station has ${GOODS[g].name} to spare right now.`;
  const pay = priceToSell(s, st, g);
  if (pay < src.price * ORDER_MARGIN) return `You pay ${pay} cr, but it costs ${src.price} cr at ${src.st.name}: raise "pay" so a trader can profit.`;
  if (s.credits < pay * Math.min(10, stationRoom(st, g))) return 'Not enough credits to pay a supplier.';
  return null;
}
/** A trader needs this much over its purchase price to take an order. */
export const ORDER_MARGIN = 1.03;

// ---------- staff, power, efficiency ----------
export function stationStaff(s: GameState, st: Station): Character[] {
  const caps = captainIds(s);
  return s.chars.filter(c => c.stationId === st.id && c.shipId == null && !caps.has(c.id));
}
export function manager(s: GameState, st: Station): Character | undefined {
  const m = charById(s, st.own?.manager);
  return m && m.stationId === st.id && m.shipId == null ? m : undefined;
}
export interface StationStatus {
  powerOut: number; powerUse: number; power: number;
  crewNeed: number; staff: number; berths: number; staffing: number;
  eng: number; eff: number; storage: number; stored: number; upkeep: number;
}
export function stationStatus(s: GameState, st: OwnStation): StationStatus {
  let powerOut = 0, powerUse = 0, crewNeed = 0, berths = 0, storage = 0, upkeep = 0;
  for (const c of st.own.cells) {
    if (!c.built) continue;
    const d = STATION_MODULES[c.mod];
    berths += d.berths; storage += d.storage; upkeep += d.upkeep;
    if (!c.on) continue;
    if (d.power > 0) powerOut += d.power; else powerUse -= d.power;
    crewNeed += d.crew;
  }
  // NPC factions crew their stations themselves
  const staff = st.faction === 'player' ? stationStaff(s, st).length : crewNeed;
  const power = powerUse ? Math.min(1, powerOut / powerUse) : 1;
  const staffing = crewNeed ? 0.4 + 0.6 * Math.min(1, staff / crewNeed) : 1;
  const eng = manager(s, st)?.skills.engineering ?? 0;
  return { powerOut, powerUse, power, crewNeed, staff, berths, staffing, eng, eff: power * staffing * (1 + eng / 200), storage, stored: stored(st), upkeep };
}

// ---------- founding ----------
export const FOUND_MIN_STATION = 750, FOUND_MIN_GATE = 600, FOUND_MAX_R = 2700;
/** Why the ship can't found a station where it is, or null if it can. */
export function foundCheck(s: GameState, ship: Ship | undefined): string | null {
  if (!ship) return 'You need a ship.';
  if (ship.dockedAt != null) return 'Undock first: stations are founded in open space.';
  const site = siteProblem(s, ship.sector, ship.x, ship.y); if (site) return site;
  if (s.credits < FOUND_COST.credits) return `Founding a station costs ${fmt(FOUND_COST.credits)} cr.`;
  for (const [g, n] of Object.entries(FOUND_COST.mats) as [Good, number][]) if ((ship.cargo[g] ?? 0) < n) return `The core needs ${matsText(FOUND_COST.mats)} in your hold.`;
  return null;
}
/** Why a station can't be founded at this point, or null if it can (same rules for you and the NPC factions). */
export function siteProblem(s: GameState, sector: number, x: number, y: number): string | null {
  if (Math.hypot(x, y) > FOUND_MAX_R) return `Too far out: build within ${fmt(FOUND_MAX_R)} m of the system centre.`;
  for (const o of s.stations) if (o.sector === sector && dist(o.x, o.y, x, y) < FOUND_MIN_STATION) return `Too close to ${o.name} (keep ${FOUND_MIN_STATION} m clear).`;
  for (const g of s.sectors[sector].gates) if (dist(g.x, g.y, x, y) < FOUND_MIN_GATE) return 'Too close to a jump gate.';
  return null;
}
/** A bare command core: the start of every modular station. */
export function createModularStation(s: GameState, faction: FactionId, sector: number, x: number, y: number, name: string): OwnStation {
  const st: OwnStation = {
    id: newId(s), name, type: 'custom', faction, sector,
    x: Math.round(x), y: Math.round(y), stock: emptyGoods(0), target: emptyGoods(100),
    recipeTimers: [], recruits: [], recruitTimer: 0, buildTimer: 0,
    own: {
      cells: [{ x: 0, y: 0, mod: 'core', built: true, paid: true, progress: 0, on: true, timer: 0 }],
      trade: {}, buyAdj: 0, sellAdj: 0, manager: null, fin: { inc: 0, exp: FOUND_COST.credits, lastInc: 0, lastExp: 0 },
    },
  };
  s.stations.push(st);
  return st;
}
export function foundStation(s: GameState, ship: Ship | undefined, name: string): string | null {
  const err = foundCheck(s, ship); if (err || !ship) return err;
  s.credits -= FOUND_COST.credits; s.stats.spent += FOUND_COST.credits;
  for (const [g, n] of Object.entries(FOUND_COST.mats) as [Good, number][]) { ship.cargo[g] = (ship.cargo[g] ?? 0) - n; if (ship.cargo[g]! < 0.01) delete ship.cargo[g]; }
  const clean = name.replace(/[<>]/g, '').trim().slice(0, 28) || `${s.sectors[ship.sector].name} Station`;
  createModularStation(s, 'player', ship.sector, ship.x, ship.y, clean);
  log(s, `${clean} founded in ${s.sectors[ship.sector].name}. Dock there and open the Station tab to add modules.`, 'event');
  return null;
}

// ---------- modules ----------
const NEIGHBOURS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
/** Why a module can't go in this grid cell, or null if it can. */
export function canPlace(st: OwnStation, x: number, y: number): string | null {
  if (Math.abs(x) > STATION_GRID_R || Math.abs(y) > STATION_GRID_R) return 'Outside the construction grid.';
  if (cellAt(st, x, y)) return 'That slot is taken.';
  if (!NEIGHBOURS.some(([dx, dy]) => cellAt(st, x + dx, y + dy))) return 'Modules must attach to an existing module.';
  return null;
}
export function orderModule(s: GameState, st: Station | undefined, x: number, y: number, mod: StationModuleId): string | null {
  if (!isOwned(st)) return 'Not your station.';
  const d = STATION_MODULES[mod]; if (!d || mod === 'core') return 'Unknown module.';
  const err = canPlace(st, x, y); if (err) return err;
  if (d.unique && st.own.cells.some(c => c.mod === mod)) return `A station can only have one ${d.name}.`;
  if (s.credits < d.price) return 'Not enough credits.';
  queueModule(s, st, x, y, mod);
  log(s, `${d.name} ordered at ${st.name}. Construction starts once ${matsText(d.mats)} are in station storage.`);
  return null;
}
/** Pay for a module out of the owner's credits and add it to the construction queue (placement already checked). */
export function queueModule(s: GameState, st: OwnStation, x: number, y: number, mod: StationModuleId) {
  const d = STATION_MODULES[mod];
  addFunds(s, st.faction, -d.price); st.own.fin.exp += d.price;
  st.own.cells.push({ x, y, mod, built: false, paid: false, progress: 0, on: true, timer: 0 });
}
/** Remove a module (or cancel its construction). Refunds: everything if work hasn't started, half the price and
 *  the materials if under construction, 30% of the price if finished. */
export function demolishModule(s: GameState, st: Station | undefined, x: number, y: number): string | null {
  if (!isOwned(st)) return 'Not your station.';
  const c = cellAt(st, x, y); if (!c) return 'Nothing there.';
  if (c.mod === 'core') return 'The core holds the station together and cannot be removed.';
  const rest = st.own.cells.filter(o => o !== c);
  // everything left must still connect to the core
  const seen = new Set(['0,0']), q = [[0, 0]];
  while (q.length) {
    const [qx, qy] = q.pop()!;
    for (const [dx, dy] of NEIGHBOURS) {
      const k = `${qx + dx},${qy + dy}`;
      if (!seen.has(k) && rest.some(o => o.x === qx + dx && o.y === qy + dy)) { seen.add(k); q.push([qx + dx, qy + dy]); }
    }
  }
  if (rest.some(o => !seen.has(`${o.x},${o.y}`))) return 'Other modules are attached through this one: remove them first.';
  const d = STATION_MODULES[c.mod];
  const refund = !c.paid ? d.price : !c.built ? d.price * 0.5 : d.price * 0.3;
  if (c.paid && !c.built) for (const [g, n] of Object.entries(d.mats) as [Good, number][]) st.stock[g] += n;
  s.credits += refund; st.own.fin.inc += refund;
  st.own.cells = rest;
  log(s, `${c.built ? 'Dismantled' : 'Cancelled'} ${d.name} at ${st.name}${refund ? ` (${fmt(refund)} cr back)` : ''}.`);
  return null;
}
export function toggleModule(s: GameState, st: Station | undefined, x: number, y: number): string | null {
  if (!isOwned(st)) return 'Not your station.';
  const c = cellAt(st, x, y); if (!c) return 'Nothing there.';
  if (c.mod === 'core') return 'The core is always on.';
  c.on = !c.on;
  return null;
}
/** Move a queued module to the front of the construction queue. */
export function rushModule(s: GameState, st: Station | undefined, x: number, y: number): string | null {
  if (!isOwned(st)) return 'Not your station.';
  const c = cellAt(st, x, y); if (!c || c.built) return null;
  const active = st.own.cells.find(o => !o.built);
  if (active && active.paid && active !== c) return `${STATION_MODULES[active.mod].name} is already being built; it finishes first.`;
  st.own.cells = [c, ...st.own.cells.filter(o => o !== c)];
  return null;
}

// ---------- trade settings ----------
export function setTradeRule(s: GameState, st: Station | undefined, g: Good, field: string, v: string): string | null {
  if (!isOwned(st) || !GOODS[g]) return null;
  const r = st.own.trade[g] ??= { buy: false, sell: false, limit: 300, keep: 0 };
  if (field === 'buy' || field === 'sell') r[field] = v === '1';
  else if (field === 'limit' || field === 'keep') r[field] = Math.max(0, Math.min(100000, Math.round(+v || 0)));
  if (!r.buy && !r.sell && r.limit === 300 && r.keep === 0) delete st.own.trade[g];
  return null;
}
export function setPriceAdj(s: GameState, st: Station | undefined, side: string, v: string): string | null {
  if (!isOwned(st)) return null;
  const n = Math.max(-30, Math.min(50, Math.round(+v || 0)));
  if (side === 'buy') st.own.buyAdj = n; else if (side === 'sell') st.own.sellAdj = n;
  return null;
}

// ---------- staff ----------
export function assignStaff(s: GameState, ch: Character | undefined, st: Station | undefined): string | null {
  if (!isOwned(st) || !ch) return null;
  if (captainIds(s).has(ch.id)) return `${ch.name} is a captain and stays aboard ship.`;
  const from = shipById(s, ch.shipId);
  if (from ? from.dockedAt !== st.id : ch.stationId !== st.id) return `${ch.name} must be aboard a ship docked here.`;
  if (stationStaff(s, st).length >= stationStatus(s, st).berths) return 'No free berths: build a Habitat Ring.';
  if (from) from.crew = from.crew.filter(id => id !== ch.id);
  ch.shipId = null; ch.stationId = st.id; ch.role = ch.role === 'captain' ? 'specialist' : ch.role;
  if (st.own.manager == null) st.own.manager = ch.id;
  log(s, `${ch.name} now works at ${st.name}.`);
  return null;
}
export function setManager(s: GameState, st: Station | undefined, id: number): string | null {
  if (!isOwned(st)) return null;
  if (!stationStaff(s, st).some(c => c.id === id)) return 'Only station staff can manage it.';
  st.own.manager = id;
  log(s, `${charById(s, id)?.name} now manages ${st.name}.`);
  return null;
}
export function hireStaff(s: GameState, st: Station | undefined, idx: number): string | null {
  if (!isOwned(st)) return null;
  const c = st.recruits[idx]; if (!c) return 'Recruit gone.';
  if (s.credits < c.hireCost) return 'Not enough credits.';
  if (stationStaff(s, st).length >= stationStatus(s, st).berths) return 'No free berths: build a Habitat Ring.';
  s.credits -= c.hireCost; s.stats.spent += c.hireCost; st.own.fin.exp += c.hireCost;
  st.recruits.splice(idx, 1);
  c.shipId = null; c.stationId = st.id;
  s.chars.push(c);
  if (st.own.manager == null) st.own.manager = c.id;
  log(s, `Hired ${c.name} as staff at ${st.name}.`, 'good');
  return null;
}

// ---------- storage transfers between your ships and your station (no money changes hands) ----------
export function stationLoad(s: GameState, ship: Ship, st: Station, g: Good, qty: number): number {
  const free = shipStats(s, ship).cargoMax - cargoUsed(ship.cargo);
  const n = Math.floor(Math.min(qty, st.stock[g], free));
  if (n <= 0) return 0;
  st.stock[g] -= n; ship.cargo[g] = (ship.cargo[g] ?? 0) + n;
  return n;
}
export function stationUnload(s: GameState, ship: Ship, st: Station, g: Good, qty: number): number {
  const have = ship.cargo[g] ?? 0;
  let n = Math.min(qty, have, Math.max(0, storageCap(st) - stored(st), constructionNeed(st, g) - st.stock[g]));
  if (n < have) n = Math.floor(n);
  if (n <= 0) return 0;
  st.stock[g] += n; ship.cargo[g] = have - n;
  if (ship.cargo[g]! < 0.01) delete ship.cargo[g];
  return n;
}

// ---------- ship construction: a station Shipyard builds ships from stored materials, no credits ----------
/** What an NPC faction pays to build a ship at its own station: the class materials, plus credits that pace its fleet. */
export function assemblyCost(cls: ShipClass) {
  return { credits: Math.round(SHIP_CLASSES[cls].price * 0.45), mats: SHIP_CLASSES[cls].mats };
}
export function assembleShip(s: GameState, st: Station | undefined, cls: ShipClass): string | null {
  if (!isOwned(st) || !SHIP_CLASSES[cls]) return null;
  if (!hasModule(st, 'assembly')) return `This station needs a working ${STATION_MODULES.assembly.name} module.`;
  const missing = shipMatsMissing(st, cls);
  if (Object.keys(missing).length) return `Still needs ${matsText(missing)} in station storage.`;
  const ship = launchNewShip(s, st, cls);
  const cap = charById(s, ship.crew[0]);
  log(s, `${st.name} rolled out the ${SHIP_CLASSES[cls].name} "${ship.name}"${cap && cap.id !== s.playerCharId ? `, captained by ${cap.name}` : ''}.`, 'good');
  return null;
}

// ---------- simulation ----------
const DRONE_RANGE = 1800;
/** Once per second: construction, production, drones, repairs and prices. */
export function ownedStationTick(s: GameState, st: OwnStation, dt: number) {
  const o = st.own, stt = stationStatus(s, st), mine = st.faction === 'player', charter = isCharter(st);
  // a charter station's population uses up some goods and makes others
  if (charter) {
    const def = STATION_TYPES[st.type];
    for (const [g, r] of Object.entries(def.passive) as [Good, number][]) st.stock[g] = Math.min(st.target[g] * 2, st.stock[g] + r * dt);
    for (const [g, r] of Object.entries(def.consumes) as [Good, number][]) st.stock[g] = Math.max(0, st.stock[g] - r * dt);
  }
  // charter stations don't pile up output beyond what their market wants
  const full = (g: Good, n: number) => charter && st.stock[g] + n > st.target[g] * 2;
  // construction: the first unfinished module in the queue
  const job = o.cells.find(c => !c.built);
  if (job) {
    const d = STATION_MODULES[job.mod];
    if (!job.paid) {
      if ((Object.entries(d.mats) as [Good, number][]).every(([g, n]) => st.stock[g] >= n)) {
        for (const [g, n] of Object.entries(d.mats) as [Good, number][]) st.stock[g] -= n;
        job.paid = true;
        if (mine) log(s, `Construction of the ${d.name} has begun at ${st.name}.`);
      }
    } else {
      job.progress += dt * Math.max(0.5, stt.power) * (1 + stt.eng / 200);
      if (job.progress >= d.time) {
        job.built = true; job.timer = 0;
        if (mine) log(s, `${d.name} completed at ${st.name}.`, 'good');
      }
    }
  }
  // production
  let used = stt.stored;
  for (const c of o.cells) {
    if (!c.built || !c.on) continue;
    const rc = STATION_MODULES[c.mod].recipe;
    if (rc) {
      const ins = Object.entries(rc.input) as [Good, number][], outs = Object.entries(rc.output) as [Good, number][];
      const net = outs.reduce((a, [, n]) => a + n, 0) - ins.reduce((a, [, n]) => a + n, 0);
      if (!ins.every(([g, n]) => st.stock[g] >= n) || used + net > stt.storage || outs.some(([g, n]) => full(g, n))) continue;
      c.timer += dt * stt.eff;
      if (c.timer >= rc.time) {
        c.timer -= rc.time;
        for (const [g, n] of ins) st.stock[g] -= n;
        for (const [g, n] of outs) st.stock[g] += n;
        used += net;
      }
    } else if (c.mod === 'drones') {
      const amt = Math.min(0.6 * dt * stt.eff, stt.storage - used);
      if (amt <= 0) continue;
      let best: GameState['asteroids'][number] | undefined, bd = DRONE_RANGE;
      for (const a of s.asteroids) if (a.sector === st.sector && !full(a.good, 1)) { const d = dist(a.x, a.y, st.x, st.y); if (d < bd) { bd = d; best = a; } }
      if (!best) continue;
      const take = Math.min(amt, best.amount);
      best.amount -= take; st.stock[best.good] += take; used += take; s.stats.mined += take;
      if (best.amount <= 0.01) s.asteroids = s.asteroids.filter(a => a !== best);
    }
  }
  // repair bay: free repairs for the owner's docked ships, paid in metals (NPC ships at charter stations mend on their own)
  if (!charter && hasModule(st, 'repair')) {
    for (const sh of s.ships) {
      if (sh.dockedAt !== st.id || sh.faction !== st.faction) continue;
      const max = shipStats(s, sh).hullMax;
      const heal = Math.min(max - sh.hull, 30 * dt * stt.eff, st.stock.metals * 40);
      if (heal > 0) { sh.hull += heal; st.stock.metals -= heal / 40; }
    }
  }
  // a shipyard turns its stock into new ships for the lawful factions
  if (STATION_TYPES[st.type].shipyard && hasModule(st, 'assembly')) {
    st.buildTimer -= dt;
    if (st.buildTimer <= 0) {
      st.buildTimer = 50;
      if (st.stock.metals >= 30 && st.stock.components >= 12) {
        const sh = spawnNpc(s, st, ['terran', 'colonies']);
        if (sh) { st.stock.metals -= 30; st.stock.components -= 12; sh.dockedAt = st.id; sh.ai = { mode: 'docked', timer: 3, decide: 0 }; }
      }
    }
  }
  // battle damage is patched up once the shooting stops: modules nearest the core first
  if (s.time - (o.hitT ?? -1e9) > 12) {
    let fix = (hasModule(st, 'repair') ? 60 : 20) * dt;
    for (const c of o.cells) {
      if (c.hp == null) continue;
      const max = cellMaxHp(st, c), n = Math.min(fix, max - c.hp);
      c.hp += n; fix -= n;
      if (c.hp >= max - 0.01) delete c.hp;
      if (fix <= 0) break;
    }
  }
  // prices follow how full each good is against what the station wants to hold (charter stations keep their own)
  if (!charter) for (const g of GOOD_IDS) {
    const r = o.trade[g];
    // buying: about market price when full, up to +60% when empty, so an order stays worth filling to the end
    st.target[g] = r?.buy ? Math.max(20, r.limit) : Math.max(50, (r?.keep ?? 0) + 100);
  }
}

/** Every sim step: station turrets track and shoot hostile ships. */
export function stationDefenseTick(s: GameState, dt: number) {
  const g = TURRET_GUNS.heavy, RANGE = 850;
  for (const st of s.stations) {
    if (!st.own) continue;
    const guns = st.own.cells.filter(c => c.built && c.on && c.mod === 'turret');
    if (!guns.length) continue;
    const power = stationStatus(s, st as OwnStation).power;
    for (const c of guns) {
      c.cd = Math.max(0, (c.cd ?? 0) - dt); c.a ??= -Math.PI / 2;
      const p = cellPos(st, c);
      let tgt: Ship | undefined, bd = RANGE;
      for (const o of s.ships) {
        if (o.sector !== st.sector || o.dockedAt != null || o.faction === st.faction) continue;
        const ag = st.own.aggro;
        const threat = hostile(s, st.faction, o.faction) || (o.ai.mode === 'combat' && shipById(s, o.ai.targetId)?.faction === st.faction)
          || (ag?.id === o.id && s.time - ag.t < 30);
        if (!threat) continue;
        const d = dist(p.x, p.y, o.x, o.y); if (d < bd) { bd = d; tgt = o; }
      }
      if (!tgt) continue;
      let lx = tgt.x, ly = tgt.y;
      for (let k = 0; k < 3; k++) { const t = dist(p.x, p.y, lx, ly) / g.speed; lx = tgt.x + tgt.vx * t; ly = tgt.y + tgt.vy * t; }
      const want = Math.atan2(ly - p.y, lx - p.x);
      let da = want - c.a; da = Math.atan2(Math.sin(da), Math.cos(da));
      c.a += Math.max(-g.turn * dt, Math.min(g.turn * dt, da));
      if (Math.abs(da) < 0.08 && c.cd <= 0 && power > 0) {
        c.cd = g.cd * 1.3 / Math.max(0.3, power);
        const sp = c.a + (Math.random() - 0.5) * 0.04;
        const px = p.x + Math.cos(c.a) * 16, py = p.y + Math.sin(c.a) * 16;
        s.projectiles.push({ sector: st.sector, x: px, y: py, vx: Math.cos(sp) * g.speed, vy: Math.sin(sp) * g.speed, dmg: 16, life: RANGE / g.speed, owner: -st.id, faction: st.faction, weapon: g.weapon, target: null });
        fxQueue.push({ kind: 'fire', sector: st.sector, x: px, y: py, weapon: g.weapon, owner: -st.id, turret: true });
      }
    }
  }
}

/** Hourly running costs of every station; returns the total. Also rolls each station's hourly ledger. */
export function chargeStationUpkeep(s: GameState): number {
  let total = 0;
  for (const st of ownedStations(s)) {
    const up = stationStatus(s, st).upkeep;
    const traded = { inc: st.own.fin.inc, exp: st.own.fin.exp };
    total += up; st.own.fin.exp += up;
    if (traded.inc >= 1 || traded.exp >= 1) log(s, `${st.name} this hour: +${fmt(traded.inc)} cr in, −${fmt(traded.exp)} cr out (trade and construction), ${up} cr upkeep.`);
    st.own.fin.lastInc = st.own.fin.inc; st.own.fin.lastExp = st.own.fin.exp;
    st.own.fin.inc = 0; st.own.fin.exp = 0;
  }
  return total;
}

/** The queued module being worked on, and what's holding it up. */
export function constructionState(st: OwnStation): { cell: StationCell; waiting: Partial<Record<Good, number>> } | null {
  const c = st.own.cells.find(x => !x.built); if (!c) return null;
  const waiting: Partial<Record<Good, number>> = {};
  if (!c.paid) for (const [g, n] of Object.entries(STATION_MODULES[c.mod].mats) as [Good, number][]) if (st.stock[g] < n) waiting[g] = Math.ceil(n - st.stock[g]);
  return { cell: c, waiting };
}

// ---------- battle damage ----------
/** Hit points of a module in full repair. Modules still under construction are flimsy. */
export const cellMaxHp = (st: Station, c: StationCell) => STATION_MODULES[c.mod].hull * (isCharter(st) ? CHARTER_HULL : 1) * (c.built ? 1 : 0.4);
export const cellHp = (st: Station, c: StationCell) => Math.min(c.hp ?? Infinity, cellMaxHp(st, c));
/** Structural integrity of the whole station, 0..1. */
export function stationHull(st: Station): number {
  if (!st.own) return 1;
  let hp = 0, max = 0;
  for (const c of st.own.cells) { const m = cellMaxHp(st, c); max += m; hp += Math.max(0, cellHp(st, c)); }
  return max ? hp / max : 1;
}
/** The module whose body covers a world point, if any. */
export function cellAtPoint(st: OwnStation, x: number, y: number): StationCell | undefined {
  const gx = Math.round((x - st.x) / STATION_CELL), gy = Math.round((y - st.y) / STATION_CELL);
  const c = cellAt(st, gx, gy); if (!c) return undefined;
  const h = STATION_CELL * (c.mod === 'core' ? 0.56 : 0.42);
  return Math.abs(x - st.x - gx * STATION_CELL) < h && Math.abs(y - st.y - gy * STATION_CELL) < h ? c : undefined;
}
/** May a shot from this faction hit this station? Only at war, or when it was fired at this very station. */
export const shotHits = (s: GameState, st: Station, faction: FactionId, aimedAt?: number) =>
  st.faction !== faction && (hostile(s, faction, st.faction) || aimedAt === st.id);

/** A shot (or turret round) lands on a module. */
export function hitStation(s: GameState, st: OwnStation, c: StationCell, dmg: number, weapon: WeaponId, attackerId: number, x: number, y: number) {
  const hull = dmg * (WEAPONS[weapon]?.vsHull ?? 1);
  c.hp = cellHp(st, c) - hull;
  st.own.hitT = s.time;
  fxQueue.push({ kind: 'hit', sector: st.sector, x, y, shield: false, owner: attackerId });
  const attacker = shipById(s, attackerId);
  if (attacker && attacker.faction !== st.faction) {
    st.own.aggro = { id: attacker.id, t: s.time };
    // the owner's armed ships nearby turn on the attacker
    for (const o of s.ships) {
      if (o.faction !== st.faction || o.sector !== st.sector || o.dockedAt != null || o.role === 'trader' || o.role === 'miner') continue;
      if (o.faction === 'player' && o.order.type !== 'idle' && o.order.type !== 'patrol' && o.order.type !== 'follow') continue;
      if (dist(o.x, o.y, st.x, st.y) < 2500) o.aggro = { id: attacker.id, t: s.time };
    }
    if (attacker.faction === 'player' && st.faction !== 'player') {
      const f = st.faction as Exclude<FactionId, 'player'>, before = s.rep[f];
      s.rep[f] = Math.max(-100, before - hull * (f === 'syndicate' ? 0.005 : 0.03));
      if (before >= HOSTILE_REP && s.rep[f] < HOSTILE_REP) log(s, `The ${FACTIONS[f].name} now considers you hostile!`, 'bad');
    }
    if (st.faction === 'player' && s.time - (st.own.warnT ?? -1e9) > 30) {
      st.own.warnT = s.time;
      log(s, `${st.name} is under attack by the ${FACTIONS[attacker.faction].short} ${SHIP_CLASSES[attacker.cls].name.toLowerCase()} ${attacker.name}!`, 'bad');
    }
  }
  if (c.hp <= 0) destroyModule(s, st, c, attacker);
}

/** Cells still joined to the core (through finished or unfinished modules alike). */
function connected(cells: StationCell[]): Set<StationCell> {
  const core = cells.find(c => c.mod === 'core');
  const seen = new Set<StationCell>(core ? [core] : []), q = core ? [core] : [];
  while (q.length) {
    const c = q.pop()!;
    for (const [dx, dy] of NEIGHBOURS) {
      const n = cells.find(o => o.x === c.x + dx && o.y === c.y + dy);
      if (n && !seen.has(n)) { seen.add(n); q.push(n); }
    }
  }
  return seen;
}

/** A module is shot away, and with it anything that only hung on through it. Goods the station can no longer
 *  store spill out as a salvageable wreck. Losing the core destroys the station. */
export function destroyModule(s: GameState, st: OwnStation, c: StationCell, killer?: Ship) {
  if (c.mod === 'core') { destroyStation(s, st, killer); return; }
  const rest = st.own.cells.filter(o => o !== c);
  const keep = connected(rest);
  const lost = [c, ...rest.filter(o => !keep.has(o))];
  st.own.cells = rest.filter(o => keep.has(o));
  for (const l of lost) { const p = cellPos(st, l); fxQueue.push({ kind: 'explosion', sector: st.sector, x: p.x, y: p.y, size: 34 }); }
  const over = stored(st) - storageCap(st);
  if (over >= 1) {
    const k = over / stored(st), loot: Cargo = {};
    for (const g of GOOD_IDS) { const n = st.stock[g] * k; st.stock[g] -= n; if (n >= 1) loot[g] = Math.floor(n); }
    const p = cellPos(st, c);
    spawnWreck(s, st.sector, p.x, p.y, `Cargo spilled from ${st.name}`, loot, 0, 900);
  }
  const names = lost.map(l => STATION_MODULES[l.mod].name).join(', ');
  if (st.faction === 'player') log(s, `${st.name} lost its ${names}!`, 'bad');
  else if (killer?.faction === 'player') log(s, `You knocked out the ${names} of ${st.name}.`, 'good');
}

/** The core is gone: the station breaks up into a wreck, ships docked there are cast adrift, and the people
 *  aboard make for the nearest friendly station (or die trying). */
export function destroyStation(s: GameState, st: OwnStation, killer?: Ship) {
  const size = stationSize(st), sec = s.sectors[st.sector].name, f = st.faction;
  for (const c of st.own.cells) { const p = cellPos(st, c); fxQueue.push({ kind: 'explosion', sector: st.sector, x: p.x, y: p.y, size: 40 }); }
  fxQueue.push({ kind: 'explosion', sector: st.sector, x: st.x, y: st.y, size: 150 });
  const loot: Cargo = { metals: randi(30, 80), components: randi(10, 30) };
  for (const g of GOOD_IDS) { const n = Math.floor(st.stock[g] * 0.5); if (n >= 1) loot[g] = (loot[g] ?? 0) + n; }
  spawnWreck(s, st.sector, st.x, st.y, `Ruins of ${st.name}`, loot, randi(2000, 8000), 1800);
  s.stations = s.stations.filter(o => o !== st);
  for (const sh of s.ships) {
    if (sh.dockedAt === st.id) {
      const a = rand(0, Math.PI * 2);
      sh.dockedAt = null; sh.x = st.x + Math.cos(a) * (size + 60); sh.y = st.y + Math.sin(a) * (size + 60); sh.angle = a;
      sh.ai.mode = 'decide';
    }
    const o = sh.order;
    if ((o.type === 'dock' || o.type === 'supply' || o.type === 'siege') && o.stationId === st.id) { sh.order = { type: 'idle' }; sh.ai = { mode: 'decide', timer: 0, decide: 0 }; sh.autopilot = false; }
    if (sh.home === st.id) sh.home = undefined;
  }
  // people on the station: captains always get out, staff only sometimes
  const caps = captainIds(s), haven = nearestFriendlyStation(s, st.sector, st.x, st.y);
  for (const c of s.chars.filter(x => x.stationId === st.id && x.shipId == null)) {
    if (haven && (caps.has(c.id) || Math.random() < 0.5 + c.attrs.dexterity / 60)) {
      c.stationId = haven.id; c.health = Math.max(5, c.health - rand(5, 30));
      log(s, `${c.name} escaped the destruction of ${st.name} and was taken to ${haven.name}.`, 'event');
    } else if (caps.has(c.id)) c.stationId = s.stations[0]?.id ?? null;
    else killChar(s, c, `${c.name} died aboard ${st.name}.`);
  }
  // contracts given by or bound for the station are void
  for (const m of s.missions) if (m.status === 'active' && (m.giver === st.id || m.dest === st.id)) log(s, `Contract void: ${m.title} (${st.name} destroyed).`, 'bad');
  s.missions = s.missions.filter(m => m.giver !== st.id && m.dest !== st.id);

  log(s, `${st.name} (${FACTIONS[f].short}) has been destroyed in ${sec}${killer ? ` by the ${killer.name}` : ''}.`, f === 'player' ? 'bad' : 'event');
  if (killer?.faction === 'player' && f !== 'player') {
    if (f === 'syndicate') {
      s.rep.terran = Math.min(100, s.rep.terran + 6); s.rep.colonies = Math.min(100, s.rep.colonies + 6); s.rep.syndicate = Math.max(-100, s.rep.syndicate - 20);
      const bounty = s.rep.terran >= 0 ? 15000 : 0;
      if (bounty) { s.credits += bounty; s.stats.earned += bounty; log(s, `Directorate bounty for ${st.name}: ${fmt(bounty)} cr.`, 'good'); }
    } else { const rf = f as Exclude<FactionId, 'player'>; s.rep[rf] = Math.max(-100, s.rep[rf] - 40); }
  }
}
