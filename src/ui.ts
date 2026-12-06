import {
  ATTRS, BACKGROUNDS, BackgroundId, FACTIONS, Good, GOOD_IDS, GOODS, HOSTILE_REP, MAX_MODULE_LEVEL, MODULES, ModuleId,
  ROLES, Role, SHIP_CLASSES, ShipClass, SKILLS, STATION_TYPES, WEAPONS, WeaponId,
} from './data';
import { audio } from './audio';
import { goodIcon } from './assets';
import { Renderer, Selection } from './render';
import { listSaves, Slot, SLOTS } from './save';
import {
  boardShip, buyFromStation, buyModule, buyShip, buyWeapon, charById, crewSkill, dismiss, goodsList, hire, hostile,
  isCrewed, ownedShips, playerChar, playerShip, priceToBuy, priceToSell, repairCost, repairShip, sellToStation, setOrder,
  shipById, shipStats, stationBuys, stationById, stationSells, transferCrew, undockPlayer, nearestStation, nextSector, hops,
} from './sim';
import { cargoUsed, Character, dist, GameState, Mission, Ship, Station } from './state';
import { GAME_ACTS } from './actions';
import { activeMissions, deadlineText, MAX_ACTIVE, MISSION_KINDS, missionTarget, offersAt, progressText } from './missions';
import { canBuildShip, inCoop, isOtherPilotShip, pilotName } from './sim';
import { isOwned, ownedStations, stationDef, stationHull } from './stations';
import { orderSelect, pickFleet, pickRow, renderRoster, RosterFilter, toggleAll, toggleFilter, toggleFold } from './roster';
import { fleetById } from './fleets';
import { foundCard, shipMatsHtml, staffAssignButton, stationModal, stationPanel, stationRows, stationSummary, storageTab } from './stationUI';

export type Modal = null | 'title' | 'dock' | 'char' | 'map' | 'missions' | 'saves' | 'help' | 'gameover' | 'station';

export interface Ctl {
  s: GameState | null;
  r: Renderer;
  sel: Selection;
  /** System shown in detail on the galaxy map. */
  mapSel: number;
  modal: Modal;
  dockTab: 'market' | 'contracts' | 'shipyard' | 'crew' | 'services' | 'station';
  /** Your station shown in the 'station' modal, and the grid slot selected in its layout editor. */
  stationId: number | null;
  cellSel: { x: number; y: number } | null;
  /** Organization roster: ships selected for bulk orders, the shift-click anchor, expanded rows, and the active problem filter. */
  fleetSel: Set<number>;
  rosterAnchor: number | null;
  rosterOpen: Set<number>;
  /** Fleet groups folded shut in the roster (fleet id, or 0 for ships in no fleet). */
  rosterFold: Set<number>;
  rosterFilter: RosterFilter | null;
  /** A friendly station you chose to open fire on: your shots land on it only then (hostile ones always take them). */
  fireAt: number | null;
  newBg: BackgroundId;
  newName: string;
  startNew(name: string, bg: BackgroundId): void;
  load(slot: Slot): void;
  save(slot: Slot): void;
  /** Change the world as this player: runs here, or on the host in co-op. */
  act(act: string, arg: string, x?: string): void;
  net: NetView;
  hostCoop(): void;
  stopCoop(): void;
  joinCoop(code: string): void;
}

/** What the UI shows about the co-op session. */
export interface NetView {
  role: 'off' | 'host' | 'guest' | 'connecting';
  code: string;
  joinCode: string;
  /** Names of the other humans in the session. */
  players: string[];
}

