// Named fleets: groups of your ships with a number key (1-9) and one order for the whole group.
// Fleets are shared world state (co-op players see the same fleets); which ones are folded or selected is local UI.
import { ownedShips } from './sim';
import { Fleet, GameState, Ship } from './state';

export const MAX_FLEETS = 9;
const NAMES = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot', 'Golf', 'Hotel', 'India'];

export const fleetsOf = (s: GameState): Fleet[] => (s.fleets ?? []).slice().sort((a, b) => a.key - b.key);
export const fleetById = (s: GameState, id: number | null | undefined) => id == null ? undefined : s.fleets?.find(f => f.id === id);
export const fleetByKey = (s: GameState, key: number) => s.fleets?.find(f => f.key === key);

/** Your ships in a fleet (the ship you are flying stays out of the list). */
export function fleetMembers(s: GameState, f: Fleet): Ship[] {
  return ownedShips(s).filter(sh => sh.fleetId === f.id && sh.id !== s.playerShipId);
}

function newFleet(s: GameState, key?: number): Fleet | string {
  const fleets = s.fleets ??= [];
  if (key == null) {
    for (let k = 1; k <= MAX_FLEETS; k++) if (!fleets.some(f => f.key === k)) { key = k; break; }
    if (key == null) return `You can have at most ${MAX_FLEETS} fleets.`;
  }
  const f: Fleet = { id: s.nextId++, key, name: `${NAMES[key - 1]} Fleet` };
  fleets.push(f);
  return f;
}

/**
 * Put ships in a fleet. target: a fleet id, 'new' (next free number), 'key:N' (fleet N, made if missing) or 'none'.
 * Returns a message for the player, or null.
 */
export function assignFleet(s: GameState, ships: Ship[], target: string): string | null {
  if (!ships.length) return null;
  let f: Fleet | undefined;
  if (target === 'none') f = undefined;
  else if (target === 'new') { const r = newFleet(s); if (typeof r === 'string') return r; f = r; }
  else if (target.startsWith('key:')) {
    const key = +target.slice(4); if (!(key >= 1 && key <= MAX_FLEETS)) return null;
    f = fleetByKey(s, key);
    if (!f) { const r = newFleet(s, key); if (typeof r === 'string') return r; f = r; }
  } else { f = fleetById(s, +target); if (!f) return 'That fleet no longer exists.'; }
  for (const sh of ships) sh.fleetId = f?.id ?? null;
  pruneFleets(s);
  return null;
}

/** Drop fleets nobody is in any more (ships sold, destroyed, or moved to another fleet). */
export function pruneFleets(s: GameState) {
  if (!s.fleets?.length) return;
  const used = new Set(s.ships.filter(sh => sh.faction === 'player').map(sh => sh.fleetId));
  s.fleets = s.fleets.filter(f => used.has(f.id));
}

export function renameFleet(s: GameState, id: number, name: string) {
  const f = fleetById(s, id); if (!f) return;
  f.name = name.replace(/[<>]/g, '').trim().slice(0, 24) || f.name;
}

export function disbandFleet(s: GameState, id: number) {
  for (const sh of s.ships) if (sh.fleetId === id) sh.fleetId = null;
  s.fleets = (s.fleets ?? []).filter(f => f.id !== id);
}
