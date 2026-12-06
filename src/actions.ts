// Player actions that change the game world. The UI and keyboard call these through Ctl.act, so in co-op
// a guest's actions travel to the host and run there, as that guest (see asPilot).
import { Good, ModuleId, Role, ShipClass, StationModuleId, WeaponId } from './data';
import {
  boardShip, buyFromStation, buyModule, buyShip, buyWeapon, captainIds, charById, dismiss, hire, hostile, isCrewed,
  isOtherPilotShip, ownedShips, pilotName, playerChar, playerShip, repairShip, respawnPilot, sellToStation, setOrder, shipById,
  stationById, transferCrew, tryDock, undockPlayer,
} from './sim';
import { dist, GameState, Ship, Station } from './state';
import { abandonMission, acceptMission } from './missions';
import { assignFleet, disbandFleet, fleetById, fleetMembers, renameFleet } from './fleets';
import {
  assembleShip, assignStaff, demolishModule, foundStation, hireStaff, isOwned, orderModule, rushModule, setManager,
  setPriceAdj, setTradeRule, stationLoad, stationUnload, toggleModule,
} from './stations';

/** Actions that change the shared world (as opposed to camera, menus and other local UI). */
export const GAME_ACTS = new Set([
  'manual', 'respawn', 'dock', 'undock', 'buy', 'sell', 'buyship', 'module', 'weapon', 'repair', 'repairother', 'hire', 'dismiss',
  'board', 'orderone', 'fleet', 'fleet-attack', 'fleet-siege', 'ap-follow', 'ap-attack', 'ap-siege', 'ap-dock', 'ap-goto', 'ap-sector',
  'order', 'orders', 'fl-order', 'fl-assign', 'fl-rename', 'fl-disband', 'role', 'xfer', 'm-accept', 'm-abandon',
  'st-found', 'st-build', 'st-demolish', 'st-toggle', 'st-rush', 'st-rule', 'st-price', 'st-staff', 'st-manager', 'st-hire',
  'st-load', 'st-unload', 'st-ship', 'st-rename',
]);

