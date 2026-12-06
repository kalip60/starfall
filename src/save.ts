import { buildGalaxy, GameState, modularize, SAVE_VERSION } from './state';

const KEY = 'starfall_save_';
export const SLOTS = ['auto', '1', '2', '3'] as const;
export type Slot = typeof SLOTS[number];

export interface SaveMeta { slot: Slot; savedAt: number; captain: string; credits: number; time: number; version: number }

export function saveGame(s: GameState, slot: Slot, captain: string): boolean {
  try {
    const meta: Omit<SaveMeta, 'slot'> = { savedAt: Date.now(), captain, credits: Math.round(s.credits), time: s.time, version: SAVE_VERSION };
    localStorage.setItem(KEY + slot, JSON.stringify({ meta, state: s }));
    return true;
  } catch (e) {
    console.error('save failed', e);
    return false;
  }
}

export function listSaves(): SaveMeta[] {
  const out: SaveMeta[] = [];
  for (const slot of SLOTS) {
    const raw = localStorage.getItem(KEY + slot);
    if (!raw) continue;
    try { out.push({ slot, ...JSON.parse(raw).meta }); } catch { /* corrupt */ }
  }
  return out;
}

export function loadGame(slot: Slot): GameState | null {
  const raw = localStorage.getItem(KEY + slot);
  if (!raw) return null;
  try {
    const s = JSON.parse(raw).state as GameState;
    return migrate(s);
  } catch (e) {
    console.error('load failed', e);
    return null;
  }
}

/** Save versioning: upgrade older saves in place. */
function migrate(s: GameState): GameState {
  if (!s.version) s.version = 1;
  s.missions ??= [];
  // v2: the single three-sector system grew into a galaxy of jump-linked systems
  if (s.version < 2) { buildGalaxy(s); s.version = 2; }
  // v3: every station is built from modules, the factions' original stations included
  if (s.version < 3) { for (const st of s.stations) modularize(st); s.version = 3; }
  return s;
}
