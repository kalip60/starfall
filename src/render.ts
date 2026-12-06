import { Application, Container, Graphics, Sprite, Text, Texture } from 'pixi.js';
import { BoomStyle, FACTIONS, GOODS, SHIP_CLASSES, SHIP_FX, STATION_CELL, STATION_MODULES, STATION_TYPES, ShipClass, StationModuleId, TURRETS, WEAPONS } from './data';
import { GameState, Ship, Station } from './state';
import { isModular, OwnStation, stationSize } from './stations';
import { firingSolution, Fx, isOtherPilotShip, pilotName, playerChar, playerShip, shipStats } from './sim';
import { ASTEROID_VARIANTS, lightMaps, loadAssets, PLANET_VARIANTS, tex, WRECK_VARIANTS } from './assets';
import { LightRig } from './lighting';
import { activeMissions, missionTarget } from './missions';

export type Selection = { kind: 'ship' | 'station' | 'asteroid' | 'wreck' | 'gate'; id: number } | null;

/** Engine nozzles per hull, in the ship SVG's coordinates: [x, y, plume scale]. */
const ENGINES: Record<ShipClass, [number, number, number][]> = {
  fighter: [[-16, -3, 0.35], [-16, 3, 0.35]],
  corvette: [[-23, -11, 0.4], [-23, 11, 0.4], [-24, 0, 0.55]],
  miner: [[-27, -8, 0.5], [-27, 8, 0.5]],
  freighter: [[-32, -5.5, 0.55], [-32, 5.5, 0.55]],
  frigate: [[-43, -12.5, 0.55], [-43, 12.5, 0.55], [-45, 0, 0.8]],
  battleship: [[-96, -24.5, 1.15], [-97, -8, 1.05], [-97, 8, 1.05], [-96, 24.5, 1.15]],
};
const EXPLOSION_FIRE = [0xffd27a, 0xff8a3d, 0xff5a3d, 0xffffff];
/** Station art is drawn so that radius 80 in the SVG equals STATION_TYPES[t].size 80. */
const STATION_ART_RADIUS = 80;

function seeded(seed: number) { let x = Math.sin(seed) * 10000; return () => { x = Math.sin(x * 12.9898 + 78.233) * 43758.5453; return x - Math.floor(x); }; }
function brighten(c: number, f: number) {
  const ch = (v: number) => Math.min(255, Math.round(v * f));
  return ch((c >> 16) & 255) << 16 | ch((c >> 8) & 255) << 8 | ch(c & 255);
}

type PKind = 'glow' | 'spark' | 'smoke' | 'ring';
interface Particle { x: number; y: number; vx: number; vy: number; life: number; max: number; color: number; size: number; kind: PKind; grow: number; rot: number; sector: number }

/** Reusable sprites, reset every frame. */
class SpritePool {
  private items: Sprite[] = [];
  private used = 0;
  constructor(public layer: Container) {}
  begin() { this.used = 0; }
  get(texture: Texture) {
    let sp = this.items[this.used];
    if (!sp) { sp = new Sprite(texture); sp.anchor.set(0.5); this.items.push(sp); this.layer.addChild(sp); }
    sp.texture = texture; sp.anchor.set(0.5); sp.blendMode = 'inherit'; sp.visible = true; sp.alpha = 1; sp.rotation = 0; sp.tint = 0xffffff; sp.scale.set(1);
    this.used++;
    return sp;
  }
  end() { for (let i = this.used; i < this.items.length; i++) this.items[i].visible = false; }
}

interface ShipView { root: Container; flames: { sp: Sprite; glow: Sprite; s: number; x: number; y: number }[]; shield: Sprite; rig: LightRig; turrets: { c: Container; rig: LightRig; a: number }[] }