/** Apply one action for the current player. Returns a message for the player, or null. */
export function gameAction(s: GameState, act: string, arg: string, x = ''): string | null {
  if (s.gameOver) return null;
  const ps = playerShip(s);
  const dockSt = stationById(s, ps?.dockedAt ?? playerChar(s)?.stationId);
  const mine = (sh: Ship) => !isOtherPilotShip(s, sh.id);
  const busy = (sh: Ship) => `${pilotName(s, sh.id)} is in command of the ${sh.name}.`;
  /** Of these ship ids, the ones this player may give orders to: owned, not their own ship, not flown by someone else. */
  const commandable = (ids: number[]) => ids.map(id => shipById(s, id))
    .filter((sh): sh is Ship => !!sh && sh.faction === 'player' && sh.id !== s.playerShipId && mine(sh));
  switch (act) {
    case 'manual': if (ps) { ps.autopilot = false; ps.order = { type: 'idle' }; } return null;
    case 'respawn': return respawnPilot(s);
    case 'dock': return tryDock(s);
    case 'undock': undockPlayer(s); return null;
    case 'buy': case 'sell': {
      if (!ps || !dockSt) return null;
      const [g, q] = arg.split(':') as [Good, string];
      const n = act === 'buy' ? buyFromStation(s, ps, dockSt, g, q === 'max' ? 1e9 : 10) : sellToStation(s, ps, dockSt, g, q === 'all' ? 1e9 : 10);
      return n ? null : act === 'buy' ? 'Cannot buy (no credits, cargo space or stock).' : 'Station cannot take more.';
    }
    case 'buyship': return dockSt ? buyShip(s, dockSt, arg as ShipClass) : null;
    case 'module': return ps ? buyModule(s, ps, arg as ModuleId) : null;
    case 'weapon': return ps ? buyWeapon(s, ps, arg as WeaponId) : null;
    case 'repair': return ps ? repairShip(s, ps) : null;
    case 'repairother': { const sh = shipById(s, +arg); return sh ? repairShip(s, sh) : null; }
    case 'hire': {
      const to = shipById(s, +x);
      if (to && !mine(to)) return busy(to);
      return dockSt && to ? hire(s, dockSt, +arg, to) : null;
    }
    case 'dismiss': { const ch = charById(s, +arg); if (ch) dismiss(s, ch); return null; }
    case 'board': { const sh = shipById(s, +arg); return sh ? boardShip(s, sh) : null; }
    case 'orderone': {
      const sh = shipById(s, +arg.split(':')[0]);
      if (sh && !mine(sh)) return busy(sh);
      if (sh && ps) setOrder(s, sh, { type: 'follow', id: ps.id });
      return null;
    }
    case 'fleet': for (const sh of ownedShips(s)) if (sh.id !== s.playerShipId && mine(sh)) applyOrder(s, sh, arg); return null;
    // bulk order for a roster selection: arg is the ship ids (comma separated), x the order
    case 'orders': return orderShips(s, commandable(arg.split(',').map(Number)), x);
    // fleets: 'fl-order' arg fleet id, x the order; 'fl-assign' arg ship ids, x a fleet id / 'new' / 'key:N' / 'none'
    case 'fl-order': { const f = fleetById(s, +arg); return f ? orderShips(s, commandable(fleetMembers(s, f).map(sh => sh.id)), x) : null; }
    case 'fl-assign': return assignFleet(s, commandable(arg.split(',').map(Number)), x);
    case 'fl-rename': renameFleet(s, +arg, x); return null;
    case 'fl-disband': disbandFleet(s, +arg); return null;
    case 'fleet-attack': for (const sh of ownedShips(s)) if (sh.id !== s.playerShipId && mine(sh)) setOrder(s, sh, { type: 'attack', id: +arg }); return null;
    case 'fleet-siege': for (const sh of ownedShips(s)) if (sh.id !== s.playerShipId && mine(sh)) setOrder(s, sh, { type: 'siege', stationId: +arg }); return null;
    case 'ap-siege': if (ps) { autoUndock(s); setOrder(s, ps, { type: 'siege', stationId: +arg }); } return null;
    case 'ap-follow': if (ps) { autoUndock(s); setOrder(s, ps, { type: 'follow', id: +arg }); } return null;
    case 'ap-attack': if (ps) { autoUndock(s); setOrder(s, ps, { type: 'attack', id: +arg }); } return null;
    case 'ap-dock': if (ps) { autoUndock(s); setOrder(s, ps, { type: 'dock', stationId: +arg }); } return null;
    case 'ap-goto': if (ps) { const [sec, gx, gy] = arg.split(':').map(Number); autoUndock(s); setOrder(s, ps, { type: 'goto', sector: sec, x: gx, y: gy }); } return null;
    case 'ap-sector': if (ps) { autoUndock(s); setOrder(s, ps, { type: 'goto', sector: +arg, x: 0, y: 0 }); } return null;
    // <select> changes: arg is the ship / character, x the chosen value
    case 'order': { const sh = shipById(s, +arg); if (!sh) return null; if (!mine(sh)) return busy(sh); return applyOrder(s, sh, x); }
    case 'role': {
      const ch = charById(s, +arg); if (!ch) return null;
      if (ch.id !== s.playerCharId && captainIds(s).has(ch.id)) return `${ch.name} is another player's captain.`;
      ch.role = x as Role; return null;
    }
    case 'm-accept': return acceptMission(s, +arg, dockSt);
    case 'm-abandon': return abandonMission(s, +arg);
    case 'xfer': { const ch = charById(s, +arg); const to = shipById(s, +x); return ch && to ? transferCrew(s, ch, to) : null; }
    // ---- your stations: arg starts with the station id ----
    case 'st-found': return foundStation(s, ps, arg);
    case 'st-build': { const [id, cx, cy, mod] = arg.split(':'); return orderModule(s, stationById(s, +id), +cx, +cy, mod as StationModuleId); }
    case 'st-demolish': case 'st-toggle': case 'st-rush': {
      const [id, cx, cy] = arg.split(':').map(Number); const st = stationById(s, id);
      return act === 'st-demolish' ? demolishModule(s, st, cx, cy) : act === 'st-toggle' ? toggleModule(s, st, cx, cy) : rushModule(s, st, cx, cy);
    }
    case 'st-rule': { const [id, g, field] = arg.split(':'); return setTradeRule(s, stationById(s, +id), g as Good, field, x); }
    case 'st-price': { const [id, side] = arg.split(':'); return setPriceAdj(s, stationById(s, +id), side, x); }
    case 'st-staff': return assignStaff(s, charById(s, +arg), stationById(s, +x));
    case 'st-manager': return setManager(s, stationById(s, +arg), +x);
    case 'st-hire': { const [id, idx] = arg.split(':').map(Number); return hireStaff(s, stationById(s, id), idx); }
    case 'st-ship': { const [id, cls] = arg.split(':'); return assembleShip(s, stationById(s, +id), cls as ShipClass); }
    case 'st-rename': { const st = stationById(s, +arg); if (isOwned(st)) st.name = x.replace(/[<>]/g, '').trim().slice(0, 28) || st.name; return null; }
    case 'st-load': case 'st-unload': {
      if (!ps || !isOwned(dockSt) || ps.dockedAt !== dockSt.id) return null;
      const [g, q] = arg.split(':') as [Good, string];
      const n = act === 'st-load' ? stationLoad(s, ps, dockSt, g, q === 'all' ? 1e9 : 10) : stationUnload(s, ps, dockSt, g, q === 'all' ? 1e9 : 10);
      return n ? null : act === 'st-load' ? 'Nothing to load (or your hold is full).' : 'Station storage is full: build a Cargo Bay.';
    }
  }
  return null;
}

