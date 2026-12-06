// Texture loading for the SVG art in public/assets.
// Every world sprite is an SVG drawn in world units (1 SVG unit = 1 world unit at scale 1),
// rasterised at a higher resolution so it stays crisp when zoomed in.
// "*_trim" / white FX textures are tinted at runtime (faction colour, weapon colour, ore colour).
// Hulls, turrets, stations, asteroids and wrecks also get light maps (see lighting.ts) for world-fixed shading.
import { Assets, Texture } from 'pixi.js';
import { ShipClass, StationType, TurretKind } from './data';
import { buildLightMaps, LightMaps } from './lighting';

const BASE = import.meta.env.BASE_URL + 'assets/';

export const SHIP_ART: ShipClass[] = ['fighter', 'corvette', 'miner', 'freighter', 'frigate', 'battleship'];
export const TURRET_ART: TurretKind[] = ['light', 'heavy', 'battery'];
export const STATION_ART: StationType[] = ['outpost', 'refinery', 'hub', 'shipyard'];
export const ASTEROID_VARIANTS = 4;
export const WRECK_VARIANTS = 3;
export const PLANET_VARIANTS = 3;

const manifest: [key: string, path: string, resolution: number][] = [
  ...SHIP_ART.flatMap(c => [[`ship_${c}`, `ships/${c}.svg`, 4], [`ship_${c}_trim`, `ships/${c}_trim.svg`, 4]] as [string, string, number][]),
  ...TURRET_ART.flatMap(k => [[`turret_${k}`, `ships/turret_${k}.svg`, 5], [`turret_${k}_trim`, `ships/turret_${k}_trim.svg`, 5]] as [string, string, number][]),
  ...STATION_ART.flatMap(t => [[`station_${t}`, `stations/${t}.svg`, 2.5], [`station_${t}_trim`, `stations/${t}_trim.svg`, 2.5]] as [string, string, number][]),
  ...Array.from({ length: ASTEROID_VARIANTS }, (_, i) => [[`asteroid_${i + 1}`, `world/asteroid_${i + 1}.svg`, 4], [`asteroid_${i + 1}_ore`, `world/asteroid_${i + 1}_ore.svg`, 4]] as [string, string, number][]).flat(),
  ...Array.from({ length: WRECK_VARIANTS }, (_, i) => [`wreck_${i + 1}`, `world/wreck_${i + 1}.svg`, 3] as [string, string, number]),
  ...Array.from({ length: PLANET_VARIANTS }, (_, i) => [`planet_${i}`, `world/planet_${i}.svg`, 2] as [string, string, number]),
  ['gate', 'world/gate.svg', 3],
  ['gate_vortex', 'world/gate_vortex.svg', 3],
  ['nebula', 'world/nebula.svg', 1],
  ...(['laser', 'slug', 'missile', 'flame', 'glow', 'spark', 'smoke', 'shockwave', 'beam', 'shield', 'star'] as const)
    .map(n => [`fx_${n}`, `fx/${n}.svg`, n === 'missile' || n === 'slug' || n === 'laser' ? 4 : 2] as [string, string, number]),
];

/** Lit art: [texture key, bevel width in world units, relief from painted detail]. */
const LIT: [key: string, bevel: number, detail: number][] = [
  ['ship_fighter', 2.2, 1], ['ship_corvette', 2.6, 1], ['ship_miner', 2.8, 1], ['ship_freighter', 2.6, 1.2], ['ship_frigate', 3.2, 1], ['ship_battleship', 4.2, 1],
  ['turret_light', 1.1, 0.8], ['turret_heavy', 1.4, 0.8], ['turret_battery', 1.8, 0.8],
  ...STATION_ART.map(t => [`station_${t}`, 6.5, 1.4] as [string, number, number]),
  ...Array.from({ length: ASTEROID_VARIANTS }, (_, i) => [`asteroid_${i + 1}`, 5, 1.6] as [string, number, number]),
  ...Array.from({ length: WRECK_VARIANTS }, (_, i) => [`wreck_${i + 1}`, 2.4, 1] as [string, number, number]),
];

const textures = new Map<string, Texture>();
const lights = new Map<string, LightMaps>();

export async function loadAssets(onProgress?: (p: number) => void) {
  let done = 0; const total = manifest.length + LIT.length;
  const paths = new Map(manifest.map(([k, p, r]) => [k, [p, r] as const]));
  await Promise.all([
    ...manifest.map(async ([key, path, resolution]) => {
      const tex = await Assets.load<Texture>({ alias: key, src: BASE + path, data: { resolution } });
      textures.set(key, tex);
      onProgress?.(++done / total);
    }),
    ...LIT.map(async ([key, bevel, detail]) => {
      const [path, resolution] = paths.get(key)!;
      lights.set(key, await buildLightMaps(BASE + path, resolution, bevel, detail));
      onProgress?.(++done / total);
    }),
  ]);
}

export function tex(key: string): Texture {
  const t = textures.get(key);
  if (!t) throw new Error(`Missing texture: ${key}`);
  return t;
}
export function lightMaps(key: string): LightMaps {
  const l = lights.get(key);
  if (!l) throw new Error(`Missing light maps: ${key}`);
  return l;
}

/** URL of a goods icon, for DOM UI. */
export const goodIcon = (good: string) => `${BASE}icons/${good}.svg`;