export class Renderer {
  app = new Application();
  stars: Container[] = [];
  nebula = new Container();
  world = new Container();
  staticLayer = new Container();
  /** Player-built stations: redrawn whenever a station's layout changes (see ownSig). */
  ownLayer = new Container();
  private ownSig = '';
  private ownAnim: { stId: number; x: number; y: number; kind: 'turret' | 'drones' | 'build'; obj: Container | Graphics }[] = [];
  dynLayer = new Container();
  smokeLayer = new Container();
  fxLayer = new Container();
  overlay = new Graphics();
  /** Name tags over the other co-op players' ships, by ship id. */
  private nameLayer = new Container();
  private nameTags = new Map<number, { tag: Text; text: string }>();
  smokePool = new SpritePool(this.smokeLayer);
  fxPool = new SpritePool(this.fxLayer);
  cam = { x: 0, y: 0, zoom: 0.8 };
  /** The system being drawn: always the one the player's ship (or, stranded, the player) is in. Nothing from
   *  any other system is built or drawn. */
  viewSector = 0;
  builtSector = -1;
  sprites = new Map<string, Container>();
  shipViews = new Map<number, ShipView>();
  shieldFlash = new Map<number, number>();
  /** Ship poses before the latest sim step, for smoothing between fixed 30 Hz sim steps. */
  private prevPose = new Map<number, { x: number; y: number; a: number; sector: number }>();
  /** 0..1: how far this render frame is between the previous sim step and the current one. */
  private alpha = 1;
  snapshot(s: GameState) {
    this.prevPose.clear();
    for (const sh of s.ships) this.prevPose.set(sh.id, { x: sh.x, y: sh.y, a: sh.angle, sector: sh.sector });
  }
  /**
   * Co-op guest: ship poses from recent host snapshots, stamped with host sim time. Guests draw the world a little
   * in the past (remoteT) so there is nearly always a snapshot on each side to blend between, which hides network
   * jitter instead of showing it as stutter.
   */
  private history: { t: number; poses: Map<number, { x: number; y: number; vx: number; vy: number; a: number; sector: number }> }[] = [];
  /** Host sim time a guest is drawing, or null when drawing the local sim (single player / host). */
  private remoteT: number | null = null;
  /** Guest: a snapshot arrived. */
  record(s: GameState) {
    const poses = new Map<number, { x: number; y: number; vx: number; vy: number; a: number; sector: number }>();
    for (const sh of s.ships) poses.set(sh.id, { x: sh.x, y: sh.y, vx: sh.vx, vy: sh.vy, a: sh.angle, sector: sh.sector });
    const h = this.history, last = h[h.length - 1];
    if (last && s.time <= last.t) {
      if (s.time < last.t - 1) h.length = 0; // host time jumped back (a load): start over
      else { last.poses = poses; return; }
    }
    h.push({ t: s.time, poses });
    while (h.length > 2 && h[1].t < s.time - 1.5) h.shift();
  }
  setRemoteTime(t: number | null) { this.remoteT = t; }
  private remotePose(sh: { id: number; x: number; y: number; angle: number; sector: number }) {
    const h = this.history, T = this.remoteT!;
    const fallback = { x: sh.x, y: sh.y, a: sh.angle };
    if (!h.length) return fallback;
    let i = h.length - 1;
    while (i > 0 && h[i].t > T) i--;
    const a = h[i].poses.get(sh.id), bSnap = h[i + 1], b = bSnap?.poses.get(sh.id);
    if (!a) return b ? { x: b.x, y: b.y, a: b.a } : fallback;
    if (!b || T <= h[i].t) {
      // past the newest snapshot (it is late): coast along its velocity briefly rather than freeze
      const e = Math.max(0, Math.min(0.12, T - h[i].t));
      return { x: a.x + a.vx * e, y: a.y + a.vy * e, a: a.a };
    }
    if (a.sector !== b.sector || Math.abs(b.x - a.x) + Math.abs(b.y - a.y) > 600) return { x: b.x, y: b.y, a: b.a };
    const k = Math.max(0, Math.min(1, (T - h[i].t) / (bSnap.t - h[i].t)));
    let da = b.a - a.a; da = Math.atan2(Math.sin(da), Math.cos(da));
    return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, a: a.a + da * k };
  }
  /** Seconds to rewind projectiles (from their latest known position) so they line up with the drawn ships. */
  private projBack(s: GameState, simDt: number) {
    if (this.remoteT == null) return (1 - this.alpha) * simDt;
    return Math.max(-0.12, Math.min(0.5, s.time - this.remoteT));
  }
  /** Interpolated render pose of a ship. */
  pose(sh: { id: number; x: number; y: number; angle: number; sector: number }) {
    if (this.remoteT != null) return this.remotePose(sh);
    const p = this.prevPose.get(sh.id), k = this.alpha;
    if (!p || p.sector !== sh.sector || Math.abs(sh.x - p.x) + Math.abs(sh.y - p.y) > 400) return { x: sh.x, y: sh.y, a: sh.angle };
    let da = sh.angle - p.a; da = Math.atan2(Math.sin(da), Math.cos(da));
    return { x: p.x + (sh.x - p.x) * k, y: p.y + (sh.y - p.y) * k, a: p.a + da * k };
  }
  vortices: Sprite[] = [];
  hubs: Container[] = [];
  /** Station bodies and their light rigs (hubs spin, so rigs update every frame). */
  stationRigs: { body: Container; rig: LightRig }[] = [];
  particles: Particle[] = [];

  async init(parent: HTMLElement) {
    await this.app.init({ resizeTo: window, background: '#03050b', antialias: true, autoDensity: true, resolution: window.devicePixelRatio || 1 });
    parent.appendChild(this.app.canvas);
    await loadAssets();
    this.app.stage.addChild(this.nebula);
    for (let i = 0; i < 3; i++) {
      const layer = new Container(); const g = new Graphics();
      const rnd = seeded(i + 1);
      for (let k = 0; k < 420; k++) {
        const b = 0.25 + rnd() * 0.6;
        g.circle((rnd() - 0.5) * 5600, (rnd() - 0.5) * 5600, 0.5 + rnd() * (i + 0.6)).fill({ color: 0xffffff, alpha: b * (0.4 + i * 0.25) });
      }
      layer.addChild(g);
      // a handful of bright, coloured stars with a glow
      const tints = [0xffffff, 0xbfdcff, 0xffe6b0, 0xffc4c4];
      for (let k = 0; k < 14 + i * 10; k++) {
        const st = new Sprite(tex('fx_star')); st.anchor.set(0.5);
        st.position.set((rnd() - 0.5) * 5600, (rnd() - 0.5) * 5600);
        st.scale.set(0.25 + rnd() * (0.3 + i * 0.25)); st.tint = tints[k % tints.length]; st.alpha = 0.5 + rnd() * 0.5;
        st.blendMode = 'add'; layer.addChild(st);
      }
      this.stars.push(layer); this.app.stage.addChild(layer);
    }
    this.fxLayer.blendMode = 'add';
    this.world.addChild(this.staticLayer, this.ownLayer, this.dynLayer, this.smokeLayer, this.fxLayer, this.overlay, this.nameLayer);
    this.app.stage.addChild(this.world);
  }

  screenToWorld(sx: number, sy: number) {
    const w = this.app.screen.width, h = this.app.screen.height;
    return { x: (sx - w / 2) / this.cam.zoom + this.cam.x, y: (sy - h / 2) / this.cam.zoom + this.cam.y };
  }

  private buildSector(s: GameState) {
    this.staticLayer.removeChildren().forEach(c => c.destroy({ children: true }));
    this.ownLayer.removeChildren().forEach(c => c.destroy({ children: true }));
    this.ownSig = ''; this.ownAnim = [];
    for (const [k, v] of this.sprites) { v.destroy({ children: true }); this.sprites.delete(k); }
    this.shipViews.clear(); this.shieldFlash.clear(); this.vortices = []; this.hubs = []; this.stationRigs = [];
    // effects left over from the system we just left
    this.particles = []; this.pending = []; this.shake = 0; this.fxPool.begin(); this.fxPool.end(); this.smokePool.begin(); this.smokePool.end();
    this.dynLayer.removeChildren();
    this.nebula.removeChildren().forEach(c => c.destroy());
    const sec = s.sectors[this.viewSector];
    const rnd = seeded(sec.id * 7 + 3);

    // nebula clouds tinted with the sector colour, plus a backdrop planet
    const cloudTint = brighten(sec.hue, 2.4);
    for (let i = 0; i < 9; i++) {
      const n = new Sprite(tex('nebula')); n.anchor.set(0.5);
      n.position.set((rnd() - 0.5) * 3200, (rnd() - 0.5) * 3200);
      n.scale.set(2.5 + rnd() * 3.5); n.rotation = rnd() * Math.PI * 2;
      n.tint = cloudTint; n.alpha = 0.35 + rnd() * 0.3; n.blendMode = 'add';
      this.nebula.addChild(n);
    }
    const planet = new Sprite(tex(`planet_${sec.id % PLANET_VARIANTS}`)); planet.anchor.set(0.5);
    const [px, py] = [[720, -440], [-780, -500], [660, 540]][sec.id % 3];
    planet.position.set(px, py); planet.scale.set(0.9 + (sec.id % 2) * 0.3); planet.alpha = 0.78;
    this.nebula.addChild(planet);

    // boundary
    const b = new Graphics();
    b.circle(0, 0, 3300).stroke({ width: 3, color: 0x223344, alpha: 0.5 });
    this.staticLayer.addChild(b);
    // asteroid field dust
    for (const f of sec.fields) {
      const d = new Sprite(tex('fx_glow')); d.anchor.set(0.5); d.position.set(f.x, f.y);
      d.scale.set((f.r + 140) / 32); d.tint = GOODS[f.goods[0]].color; d.alpha = 0.08;
      this.staticLayer.addChild(d);
    }
    // gates
    for (const gate of sec.gates) {
      const c = new Container(); c.position.set(gate.x, gate.y);
      const v = new Sprite(tex('gate_vortex')); v.anchor.set(0.5); v.blendMode = 'add';
      const frame = new Sprite(tex('gate')); frame.anchor.set(0.5);
      const t = new Text({ text: `JUMP GATE → ${s.sectors[gate.to].name}`, style: { fill: 0x9fd4ff, fontSize: 18, fontFamily: 'Consolas, monospace' } });
      t.anchor.set(0.5); t.y = 95;
      c.addChild(v, frame, t);
      this.vortices.push(v);
      this.staticLayer.addChild(c);
    }
    // stations
    for (const st of s.stations.filter(x => x.sector === sec.id && !x.own)) {
      const c = new Container(); c.position.set(st.x, st.y);
      const col = FACTIONS[st.faction].color, size = STATION_TYPES[st.type].size;
      const body = new Container(); body.scale.set(size / STATION_ART_RADIUS);
      const hull = new Sprite(tex(`station_${st.type}`)); hull.anchor.set(0.5);
      const trim = new Sprite(tex(`station_${st.type}_trim`)); trim.anchor.set(0.5); trim.tint = col;
      const rig = new LightRig(lightMaps(`station_${st.type}`), 0.9);
      body.addChild(hull, trim, rig);
      body.rotation = (st.id * 1.37) % (Math.PI * 2);
      rig.update(body.rotation); this.stationRigs.push({ body, rig });
      if (st.type === 'hub') this.hubs.push(body);
      const t = new Text({ text: st.name, style: { fill: col, fontSize: 17, fontFamily: 'Consolas, monospace', fontWeight: 'bold', dropShadow: { color: 0x000000, blur: 3, distance: 0, alpha: 1 } } });
      t.anchor.set(0.5); t.y = size + 30;
      const t2 = new Text({ text: `${STATION_TYPES[st.type].name} · ${FACTIONS[st.faction].short}`, style: { fill: 0x8899aa, fontSize: 13, fontFamily: 'Consolas, monospace' } });
      t2.anchor.set(0.5); t2.y = size + 50;
      c.addChild(body, t, t2);
      this.staticLayer.addChild(c);
    }
    this.builtSector = this.viewSector;
  }

  private getSprite(key: string, make: () => Container) {
    let sp = this.sprites.get(key);
    if (!sp) { sp = make(); this.sprites.set(key, sp); this.dynLayer.addChild(sp); }
    return sp;
  }

  private makeShipView(ship: Ship): ShipView {
    const root = new Container();
    const plume = SHIP_FX[ship.cls].plume;
    const flames = ENGINES[ship.cls].map(([x, y, s]) => {
      const sp = new Sprite(tex('fx_flame')); sp.anchor.set(1, 0.5); sp.position.set(x, y);
      sp.scale.set(s); sp.tint = plume; sp.blendMode = 'add';
      const glow = new Sprite(tex('fx_glow')); glow.anchor.set(0.5); glow.position.set(x, y);
      glow.scale.set(s * 0.5); glow.tint = plume; glow.blendMode = 'add';
      root.addChild(sp, glow);
      return { sp, glow, s, x, y };
    });
    const hull = new Sprite(tex(`ship_${ship.cls}`)); hull.anchor.set(0.5);
    const trim = new Sprite(tex(`ship_${ship.cls}_trim`)); trim.anchor.set(0.5); trim.tint = FACTIONS[ship.faction].color;
    const rig = new LightRig(lightMaps(`ship_${ship.cls}`));
    const turrets = TURRETS[ship.cls].map((m, i) => {
      const c = new Container(); c.position.set(m.x, m.y);
      const a = ship.turrets?.[i]?.a ?? m.rest; c.rotation = a;
      const body = new Sprite(tex(`turret_${m.kind}`)); body.anchor.set(0.5);
      const tt = new Sprite(tex(`turret_${m.kind}_trim`)); tt.anchor.set(0.5); tt.tint = FACTIONS[ship.faction].color;
      const tr = new LightRig(lightMaps(`turret_${m.kind}`));
      c.addChild(body, tt, tr);
      return { c, rig: tr, a };
    });
    const shield = new Sprite(tex('fx_shield')); shield.anchor.set(0.5); shield.tint = 0x6fc8ff; shield.blendMode = 'add'; shield.alpha = 0;
    shield.scale.set((SHIP_CLASSES[ship.cls].size * 1.6) / 64);
    root.addChild(hull, trim, rig, ...turrets.map(t => t.c), shield);
    return { root, flames, shield, rig, turrets };
  }

  private emit(p: Omit<Particle, 'grow' | 'rot'> & Partial<Pick<Particle, 'grow' | 'rot'>>) {
    this.particles.push({ grow: 0, rot: Math.random() * Math.PI * 2, ...p });
  }

  render(s: GameState, dt: number, sel: Selection, mouseWorld: { x: number; y: number }, events: Fx[], alpha = 1, simDt = 1 / 30) {
    this.alpha = Math.max(0, Math.min(1, alpha));
    const ps = playerShip(s);
    const pc = playerChar(s);
    // the camera is locked to the player's ship (or the station a stranded captain is waiting at)
    if (ps) { this.viewSector = ps.sector; const pp = this.pose(ps); this.cam.x = pp.x; this.cam.y = pp.y; }
    else if (pc?.stationId != null) { const st = s.stations.find(x => x.id === pc.stationId); if (st) { this.viewSector = st.sector; this.cam.x = st.x; this.cam.y = st.y; } }
    if (this.builtSector !== this.viewSector) this.buildSector(s);
    this.updateOwnStations(s);

    const W = this.app.screen.width, H = this.app.screen.height, z = this.cam.zoom;
    this.world.scale.set(z);
    this.shake = Math.max(0, this.shake - dt * Math.max(12, this.shake * 3));
    const shx = (Math.random() - 0.5) * 2 * this.shake, shy = (Math.random() - 0.5) * 2 * this.shake;
    this.world.position.set(W / 2 - (this.cam.x + shx) * z, H / 2 - (this.cam.y + shy) * z);
    this.stars.forEach((l, i) => { const f = 0.08 + i * 0.12; l.position.set(W / 2 - this.cam.x * f, H / 2 - this.cam.y * f); });
    this.nebula.position.set(W / 2 - this.cam.x * 0.04, H / 2 - this.cam.y * 0.04);

    // static animation
    for (const v of this.vortices) { v.rotation -= dt * 0.8; v.alpha = 0.75 + Math.sin(s.time * 3) * 0.2; }
    for (const h of this.hubs) h.rotation += dt * 0.04;
    for (const r of this.stationRigs) r.rig.update(r.body.rotation);

    const seen = new Set<string>();
    const sector = this.viewSector;
    // asteroids
    for (const a of s.asteroids) {
      if (a.sector !== sector) continue;
      const key = 'a' + a.id; seen.add(key);
      const sp = this.getSprite(key, () => {
        const c = new Container();
        const v = (Math.floor(a.seed) % ASTEROID_VARIANTS) + 1;
        const rock = new Sprite(tex(`asteroid_${v}`)); rock.anchor.set(0.5);
        const ore = new Sprite(tex(`asteroid_${v}_ore`)); ore.anchor.set(0.5); ore.tint = GOODS[a.good].color;
        const rig = new LightRig(lightMaps(`asteroid_${v}`), 0.85); rig.label = 'rig';
        c.addChild(rock, rig, ore); c.position.set(a.x, a.y); c.rotation = a.seed;
        return c;
      });
      sp.scale.set((10 + Math.sqrt(a.amount) * 1.5) / 20);
      sp.rotation += dt * 0.05 * ((a.seed % 2) - 0.5);
      (sp.getChildByLabel('rig') as LightRig).update(sp.rotation);
    }
    // wrecks
    for (const w of s.wrecks) {
      if (w.sector !== sector) continue;
      const key = 'w' + w.id; seen.add(key);
      this.getSprite(key, () => {
        const c = new Container();
        const wv = (Math.floor(w.seed) % WRECK_VARIANTS) + 1;
        const body = new Sprite(tex(`wreck_${wv}`)); body.anchor.set(0.5);
        const rig = new LightRig(lightMaps(`wreck_${wv}`)); rig.update(w.seed);
        const blink = new Sprite(tex('fx_glow')); blink.anchor.set(0.5); blink.scale.set(0.35); blink.tint = 0xffb347; blink.blendMode = 'add'; blink.label = 'blink';
        c.addChild(body, rig, blink); c.position.set(w.x, w.y); c.rotation = w.seed;
        return c;
      }).getChildByLabel('blink')!.alpha = (Math.sin(s.time * 4 + w.seed) + 1) / 2;
    }
    // ships
    for (const ship of s.ships) {
      if (ship.sector !== sector || ship.dockedAt != null) continue;
      const key = 's' + ship.id; seen.add(key);
      let view = this.shipViews.get(ship.id);
      if (!view || !this.sprites.has(key)) { const v = this.makeShipView(ship); view = v; this.shipViews.set(ship.id, v); this.getSprite(key, () => v.root); }
      const pp = this.pose(ship); view.root.position.set(pp.x, pp.y); view.root.rotation = pp.a;
      view.rig.update(pp.a);
      view.turrets.forEach((t, i) => {
        const want = ship.turrets?.[i]?.a ?? t.a;
        const d = Math.atan2(Math.sin(want - t.a), Math.cos(want - t.a));
        t.a += d * Math.min(1, dt * 18);
        t.c.rotation = t.a; t.rig.update(pp.a + t.a);
      });
      const on = ship.thrust > 0, fx = SHIP_FX[ship.cls];
      const c = Math.cos(pp.a), sn = Math.sin(pp.a);
      view.flames.forEach((f, i) => {
        // small hulls flicker fast and ragged; capital engines throb slowly and steadily
        const flick = 0.85 + Math.sin(s.time * fx.flicker + i * 1.7) * 0.12 + Math.random() * (fx.flicker / 200);
        f.sp.scale.set(f.s * (on ? flick : 0.22), f.s * (on ? 1 : 0.6));
        f.sp.alpha = on ? 0.95 : 0.5;
        f.glow.scale.set(f.s * (on ? 0.55 + flick * 0.2 : 0.3)); f.glow.alpha = on ? 0.9 : 0.45;
        if (!on || fx.exhaust === 'none') return;
        const wx = pp.x + (f.x - 6 * f.s) * c - f.y * sn, wy = pp.y + (f.x - 6 * f.s) * sn + f.y * c;
        const bx = -c * 60 * f.s, by = -sn * 60 * f.s;
        if (fx.exhaust === 'smoke' && Math.random() < dt * 14)
          this.emit({ x: wx, y: wy, vx: ship.vx * 0.6 + bx, vy: ship.vy * 0.6 + by, life: 1, max: 1, color: 0x58524c, size: 5 * f.s + 3, kind: 'smoke', grow: 2.2, sector });
        else if (fx.exhaust === 'sparks' && Math.random() < dt * 22)
          this.emit({ x: wx, y: wy, vx: ship.vx * 0.8 + bx * 2 + (Math.random() - 0.5) * 30, vy: ship.vy * 0.8 + by * 2 + (Math.random() - 0.5) * 30, life: 0.45, max: 0.45, color: fx.plume, size: 3 + f.s * 3, kind: 'glow', sector });
      });
      const sf = Math.max(0, (this.shieldFlash.get(ship.id) ?? 0) - dt * 2.5);
      this.shieldFlash.set(ship.id, sf);
      view.shield.alpha = sf;
    }
    for (const [k, v] of this.sprites) if (!seen.has(k)) {
      v.destroy({ children: true }); this.sprites.delete(k);
      if (k[0] === 's') { this.shipViews.delete(+k.slice(1)); this.shieldFlash.delete(+k.slice(1)); }
    }

    // ---------- fx sprites ----------
    this.fxPool.begin(); this.smokePool.begin();
    // mining / salvage beams
    for (const ship of s.ships) {
      if (ship.sector !== sector || ship.dockedAt != null) continue;
      const tgt = ship.miningId != null ? s.asteroids.find(x => x.id === ship.miningId) : ship.salvageId != null ? s.wrecks.find(x => x.id === ship.salvageId) : undefined;
      if (!tgt) continue;
      const col = ship.miningId != null ? 0xffa64d : 0x7dff9a;
      const tx = tgt.x + (Math.random() - 0.5) * 6, ty = tgt.y + (Math.random() - 0.5) * 6;
      const sp0 = this.pose(ship);
      const d = Math.hypot(tx - sp0.x, ty - sp0.y);
      const beam = this.fxPool.get(tex('fx_beam')); beam.anchor.set(0, 0.5);
      beam.position.set(sp0.x, sp0.y); beam.rotation = Math.atan2(ty - sp0.y, tx - sp0.x);
      beam.scale.set(d / 64, 0.45 + Math.random() * 0.25); beam.tint = col; beam.alpha = 0.9;
      const hit = this.fxPool.get(tex('fx_glow')); hit.position.set(tx, ty); hit.scale.set(0.5 + Math.random() * 0.3); hit.tint = col;
      if (Math.random() < dt * 25) this.emit({ x: tx, y: ty, vx: (Math.random() - 0.5) * 90, vy: (Math.random() - 0.5) * 90, life: 0.4, max: 0.4, color: col, size: 3, kind: 'spark', sector });
    }
    // projectiles
    for (const p of s.projectiles) {
      if (p.sector !== sector) continue;
      const w = WEAPONS[p.weapon];
      const ang = Math.atan2(p.vy, p.vx);
      const back = this.projBack(s, simDt), px = p.x - p.vx * back, py = p.y - p.vy * back;
      if (p.weapon === 'missile') {
        const tr = this.fxPool.get(tex('fx_glow')); tr.position.set(px - Math.cos(ang) * 9, py - Math.sin(ang) * 9); tr.scale.set(0.3 + Math.random() * 0.1); tr.tint = 0xffb060;
        const m = this.fxPool.get(tex('fx_missile')); m.anchor.set(0.5); m.position.set(px, py); m.rotation = ang; m.blendMode = 'normal';
        if (Math.random() < dt * 30) this.emit({ x: px - Math.cos(ang) * 10, y: py - Math.sin(ang) * 10, vx: 0, vy: 0, life: 0.8, max: 0.8, color: 0x9a9a9a, size: 6, kind: 'smoke', grow: 1.5, sector });
      } else if (p.weapon === 'plasma') {
        // a writhing ball of plasma with a long tail, shedding sparks
        const halo = this.fxPool.get(tex('fx_glow')); halo.position.set(px, py); halo.scale.set(0.9 + Math.random() * 0.25); halo.tint = w.color; halo.alpha = 0.85;
        const tail = this.fxPool.get(tex('fx_laser')); tail.position.set(px, py); tail.rotation = ang; tail.tint = w.color; tail.scale.set(2.6, 3.2);
        const core = this.fxPool.get(tex('fx_glow')); core.position.set(px, py); core.scale.set(0.35); core.tint = 0xffffff;
        if (Math.random() < dt * 40) this.emit({ x: px, y: py, vx: (Math.random() - 0.5) * 70 + p.vx * 0.1, vy: (Math.random() - 0.5) * 70 + p.vy * 0.1, life: 0.35, max: 0.35, color: w.color, size: 4, kind: 'spark', sector });
      } else {
        const sp = this.fxPool.get(tex(p.weapon === 'cannon' ? 'fx_slug' : 'fx_laser'));
        sp.position.set(px, py); sp.rotation = ang; sp.tint = w.color;
        if (p.weapon === 'heavy_laser') sp.scale.set(1.3, 1.7);
      }
    }
    // particles
    for (const p of this.particles) {
      p.life -= dt; p.x += p.vx * dt; p.y += p.vy * dt; p.vx *= 1 - dt * 1.5; p.vy *= 1 - dt * 1.5;
      if (p.sector !== sector || p.life <= 0) continue;
      const k = p.life / p.max, age = 1 - k;
      if (p.kind === 'smoke') {
        const sp = this.smokePool.get(tex('fx_smoke'));
        sp.position.set(p.x, p.y); sp.rotation = p.rot + age; sp.tint = p.color; sp.alpha = k * 0.55;
        sp.scale.set((p.size * (1 + age * p.grow)) / 32);
      } else if (p.kind === 'ring') {
        const sp = this.fxPool.get(tex('fx_shockwave'));
        sp.position.set(p.x, p.y); sp.tint = p.color; sp.alpha = k;
        sp.scale.set((p.size * (1 + age * p.grow)) / 64);
      } else if (p.kind === 'spark') {
        const sp = this.fxPool.get(tex('fx_spark'));
        sp.position.set(p.x, p.y); sp.rotation = p.rot; sp.tint = p.color; sp.alpha = k;
        sp.scale.set((p.size * (0.4 + k * 0.6)) / 16);
      } else {
        const sp = this.fxPool.get(tex('fx_glow'));
        sp.position.set(p.x, p.y); sp.tint = p.color; sp.alpha = k;
        sp.scale.set((p.size * (1 + age * p.grow)) / 32);
      }
    }
    this.particles = this.particles.filter(p => p.life > 0);
    this.fxPool.end(); this.smokePool.end();

    // ---------- overlay (UI-ish markers) ----------
    const o = this.overlay; o.clear();
    const inv = 1 / z;
    for (const ship of s.ships) {
      if (ship.sector !== sector || ship.dockedAt != null) continue;
      const size = SHIP_CLASSES[ship.cls].size;
      const { x: sx, y: sy } = this.pose(ship);
      const st = shipStats(s, ship);
      const isSel = sel?.kind === 'ship' && sel.id === ship.id;
      if (ship.shield < st.shieldMax - 1 || ship.hull < st.hullMax - 1 || isSel || ship.faction === 'player') {
        const bw = Math.max(30, size * 2), by = sy + size + 10;
        o.rect(sx - bw / 2, by, bw, 3 * inv + 1).fill({ color: 0x000000, alpha: 0.6 });
        o.rect(sx - bw / 2, by, bw * Math.max(0, ship.shield / st.shieldMax), 3 * inv + 1).fill(0x4fb8ff);
        o.rect(sx - bw / 2, by + 4 * inv + 1, bw, 3 * inv + 1).fill({ color: 0x000000, alpha: 0.6 });
        o.rect(sx - bw / 2, by + 4 * inv + 1, bw * Math.max(0, ship.hull / st.hullMax), 3 * inv + 1).fill(ship.hull / st.hullMax > 0.35 ? 0x7be37b : 0xff6b4a);
      }
      if (ship.id === s.playerShipId) o.circle(sx, sy, size + 8).stroke({ width: 1.5 * inv, color: 0x4fd1ff, alpha: 0.5 });
    }
    // name tags over the other players' ships: pilot on top, ship name below
    const tagged = new Set<number>();
    for (const ship of s.ships) {
      if (ship.sector !== sector || ship.dockedAt != null || !isOtherPilotShip(s, ship.id)) continue;
      const who = pilotName(s, ship.id);
      const text = who ? `${who}\n${ship.name}` : ship.name;
      let nt = this.nameTags.get(ship.id);
      if (!nt) {
        const tag = new Text({ text, style: { fill: 0x9fe7ff, fontSize: 14, fontFamily: 'Consolas, monospace', fontWeight: 'bold', align: 'center', lineHeight: 17, dropShadow: { color: 0x000000, blur: 3, distance: 0, alpha: 1 } } });
        tag.anchor.set(0.5, 1);
        nt = { tag, text }; this.nameTags.set(ship.id, nt); this.nameLayer.addChild(tag);
      } else if (nt.text !== text) { nt.tag.text = text; nt.text = text; }
      const { x: sx, y: sy } = this.pose(ship);
      nt.tag.position.set(sx, sy - SHIP_CLASSES[ship.cls].size - 8 * inv);
      nt.tag.scale.set(inv);
      tagged.add(ship.id);
    }
    for (const [id, nt] of this.nameTags) if (!tagged.has(id)) { nt.tag.destroy(); this.nameTags.delete(id); }
    // selection
    if (sel) {
      const pos = this.selPos(s, sel);
      if (pos && pos.sector === sector) {
        const r = pos.r + 12, L = r * 0.45, c = 0xffe066;
        for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
          o.moveTo(pos.x + sx * r, pos.y + sy * (r - L)).lineTo(pos.x + sx * r, pos.y + sy * r).lineTo(pos.x + sx * (r - L), pos.y + sy * r).stroke({ width: 2 * inv, color: c });
        }
        if (ps && ps.sector === sector && ps.dockedAt == null) o.moveTo(this.pose(ps).x, this.pose(ps).y).lineTo(pos.x, pos.y).stroke({ width: inv, color: c, alpha: 0.25 });
      }
      // lead marker: where to shoot so unguided rounds meet the selected ship
      const tgt = sel.kind === 'ship' ? s.ships.find(x => x.id === sel.id) : undefined;
      const w = ps ? WEAPONS[ps.weapon] : undefined;
      if (ps && tgt && w && !w.homing && ps.dockedAt == null && tgt.dockedAt == null && tgt.sector === sector && ps.sector === sector && tgt.faction !== ps.faction) {
        const sol = firingSolution(s, ps, tgt);
        // shift by the interpolation offset so the marker moves smoothly with the drawn ship
        const tp = this.pose(tgt), lx = sol.lead.x + tp.x - tgt.x, ly = sol.lead.y + tp.y - tgt.y;
        const good = sol.inCone && sol.inRange;
        const col = good ? 0x7be37b : sol.inRange ? 0xffe066 : 0xff6b4a;
        const r = 9 * inv + 3;
        o.moveTo(tp.x, tp.y).lineTo(lx, ly).stroke({ width: inv, color: col, alpha: 0.35 });
        o.moveTo(lx, ly - r).lineTo(lx + r, ly).lineTo(lx, ly + r).lineTo(lx - r, ly).closePath().stroke({ width: 2 * inv, color: col, alpha: 0.95 });
        o.circle(lx, ly, 2 * inv).fill({ color: col, alpha: 0.95 });
      }
    }
    // contract objectives: a pulsing amber diamond on each target in view
    const pulse = 1 + Math.sin(s.time * 4) * 0.08;
    for (const m of activeMissions(s)) {
      const t = missionTarget(s, m);
      if (!t || t.sector !== sector) continue;
      let { x, y } = t, r = 40;
      if (t.kind === 'ship') { const sh = s.ships.find(o => o.id === t.id); if (!sh || sh.dockedAt != null) continue; ({ x, y } = this.pose(sh)); r = SHIP_CLASSES[sh.cls].size + 22; }
      else if (t.kind === 'station') { const st = s.stations.find(o => o.id === t.id); r = (st ? stationSize(st) : 60) + 26; }
      r *= pulse;
      o.moveTo(x, y - r).lineTo(x + r, y).lineTo(x, y + r).lineTo(x - r, y).closePath().stroke({ width: 1.5 * inv, color: 0xffd166, alpha: 0.75 });
      if (ps && ps.sector === sector && ps.dockedAt == null) o.moveTo(this.pose(ps).x, this.pose(ps).y).lineTo(x, y).stroke({ width: inv, color: 0xffd166, alpha: 0.15 });
    }
    // autopilot destination
    if (ps && ps.autopilot && ps.dockedAt == null) o.circle(this.pose(ps).x, this.pose(ps).y, 4 * inv).fill(0x4fd1ff);
    void mouseWorld;

    // ---------- fx events → particles ----------
    for (const e of events) {
      if (e.sector !== sector) continue; // other systems aren't drawn
      if (e.kind === 'explosion') {
        this.explode(e.x, e.y, e.size, e.sector, e.cls ? SHIP_FX[e.cls].boom : 'standard', e.cls);
      } else if (e.kind === 'hit') {
        if (e.shield) {
          for (const sh of s.ships) if (sh.sector === e.sector && Math.abs(sh.x - e.x) < 1 && Math.abs(sh.y - e.y) < 1) { this.shieldFlash.set(sh.id, 0.9); break; }
        }
        // spread the impact over the hull: big ships take hits all along their length
        const r = e.cls ? SHIP_CLASSES[e.cls].size * 0.6 : 8;
        const hx = e.x + (Math.random() - 0.5) * r, hy = e.y + (Math.random() - 0.5) * r;
        const big = e.weapon === 'plasma' ? 2.2 : 1;
        const col = e.shield ? 0x6fc8ff : e.weapon === 'plasma' ? 0x8dff6a : 0xffb36b;
        this.emit({ x: hx, y: hy, vx: 0, vy: 0, life: 0.2 * big, max: 0.2 * big, color: col, size: 10 * big, kind: 'glow', sector: e.sector });
        if (big > 1) this.emit({ x: hx, y: hy, vx: 0, vy: 0, life: 0.35, max: 0.35, color: col, size: 12, kind: 'ring', grow: 3, sector: e.sector });
        for (let i = 0; i < 6 * big; i++) {
          const a = Math.random() * Math.PI * 2, sp = 40 + Math.random() * 140 * big;
          this.emit({ x: hx + (Math.random() - 0.5) * 16, y: hy + (Math.random() - 0.5) * 16, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 0.3, max: 0.3, color: col, size: 4, kind: 'spark', sector: e.sector });
        }
      } else if (e.kind === 'jump') {
        const k = e.cls ? Math.max(0.6, SHIP_CLASSES[e.cls].size / 22) : 1;
        this.emit({ x: e.x, y: e.y, vx: 0, vy: 0, life: 0.7 * Math.sqrt(k), max: 0.7 * Math.sqrt(k), color: 0x9fd4ff, size: 30 * k, kind: 'ring', grow: 5, sector: e.sector });
        this.emit({ x: e.x, y: e.y, vx: 0, vy: 0, life: 0.5, max: 0.5, color: 0xdff2ff, size: 60 * k, kind: 'glow', grow: 0.5, sector: e.sector });
        if (e.cls && k > 2) { // capital jumps tear a second, slower rift
          this.emit({ x: e.x, y: e.y, vx: 0, vy: 0, life: 1.4, max: 1.4, color: SHIP_FX[e.cls].plume, size: 40 * k, kind: 'ring', grow: 3, sector: e.sector });
          this.shakeAt(e.x, e.y, 6);
        }
      } else if (e.kind === 'fire') {
        const sh = s.ships.find(x => x.id === e.owner);
        const col = WEAPONS[e.weapon].color;
        if (e.turret) {
          const big = e.weapon === 'cannon' && e.cls === 'battleship';
          this.emit({ x: e.x, y: e.y, vx: sh?.vx ?? 0, vy: sh?.vy ?? 0, life: big ? 0.14 : 0.08, max: big ? 0.14 : 0.08, color: col, size: big ? 12 : 5, kind: 'glow', sector: e.sector });
          if (big) this.emit({ x: e.x, y: e.y, vx: (sh?.vx ?? 0) * 0.5, vy: (sh?.vy ?? 0) * 0.5, life: 0.8, max: 0.8, color: 0x6a6460, size: 6, kind: 'smoke', grow: 2, sector: e.sector });
        } else if (sh) {
          const d = SHIP_CLASSES[sh.cls], nose = d.size, k = Math.max(0.7, Math.sqrt(nose / 18));
          const mx = sh.x + Math.cos(sh.angle) * nose, my = sh.y + Math.sin(sh.angle) * nose;
          this.emit({ x: mx, y: my, vx: sh.vx, vy: sh.vy, life: 0.1 * k, max: 0.1 * k, color: col, size: 8 * k, kind: 'glow', sector: e.sector });
          if (e.weapon === 'plasma') {
            this.emit({ x: mx, y: my, vx: sh.vx, vy: sh.vy, life: 0.4, max: 0.4, color: col, size: 14 * k, kind: 'ring', grow: 2.5, sector: e.sector });
            for (let i = 0; i < 10; i++) {
              const a = sh.angle + (Math.random() - 0.5) * 1.4, sp = 80 + Math.random() * 160;
              this.emit({ x: mx, y: my, vx: sh.vx + Math.cos(a) * sp, vy: sh.vy + Math.sin(a) * sp, life: 0.35, max: 0.35, color: col, size: 4, kind: 'spark', sector: e.sector });
            }
            if (sh.id === s.playerShipId) this.shake = Math.max(this.shake, 5);
          }
        }
      }
    }
    // secondary blasts queued by chain / capital explosions
    for (const b of this.pending) b.t -= dt;
    for (const b of this.pending.filter(b => b.t <= 0)) {
      if (b.sector !== sector) continue;
      this.blast(b.x, b.y, b.size, b.sector);
      if (b.reactor != null) {
        // a capital ship's reactor: blue-white shockwaves on top of the final fireball
        const { x, y, size: sz } = b;
        this.emit({ x, y, vx: 0, vy: 0, life: 1.6, max: 1.6, color: b.reactor, size: sz * 1.2, kind: 'ring', grow: 6, sector });
        this.emit({ x, y, vx: 0, vy: 0, life: 1.1, max: 1.1, color: 0xffffff, size: sz * 0.8, kind: 'ring', grow: 8, sector });
        this.emit({ x, y, vx: 0, vy: 0, life: 1.2, max: 1.2, color: b.reactor, size: sz * 3.5, kind: 'glow', grow: 0.4, sector });
        this.shakeAt(x, y, 26);
      } else this.shakeAt(b.x, b.y, b.size / 6);
    }
    this.pending = this.pending.filter(b => b.t > 0);
    if (this.particles.length > 1800) this.particles.splice(0, this.particles.length - 1800);
  }

  /** Delayed secondary explosions (chain reactions on frigates and battleships). */
  private pending: { t: number; x: number; y: number; size: number; sector: number; reactor?: number }[] = [];
  /** Camera shake in world units, decaying each frame. */
  private shake = 0;
  private shakeAt(x: number, y: number, amount: number) {
    const d = Math.hypot(x - this.cam.x, y - this.cam.y);
    if (d < 1800) this.shake = Math.max(this.shake, amount * (1 - d / 1800));
  }

  /** One fireball: flash, fire, shockwave ring, sparks and smoke. */
  private blast(x: number, y: number, sz: number, sector: number, opts: { flash?: number; ring?: number; sparks?: number; smoke?: number; sparkCols?: number[]; smokeCol?: number; fire?: number } = {}) {
    const { flash = 1, ring = 0xffd27a, sparks = 1, smoke = 1, sparkCols = EXPLOSION_FIRE, smokeCol = 0x6a6460, fire = 0xff8a3d } = opts;
    this.emit({ x, y, vx: 0, vy: 0, life: 0.35, max: 0.35, color: 0xffffff, size: sz * 3 * flash, kind: 'glow', grow: 0.6, sector });
    this.emit({ x, y, vx: 0, vy: 0, life: 0.9, max: 0.9, color: fire, size: sz * 2.2, kind: 'glow', grow: 0.8, sector });
    this.emit({ x, y, vx: 0, vy: 0, life: 0.7, max: 0.7, color: ring, size: sz * 1.2, kind: 'ring', grow: 4, sector });
    for (let i = 0; i < (24 + sz) * sparks; i++) {
      const a = Math.random() * Math.PI * 2, sp = Math.random() * (80 + sz * 8);
      this.emit({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 0.5 + Math.random() * 0.9, max: 1.4, color: sparkCols[i % sparkCols.length], size: 3 + Math.random() * sz * 0.35, kind: 'spark', sector });
    }
    for (let i = 0; i < (6 + sz / 3) * smoke; i++) {
      const a = Math.random() * Math.PI * 2, sp = Math.random() * (20 + sz * 2);
      this.emit({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 1.5 + Math.random() * 1.2, max: 2.7, color: smokeCol, size: sz * 0.6, kind: 'smoke', grow: 2, sector });
    }
  }

  /** A ship's death, styled by its hull class (SHIP_FX[cls].boom). */
  private explode(x: number, y: number, sz: number, sector: number, style: BoomStyle, cls?: ShipClass) {
    const rnd = (r: number) => (Math.random() - 0.5) * 2 * r;
    switch (style) {
      case 'pop': // fighter: one quick white-hot flash, little smoke
        this.blast(x, y, sz, sector, { flash: 1.3, ring: 0xffffff, sparks: 0.7, smoke: 0.4, sparkCols: [0xffffff, 0xfff0c0, 0x9fe8ff] });
        break;
      case 'rocky': // miner: dirty brown smoke and ore-coloured chunks from the hoppers
        this.blast(x, y, sz, sector, { smoke: 1.8, smokeCol: 0x6e5a44, sparkCols: [0xb08060, 0xffa64d, 0x9aa7b8, 0xffd27a] });
        for (let i = 0; i < 14; i++) {
          const a = Math.random() * Math.PI * 2, sp = 30 + Math.random() * 90;
          this.emit({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 2 + Math.random(), max: 3, color: 0x8a6a4a, size: 4 + Math.random() * 4, kind: 'smoke', grow: 0.3, sector });
        }
        break;
      case 'cargo': // freighter: the hold bursts in every colour of trade goods, then cooks off
        this.blast(x, y, sz, sector, { smoke: 1.4, sparks: 1.3, sparkCols: [0xb08060, 0xaee6ff, 0xffe28a, 0xc78bff, 0x7dffb0, 0x6fd3ff, 0xffd27a] });
        for (let i = 0; i < 3; i++) this.pending.push({ t: 0.35 + i * 0.25, x: x + rnd(sz), y: y + rnd(sz), size: sz * 0.4, sector });
        break;
      case 'chain': // frigate: magazines go one after another
        this.blast(x, y, sz, sector);
        for (let i = 0; i < 3; i++) this.pending.push({ t: 0.3 + i * 0.3, x: x + rnd(sz * 0.9), y: y + rnd(sz * 0.9), size: sz * 0.6, sector });
        this.shakeAt(x, y, 8);
        break;
      case 'capital': { // battleship: a rolling chain down the hull, then the reactor lets go
        const plume = cls ? SHIP_FX[cls].plume : 0xbff4ff;
        this.blast(x, y, sz * 0.5, sector, { sparks: 0.6 });
        for (let i = 0; i < 7; i++) this.pending.push({ t: 0.15 + i * 0.25, x: x + rnd(sz), y: y + rnd(sz * 0.5), size: sz * (0.35 + Math.random() * 0.2), sector });
        this.pending.push({ t: 2, x, y, size: sz * 1.4, sector, reactor: plume });
        this.shakeAt(x, y, 10);
        break;
      }
      default:
        this.blast(x, y, sz, sector);
    }
  }

  selPos(s: GameState, sel: NonNullable<Selection>): { x: number; y: number; r: number; sector: number } | null {
    if (sel.kind === 'ship') { const x = s.ships.find(o => o.id === sel.id); if (!x || x.dockedAt != null) return null; const xp = this.pose(x); return { x: xp.x, y: xp.y, r: SHIP_CLASSES[x.cls].size, sector: x.sector }; }
    if (sel.kind === 'station') { const x = s.stations.find(o => o.id === sel.id); return x ? { x: x.x, y: x.y, r: stationSize(x), sector: x.sector } : null; }
    if (sel.kind === 'asteroid') { const x = s.asteroids.find(o => o.id === sel.id); return x ? { x: x.x, y: x.y, r: 10 + Math.sqrt(x.amount) * 1.5, sector: x.sector } : null; }
    if (sel.kind === 'wreck') { const x = s.wrecks.find(o => o.id === sel.id); return x ? { x: x.x, y: x.y, r: 25, sector: x.sector } : null; }
    for (const sec of s.sectors) for (const g of sec.gates) if (g.id === sel.id) return { x: g.x, y: g.y, r: 60, sector: sec.id };
    return null;
  }

  // ---------- player-built stations ----------
  /** Rebuild the station graphics in view when any layout changes, then animate turrets, drones and construction. */
  private updateOwnStations(s: GameState) {
    const mine = s.stations.filter(st => st.sector === this.viewSector && isModular(st)) as OwnStation[];
    const sig = mine.map(st => st.id + st.name + ':' + st.own.cells.map(c => `${c.x},${c.y},${c.mod},${c.built ? 1 : 0}${c.on ? 1 : 0}`).join(';')).join('|');
    if (sig !== this.ownSig) {
      this.ownSig = sig;
      this.ownLayer.removeChildren().forEach(c => c.destroy({ children: true }));
      this.ownAnim = [];
      for (const st of mine) this.ownLayer.addChild(this.buildOwnStation(st));
    }
    const t = s.time;
    for (const a of this.ownAnim) {
      const st = s.stations.find(x => x.id === a.stId); if (!st?.own) continue;
      const c = st.own.cells.find(o => o.x === a.x && o.y === a.y); if (!c) continue;
      if (a.kind === 'turret') a.obj.rotation = c.a ?? -Math.PI / 2;
      else if (a.kind === 'drones') a.obj.rotation = c.on ? t * 0.9 + a.x : a.obj.rotation;
      else if (a.kind === 'build') {
        const g = a.obj as Graphics, d = STATION_MODULES[c.mod], w = STATION_CELL * 0.8;
        g.clear();
        if (!c.built) {
          const k = c.paid ? Math.min(1, c.progress / d.time) : 0;
          g.rect(-w / 2, w / 2 + 4, w, 5).fill({ color: 0x000000, alpha: 0.7 });
          if (k > 0) g.rect(-w / 2, w / 2 + 4, w * k, 5).fill(0xffd166);
          else g.rect(-w / 2, w / 2 + 4, w, 5).stroke({ width: 1, color: 0xffd166, alpha: 0.4 + 0.4 * Math.abs(Math.sin(t * 2)) });
        }
      }
    }
  }

  private buildOwnStation(st: OwnStation): Container {
    const root = new Container(); root.position.set(st.x, st.y);
    const col = FACTIONS[st.faction].color, C = STATION_CELL;
    const at = (x: number, y: number) => st.own.cells.find(c => c.x === x && c.y === y);
    // struts between neighbouring modules
    const struts = new Graphics();
    for (const c of st.own.cells) for (const [dx, dy] of [[1, 0], [0, 1]]) {
      const n = at(c.x + dx, c.y + dy); if (!n) continue;
      const done = c.built && n.built;
      const x0 = c.x * C, y0 = c.y * C, x1 = n.x * C, y1 = n.y * C;
      if (dx) struts.rect(x0, y0 - 6, x1 - x0, 12); else struts.rect(x0 - 6, y0, 12, y1 - y0);
      struts.fill({ color: 0x3a4654, alpha: done ? 1 : 0.4 });
      if (dx) struts.rect(x0, y0 - 1, x1 - x0, 2); else struts.rect(x0 - 1, y0, 2, y1 - y0);
      struts.fill({ color: col, alpha: done ? 0.55 : 0.2 });
    }
    root.addChild(struts);
    for (const c of st.own.cells) {
      const m = moduleGfx(c.mod, col);
      m.root.position.set(c.x * C, c.y * C);
      if (!c.built) {
        m.root.alpha = 0.35;
        const sc = new Graphics(), h = C * 0.42, k = 9;
        for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) sc.moveTo(sx * h, sy * h - sy * k).lineTo(sx * h, sy * h).lineTo(sx * h - sx * k, sy * h);
        sc.stroke({ width: 2, color: 0xffd166, alpha: 0.9 });
        sc.position.set(c.x * C, c.y * C); root.addChild(sc);
      } else if (!c.on) m.root.alpha = 0.6;
      root.addChild(m.root);
      if (m.spin) this.ownAnim.push({ stId: st.id, x: c.x, y: c.y, kind: c.mod === 'turret' ? 'turret' : 'drones', obj: m.spin });
      const bar = new Graphics(); bar.position.set(c.x * C, c.y * C); root.addChild(bar);
      this.ownAnim.push({ stId: st.id, x: c.x, y: c.y, kind: 'build', obj: bar });
    }
    const size = stationSize(st);
    const t = new Text({ text: st.name, style: { fill: col, fontSize: 17, fontFamily: 'Consolas, monospace', fontWeight: 'bold', dropShadow: { color: 0x000000, blur: 3, distance: 0, alpha: 1 } } });
    t.anchor.set(0.5); t.y = size + 30;
    const t2 = new Text({ text: `${st.faction === 'player' ? 'Your station' : `Modular station · ${FACTIONS[st.faction].short}`} · ${st.own.cells.filter(c => c.built).length} modules`, style: { fill: 0x8899aa, fontSize: 13, fontFamily: 'Consolas, monospace' } });
    t2.anchor.set(0.5); t2.y = size + 50;
    root.addChild(t, t2);
    return root;
  }

  reset() { this.builtSector = -1; this.particles = []; this.pending = []; this.shake = 0; this.shieldFlash.clear(); this.history = []; this.remoteT = null; }
}

