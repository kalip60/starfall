import { BackgroundId, SHIP_CLASSES } from './data';
import { cellAtPoint, cellPos, isModular } from './stations';
import { Renderer } from './render';
import { loadGame, saveGame, Slot } from './save';
import { audio } from './audio';
import { aimTarget, fxQueue, hostile, inCoop, Input, playerChar, playerShip, step, tryDock } from './sim';
import { dist, GameState, newGame } from './state';
import { bindUI, Ctl, renderHUD, renderMinimap, renderModal, toast } from './ui';
import { gameAction } from './actions';
import { Net } from './net';
import { pickFleetKey, resetRoster } from './roster';

const SIM_DT = 1 / 30;
const keys = new Set<string>();

async function main() {
  const r = new Renderer();
  await r.init(document.getElementById('game')!);

  const ctl: Ctl = {
    s: null, r, sel: null, mapSel: 0, modal: 'title', dockTab: 'market', stationId: null, cellSel: null, fireAt: null,
    fleetSel: new Set(), rosterAnchor: null, rosterOpen: new Set(), rosterFold: new Set(), rosterFilter: null, newBg: 'military', newName: 'Ash Calloway',
    get net() { return net.view; },
    startNew(name, bg: BackgroundId) {
      net.stop();
      this.s = newGame(name, bg); this.sel = null; resetRoster(this); this.modal = 'help'; r.reset();
      saveGame(this.s, 'auto', name);
    },
    load(slot: Slot) {
      if (net.view.role === 'guest') return;
      const s = loadGame(slot);
      if (!s) { toast('Could not load save.'); return; }
      net.stop();
      for (const p of s.pilots ?? []) p.online = false;
      this.s = s; this.sel = null; resetRoster(this); this.modal = s.gameOver ? 'gameover' : null; r.reset();
      toast(`Loaded ${slot === 'auto' ? 'autosave' : 'slot ' + slot}.`, 'info');
    },
    save(slot: Slot) {
      if (!this.s || net.view.role === 'guest') return;
      toast(saveGame(this.s, slot, playerChar(this.s)?.name ?? '?') ? `Saved to ${slot === 'auto' ? 'autosave' : 'slot ' + slot}.` : 'Save failed!', 'info');
    },
    act(a, arg, x = '') {
      if (!this.s) return;
      if (net.view.role === 'guest') { net.sendAct(a, arg, x); return; }
      toast(gameAction(this.s, a, arg, x));
      net.dirty();
    },
    hostCoop() { net.host(); refresh(); },
    stopCoop() {
      if (net.view.role === 'guest') { this.s = null; this.sel = null; resetRoster(this); this.modal = 'title'; }
      net.stop(); refresh();
    },
    joinCoop(code) {
      if (net.view.role !== 'off') return;
      net.join(code, (this.newName || 'Captain').trim().slice(0, 24), this.newBg);
    },
  };
  const net = new Net({
    getState: () => ctl.s,
    onJoined(s) { ctl.s = s; ctl.sel = null; resetRoster(ctl); ctl.modal = null; r.reset(); toast(`Joined co-op session ${net.view.code}.`, 'info'); refresh(); },
    onLeft(reason) { ctl.s = null; ctl.sel = null; resetRoster(ctl); ctl.modal = 'title'; toast(reason); refresh(); },
    afterSnapshot(s) { r.record(s); },
    changed: () => refresh(),
  });
  const joinParam = new URLSearchParams(location.search).get('join');
  if (joinParam) net.view.joinCode = joinParam.toUpperCase().slice(0, 8);
  (window as any).starfall = ctl; // debug handle

  const refresh = () => { renderModal(ctl); if (ctl.s) renderHUD(ctl); };
  bindUI(ctl, refresh);

  // ---------- audio unlock (browsers need a user gesture) ----------
  window.addEventListener('pointerdown', () => audio.unlock(), true);
  window.addEventListener('keydown', () => audio.unlock(), true);
  document.addEventListener('click', e => { if ((e.target as HTMLElement).closest('button, [data-act]')) audio.cue('click'); }, true);

  // ---------- input ----------
  window.addEventListener('keydown', e => {
    if ((e.target as HTMLElement).tagName === 'INPUT') return;
    const k = e.key.toLowerCase();
    if (k === 'n' && !e.repeat) { audio.toggleMute(); toast(audio.prefs.muted ? 'Sound muted (N)' : 'Sound on (N)', 'info'); refresh(); return; }
    if (k === 'tab' || k === ' ' || k === 'f5') e.preventDefault();
    keys.add(k);
    const s = ctl.s; if (!s) return;
    if (k === 'escape') { ctl.modal = s.gameOver ? 'gameover' : ctl.modal ? null : 'saves'; refresh(); return; }
    if (s.gameOver) return;
    const ps = playerShip(s);
    if (k === 'e' && !e.repeat) {
      // co-op: no ship left, so E launches a replacement fighter
      if (!ps && inCoop(s)) { if (ctl.modal === 'dock') ctl.modal = null; ctl.act('respawn', ''); }
      else if (net.view.role === 'guest') { if (ps?.dockedAt != null && ctl.modal === 'dock') ctl.modal = null; ctl.act('dock', ''); }
      else {
        const was = ps?.dockedAt;
        ctl.act('dock', '');
        ctl.modal = ps?.dockedAt != null && was == null ? 'dock' : ctl.modal === 'dock' ? null : ctl.modal;
        ctl.dockTab = 'market';
      }
    }
    if (k === 'enter' && (ps?.dockedAt != null || playerChar(s)?.stationId != null)) ctl.modal = 'dock';
    // fleets: 1-9 selects fleet N, Shift+1-9 puts the selected ships in fleet N (Ctrl+digit is the browser's tab switch)
    const digit = /^Digit([1-9])$/.exec(e.code);
    if (digit && !ctl.modal && !e.ctrlKey && !e.altKey && !e.metaKey && (e.target as HTMLElement).tagName !== 'SELECT') {
      const n = +digit[1];
      if (e.shiftKey) {
        if (ctl.fleetSel.size) ctl.act('fl-assign', [...ctl.fleetSel].join(','), 'key:' + n);
        else toast('Select ships in the Organization panel first, then press Shift+' + n + '.', 'info');
      } else if (!pickFleetKey(ctl, n)) toast(`No fleet ${n} yet: select ships and press Shift+${n}.`, 'info');
    }
    if (k === 'c') ctl.modal = ctl.modal === 'char' ? null : 'char';
    if (k === 'm') { ctl.modal = ctl.modal === 'map' ? null : 'map'; ctl.mapSel = r.viewSector; }
    if (k === 'j') ctl.modal = ctl.modal === 'missions' ? null : 'missions';
    if (k === 'h') ctl.modal = ctl.modal === 'help' ? null : 'help';
    if (k === 'f5') ctl.save('1');
    if (k === 'tab' && ps) {
      const h = s.ships.filter(o => o.sector === ps.sector && o.dockedAt == null && hostile(s, 'player', o.faction))
        .sort((a, b) => dist(ps.x, ps.y, a.x, a.y) - dist(ps.x, ps.y, b.x, b.y));
      const cur = h.findIndex(o => ctl.sel?.kind === 'ship' && o.id === ctl.sel.id);
      if (h.length) ctl.sel = { kind: 'ship', id: h[(cur + 1) % h.length].id };
    }
    refresh();
  });
  window.addEventListener('keyup', e => keys.delete(e.key.toLowerCase()));
  window.addEventListener('blur', () => keys.clear());

  const canvas = r.app.canvas;
  canvas.addEventListener('wheel', e => { e.preventDefault(); r.cam.zoom = Math.max(0.2, Math.min(2.2, r.cam.zoom * (e.deltaY > 0 ? 0.9 : 1.1))); }, { passive: false });
  canvas.addEventListener('contextmenu', e => e.preventDefault());
  const mouse = { x: 0, y: 0 };
  let mouseFire = false;
  canvas.addEventListener('mousedown', e => {
    if (e.button !== 0 || !ctl.s) return;
    const ps = playerShip(ctl.s);
    const flying = !!ps && ps.dockedAt == null && ps.sector === r.viewSector && !ctl.modal;
    const s = ctl.s; const w = r.screenToWorld(e.clientX, e.clientY); const sec = r.viewSector;
    const tol = 24 / r.cam.zoom;
    let best: Ctl['sel'] = null, bd = Infinity;
    const consider = (kind: NonNullable<Ctl['sel']>['kind'], id: number, x: number, y: number, rad: number) => {
      const d = dist(w.x, w.y, x, y) - rad; if (d < tol && d < bd) { bd = d; best = { kind, id }; }
    };
    for (const sh of s.ships) if (sh.sector === sec && sh.dockedAt == null && sh.id !== s.playerShipId) consider('ship', sh.id, sh.x, sh.y, SHIP_CLASSES[sh.cls].size);
    // stations are picked by their modules, so a ship flying past one stays clickable
    for (const st of s.stations) if (st.sector === sec && isModular(st)) for (const c of st.own.cells) { const p = cellPos(st, c); consider('station', st.id, p.x, p.y, 30); }
    for (const a of s.asteroids) if (a.sector === sec) consider('asteroid', a.id, a.x, a.y, 10 + Math.sqrt(a.amount) * 1.5);
    for (const wr of s.wrecks) if (wr.sector === sec) consider('wreck', wr.id, wr.x, wr.y, 25);
    for (const g of s.sectors[sec].gates) consider('gate', g.id, g.x, g.y, 60);
    const picked = best as Ctl['sel'];
    if (flying) {
      // Flying: left button fires. Clicking a station/asteroid/neutral ship only selects it;
      // clicking empty space keeps the current target so you don't lose it every shot.
      const pickedShip = picked?.kind === 'ship' ? s.ships.find(o => o.id === picked.id) : undefined;
      const pickedSt = picked?.kind === 'station' ? s.stations.find(o => o.id === picked.id) : undefined;
      // a friendly station: the first click selects it, clicking it again opens fire
      const again = !!pickedSt && ctl.sel?.kind === 'station' && ctl.sel.id === pickedSt.id;
      const foe = pickedShip ? hostile(s, 'player', pickedShip.faction) : pickedSt ? hostile(s, 'player', pickedSt.faction) || ctl.fireAt === pickedSt.id || again : false;
      const friendly = !!picked && (picked.kind === 'ship' || picked.kind === 'station' ? !foe : true);
      if (picked) ctl.sel = picked;
      mouseFire = !friendly;
    } else ctl.sel = picked;
    refresh();
  });
  window.addEventListener('mousemove', e => {
    mouse.x = e.clientX; mouse.y = e.clientY;
  });
  window.addEventListener('mouseup', e => { if (e.button === 0) mouseFire = false; });
  window.addEventListener('blur', () => { mouseFire = false; });
  // until the mouse has moved over the page, its position is unknown: don't steer toward (0,0)
  let mouseInWindow = false;
  window.addEventListener('mousemove', () => { mouseInWindow = true; }, { once: true });
  document.documentElement.addEventListener('mouseleave', () => { mouseInWindow = false; });
  /** The station whose module is under the mouse cursor, in the system on screen. */
  function stationUnderCursor(s: GameState): number | null {
    if (!mouseInWindow) return null;
    const w = r.screenToWorld(mouse.x, mouse.y);
    for (const st of s.stations) if (st.sector === r.viewSector && isModular(st) && cellAtPoint(st, w.x, w.y)) return st.id;
    return null;
  }
  document.documentElement.addEventListener('mouseenter', () => { mouseInWindow = true; });
  canvas.style.cursor = 'crosshair';
  document.getElementById('minimap')!.addEventListener('click', () => { ctl.modal = 'map'; ctl.mapSel = r.viewSector; refresh(); });

  window.addEventListener('beforeunload', () => { if (ctl.s && !ctl.s.gameOver && net.view.role !== 'guest') saveGame(ctl.s, 'auto', playerChar(ctl.s)?.name ?? '?'); });

  // ---------- loop ----------
  let acc = 0, uiTimer = 0, autosave = 0;
  let prevDocked: number | null = null;
  // audio bookkeeping: which state we're tracking, last credits and log length seen
  let audState: GameState | null = null, lastCredits = 0, wasOver = false;
  // log entries are matched by content: a co-op guest gets a fresh copy of the log with every update
  let lastLogKey = '';

  /** Run the world forward (single-player or co-op host). */
  const advance = (s: GameState, dt: number, input: Input) => {
    if (s.gameOver || ctl.modal === 'title') return;
    acc += dt;
    let n = 0;
    while (acc >= SIM_DT && n < 16) { r.snapshot(s); step(s, SIM_DT, input, net.guestInputs(s)); acc -= SIM_DT; n++; }
    if (n >= 16) acc = 0;
    if (n) net.maintain(s);
    autosave += dt;
    if (autosave > 60) { autosave = 0; saveGame(s, 'auto', playerChar(s)?.name ?? '?'); }
  };
  // Browsers all but stop animation frames in a hidden or background tab. A host who switches tabs or minimizes
  // would freeze the game for everyone, so when the render loop stalls while hosting, a worker timer (which is
  // not throttled that way) keeps the world going.
  let lastFrame = performance.now();
  const hostHidden = () => net.view.role === 'host' && performance.now() - lastFrame > 100;
  const IDLE: Input = { thrust: 0, strafe: 0, brake: false, fire: false, use: false, aim: null, targetId: null };
  let bgLast = performance.now();
  const bgClock = new Worker(URL.createObjectURL(new Blob(['setInterval(() => postMessage(0), 33)'], { type: 'text/javascript' })));
  bgClock.onmessage = () => {
    const now = performance.now(), dt = Math.min(0.25, (now - bgLast) / 1000); bgLast = now;
    const s = ctl.s;
    if (!s || !hostHidden()) return;
    advance(s, dt, IDLE);
    net.hostFrame(s, dt, fxQueue.splice(0));
  };
  const logKey = (e?: GameState['log'][number]) => e ? e.t + '|' + e.msg : '';
  r.app.ticker.add(t => {
    const dt = Math.min(0.1, t.deltaMS / 1000);
    lastFrame = performance.now();
    const s = ctl.s;
    document.getElementById('hud')!.classList.toggle('hidden', !s);
    if (!s) {
      audio.update({ thrust: 0, speed: 0, beam: false, sector: 0, inGame: false, danger: false });
      uiTimer -= dt; if (uiTimer <= 0) { uiTimer = 0.5; renderModal(ctl); } return;
    }
    if (audState !== s) { audState = s; lastCredits = s.credits; lastLogKey = logKey(s.log[s.log.length - 1]); wasOver = s.gameOver; prevDocked = playerShip(s)?.dockedAt ?? null; }

    const ps = playerShip(s);
    const input: Input = {
      thrust: (keys.has('w') || keys.has('arrowup') ? 1 : 0) - (keys.has('s') || keys.has('arrowdown') ? 1 : 0),
      strafe: (keys.has('d') || keys.has('arrowright') ? 1 : 0) - (keys.has('a') || keys.has('arrowleft') ? 1 : 0),
      brake: keys.has('x'),
      fire: keys.has(' ') || mouseFire, use: keys.has('r'),
      aim: null,
      targetId: ctl.sel?.kind === 'ship' ? ctl.sel.id : null,
      // shots land on the station you aim at (hostile ones take every shot that reaches them anyway)
      atStation: stationUnderCursor(s) ?? (ctl.sel?.kind === 'station' && ctl.fireAt === ctl.sel.id ? ctl.sel.id : null),
    };
    // firing with no ship targeted locks onto the one the guns picked, so the lead marker shows
    if (input.fire && !ctl.modal && ps && ps.dockedAt == null && input.targetId == null && input.atStation == null) {
      const t = aimTarget(s, ps, null);
      if (t) { ctl.sel = { kind: 'ship', id: t.id }; input.targetId = t.id; }
    }
    // The nose always follows the cursor. With the cursor right on top of the ship the heading is held,
    // so it doesn't spin wildly as the cursor crosses the hull.
    if (ps && ps.sector === r.viewSector && mouseInWindow) {
      const w = r.screenToWorld(mouse.x, mouse.y);
      if (dist(w.x, w.y, ps.x, ps.y) * r.cam.zoom > 28) input.aim = w;
    }
    if (ps && ps.autopilot && (input.thrust || input.strafe || input.brake)) { ps.autopilot = false; ps.order = { type: 'idle' }; }
    if (ctl.modal && ctl.modal !== 'dock') { input.thrust = 0; input.strafe = 0; input.brake = false; input.fire = false; input.use = false; input.aim = null; }

    const guest = net.view.role === 'guest';
    if (guest) net.sendInput(input);
    else if (!hostHidden()) advance(s, dt, input);
    if (s.gameOver && ctl.modal !== 'gameover' && ctl.modal !== 'title') { ctl.modal = 'gameover'; renderModal(ctl); }

    // auto-open station menu when autopilot docks the player
    const nowDocked = playerShip(s)?.dockedAt ?? null;
    if (nowDocked != null && prevDocked == null) audio.cue('dock');
    if (nowDocked == null && prevDocked != null && playerShip(s)) audio.cue('undock');
    if (nowDocked != null && prevDocked == null && !ctl.modal) { ctl.modal = 'dock'; ctl.dockTab = 'market'; }
    if (nowDocked == null && prevDocked != null && ctl.modal === 'dock' && playerShip(s)) ctl.modal = null;
    prevDocked = nowDocked;
    if (!playerShip(s) && playerChar(s)?.stationId != null && !ctl.modal && !s.gameOver) ctl.modal = 'dock';

    // ---- audio ----
    const events = fxQueue.splice(0);
    if (!guest && !hostHidden()) net.hostFrame(s, dt, events);
    audio.handleFx(events, r.viewSector, r.cam.x, r.cam.y, r.cam.zoom, s.playerShipId);
    if (s.credits > lastCredits + 0.5) audio.cue('credits');
    lastCredits = s.credits;
    // log is capped (oldest shifted off), so find new entries after the last one we saw
    let seenAt = -1;
    if (lastLogKey) for (let i = s.log.length - 1; i >= 0; i--) if (logKey(s.log[i]) === lastLogKey) { seenAt = i; break; }
    for (const e of s.log.slice(seenAt + 1)) {
      if (e.kind === 'bad') audio.cue('alert');
      else if (e.kind === 'event') audio.cue('event');
      else if (e.kind === 'good') audio.cue('good');
    }
    lastLogKey = logKey(s.log[s.log.length - 1]);
    if (s.gameOver && !wasOver) audio.cue('death');
    wasOver = s.gameOver;
    const aps = playerShip(s);
    const running = !s.gameOver;
    audio.update({
      thrust: running && aps && aps.dockedAt == null ? aps.thrust : 0,
      speed: aps && aps.dockedAt == null ? Math.hypot(aps.vx, aps.vy) : 0,
      beam: running && !!aps && (aps.miningId != null || aps.salvageId != null),
      sector: r.viewSector, inGame: true, cls: aps?.cls,
      danger: !!aps && s.ships.some(o => o.sector === aps.sector && o.dockedAt == null && hostile(s, 'player', o.faction) && dist(o.x, o.y, aps.x, aps.y) < 1600),
    });

    r.setRemoteTime(guest ? net.renderTime() : null);
    r.render(s, dt, ctl.sel, r.screenToWorld(mouse.x, mouse.y), events, guest || s.gameOver ? 1 : acc / SIM_DT, SIM_DT);
    uiTimer -= dt;
    if (uiTimer <= 0) { uiTimer = 0.2; renderHUD(ctl); renderModal(ctl); renderMinimap(ctl); }
  });
  refresh();
}

main();