/** Give several ships one order; one message if some of them cannot act on it. */
function orderShips(s: GameState, ships: Ship[], v: string): string | null {
  if (!v) return null;
  let uncrewed = 0;
  for (const sh of ships) { applyOrder(s, sh, v); if (!isCrewed(s, sh)) uncrewed++; }
  const n = ships.length;
  return uncrewed ? `${uncrewed} of ${n} ship${n === 1 ? '' : 's'} ha${uncrewed === 1 ? 's' : 've'} no crew — hire someone at a station.` : null;
}

function autoUndock(s: GameState) { const ps = playerShip(s); if (ps?.dockedAt != null) undockPlayer(s); }

function applyOrder(s: GameState, sh: Ship, v: string): string | null {
  const ps = playerShip(s);
  if (v === 'follow') { if (ps) setOrder(s, sh, { type: 'follow', id: ps.id }); }
  else if (v === 'dock') {
    let best: Station | undefined, bd = Infinity;
    for (const st of s.stations) { if (hostile(s, 'player', st.faction)) continue; const d = st.sector === sh.sector ? dist(sh.x, sh.y, st.x, st.y) : 1e6; if (d < bd) { bd = d; best = st; } }
    if (best) setOrder(s, sh, { type: 'dock', stationId: best.id });
  } else if (v.startsWith('attack:')) {
    const t = shipById(s, +v.slice(7));
    if (t && hostile(s, 'player', t.faction)) setOrder(s, sh, { type: 'attack', id: t.id });
  } else if (v.startsWith('supply:')) {
    const st = stationById(s, +v.slice(7));
    if (!isOwned(st)) return 'Not your station.';
    setOrder(s, sh, { type: 'supply', stationId: st.id });
  } else if (v === 'idle' || v === 'mine' || v === 'trade' || v === 'patrol') setOrder(s, sh, { type: v } as Ship['order']);
  if (sh.faction === 'player' && !isCrewed(s, sh)) return `${sh.name} has no crew — hire someone at a station.`;
  return null;
}