function shade(c: number, f: number) {
  const ch = (v: number) => Math.max(0, Math.min(255, Math.round(v * f)));
  return ch((c >> 16) & 255) << 16 | ch((c >> 8) & 255) << 8 | ch(c & 255);
}
/** Procedural art for one station module, centred on (0,0) and about one grid cell across.
 *  spin: a part the renderer turns (turret barrel, drone swarm). */
function moduleGfx(mod: StationModuleId, trim: number): { root: Container; spin?: Container } {
  const root = new Container(), g = new Graphics(); root.addChild(g);
  const base = STATION_MODULES[mod].color, dark = shade(base, 0.5), lite = shade(base, 1.35), h = 24;
  const poly = (n: number, r: number, rot = 0) => Array.from({ length: n }, (_, i) => [Math.cos(rot + i * Math.PI * 2 / n) * r, Math.sin(rot + i * Math.PI * 2 / n) * r]).flat();
  let spin: Container | undefined;
  switch (mod) {
    case 'core':
      g.poly(poly(8, 34, Math.PI / 8)).fill(0x46566a).stroke({ width: 3, color: trim });
      g.poly(poly(8, 26, Math.PI / 8)).stroke({ width: 1, color: 0x7f93a8, alpha: 0.6 });
      g.circle(0, 0, 13).fill(0x1a2633).stroke({ width: 2, color: trim });
      for (let i = 0; i < 4; i++) { const a = Math.PI / 4 + i * Math.PI / 2; g.circle(Math.cos(a) * 29, Math.sin(a) * 29, 2.5).fill(0xffe9a0); }
      break;
    case 'solar':
      g.rect(-3, -h - 4, 6, 2 * h + 8).fill(0x6a7480);
      for (const sx of [-1, 1]) {
        const x0 = sx < 0 ? -h - 4 : 6;
        g.rect(x0, -h, h - 2, 2 * h).fill(0x1c3c78).stroke({ width: 1.5, color: 0x6f9fe0 });
        for (let k = 1; k < 4; k++) g.moveTo(x0, -h + k * h / 2).lineTo(x0 + h - 2, -h + k * h / 2);
        g.moveTo(x0 + (h - 2) / 2, -h).lineTo(x0 + (h - 2) / 2, h);
        g.stroke({ width: 0.8, color: 0x6f9fe0, alpha: 0.6 });
      }
      break;
    case 'storage':
      g.roundRect(-h, -h, 2 * h, 2 * h, 3).fill(base).stroke({ width: 2, color: dark });
      for (const y of [-14, -7, 7, 14]) g.moveTo(-h + 3, y).lineTo(h - 3, y);
      g.stroke({ width: 1.5, color: dark });
      g.rect(-h, -3, 2 * h, 6).fill({ color: trim, alpha: 0.8 });
      break;
    case 'habitat':
      for (let i = 0; i < 4; i++) { const a = i * Math.PI / 2; g.moveTo(0, 0).lineTo(Math.cos(a) * h, Math.sin(a) * h); }
      g.stroke({ width: 4, color: dark });
      g.circle(0, 0, h - 2).stroke({ width: 10, color: base });
      g.circle(0, 0, 7).fill(dark).stroke({ width: 2, color: trim });
      for (let i = 0; i < 12; i++) { const a = i * Math.PI / 6 + 0.26; g.circle(Math.cos(a) * (h - 2), Math.sin(a) * (h - 2), 1.6).fill(0xffe9a0); }
      break;
    case 'smelter':
      g.poly(poly(6, h + 2)).fill(base).stroke({ width: 2, color: dark });
      g.circle(0, 0, 11).fill(0x3a1a10);
      g.circle(0, 0, 7).fill(0xff9a40);
      g.circle(0, 0, 3.5).fill(0xffe0a0);
      break;
    case 'fab':
      g.roundRect(-h, -h + 4, 2 * h, 2 * h - 8, 5).fill(base).stroke({ width: 2, color: dark });
      for (const y of [-8, 0, 8]) g.moveTo(-h + 6, y).lineTo(h - 6, y);
      g.stroke({ width: 1.5, color: 0x9fe8ff, alpha: 0.8 });
      g.rect(-h + 4, -h, 10, 6).fill(dark); g.rect(h - 14, -h, 10, 6).fill(dark);
      break;
    case 'fuelcell':
      for (const [x, y] of [[-10, -9], [10, -9], [0, 10]]) g.circle(x, y, 10).fill(base).stroke({ width: 2, color: dark });
      for (const [x, y] of [[-10, -9], [10, -9], [0, 10]]) g.circle(x, y, 4).fill(lite);
      break;
    case 'cracker':
      g.rect(-10, -4, 20, 8).fill(0x5a6876);
      for (const x of [-13, 13]) g.circle(x, 0, 11).fill(base).stroke({ width: 2, color: dark });
      g.circle(-13, 0, 4).fill(0xe8f8ff); g.circle(13, 0, 4).fill(0xffb3e0);
      break;
    case 'drones': {
      g.roundRect(-h, -h, 2 * h, 2 * h, 6).fill(dark).stroke({ width: 2, color: base });
      g.circle(0, 0, 13).stroke({ width: 2, color: base });
      g.moveTo(-6, -6).lineTo(6, 6).moveTo(6, -6).lineTo(-6, 6).stroke({ width: 2, color: lite });
      spin = new Container();
      const d = new Graphics();
      for (let i = 0; i < 3; i++) { const a = i * Math.PI * 2 / 3; d.circle(Math.cos(a) * 34, Math.sin(a) * 34, 3).fill(0xffe28a); }
      spin.addChild(d); root.addChild(spin);
      break;
    }
    case 'tradeport':
      for (const [x, y, w, hh] of [[-h - 8, -4, 10, 8], [h - 2, -4, 10, 8], [-4, -h - 8, 8, 10], [-4, h - 2, 8, 10]]) g.rect(x, y, w, hh).fill(0x6a7480);
      g.roundRect(-h + 2, -h + 2, 2 * h - 4, 2 * h - 4, 4).fill(base).stroke({ width: 2, color: trim });
      g.rect(-8, -8, 16, 16).fill(0x1a2633).stroke({ width: 1, color: trim });
      for (const [x, y] of [[-h - 8, 0], [h + 8, 0], [0, -h - 8], [0, h + 8]]) g.circle(x, y, 2).fill(0x7be37b);
      break;
    case 'turret': {
      g.poly(poly(8, 20, Math.PI / 8)).fill(0x3c424c).stroke({ width: 2, color: base });
      spin = new Container();
      const b = new Graphics();
      b.rect(0, -3.5, 26, 7).fill(0x9aa0aa).stroke({ width: 1, color: 0x2a2e34 });
      b.circle(0, 0, 10).fill(base).stroke({ width: 2, color: dark });
      b.circle(0, 0, 3).fill(trim);
      spin.addChild(b); root.addChild(spin);
      break;
    }
    case 'assembly':
      g.rect(-h, -h, 2 * h, 2 * h).fill({ color: 0x0c1520, alpha: 0.6 });
      g.rect(-h, -h, 7, 2 * h).fill(base); g.rect(h - 7, -h, 7, 2 * h).fill(base); g.rect(-h, -h, 2 * h, 7).fill(base);
      g.rect(-h + 7, 4, 2 * h - 14, 4).fill(dark);
      for (const y of [-10, 6, 20]) { g.circle(-h + 3.5, y, 1.6).fill(0xffd166); g.circle(h - 3.5, y, 1.6).fill(0xffd166); }
      break;
    case 'repair':
      g.roundRect(-h, -h, 2 * h, 2 * h, 6).fill(dark).stroke({ width: 2, color: base });
      g.rect(-5, -16, 10, 32).fill(0x7be37b); g.rect(-16, -5, 32, 10).fill(0x7be37b);
      break;
  }
  return { root, spin };
}
