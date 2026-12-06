// World-fixed lighting for rotating sprites.
// At load, each lit SVG is rasterised and turned into a height map (silhouette bevel + painted detail).
// Its surface normals are split into four one-sided layers (+x, -x, +y, -y in the art's own frame).
// Diffuse light is linear in the normal, so blending those layers by the light direction in the sprite's
// frame gives correct highlights and shadows at any rotation: the light stays put while the ship turns.
import { CanvasSource, Container, Sprite, Texture } from 'pixi.js';

/** Direction the light comes from, in world space: upper left, as from the sector's star. */
export const LIGHT_ANGLE = -2.3;
const HIGHLIGHT = 1.05, SHADOW = 0.9;

export interface LightMaps { px: Texture; nx: Texture; py: Texture; ny: Texture }

function boxBlur(src: Float32Array, w: number, h: number, r: number) {
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h), n = r * 2 + 1;
  for (let y = 0; y < h; y++) {
    let acc = 0; const row = y * w;
    for (let x = -r; x <= r; x++) acc += src[row + Math.min(w - 1, Math.max(0, x))];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = acc / n;
      acc += src[row + Math.min(w - 1, x + r + 1)] - src[row + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let y = -r; y <= r; y++) acc += tmp[Math.min(h - 1, Math.max(0, y)) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = acc / n;
      acc += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
    }
  }
  return out;
}
const blur = (a: Float32Array, w: number, h: number, r: number) => boxBlur(boxBlur(a, w, h, r), w, h, r);

/**
 * @param bevel  world units over which the silhouette rounds off (bigger = rounder, softer body)
 * @param detail how strongly painted light/dark detail reads as raised/recessed relief
 */
export async function buildLightMaps(url: string, resolution: number, bevel: number, detail = 1): Promise<LightMaps> {
  const img = new Image(); img.src = url; await img.decode();
  const w = Math.ceil(img.naturalWidth * resolution), h = Math.ceil(img.naturalHeight * resolution);
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  const cx = cv.getContext('2d', { willReadFrequently: true })!;
  cx.drawImage(img, 0, 0, w, h);
  const px = cx.getImageData(0, 0, w, h).data;
  const A = new Float32Array(w * h), L = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    A[i] = px[i * 4 + 3] / 255;
    L[i] = (px[i * 4] * 0.3 + px[i * 4 + 1] * 0.59 + px[i * 4 + 2] * 0.11) / 255 * A[i];
  }
  const r1 = Math.max(1, Math.round(bevel * resolution * 0.5)), r2 = Math.max(1, Math.round(bevel * resolution * 2.4));
  const b1 = blur(A, w, h, r1), b2 = blur(A, w, h, r2), lum = blur(L, w, h, Math.max(1, Math.round(resolution * 0.3)));
  const H = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) H[i] = b1[i] * 0.45 + b2[i] * 0.55 + lum[i] * 0.13 * detail;
  // slope scale: one bevel width of rise should tilt the surface about 45°
  const k = bevel * resolution * 0.9;
  const layers = [0, 1, 2, 3].map(() => new ImageData(w, h));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x; const a = A[i]; if (a <= 0.01) continue;
    const gx = (H[y * w + Math.min(w - 1, x + 1)] - H[y * w + Math.max(0, x - 1)]) * 0.5 * k;
    const gy = (H[Math.min(h - 1, y + 1) * w + x] - H[Math.max(0, y - 1) * w + x]) * 0.5 * k;
    const inv = 1 / Math.hypot(gx, gy, 1);
    const nx = -gx * inv, ny = -gy * inv;
    const vals = [Math.max(0, nx), Math.max(0, -nx), Math.max(0, ny), Math.max(0, -ny)];
    for (let l = 0; l < 4; l++) {
      const d = layers[l].data, o = i * 4;
      d[o] = d[o + 1] = d[o + 2] = 255; d[o + 3] = Math.min(255, vals[l] * a * 255 * 1.9);
    }
  }
  const tex = (im: ImageData) => {
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    c.getContext('2d')!.putImageData(im, 0, 0);
    return new Texture({ source: new CanvasSource({ resource: c, resolution }) });
  };
  const [tpx, tnx, tpy, tny] = layers.map(tex);
  return { px: tpx, nx: tnx, py: tpy, ny: tny };
}

/** Four light/shade sprites to stack over a sprite drawn from the same art. Call `update` with the world rotation. */
export class LightRig extends Container {
  private hiX: Sprite; private hiY: Sprite; private shX: Sprite; private shY: Sprite;
  private last = NaN;
  constructor(private maps: LightMaps, private strength = 1) {
    super();
    const mk = (blend: 'add' | 'normal', tint: number) => { const s = new Sprite(maps.px); s.anchor.set(0.5); s.blendMode = blend; s.tint = tint; this.addChild(s); return s; };
    this.shX = mk('normal', 0x000000); this.shY = mk('normal', 0x000000);
    this.hiX = mk('add', 0xfff4e0); this.hiY = mk('add', 0xfff4e0);
  }
  update(worldRotation: number) {
    if (Math.abs(worldRotation - this.last) < 0.004) return;
    this.last = worldRotation;
    const a = LIGHT_ANGLE - worldRotation, lx = Math.cos(a), ly = Math.sin(a), m = this.maps, k = this.strength;
    this.hiX.texture = lx >= 0 ? m.px : m.nx; this.hiX.alpha = Math.abs(lx) * HIGHLIGHT * k;
    this.shX.texture = lx >= 0 ? m.nx : m.px; this.shX.alpha = Math.abs(lx) * SHADOW * k;
    this.hiY.texture = ly >= 0 ? m.py : m.ny; this.hiY.alpha = Math.abs(ly) * HIGHLIGHT * k;
    this.shY.texture = ly >= 0 ? m.ny : m.py; this.shY.alpha = Math.abs(ly) * SHADOW * k;
  }
}