const $ = (id: string) => document.getElementById(id)!;
const esc = (t: string) => t.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const fmt = (n: number) => Math.round(n).toLocaleString('en-US');
const pct = (a: number, b: number) => Math.max(0, Math.min(100, (a / b) * 100));
const bar = (cls: string, a: number, b: number) => `<div class="bar ${cls}"><div style="width:${pct(a, b)}%"></div></div>`;
export function gameTime(t: number) {
  const day = Math.floor(t / 1440) + 1, m = Math.floor(t % 1440);
  return `Day ${day} ${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}
let mouseHeld = false;
window.addEventListener('mousedown', () => { mouseHeld = true; }, true);
window.addEventListener('mouseup', () => { setTimeout(() => { mouseHeld = false; }, 0); }, true);
function setHTML(el: HTMLElement, html: string, force = false) {
  if ((el as any)._html === html) return;
  if (!force && mouseHeld) return; // don't swap DOM under a click in progress
  if (!force && el.contains(document.activeElement) && ['SELECT', 'INPUT'].includes(document.activeElement?.tagName ?? '')) return;
  // Re-rendering recreates scrollable children (e.g. the modal .dialog), so carry their scroll over,
  // matched by position in the tree. A forced render is a new screen and starts at the top.
  const scrolled: [string, number, number][] = [];
  if (!force) {
    const walk = (n: Element, path: string) => {
      for (let i = 0; i < n.children.length; i++) {
        const ch = n.children[i], p = path + '/' + i;
        if (ch.scrollTop || ch.scrollLeft) scrolled.push([p, ch.scrollTop, ch.scrollLeft]);
        if (ch.children.length) walk(ch, p);
      }
    };
    walk(el, '');
  }
  (el as any)._html = html; el.innerHTML = html;
  for (const [p, top, left] of scrolled) {
    let n: Element | undefined = el;
    for (const i of p.split('/').slice(1)) n = n?.children[+i];
    if (n) { n.scrollTop = top; n.scrollLeft = left; }
  }
}

let toastTimer = 0;
export function toast(msg: string | null, kind: 'error' | 'info' = 'error') {
  if (!msg) return;
  if (kind === 'error') audio.cue('error');
  const t = $('toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = window.setTimeout(() => t.classList.remove('show'), 2600);
}

function orderLabel(s: GameState, sh: Ship): string {
  if (sh.faction === 'player' && !isCrewed(s, sh)) return '<span class="bad">No crew</span>';
  if (sh.dockedAt != null && (sh.order.type === 'dock' || sh.order.type === 'idle' || sh.id === s.playerShipId)) return `Docked · ${esc(stationById(s, sh.dockedAt)?.name ?? '')}`;
  if (sh.id === s.playerShipId && !sh.autopilot) return 'Manual control';
  const o = sh.order; const m = sh.ai.mode;
  const mode = m === 'combat' ? ' <span class="bad">[combat]</span>' : m === 'flee' ? ' <span class="warn">[fleeing]</span>' : m === 'mine' ? ' (mining)' : m === 'sell' ? ' (selling)' : m === 'buy' ? ' (buying)' : m === 'deliver' ? ' (delivering)' : m === 'fetch' ? ' (loading)' : m === 'siege' ? ' <span class="bad">[besieging]</span>' : '';
  if (sh.faction !== 'player') return sh.role + mode;
  switch (o.type) {
    case 'follow': return `Follow ${esc(shipById(s, o.id)?.name ?? '?')}${mode}`;
    case 'dock': return `Dock at ${esc(stationById(s, o.stationId)?.name ?? '?')}`;
    case 'goto': return `Travel to ${s.sectors[o.sector].name}`;
    case 'attack': return `Attack ${esc(shipById(s, o.id)?.name ?? '?')}`;
    case 'supply': return `Supply ${esc(stationById(s, o.stationId)?.name ?? '?')}${mode}`;
    case 'siege': return `Attack ${esc(stationById(s, o.stationId)?.name ?? '?')}${mode}`;
    default: return o.type[0].toUpperCase() + o.type.slice(1) + mode;
  }
}

// ---------------- HUD ----------------
export function renderHUD(c: Ctl) {
  const s = c.s!; const ps = playerShip(s); const pc = playerChar(s);
  const sector = ps ? s.sectors[ps.sector].name : pc?.stationId != null ? s.sectors[stationById(s, pc.stationId)!.sector].name : '—';
  setHTML($('topbar'), `
    <b style="letter-spacing:4px;color:#fff">STARFALL</b>
    <span class="credits">${fmt(s.credits)} cr</span>
    <span>👤 ${esc(pc?.name ?? '—')}</span>
    <span>🚀 ${ps ? esc(ps.name) + ' <span class="dim">' + SHIP_CLASSES[ps.cls].name + '</span>' : '<span class="warn">No ship</span>'}</span>
    <span>📍 ${sector}</span>
    <span class="grow"></span>
    <span>${gameTime(s.time)}</span>
    ${c.net.role === 'host' || c.net.role === 'guest' ? `<span class="coop" title="${esc(c.net.players.join(', ') || 'Nobody else yet')}">⚑ Co-op ${c.net.role === 'host' ? `<b>${c.net.code}</b>` : ''} · ${c.net.players.length + 1} online</span>` : ''}
    <span class="grp">
      <button data-act="modal" data-arg="char">Crew [C]</button>
      <button data-act="modal" data-arg="map">Map [M]</button>
      <button data-act="modal" data-arg="missions">Contracts [J]${activeMissions(s).length ? ` <b class="warn">${activeMissions(s).length}</b>` : ''}</button>
      <button data-act="modal" data-arg="saves">${c.net.role === 'guest' ? 'Menu' : 'Save/Load · Co-op'}</button>
      <button data-act="modal" data-arg="help">Help [H]</button>
      <button data-act="mute" title="Mute (N)">${audio.prefs.muted ? '🔇' : '🔊'}</button>
    </span>`);

  // left: organization
  let L = renderRoster(c, sh => {
    const st = shipStats(s, sh); const me = sh.id === s.playerShipId;
    return `<div class="ship-row rs-card ${me ? 'me' : ''}">
      <div class="row dim"><span>${SHIP_CLASSES[sh.cls].name}</span><span>Crew ${sh.crew.length}/${SHIP_CLASSES[sh.cls].crewMax} · Cargo ${Math.floor(cargoUsed(sh.cargo))}/${st.cargoMax}</span></div>
      ${bar('shield', sh.shield, st.shieldMax)}${bar('hull', sh.hull, st.hullMax)}
      <div class="row"><span>${orderLabel(s, sh)}</span>
      ${me ? (sh.autopilot ? `<button data-act="manual">Take control</button>` : '') : isOtherPilotShip(s, sh.id) ? '' : orderSelect(s, sh)}</div>
    </div>`;
  });
  L += stationRows(s);
  const act = activeMissions(s);
  if (act.length) {
    L += `<h3 style="margin-top:10px">Contracts · ${act.length}/${MAX_ACTIVE}</h3>`;
    for (const m of act) {
      const late = m.deadline - s.time < 60;
      L += `<div class="mission-row" data-act="m-locate" data-arg="${m.id}" title="Show on map">
        <div>${MISSION_KINDS[m.kind].icon} ${esc(m.title)}</div>
        <div class="row dim"><span>${esc(progressText(s, m))}</span><span class="${late ? 'bad' : ''}">${deadlineText(s, m)}</span></div></div>`;
    }
  }
  L += `<h3 style="margin-top:10px">Reputation</h3>`;
  for (const f of ['terran', 'colonies', 'syndicate'] as const) {
    const r = s.rep[f]; const h = r < HOSTILE_REP;
    L += `<div class="row"><span style="color:#${FACTIONS[f].color.toString(16)}">${FACTIONS[f].name}</span><span class="${h ? 'bad' : r > 20 ? 'good' : ''}">${Math.round(r)} ${h ? 'HOSTILE' : r > 20 ? 'Friendly' : 'Neutral'}</span></div>`;
  }
  setHTML($('left'), L);

  setHTML($('right'), renderTarget(c));

  // log
  setHTML($('log'), s.log.slice(-9).map(e => `<div class="${e.kind === 'info' ? '' : e.kind}"><span class="dim">[${gameTime(e.t).slice(-5)}]</span> ${esc(e.msg)}</div>`).join(''));

  // hint
  let hint = '';
  if (ps && ps.dockedAt == null) {
    const near = nearestStation(s, ps, 260);
    const ast = s.asteroids.some(a => a.sector === ps.sector && dist(a.x, a.y, ps.x, ps.y) < 210);
    const wr = s.wrecks.some(a => a.sector === ps.sector && dist(a.x, a.y, ps.x, ps.y) < 190);
    const parts: string[] = [];
    if (near) parts.push(`<span class="kbd">E</span> dock at ${esc(near.name)}`);
    if (wr) parts.push(`hold <span class="kbd">R</span> to salvage`);
    else if (ast) parts.push(shipStats(s, ps).mining > 0 ? `hold <span class="kbd">R</span> to mine` : `<span class="bad">no mining laser on this hull</span>`);
    if (ps.autopilot) parts.push('<span class="good">AUTOPILOT</span> (any flight key to cancel)');
    hint = parts.join(' · ') || `mouse steers · <span class="kbd">W</span>/<span class="kbd">S</span> thrust · <span class="kbd">A</span>/<span class="kbd">D</span> strafe · <span class="kbd">X</span> brake · click fire · click objects to target · <span class="kbd">H</span> help`;
  } else if (ps) hint = `Docked · <span class="kbd">E</span> undock · <span class="kbd">Enter</span> station menu`;
  else hint = 'Stranded — open the station menu to buy or board a ship';
  setHTML($('hint'), hint);
}

function renderTarget(c: Ctl): string {
  const s = c.s!; const ps = playerShip(s); const sel = c.sel;
  const here = (x: number, y: number, sec: number) => ps && ps.sector === sec ? `${fmt(dist(ps.x, ps.y, x, y))} m` : s.sectors[sec].name;
  if (!sel) {
    if (!ps) return `<h3>Status</h3><p class="warn">You have no ship.</p>${inCoop(s) ? '<button class="primary" data-act="respawn">Respawn in a fighter [E]</button> ' : ''}<button data-act="modal" data-arg="dock">Open station menu</button>`;
    const st = shipStats(s, ps);
    return `<h3>Your ship</h3>${shipDetail(s, ps)}
      <div class="dim" style="margin-top:6px">Speed ${Math.round(st.speed)} · Mining ${st.mining.toFixed(1)}/s · Weapon ${WEAPONS[ps.weapon].name}</div>
      ${ps.dockedAt != null ? `<div class="actions"><button class="primary" data-act="modal" data-arg="dock">Station menu</button><button data-act="undock">Undock</button></div>` : ''}
      <p class="dim">Click a ship, station, asteroid, wreck or gate to target it.</p>
      ${foundCard(s, ps)}`;
  }
  if (sel.kind === 'ship') {
    const t = shipById(s, sel.id); if (!t) return '<p class="dim">Target lost.</p>';
    const st = shipStats(s, t); const owned = t.faction === 'player'; const me = t.id === s.playerShipId;
    const hostileTo = hostile(s, 'player', t.faction);
    let h = `<h3>${esc(t.name)}</h3>
      <div class="row"><span style="color:#${FACTIONS[t.faction].color.toString(16)}">${FACTIONS[t.faction].name}</span><span>${SHIP_CLASSES[t.cls].name}</span></div>
      <div class="row dim"><span>${here(t.x, t.y, t.sector)}</span><span>${hostileTo ? '<span class="bad">HOSTILE</span>' : owned ? 'Owned' : 'Neutral'}</span></div>
      ${bar('shield', t.shield, st.shieldMax)}${bar('hull', t.hull, st.hullMax)}
      <div class="dim">Shield ${Math.round(t.shield)}/${Math.round(st.shieldMax)} · Hull ${Math.round(t.hull)}/${Math.round(st.hullMax)}</div>
      <div>Activity: ${orderLabel(s, t)}</div>`;
    if (owned) h += shipDetail(s, t, true);
    const flownByOther = owned && !me && isOtherPilotShip(s, t.id);
    if (owned && !me && !flownByOther) h += `<div class="row" style="margin-top:6px"><span>Order</span>${orderSelect(s, t)}</div>`;
    h += `<div class="actions">`;
    if (flownByOther) h += `<span class="coop">👤 Flown by ${esc(pilotName(s, t.id) ?? '')}</span> `;
    else if (owned && !me) h += `<button data-act="board" data-arg="${t.id}">Transfer aboard</button><button data-act="orderone" data-arg="${t.id}:follow">Follow me</button>`;
    if (!owned && ps) h += `<button data-act="ap-follow" data-arg="${t.id}">Autopilot: follow</button>`;
    if (!owned && ps && hostileTo) h += `<button data-act="ap-attack" data-arg="${t.id}">Autopilot: attack</button>`;
    if (!owned && hostileTo && c.fleetSel.size) h += `<button data-act="orders" data-arg="${[...c.fleetSel].join(',')}" data-x="attack:${t.id}">Selected (${c.fleetSel.size}): attack</button>`;
    if (ownedShips(s).length > 1 && !owned) h += `<button data-act="fleet-attack" data-arg="${t.id}">Fleet: attack</button>`;
    h += `<button data-act="desel">Clear</button></div>`;
    return h;
  }
  if (sel.kind === 'station') {
    const st = stationById(s, sel.id); if (!st) return '<p class="dim">Station gone.</p>';
    const hullPct = Math.round(stationHull(st) * 100), nMods = st.own?.cells.filter(x => x.built).length ?? 0;
    const hullRow = `<div class="row"><span>Structure</span><span class="${hullPct < 50 ? 'bad' : hullPct < 90 ? 'warn' : 'good'}">${hullPct}% · ${nMods} modules</span></div>${bar('hull', hullPct, 100)}`;
    if (isOwned(st)) return `<h3>${esc(st.name)}</h3><div class="row dim"><span>${here(st.x, st.y, st.sector)}</span></div>${hullRow}${stationSummary(s, st)}
      <div class="actions">${ps ? `<button data-act="ap-dock" data-arg="${st.id}">Autopilot: dock</button>` : ''}<button data-act="desel">Clear</button></div>`;
    const def = stationDef(st);
    const hostileTo = hostile(s, 'player', st.faction);
    const fleet = ownedShips(s).some(sh => sh.id !== s.playerShipId && !isOtherPilotShip(s, sh.id));
    const firing = c.fireAt === st.id;
    const attack = (ps && !hostileTo ? `<button data-act="fire-at" data-arg="${st.id}" class="${firing ? 'on' : ''}">${firing ? 'Hold fire' : 'Open fire'}</button>` : '')
      + (ps ? `<button data-act="ap-siege" data-arg="${st.id}">Autopilot: attack</button>` : '') + (fleet ? `<button data-act="fleet-siege" data-arg="${st.id}">Fleet: attack</button>` : '');
    const rows = GOOD_IDS.filter(g => def.buys.includes(g) || def.sells.includes(g)).map(g =>
      `<tr><td style="color:#${GOODS[g].color.toString(16)}"><img class="gi" src="${goodIcon(g)}" alt="">${GOODS[g].name}</td><td class="num">${fmt(st.stock[g])}</td><td class="num">${stationSells(st, g) ? priceToBuy(s, st, g, ps) : '—'}</td><td class="num">${stationBuys(st, g) ? priceToSell(s, st, g, ps) : '—'}</td></tr>`).join('');
    return `<h3>${esc(st.name)}</h3>
      <div class="row"><span style="color:#${FACTIONS[st.faction].color.toString(16)}">${FACTIONS[st.faction].name}</span><span>${def.name}</span></div>
      <div class="row dim"><span>${here(st.x, st.y, st.sector)}</span>${hostileTo ? '<span class="bad">Docking denied</span>' : ''}</div>
      ${hullRow}
      <table style="margin-top:6px"><tr><th>Good</th><th class="num">Stock</th><th class="num">Sells</th><th class="num">Buys</th></tr>${rows}</table>
      ${def.shipyard ? '<p class="good">Shipyard: ships, modules & weapons for sale.</p>' : ''}
      ${!hostileTo && attack ? `<p class="${firing ? 'bad' : 'dim'}">${firing ? 'Weapons free: your shots land on this station wherever you aim.' : 'Aim at it and fire (or click it again) to attack it.'} Attacking it turns the ${FACTIONS[st.faction].name} against you.</p>` : ''}
      <div class="actions">${ps && !hostileTo ? `<button data-act="ap-dock" data-arg="${st.id}">Autopilot: dock</button>` : ''}${attack}<button data-act="desel">Clear</button></div>`;
  }
  if (sel.kind === 'asteroid') {
    const a = s.asteroids.find(x => x.id === sel.id); if (!a) return '<p class="dim">Asteroid depleted.</p>';
    return `<h3>Asteroid</h3><div>Resource: <span style="color:#${GOODS[a.good].color.toString(16)}"><img class="gi" src="${goodIcon(a.good)}" alt="">${GOODS[a.good].name}</span></div>
      <div>Remaining: ${fmt(a.amount)} / ${fmt(a.max)}</div><div class="dim">${here(a.x, a.y, a.sector)}</div>
      <p class="dim">Fly within range and hold R to mine.</p>
      <div class="actions">${ps ? `<button data-act="ap-goto" data-arg="${a.sector}:${a.x}:${a.y}">Autopilot: fly to</button>` : ''}<button data-act="desel">Clear</button></div>`;
  }
  if (sel.kind === 'wreck') {
    const w = s.wrecks.find(x => x.id === sel.id); if (!w) return '<p class="dim">Wreck stripped.</p>';
    return `<h3>${esc(w.name)}</h3><div>Contents: ${goodsList(w.cargo)}${w.credits >= 1 ? `, ~${fmt(w.credits)} cr in salvage` : ''}</div>
      <div class="dim">${here(w.x, w.y, w.sector)}</div><p class="dim">Fly close and hold R to salvage.</p>
      <div class="actions">${ps ? `<button data-act="ap-goto" data-arg="${w.sector}:${w.x}:${w.y}">Autopilot: fly to</button>` : ''}<button data-act="desel">Clear</button></div>`;
  }
  // gate
  for (const sec of s.sectors) for (const g of sec.gates) if (g.id === sel.id) {
    const dest = s.sectors[g.to];
    return `<h3>Jump Gate</h3><div>${sec.name} → <b>${dest.name}</b></div><p class="dim">${dest.desc}</p>
      <div class="actions">${ps ? `<button data-act="ap-sector" data-arg="${g.to}">Autopilot: travel to ${dest.name}</button>` : ''}<button data-act="desel">Clear</button></div>`;
  }
  return '';
}

function shipDetail(s: GameState, sh: Ship, compact = false): string {
  const st = shipStats(s, sh);
  const crew = sh.crew.map(id => charById(s, id)).filter(Boolean) as Character[];
  return `<div style="margin-top:4px">Cargo ${Math.floor(cargoUsed(sh.cargo))}/${st.cargoMax}: <span class="dim">${goodsList(sh.cargo)}</span></div>
    ${compact ? '' : `<div class="dim">Modules: ${(Object.keys(MODULES) as ModuleId[]).map(m => `${MODULES[m].name.split(' ')[0]} ${sh.modules[m]}`).join(' · ')}</div>`}
    <div>Crew: ${crew.length ? crew.map(c => `${esc(c.name)} <span class="dim">(${c.role}${c.health < 100 ? `, ${Math.round(c.health)}%` : ''})</span>`).join(', ') : '<span class="bad">none</span>'}</div>`;
}

// ---------------- Minimap ----------------
export function renderMinimap(c: Ctl) {
  const s = c.s!; const cv = $('minimap') as HTMLCanvasElement; const g = cv.getContext('2d')!;
  const sec = c.r.viewSector; const k = 96 / 3400;
  g.clearRect(0, 0, 200, 200);
  g.strokeStyle = '#1f3348'; g.beginPath(); g.arc(100, 100, 96, 0, Math.PI * 2); g.stroke();
  const P = (x: number, y: number) => [100 + x * k, 100 + y * k];
  for (const a of s.asteroids) if (a.sector === sec) { const [x, y] = P(a.x, a.y); g.fillStyle = '#' + GOODS[a.good].color.toString(16).padStart(6, '0') + '88'; g.fillRect(x, y, 1.5, 1.5); }
  for (const w of s.wrecks) if (w.sector === sec) { const [x, y] = P(w.x, w.y); g.fillStyle = '#ffb347'; g.fillRect(x - 1.5, y - 1.5, 3, 3); }
  for (const gt of s.sectors[sec].gates) { const [x, y] = P(gt.x, gt.y); g.strokeStyle = '#5fb4ff'; g.beginPath(); g.arc(x, y, 4, 0, Math.PI * 2); g.stroke(); }
  for (const st of s.stations) if (st.sector === sec) { const [x, y] = P(st.x, st.y); g.fillStyle = '#' + FACTIONS[st.faction].color.toString(16).padStart(6, '0'); g.fillRect(x - 3, y - 3, 6, 6); }
  for (const sh of s.ships) if (sh.sector === sec && sh.dockedAt == null) {
    const [x, y] = P(sh.x, sh.y);
    g.fillStyle = sh.id === s.playerShipId ? '#ffffff' : sh.faction === 'player' ? '#4fd1ff' : hostile(s, 'player', sh.faction) ? '#ff5a4f' : '#7f93a8';
    g.fillRect(x - 1.5, y - 1.5, sh.id === s.playerShipId ? 4 : 3, sh.id === s.playerShipId ? 4 : 3);
  }
  // camera view rect
  const W = c.r.app.screen.width / c.r.cam.zoom, H = c.r.app.screen.height / c.r.cam.zoom;
  const [vx, vy] = P(c.r.cam.x - W / 2, c.r.cam.y - H / 2);
  g.strokeStyle = 'rgba(255,255,255,0.25)'; g.strokeRect(vx, vy, W * k, H * k);
  $('mm-label').textContent = s.sectors[sec].name + ' · M: galaxy map';
}

// ---------------- Modals ----------------
export function renderModal(c: Ctl) {
  const m = $('modal');
  if (!c.modal) { m.classList.add('hidden'); m.innerHTML = ''; (m as any)._html = ''; (m as any)._kind = ''; return; }
  m.classList.remove('hidden');
  let body = '';
  switch (c.modal) {
    case 'title': body = titleScreen(c); break;
    case 'dock': body = dockScreen(c); break;
    case 'char': body = charScreen(c); break;
    case 'map': body = mapScreen(c); break;
    case 'missions': body = missionsScreen(c); break;
    case 'saves': body = savesScreen(c); break;
    case 'help': body = helpScreen(); break;
    case 'gameover': body = gameOverScreen(c); break;
    case 'station': body = stationModal(c, head); break;
  }
  if (!c.modal) { m.classList.add('hidden'); m.innerHTML = ''; (m as any)._html = ''; (m as any)._kind = ''; return; }
  const changed = (m as any)._kind !== c.modal + c.dockTab;
  (m as any)._kind = c.modal + c.dockTab;
  if (changed && m.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
  setHTML(m, `<div class="dialog${c.modal === 'map' ? ' wide' : c.modal === 'station' || (c.modal === 'dock' && c.dockTab === 'station') ? ' wide' : ''}">${body}</div>`, changed);
}

function head(title: string, closable = true) {
  return `<div class="head"><h2>${title}</h2>${closable ? '<button data-act="close">Close [Esc]</button>' : ''}</div>`;
}

function titleScreen(c: Ctl) {
  const saves = listSaves();
  return `<div class="title-screen">
    <h1>STARFALL</h1>
    <div class="tag">You are not the universe's chosen hero. You are just another operator trying to survive.</div>
    <div class="cols" style="text-align:left">
      <div>
        <h3>New operator</h3>
        <div class="row" style="margin-bottom:6px"><span>Name</span><input id="newname" value="${esc(c.newName)}" maxlength="24" style="flex:1"></div>
        ${(Object.keys(BACKGROUNDS) as BackgroundId[]).map(b => `<div class="bg-opt ${c.newBg === b ? 'sel' : ''}" data-act="bg" data-arg="${b}"><b>${BACKGROUNDS[b].name}</b><br><span class="dim">${BACKGROUNDS[b].desc}</span></div>`).join('')}
        <div class="actions" style="justify-content:center;margin-top:10px"><button class="primary" data-act="newgame">Launch ▶</button></div>
        <h3 style="margin-top:14px">Join a co-op session</h3>
        <div class="row"><span>Code</span><input id="joincode" value="${esc(c.net.joinCode)}" maxlength="8" placeholder="ABCD" style="flex:1;text-transform:uppercase">
          <button class="primary" data-act="mp-join" ${c.net.role === 'connecting' ? 'disabled' : ''}>${c.net.role === 'connecting' ? 'Connecting…' : 'Join ▶'}</button></div>
        <p class="dim">Uses the name and background above. You fly your own ship; credits, reputation and the fleet are shared with the host's organization.</p>
      </div>
      <div>
        <h3>Continue</h3>
        ${saves.length ? saves.map(sv => `<div class="card row"><span><b>${sv.slot === 'auto' ? 'Autosave' : 'Slot ' + sv.slot}</b> · ${esc(sv.captain)}<br><span class="dim">${gameTime(sv.time)} · ${fmt(sv.credits)} cr · ${new Date(sv.savedAt).toLocaleString()}</span></span><button data-act="load" data-arg="${sv.slot}">Load</button></div>`).join('') : '<p class="dim">No saved games.</p>'}
        <h3 style="margin-top:14px">The situation</h3>
        <p class="dim">Eleven star systems linked by jump lanes. You own a single corvette, a small crew and a little money. The universe runs without you: freighters haul goods, miners strip asteroids, patrols hunt pirates, prices shift with supply. Mine, trade, salvage, hire crew, buy ships and put them to work. Death is permanent — but your organization can outlive you.</p>
        ${audioControls()}
      </div>
    </div></div>`;
}

function gameOverScreen(c: Ctl) {
  const s = c.s!;
  return `<div class="title-screen"><h1 style="font-size:40px">LOST AMONG THE STARS</h1>
    <p>${esc(s.log[s.log.length - 1]?.msg ?? '')}</p>
    <p class="dim">Survived until ${gameTime(s.time)} · Earned ${fmt(s.stats.earned)} cr · Kills ${s.stats.kills} · Mined ${fmt(s.stats.mined)} units · Trades ${s.stats.trades}</p>
    <button class="primary" data-act="totitle">Return to title</button></div>`;
}

function helpScreen() {
  const k = (x: string) => `<span class="kbd">${x}</span>`;
  return `${head('Flight manual')}
  <div class="cols"><div>
    <h3>Controls</h3>
    <p>The ship's nose follows the mouse · ${k('W')}/${k('S')} thrust / reverse · ${k('A')}/${k('D')} strafe left / right · ${k('X')} brake</p>
    <p>${k('Space')} or ${k('Left click')} fire (guns lean toward the lead marker ◆ when it's inside the arc; green = will hit, yellow = turn more, red = out of range) · ${k('R')} (hold) mine asteroid / salvage wreck</p>
    <p>${k('E')} dock / undock · ${k('Enter')} station menu when docked</p>
    <p>${k('Tab')} target nearest hostile · ${k('Left click')} select object</p>
    <p>${k('Mouse wheel')} zoom (the camera stays on your ship)</p>
    <p>${k('C')} crew · ${k('M')} galaxy map · ${k('J')} contracts · ${k('N')} mute · ${k('F5')} quick save</p>
    <p><b>Your ships</b> (Organization panel): click a ship to select it, ${k('Ctrl')}+click / ${k('Shift')}+click to select more, then order them all at once. Put them in fleets: ${k('Shift')}+${k('1')}–${k('9')} makes the selection fleet N, ${k('1')}–${k('9')} selects fleet N.</p>
    <p>Fly through a jump gate to travel to the next system. Gates sit on the side of the system that faces their destination on the galaxy map. Open the map to see what's in every system and set a course.</p>
  </div><div>
    <h3>Getting started</h3>
    <p>1. Dock at <b>Haven Exchange</b> to check prices. Hubs sell hydrogen cheaply; outposts turn it into energy cells.</p>
    <p>2. Your corvette has a weak mining laser: mine ore or ice nearby and sell where prices are highest. Watch the stock levels — prices follow supply and demand.</p>
    <p>3. Hire crew at any station. Crew skills (piloting, gunnery, mining, trading, engineering…) affect your ship and improve with use.</p>
    <p>4. Buy a Mining Vessel or Freighter at <b>Directorate Yards</b> (Industrial Belt), hire someone to fly it, and set it to Auto-mine or Auto-trade. It earns while you do other things.</p>
    <p>5. The <b>Outer Rim</b> has rare metals, derelicts and pirates. Killing pirates earns Directorate bounties.</p>
    <p>6. Stations post <b>contracts</b>: supply runs, courier jobs, pirate bounties, hunts and salvage recovery. They pay well and raise your standing, but failing one costs reputation.</p>
    <p class="warn">Crew wages and ship upkeep are paid every in-game hour. If your captain dies, the most senior crew member takes over.</p>
  </div></div>`;
}

function audioControls() {
  const p = audio.prefs;
  return `<h3 style="margin-top:12px">Audio</h3>
    <div class="card">
      <div class="row"><span>Master volume</span><input type="range" min="0" max="100" value="${Math.round(p.volume * 100)}" data-input="vol" style="flex:1;margin:0 10px"><button data-act="mute">${p.muted ? '🔇 Unmute' : '🔊 Mute'}</button></div>
      <div class="row" style="margin-top:6px"><span>Ambient music</span><input type="range" min="0" max="100" value="${Math.round(p.music * 100)}" data-input="music" style="flex:1;margin:0 10px"><span class="dim">${Math.round(p.music * 100)}%</span></div>
    </div>`;
}

function coopCard(c: Ctl) {
  const link = `${location.origin}${location.pathname}?join=${c.net.code}`;
  if (c.net.role === 'host') return `<h3>Co-op</h3><div class="card">
      <div class="row"><span>Session code <b class="coop" style="font-size:18px;letter-spacing:3px">${c.net.code}</b></span><button data-act="mp-stop">Stop hosting</button></div>
      <div class="row" style="margin-top:6px"><input readonly value="${esc(link)}" style="flex:1" onclick="this.select()"><button data-act="mp-copy" data-arg="${esc(link)}">Copy link</button></div>
      <p class="dim">Online: ${c.net.players.length ? c.net.players.map(esc).join(', ') : 'nobody yet'}. Friends open the link (or enter the code on the title screen). They connect straight to this browser over the internet.</p></div>`;
  return `<h3>Co-op</h3><div class="card row"><span>Open this game to friends. Each gets their own ship in your organization; credits, reputation and the fleet are shared.</span>
    <button class="primary" data-act="mp-host" ${c.net.role === 'connecting' ? 'disabled' : ''}>Host co-op</button></div>`;
}

function savesScreen(c: Ctl) {
  if (c.net.role === 'guest') return `${head('Menu')}
    <h3>Co-op</h3><div class="card row"><span>Connected to session <b class="coop">${c.net.code}</b> · ${c.net.players.length + 1} online<br><span class="dim">The host saves the game. Rejoin with the same name to get your captain back.</span></span><button data-act="totitle">Leave session</button></div>
    ${audioControls()}`;
  const saves = listSaves();
  return `${head('Save / Load')}
    ${coopCard(c)}
    ${SLOTS.map(sl => { const sv = saves.find(x => x.slot === sl); return `<div class="card row"><span><b>${sl === 'auto' ? 'Autosave' : 'Slot ' + sl}</b> ${sv ? `· ${esc(sv.captain)} · <span class="dim">${gameTime(sv.time)} · ${fmt(sv.credits)} cr · ${new Date(sv.savedAt).toLocaleString()}</span>` : '<span class="dim">empty</span>'}</span>
      <span>${sl !== 'auto' ? `<button data-act="save" data-arg="${sl}">Save</button> ` : ''}${sv ? `<button data-act="load" data-arg="${sl}">Load</button>` : ''}</span></div>`; }).join('')}
    <p class="dim">The game autosaves every minute and when the tab closes. Saves are stored in this browser.</p>
    ${audioControls()}
    <div class="actions"><button data-act="totitle">${c.net.role === 'host' ? 'End session & quit to title' : 'Quit to title'}</button></div>`;
}

function charScreen(c: Ctl) {
  const s = c.s!; const pc = playerChar(s)!;
  const loc = (ch: Character) => ch.shipId != null ? `aboard ${esc(shipById(s, ch.shipId)?.name ?? '?')}` : ch.stationId != null ? `at ${esc(stationById(s, ch.stationId)?.name ?? '?')}` : '—';
  const others = s.chars.filter(x => x.id !== pc.id);
  return `${head('Character & Crew')}
  <div class="cols"><div class="card">
    <h3>${esc(pc.name)} <span class="dim">— commander</span></h3>
    <div>${BACKGROUNDS[pc.background].name} · ${loc(pc)} · Kills ${pc.kills}</div>
    <div class="row"><span>Health</span><span>${Math.round(pc.health)}%</span></div>${bar('hp', pc.health, 100)}
    <h4 class="dim" style="margin-top:8px">Attributes</h4>
    <div class="skillgrid">${ATTRS.map(a => `<span>${a.slice(0, 3).toUpperCase()} <b>${pc.attrs[a]}</b></span>`).join('')}</div>
    <h4 class="dim" style="margin-top:8px">Skills (improve through use)</h4>
    <div class="skillgrid">${SKILLS.map(k => `<span>${k} <b>${pc.skills[k].toFixed(1)}</b></span>`).join('')}</div>
    <h4 class="dim" style="margin-top:8px">Equipment</h4>
    <div class="dim">Flight suit · Pressure helmet · Sidearm · Multitool</div>
  </div><div>
    <h3>Crew (${others.length})</h3>
    ${others.length ? '' : '<p class="dim">No crew besides you. Hire people at stations.</p>'}
    ${others.map(ch => `<div class="card">
      <div class="row"><b>${esc(ch.name)}</b><span class="dim">${BACKGROUNDS[ch.background].name}</span></div>
      <div class="row"><span>${loc(ch)} · wage ${ch.wage} cr/h</span>
        <select data-change="role" data-arg="${ch.id}">${ROLES.map(r => `<option value="${r}" ${ch.role === r ? 'selected' : ''}>${r}</option>`).join('')}</select></div>
      ${bar('hp', ch.health, 100)}
      <div class="skillgrid dim">${SKILLS.map(k => `<span>${k.slice(0, 5)} ${Math.floor(ch.skills[k])}</span>`).join('')}</div>
    </div>`).join('')}
    <p class="dim">Role determines which skills a crew member applies at full strength. Off-role skills count at 50%.</p>
  </div></div>`;
}

const hex = (n: number) => '#' + n.toString(16).padStart(6, '0');
const DANGER: [string, string][] = [['Policed', '#7be37b'], ['Contested', '#ffd166'], ['Lawless', '#ff6b4a']];
const shipDot = (s: GameState, sh: Ship) => sh.id === s.playerShipId ? '#ffffff' : sh.faction === 'player' ? '#4fd1ff' : hostile(s, 'player', sh.faction) ? '#ff5a4f' : '#8fa3b8';
const diamond = (x: number, y: number, r: number, w: number) => `<path d="M${x} ${y - r}L${x + r} ${y}L${x} ${y + r}L${x - r} ${y}Z" fill="none" stroke="#ffd166" stroke-width="${w}"/>`;

/** Galaxy map: every system with a live miniature of what's in it, the jump lanes between them, and a large
 *  minimap plus details for the selected system. */
function mapScreen(c: Ctl) {
  const s = c.s!; const ps = playerShip(s);
  const here = c.r.viewSector;
  const selId = Math.max(0, Math.min(s.sectors.length - 1, c.mapSel));
  const sel = s.sectors[selId];
  const targets = activeMissions(s).map(m => missionTarget(s, m)).filter(t => !!t) as NonNullable<ReturnType<typeof missionTarget>>[];
  const flying = s.ships.filter(sh => sh.dockedAt == null);

  // lanes on the autopilot route, as "lo-hi" system pairs
  const dest = ps?.order.type === 'goto' ? ps.order.sector : ps?.order.type === 'dock' ? stationById(s, ps.order.stationId)?.sector : undefined;
  const route = new Set<string>();
  if (ps && ps.autopilot && dest != null) for (let cur = ps.sector, n = 0; cur !== dest && n < 40; n++) {
    const nx = nextSector(s, cur, dest); if (nx === cur || nx == null) break;
    route.add(Math.min(cur, nx) + '-' + Math.max(cur, nx)); cur = nx;
  }

  // ---- galaxy ----
  const R = 44, k = (R - 3) / 3300;
  let g = `<svg class="galaxy" viewBox="0 0 1000 660">`;
  for (let i = 0; i < 110; i++) g += `<circle cx="${(i * 397 + 31) % 1000}" cy="${(i * 233 + (i * i) % 97) % 660}" r="${0.4 + (i % 3) * 0.4}" fill="#fff" opacity="${0.12 + (i % 5) * 0.05}"/>`;
  for (const sec of s.sectors) for (const gt of sec.gates) if (gt.to > sec.id) {
    const o = s.sectors[gt.to], on = route.has(sec.id + '-' + gt.to);
    g += `<line x1="${sec.gx}" y1="${sec.gy}" x2="${o.gx}" y2="${o.gy}" stroke="${on ? '#4fd1ff' : '#2c4a66'}" stroke-width="${on ? 3 : 2}" ${on ? '' : 'stroke-dasharray="6 6"'}/>`;
  }
  for (const sec of s.sectors) {
    const X = (v: number) => (sec.gx + v * k).toFixed(1), Y = (v: number) => (sec.gy + v * k).toFixed(1);
    const col = hex(FACTIONS[sec.faction].color), [dl, dc] = DANGER[sec.danger] ?? DANGER[0];
    const nSt = s.stations.filter(st => st.sector === sec.id).length;
    const nHost = flying.filter(sh => sh.sector === sec.id && hostile(s, 'player', sh.faction)).length;
    const nMine = ownedShips(s).filter(sh => sh.sector === sec.id).length;
    g += `<g class="sys${sec.id === selId ? ' sel' : ''}" data-act="map-sel" data-arg="${sec.id}">
      <title>${sec.name} — ${FACTIONS[sec.faction].name}, ${dl.toLowerCase()}. ${nSt} station${nSt === 1 ? '' : 's'}${nHost ? `, ${nHost} hostile` : ''}.</title>
      <circle cx="${sec.gx}" cy="${sec.gy}" r="${R}" fill="#060d17"/>
      <circle class="body" cx="${sec.gx}" cy="${sec.gy}" r="${R}" fill="${hex(sec.hue)}" fill-opacity="0.45" stroke="${col}" stroke-width="1.5"/>`;
    for (const f of sec.fields) g += `<circle cx="${X(f.x)}" cy="${Y(f.y)}" r="${(f.r * k).toFixed(1)}" fill="${hex(GOODS[f.goods[0]].color)}" opacity="0.3"/>`;
    for (const gt of sec.gates) g += `<circle cx="${X(gt.x)}" cy="${Y(gt.y)}" r="2.2" fill="none" stroke="#5fb4ff" stroke-width="0.8"/>`;
    for (const st of s.stations) if (st.sector === sec.id) g += `<rect x="${(+X(st.x) - 2.5).toFixed(1)}" y="${(+Y(st.y) - 2.5).toFixed(1)}" width="5" height="5" fill="${hex(FACTIONS[st.faction].color)}"/>`;
    for (const w of s.wrecks) if (w.sector === sec.id) g += `<circle cx="${X(w.x)}" cy="${Y(w.y)}" r="1.6" fill="#ffb347"/>`;
    for (const sh of flying) if (sh.sector === sec.id && sh.id !== s.playerShipId) g += `<circle cx="${X(sh.x)}" cy="${Y(sh.y)}" r="1.3" fill="${shipDot(s, sh)}"/>`;
    for (const t of targets) if (t.sector === sec.id) g += diamond(+X(t.x), +Y(t.y), 4, 1.2);
    if (ps && ps.sector === sec.id) g += `<circle cx="${X(ps.x)}" cy="${Y(ps.y)}" r="2.6" fill="#fff"/>`;
    if (sec.id === selId) g += `<circle cx="${sec.gx}" cy="${sec.gy}" r="${R + 5}" fill="none" stroke="#ffe066" stroke-width="2"/>`;
    if (sec.id === here) g += `<circle cx="${sec.gx}" cy="${sec.gy}" r="${R + 9}" fill="none" stroke="#4fd1ff" stroke-width="1.2" stroke-dasharray="3 3"/>
      <text x="${sec.gx}" y="${sec.gy - R - 13}" class="lbl" fill="#4fd1ff" font-size="11" text-anchor="middle">▼ YOU</text>`;
    if (nMine && !(ps && ps.sector === sec.id && nMine === 1)) g += `<circle cx="${sec.gx + R * 0.74}" cy="${sec.gy - R * 0.74}" r="8" fill="#0b2a3a" stroke="#4fd1ff"/><text x="${sec.gx + R * 0.74}" y="${sec.gy - R * 0.74 + 3.5}" fill="#4fd1ff" font-size="10" text-anchor="middle">${nMine}</text>`;
    if (nHost) g += `<circle cx="${sec.gx - R * 0.74}" cy="${sec.gy - R * 0.74}" r="8" fill="#3a0f0f" stroke="#ff5a4f"/><text x="${sec.gx - R * 0.74}" y="${sec.gy - R * 0.74 + 3.5}" fill="#ff5a4f" font-size="10" text-anchor="middle">${nHost}</text>`;
    g += `<text x="${sec.gx}" y="${sec.gy + R + 16}" class="lbl" fill="#fff" font-size="14" font-weight="${sec.id === here ? 'bold' : 'normal'}" text-anchor="middle">${sec.name}</text>
      <text x="${sec.gx}" y="${sec.gy + R + 29}" class="lbl" font-size="10" text-anchor="middle"><tspan fill="${col}">${FACTIONS[sec.faction].short}</tspan><tspan fill="#5d7085"> · </tspan><tspan fill="${dc}">${dl}</tspan></text></g>`;
  }
  g += `</svg>`;

  // ---- selected system: large minimap ----
  const K = 140 / 3300;
  const sx = (v: number) => (v * K).toFixed(1);
  let m = `<svg class="sysmap" viewBox="-150 -150 300 300">
    <circle r="140" fill="${hex(sel.hue)}" fill-opacity="0.25" stroke="#2c4a66"/>`;
  for (const f of sel.fields) m += `<circle cx="${sx(f.x)}" cy="${sx(f.y)}" r="${sx(f.r + 60)}" fill="${hex(GOODS[f.goods[0]].color)}" opacity="0.1"/>`;
  for (const a of s.asteroids) if (a.sector === selId) m += `<circle cx="${sx(a.x)}" cy="${sx(a.y)}" r="1.3" fill="${hex(GOODS[a.good].color)}"/>`;
  for (const gt of sel.gates) {
    const o = s.sectors[gt.to], lx = gt.x * K * 0.86, ly = gt.y * K * 0.86 + 3;
    m += `<g class="obj" data-act="map-sel" data-arg="${gt.to}"><title>Jump gate to ${o.name}</title><circle cx="${sx(gt.x)}" cy="${sx(gt.y)}" r="4.5" fill="#0b2034" stroke="#5fb4ff" stroke-width="1.2"/>
      <text x="${lx.toFixed(1)}" y="${ly.toFixed(1)}" class="lbl" fill="#9fd4ff" font-size="7" text-anchor="${lx > 30 ? 'end' : lx < -30 ? 'start' : 'middle'}">→ ${o.name}</text></g>`;
  }
  for (const w of s.wrecks) if (w.sector === selId) m += `<g class="obj" data-act="map-obj" data-arg="wreck:${w.id}"><title>${esc(w.name)}</title><circle cx="${sx(w.x)}" cy="${sx(w.y)}" r="3" fill="#ffb347"/></g>`;
  for (const st of s.stations) if (st.sector === selId) {
    const x = st.x * K, y = st.y * K;
    m += `<g class="obj" data-act="map-obj" data-arg="station:${st.id}"><title>${esc(st.name)} — ${STATION_TYPES[st.type].name}</title>
      <rect x="${(x - 4).toFixed(1)}" y="${(y - 4).toFixed(1)}" width="8" height="8" fill="${hex(FACTIONS[st.faction].color)}"/>
      <text x="${x.toFixed(1)}" y="${(y + 12).toFixed(1)}" class="lbl" fill="#cfe0ef" font-size="7" text-anchor="middle">${esc(st.name)}</text></g>`;
  }
  for (const sh of flying) if (sh.sector === selId) m += `<circle cx="${sx(sh.x)}" cy="${sx(sh.y)}" r="${sh.id === s.playerShipId ? 3.2 : 1.9}" fill="${shipDot(s, sh)}"${sh.id === s.playerShipId ? ' stroke="#4fd1ff" stroke-width="1"' : ''}/>`;
  for (const t of targets) if (t.sector === selId) m += diamond(t.x * K, t.y * K, 6, 1.4);
  const sp = c.sel && c.r.selPos(s, c.sel);
  if (sp && sp.sector === selId) m += `<circle cx="${sx(sp.x)}" cy="${sx(sp.y)}" r="${Math.max(6, sp.r * K + 4).toFixed(1)}" fill="none" stroke="#ffe066" stroke-width="1.2"/>`;
  m += `</svg>`;

  // ---- selected system: details ----
  const [dl, dc] = DANGER[sel.danger] ?? DANGER[0];
  const stns = s.stations.filter(st => st.sector === selId);
  const goods = [...new Set(sel.fields.flatMap(f => f.goods))];
  const traffic = (Object.keys(FACTIONS) as (keyof typeof FACTIONS)[]).map(f => [f, flying.filter(sh => sh.sector === selId && sh.faction === f).length] as const).filter(([, n]) => n);
  const wr = s.wrecks.filter(w => w.sector === selId);
  const jumps = ps ? hops(s, ps.sector, selId) : 0;
  const contracts = activeMissions(s).filter(mm => missionTarget(s, mm)?.sector === selId);
  const d = `<h3 style="margin:0">${sel.name}</h3>
    <div class="row"><span style="color:${hex(FACTIONS[sel.faction].color)}">${FACTIONS[sel.faction].name}</span><span style="color:${dc}">${dl}</span></div>
    <p class="dim" style="margin:4px 0">${sel.desc}</p>
    ${m}
    <div class="map-legend dim"><span style="color:#fff">●</span> you <span style="color:#4fd1ff">●</span> fleet <span style="color:#ff5a4f">●</span> hostile <span style="color:#8fa3b8">●</span> other · <span style="color:#ffb347">●</span> wreck · <span style="color:#ffd166">◇</span> contract</div>
    <div class="actions">${selId === here ? '<span class="good">You are here</span>' : ps ? `<button class="primary" data-act="ap-sector" data-arg="${selId}">Set course · ${jumps} jump${jumps === 1 ? '' : 's'}</button>` : ''}</div>
    <h4>Stations</h4>${stns.length ? stns.map(st => `<div class="row map-link" data-act="map-obj" data-arg="station:${st.id}"><span style="color:${hex(FACTIONS[st.faction].color)}">■ ${esc(st.name)}</span><span class="dim">${STATION_TYPES[st.type].name}${hostile(s, 'player', st.faction) ? ' <span class="bad">denied</span>' : ''}</span></div>`).join('') : '<div class="dim">None</div>'}
    <h4>Resources</h4><div>${goods.map(gd => `<span style="color:${hex(GOODS[gd].color)};margin-right:8px;white-space:nowrap"><img class="gi" src="${goodIcon(gd)}" alt="">${GOODS[gd].name}</span>`).join('')} <span class="dim">· ${s.asteroids.filter(a => a.sector === selId).length} asteroids</span></div>
    <h4>Traffic</h4><div>${traffic.length ? traffic.map(([f, n]) => `<span style="color:${hex(FACTIONS[f].color)};margin-right:8px">${n} ${FACTIONS[f].short}</span>`).join('') : '<span class="dim">No ships in flight</span>'}</div>
    ${wr.length ? `<h4>Signals</h4>${wr.map(w => `<div class="map-link warn" data-act="map-obj" data-arg="wreck:${w.id}">● ${esc(w.name)}</div>`).join('')}` : ''}
    ${contracts.length ? `<h4>Contracts here</h4>${contracts.map(mm => `<div style="color:#ffd166">${MISSION_KINDS[mm.kind].icon} ${esc(mm.title)}</div>`).join('')}` : ''}
    <h4>Jump lanes</h4><div>${sel.gates.map(gt => `<span class="map-link" data-act="map-sel" data-arg="${gt.to}" style="margin-right:10px">→ ${s.sectors[gt.to].name}</span>`).join('')}</div>`;

  return `${head(`Galaxy map <span class="dim" style="font-size:13px">${s.sectors.length} systems · click a system to inspect it</span>`)}
    <div class="map-grid"><div>${g}</div><div class="map-side">${d}</div></div>`;
}

function dockScreen(c: Ctl) {
  const s = c.s!; const ps = playerShip(s); const pc = playerChar(s)!;
  const stId = ps?.dockedAt ?? pc.stationId;
  const st = stationById(s, stId);
  if (!st) { c.modal = null; return ''; }
  const def = stationDef(st);
  const nOffers = offersAt(s, st.id).length;
  const own = isOwned(st) ? st : null;
  const tabs: Ctl['dockTab'][] = own ? ['station', 'market', 'crew', 'services'] : ['market', 'contracts', ...(def.shipyard ? ['shipyard' as const] : []), 'crew', 'services'];
  if (!tabs.includes(c.dockTab)) c.dockTab = 'market';
  let body = '';
  const dockedHere = ownedShips(s).filter(sh => sh.dockedAt === st.id);

  if (own && c.dockTab === 'station') {
    body = stationPanel(c, own);
  } else if (own && c.dockTab === 'market') {
    body = storageTab(s, own, ps);
  } else if (c.dockTab === 'market') {
    if (!ps) body = '<p class="warn">You need a ship to trade.</p>';
    else {
      const stats = shipStats(s, ps); const free = stats.cargoMax - cargoUsed(ps.cargo);
      body = `<div class="row"><span>Cargo: ${Math.floor(cargoUsed(ps.cargo))}/${stats.cargoMax} (${Math.floor(free)} free)</span><span class="dim">Trading skill aboard: ${Math.floor(crewSkill(s, ps, 'trading'))} (better prices)</span></div>
      <table><tr><th>Commodity</th><th class="num">Station stock</th><th class="num">Buy price</th><th></th><th class="num">Sell price</th><th class="num">In hold</th><th></th></tr>
      ${GOOD_IDS.filter(g => def.buys.includes(g) || def.sells.includes(g) || (ps.cargo[g] ?? 0) >= 1).map(g => {
        const canBuy = stationSells(st, g), canSell = stationBuys(st, g) && (ps.cargo[g] ?? 0) >= 1;
        const bp = priceToBuy(s, st, g, ps), sp = priceToSell(s, st, g, ps);
        const ratio = st.stock[g] / Math.max(1, st.target[g]);
        return `<tr><td style="color:#${GOODS[g].color.toString(16)}"><img class="gi" src="${goodIcon(g)}" alt="">${GOODS[g].name}</td>
          <td class="num">${fmt(st.stock[g])} <span class="${ratio < 0.5 ? 'bad' : ratio > 1.3 ? 'good' : 'dim'}">${ratio < 0.5 ? '▼low' : ratio > 1.3 ? '▲high' : ''}</span></td>
          <td class="num">${def.sells.includes(g) ? bp + ' cr' : '<span class="dim">—</span>'}</td>
          <td>${def.sells.includes(g) ? `<button data-act="buy" data-arg="${g}:10" ${canBuy ? '' : 'disabled'}>+10</button> <button data-act="buy" data-arg="${g}:max" ${canBuy ? '' : 'disabled'}>Max</button>` : ''}</td>
          <td class="num">${def.buys.includes(g) ? sp + ' cr' : '<span class="dim">—</span>'}</td>
          <td class="num">${Math.floor(ps.cargo[g] ?? 0)}</td>
          <td>${def.buys.includes(g) ? `<button data-act="sell" data-arg="${g}:10" ${canSell ? '' : 'disabled'}>-10</button> <button data-act="sell" data-arg="${g}:all" ${canSell ? '' : 'disabled'}>All</button>` : ''}</td></tr>`;
      }).join('')}</table>
      <p class="dim">Prices move with stock levels: low stock → high prices. ${def.recipes.length ? 'Production: ' + def.recipes.map(r => `${Object.entries(r.input).map(([g, n]) => n + ' ' + GOODS[g as Good].name).join(' + ')} → ${Object.entries(r.output).map(([g, n]) => n + ' ' + GOODS[g as Good].name).join(', ')}`).join(' · ') : ''}</p>`;
    }
  } else if (c.dockTab === 'contracts') {
    body = contractsTab(s, st);
  } else if (c.dockTab === 'shipyard') {
    body = `<h3>Ships for sale</h3><table><tr><th>Class</th><th class="num">Hull</th><th class="num">Shield</th><th class="num">Speed</th><th class="num">Cargo</th><th class="num">Mining</th><th class="num">Crew</th><th>Materials in yard</th><th class="num">Price</th><th></th></tr>
      ${(Object.keys(SHIP_CLASSES) as ShipClass[]).map(k => { const d = SHIP_CLASSES[k]; return `<tr><td><b>${d.name}</b><br><span class="dim">${d.desc}</span></td><td class="num">${d.hull}</td><td class="num">${d.shield}</td><td class="num">${d.speed}</td><td class="num">${d.cargo}</td><td class="num">${d.mining || '—'}</td><td class="num">${d.crewMax}</td><td>${shipMatsHtml(st, k)}</td><td class="num">${fmt(d.price)}</td><td><button data-act="buyship" data-arg="${k}" ${s.credits >= d.price && canBuildShip(st, k) ? '' : 'disabled'}>Buy</button></td></tr>`; }).join('')}</table>
      <p class="dim">A ship can only be bought once the yard has every material to build it in stock. New ships come with a captain.</p>`;
    if (ps) {
      body += `<div class="cols" style="margin-top:10px"><div><h3>Modules for ${esc(ps.name)}</h3>
        ${(Object.keys(MODULES) as ModuleId[]).map(m => { const lvl = ps.modules[m]; const price = MODULES[m].basePrice * (lvl + 1); return `<div class="row card"><span>${MODULES[m].name} <b>Mk${lvl + 1}</b><br><span class="dim">${MODULES[m].desc}</span></span>${lvl < MAX_MODULE_LEVEL ? `<button data-act="module" data-arg="${m}" ${s.credits >= price ? '' : 'disabled'}>Upgrade ${fmt(price)} cr</button>` : '<span class="dim">MAX</span>'}</div>`; }).join('')}
      </div><div><h3>Weapons</h3>
        ${(Object.keys(WEAPONS) as WeaponId[]).map(w => { const d = WEAPONS[w]; return `<div class="row card"><span>${d.name}<br><span class="dim">${d.dmg} dmg · ${(1 / d.cd).toFixed(1)}/s · range ${d.range}${d.homing ? ' · homing' : ''}${d.vsHull > 1 ? ' · anti-hull' : ''}</span></span>${ps.weapon === w ? '<span class="good">Installed</span>' : `<button data-act="weapon" data-arg="${w}" ${s.credits >= d.price ? '' : 'disabled'}>${d.price ? fmt(d.price) + ' cr' : 'Free'}</button>`}</div>`; }).join('')}
      </div></div>`;
    }
  } else if (c.dockTab === 'crew') {
    const targets = dockedHere;
    const stranded = s.chars.filter(ch => ch.stationId === st.id);
    body = `<div class="cols"><div><h3>Recruits for hire</h3>
      ${st.recruits.length ? '' : '<p class="dim">Nobody looking for work right now. Check back later.</p>'}
      ${st.recruits.map((r, i) => `<div class="card"><div class="row"><b>${esc(r.name)}</b><span class="dim">${BACKGROUNDS[r.background].name}</span></div>
        <div class="skillgrid dim">${SKILLS.map(k => `<span>${k.slice(0, 5)} <b style="color:${r.skills[k] >= 25 ? '#7be37b' : '#cfe0ef'}">${Math.floor(r.skills[k])}</b></span>`).join('')}</div>
        <div class="row" style="margin-top:4px"><span>Fee <b>${fmt(r.hireCost)}</b> cr · wage ${r.wage} cr/h</span>
        ${targets.length || own ? `<span><select id="hire-to-${i}">${own ? '<option value="staff">Station staff</option>' : ''}${targets.map(t => `<option value="${t.id}">${esc(t.name)} (${t.crew.length}/${SHIP_CLASSES[t.cls].crewMax})</option>`).join('')}</select> <button data-act="hire" data-arg="${i}" ${s.credits >= r.hireCost ? '' : 'disabled'}>Hire</button></span>` : '<span class="dim">no ship docked</span>'}</div></div>`).join('')}
      </div><div><h3>Your people & ships here</h3>
      ${targets.map(t => `<div class="card"><div class="row"><b>${esc(t.name)}</b><span class="dim">${SHIP_CLASSES[t.cls].name} · ${t.crew.length}/${SHIP_CLASSES[t.cls].crewMax}</span></div>
        ${t.crew.map(id => charById(s, id)!).filter(Boolean).map(ch => `<div class="row"><span>${esc(ch.name)}${ch.id === s.playerCharId ? ' ★' : ''} <span class="dim">${ch.role}</span></span>
          <span>${ch.id !== s.playerCharId ? `<select data-change="role" data-arg="${ch.id}">${ROLES.map(r => `<option value="${r}" ${ch.role === r ? 'selected' : ''}>${r}</option>`).join('')}</select>
          ${targets.length > 1 ? `<select data-change="xfer" data-arg="${ch.id}"><option value="">move to…</option>${targets.filter(o => o.id !== t.id).map(o => `<option value="${o.id}">${esc(o.name)}</option>`).join('')}</select>` : ''}
          ${own ? staffAssignButton(s, own, ch.id) : ''}
          <button data-act="dismiss" data-arg="${ch.id}">✕</button>` : ''}</span></div>`).join('')}
        ${t.id !== s.playerShipId ? `<div class="actions"><button data-act="board" data-arg="${t.id}">Transfer aboard (take command)</button></div>` : ''}
      </div>`).join('')}
      ${stranded.length ? `<h3>${own ? 'Station staff & people here' : 'Waiting at station'}</h3>${stranded.map(ch => `<div class="row card"><span>${esc(ch.name)}${ch.id === s.playerCharId ? ' ★' : ''}</span>${targets.length && ch.id !== s.playerCharId ? `<select data-change="xfer" data-arg="${ch.id}"><option value="">assign to…</option>${targets.map(o => `<option value="${o.id}">${esc(o.name)}</option>`).join('')}</select>` : ''}</div>`).join('')}` : ''}
      </div></div>`;
  } else {
    body = ps ? `<div class="card row"><span>Hull repair for ${esc(ps.name)}: ${Math.round(ps.hull)}/${Math.round(shipStats(s, ps).hullMax)}<br><span class="dim">Engineering skill aboard reduces cost.</span></span><button data-act="repair" ${repairCost(s, ps) > 0 ? '' : 'disabled'}>Repair ${fmt(repairCost(s, ps))} cr</button></div>` : '';
    body += `<h3>Owned ships docked here</h3>${dockedHere.map(sh => `<div class="card row"><span>${esc(sh.name)} <span class="dim">${SHIP_CLASSES[sh.cls].name} · hull ${Math.round(pct(sh.hull, shipStats(s, sh).hullMax))}%</span></span>${sh.id !== s.playerShipId && repairCost(s, sh) > 0 ? `<button data-act="repairother" data-arg="${sh.id}">Repair ${fmt(repairCost(s, sh))} cr</button>` : ''}</div>`).join('') || '<p class="dim">None.</p>'}`;
  }
  return `${head(`${esc(st.name)} <span class="dim" style="font-size:13px">${def.name} · ${FACTIONS[st.faction].name} · ${s.sectors[st.sector].name}</span>`)}
    <div class="row"><div class="tabs">${tabs.map(t => `<button data-act="tab" data-arg="${t}" class="${c.dockTab === t ? 'on' : ''}">${own && t === 'market' ? 'Storage' : t[0].toUpperCase() + t.slice(1)}${t === 'contracts' && nOffers ? ` (${nOffers})` : ''}</button>`).join('')}</div>
    <div><span class="credits warn">${fmt(s.credits)} cr</span> ${ps ? '<button class="primary" data-act="undock">Undock [E]</button>' : inCoop(s) ? '<button class="primary" data-act="respawn">Respawn in a fighter [E]</button>' : ''}</div></div>
    ${!ps && inCoop(s) ? '<p class="warn">Your ship is gone. Respawn in a free fighter to get back to your crewmates, or buy or board a ship here.</p>' : ''}
    ${body}`;
}

// ---------------- Contracts ----------------
function missionCard(s: GameState, m: Mission, buttons: string) {
  const giver = stationById(s, m.giver);
  const col = '#' + FACTIONS[m.faction].color.toString(16);
  return `<div class="card mission">
    <div class="row"><b>${MISSION_KINDS[m.kind].icon} ${esc(m.title)}</b><span class="credits warn">${fmt(m.reward)} cr</span></div>
    <div class="row dim"><span><span style="color:${col}">${FACTIONS[m.faction].name}</span> · ${MISSION_KINDS[m.kind].name} · ${esc(giver?.name ?? '?')}</span><span>+${m.rep} standing</span></div>
    <div style="margin:3px 0">${esc(m.desc)}</div>
    ${m.status === 'active'
      ? `<div class="row"><span class="good">${esc(progressText(s, m))}</span><span class="${m.deadline - s.time < 60 ? 'bad' : 'warn'}">${deadlineText(s, m)} left</span></div>`
      : `<div class="dim">Time allowed once accepted: ${deadlineText(s, m)}</div>`}
    ${buttons ? `<div class="actions">${buttons}</div>` : ''}</div>`;
}

function contractsTab(s: GameState, st: Station) {
  const offers = offersAt(s, st.id);
  const act = activeMissions(s);
  const full = act.length >= MAX_ACTIVE;
  let h = `<div class="row" style="margin-bottom:6px"><span class="dim">Jobs posted by the ${FACTIONS[st.faction].name}. Failing or dropping one costs standing.</span><span>Active ${act.length}/${MAX_ACTIVE}</span></div>`;
  h += offers.length ? offers.map(m => {
    const locked = s.rep[m.faction] < m.minRep;
    const btn = locked ? `<span class="bad">Requires ${FACTIONS[m.faction].short} standing ${m.minRep}</span>`
      : `<button class="primary" data-act="m-accept" data-arg="${m.id}" ${full ? 'disabled title="Too many active contracts"' : ''}>Accept</button>`;
    return missionCard(s, m, btn);
  }).join('') : '<p class="dim">The board is empty. New work is posted regularly.</p>';
  const here = act.filter(m => m.dest === st.id);
  if (here.length) h += `<h3>Due here</h3>` + here.map(m => missionCard(s, m, m.kind === 'delivery' ? '<span class="dim">Goods are unloaded automatically once the full amount is aboard your ship while docked here.</span>' : '')).join('');
  return h;
}

function missionsScreen(c: Ctl) {
  const s = c.s!; const act = activeMissions(s); const ps = playerShip(s);
  const btns = (m: Mission) => {
    const t = missionTarget(s, m);
    return (t ? `<button data-act="m-locate" data-arg="${m.id}">Locate</button>` : '')
      + (t && ps ? `<button data-act="m-course" data-arg="${m.id}">Set course</button>` : '')
      + `<button data-act="m-abandon" data-arg="${m.id}">Abandon</button>`;
  };
  return `${head(`Contracts · ${act.length}/${MAX_ACTIVE} active`)}
    ${act.length ? act.map(m => missionCard(s, m, btns(m))).join('') : '<p class="dim">No active contracts. Dock at any station and open the <b>Contracts</b> tab to find work: supply runs, courier jobs, pirate bounties, hunts and salvage recovery.</p>'}
    <p class="dim">Deliveries and courier jobs complete when a ship you are flying docks at the destination. Kills by any ship in your fleet count toward bounties.</p>`;
}

// ---------------- Actions ----------------
export function bindUI(c: Ctl, refresh: () => void) {
  document.addEventListener('click', e => {
    const el = (e.target as HTMLElement).closest('[data-act]') as HTMLElement | null;
    if (!el) return;
    const act = el.dataset.act!, arg = el.dataset.arg ?? '';
    const s = c.s;
    const ps = s ? playerShip(s) : undefined;
    const dockSt = s ? stationById(s, ps?.dockedAt ?? playerChar(s)?.stationId) : undefined;
    switch (act) {
      case 'bg': c.newBg = arg as BackgroundId; break;
      case 'newgame': c.startNew((c.newName || 'Captain').trim().slice(0, 24), c.newBg); break;
      case 'load': if (c.net.role !== 'guest') c.load(arg as Slot); break;
      case 'save': if (c.net.role !== 'guest') c.save(arg as Slot); break;
      case 'totitle': c.stopCoop(); c.s = null; c.modal = 'title'; break;
      case 'close': c.modal = s?.gameOver ? 'gameover' : null; break;
      case 'modal': c.modal = arg as Modal; if (arg === 'map') c.mapSel = c.r.viewSector; break;
      case 'mute': audio.toggleMute(); break;
      case 'tab': c.dockTab = arg as Ctl['dockTab']; break;
      case 'desel': c.sel = null; break;
      case 'rs-pick': if (s) pickRow(c, +arg, e); break;
      case 'rs-exp': if (c.rosterOpen.has(+arg)) c.rosterOpen.delete(+arg); else c.rosterOpen.add(+arg); break;
      case 'rs-filter': if (s) toggleFilter(c, arg as RosterFilter); break;
      case 'rs-all': if (s) toggleAll(c); break;
      case 'fl-pick': if (s) pickFleet(c, +arg, (e as MouseEvent).ctrlKey || (e as MouseEvent).metaKey); break;
      case 'fl-fold': toggleFold(c, +arg); break;
      case 'fl-rename-ui': {
        const f = s ? fleetById(s, +arg) : undefined; if (!f) break;
        const name = prompt('Rename fleet:', f.name);
        if (name) c.act('fl-rename', arg, name);
        break;
      }
      case 'fl-disband-ui': {
        const f = s ? fleetById(s, +arg) : undefined;
        if (f && confirm(`Disband ${f.name}? Its ships stay yours and keep their current orders.`)) c.act('fl-disband', arg);
        break;
      }
      case 'rs-clear': c.fleetSel.clear(); c.rosterAnchor = null; break;
      case 'fire-at': c.fireAt = c.fireAt === +arg ? null : +arg; break;
      case 'selship': {
        const sh = shipById(s!, +arg); c.sel = { kind: 'ship', id: +arg };
        if (sh) { c.mapSel = sh.sector; if (sh.id === s!.playerShipId) c.sel = null; }
        break;
      }
      case 'm-locate': case 'm-course': {
        const m = s?.missions.find(x => x.id === +arg); const t = m && missionTarget(s!, m);
        if (!t) { toast('No location for this contract.', 'info'); break; }
        c.modal = null;
        if (act === 'm-course') { c.act(t.kind === 'station' ? 'ap-dock' : 'ap-goto', t.kind === 'station' ? String(t.id) : `${t.sector}:${Math.round(t.x)}:${Math.round(t.y)}`); }
        else {
          // the camera stays on the ship: show the target on the galaxy map instead
          c.sel = { kind: t.kind, id: t.id }; c.mapSel = t.sector; c.modal = 'map';
        }
        break;
      }
      case 'm-abandon': {
        const m = s?.missions.find(x => x.id === +arg);
        if (m && confirm(`Abandon "${m.title}"? The ${FACTIONS[m.faction].name} will think less of you.`)) c.act('m-abandon', arg);
        break;
      }
      case 'map-sel': c.mapSel = +arg; break;
      case 'st-open': {
        const docked = dockSt?.id === +arg && (c.modal === 'dock' || c.modal == null);
        if (c.stationId !== +arg) c.cellSel = null;
        c.stationId = +arg;
        if (docked) { c.modal = 'dock'; c.dockTab = 'station'; } else c.modal = 'station';
        break;
      }
      case 'st-cell': { const [x, y] = arg.split(':').map(Number); c.cellSel = c.cellSel?.x === x && c.cellSel?.y === y ? null : { x, y }; break; }
      case 'st-found-ui': {
        if (!s) break;
        const name = prompt('Name your station:', `${s.sectors[ps?.sector ?? 0].name} Station`);
        if (name != null) { c.cellSel = null; c.act('st-found', name); }
        break;
      }
      case 'st-rename-ui': {
        const st = s ? stationById(s, +arg) : undefined; if (!st) break;
        const name = prompt('Rename station:', st.name);
        if (name) c.act('st-rename', arg, name);
        break;
      }
      case 'map-obj': { const [kind, id] = arg.split(':'); c.sel = { kind: kind as 'station' | 'wreck', id: +id }; break; }
      case 'respawn': c.modal = null; c.act('respawn', ''); break;
      case 'mp-host': c.hostCoop(); break;
      case 'mp-stop': c.stopCoop(); break;
      case 'mp-join': c.joinCoop(c.net.joinCode); break;
      case 'mp-copy': navigator.clipboard?.writeText(arg).then(() => toast('Link copied.', 'info'), () => toast('Copy failed — select the link and copy it.')); break;
      default: {
        if (!GAME_ACTS.has(act) || !s) break;
        let x = el.dataset.x ?? '';
        if (act === 'hire') {
          x = (document.getElementById('hire-to-' + arg) as HTMLSelectElement | null)?.value ?? '';
          if (x === 'staff' && dockSt) { c.act('st-hire', `${dockSt.id}:${arg}`); break; }
        }
        if (act === 'st-demolish' && !confirm('Remove this module?')) break;
        if (act === 'st-build') c.cellSel = null;
        if (act === 'dismiss') { const ch = charById(s, +arg); if (!ch || !confirm(`Dismiss ${ch.name}?`)) break; }
        if (act === 'undock') c.modal = null;
        if (act === 'board') c.sel = null;
        if (act === 'ap-sector') c.modal = null;
        if (act === 'orders') c.rosterFilter = null; // keep the ships just ordered in view
        c.act(act, arg, x);
      }
    }
    refresh();
  });
  document.addEventListener('input', e => {
    const el = e.target as HTMLInputElement;
    if (el.id === 'newname') c.newName = el.value;
    if (el.id === 'joincode') c.net.joinCode = el.value.toUpperCase();
    if (el.dataset.input === 'vol') audio.setVolume(+el.value / 100);
    if (el.dataset.input === 'music') audio.setMusic(+el.value / 100);
  });
  document.addEventListener('change', e => {
    const el = e.target as HTMLInputElement; const act = el.dataset.change; if (!act || !c.s) return;
    const v = el.type === 'checkbox' ? (el.checked ? '1' : '0') : el.value;
    if (GAME_ACTS.has(act) && v !== '') { c.act(act, el.dataset.arg!, v); if (act === 'orders' || act === 'fl-order') c.rosterFilter = null; }
    el.blur();
    refresh();
  });
}
