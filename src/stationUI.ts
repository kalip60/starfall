// DOM UI for player-owned stations: founding, the module grid editor, status, trade rules, staff and assembly.
import {
  FOUND_COST, Good, GOOD_IDS, GOODS, SHIP_CLASSES, ShipClass, STATION_GRID_R, STATION_MODULE_IDS, STATION_MODULES,
} from './data';
import { goodIcon } from './assets';
import { charById, playerChar, priceToBuy, priceToSell, shipMatsMissing, shipStats } from './sim';
import { gameTime } from './ui';
import { cargoUsed, GameState, Ship, Station } from './state';
import {
  canPlace, cellAt, cheapestSource, constructionNeed, constructionState, foundCheck, inbound, manager, matsText,
  orderProblem, OwnStation, ownedStations, stationRoom, stationStaff, stationStatus, storageCap, stored,
} from './stations';
import { FACTIONS } from './data';
import type { Ctl } from './ui';

const esc = (t: string) => t.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const fmt = (n: number) => Math.round(n).toLocaleString('en-US');
const hex = (n: number) => '#' + n.toString(16).padStart(6, '0');
const pct = (a: number, b: number) => Math.max(0, Math.min(100, b ? (a / b) * 100 : 0));
const goodName = (g: Good) => `<span style="color:${hex(GOODS[g].color)};white-space:nowrap"><img class="gi" src="${goodIcon(g)}" alt="">${GOODS[g].name}</span>`;
const matsHtml = (m: Partial<Record<Good, number>>) => (Object.entries(m) as [Good, number][]).map(([g, n]) => `${n} ${goodName(g)}`).join(', ') || '—';
/** A ship's build materials against what the station holds: "have/need Good", short ones in red. */
export const shipMatsHtml = (st: Station, cls: ShipClass) => (Object.entries(SHIP_CLASSES[cls].mats) as [Good, number][])
  .map(([g, n]) => `<span class="${st.stock[g] >= n ? '' : 'bad'}" style="white-space:nowrap">${fmt(Math.min(Math.floor(st.stock[g]), n))}/${n}</span> ${goodName(g)}`).join('<br>');

/** One-line state of a station for lists. */
export function stationActivity(st: OwnStation): string {
  const job = constructionState(st);
  if (!job) return `<span class="good">${st.own.cells.length} modules</span>`;
  const d = STATION_MODULES[job.cell.mod];
  if (!job.cell.paid) return `<span class="warn">${d.name}: needs ${matsText(job.waiting)}</span>`;
  return `<span class="warn">Building ${d.name} ${Math.floor(pct(job.cell.progress, d.time))}%</span>`;
}

/** Organization panel: your stations. */
export function stationRows(s: GameState): string {
  const list = ownedStations(s);
  if (!list.length) return '';
  return `<h3 style="margin-top:10px">Stations · ${list.length}</h3>` + list.map(st => {
    const stt = stationStatus(s, st);
    return `<div class="ship-row">
      <div class="row"><span class="name" data-act="st-open" data-arg="${st.id}">⬢ ${esc(st.name)}</span><span class="dim">${s.sectors[st.sector].name}</span></div>
      <div class="row dim"><span>Storage ${fmt(stt.stored)}/${fmt(stt.storage)}</span><span>Eff ${Math.round(stt.eff * 100)}% · ${stt.upkeep} cr/h</span></div>
      <div class="row"><span>${stationActivity(st)}</span><button data-act="st-open" data-arg="${st.id}">Manage</button></div>
      ${(() => { const n = inbound(s, st).length; return n ? `<div class="dim">🚚 ${n} deliver${n === 1 ? 'y' : 'ies'} inbound</div>` : ''; })()}</div>`;
  }).join('');
}

/** "Your ship" panel: found a station where the ship is. */
export function foundCard(s: GameState, ps: Ship): string {
  if (ps.dockedAt != null) return '';
  const err = foundCheck(s, ps);
  return `<div class="card" style="margin-top:8px"><div class="row"><b>Found a station</b><span class="dim">${fmt(FOUND_COST.credits)} cr + ${matsText(FOUND_COST.mats)}</span></div>
    ${err ? `<div class="dim">${esc(err)}</div>` : '<div class="good">This spot is clear for construction.</div>'}
    <div class="actions"><button class="primary" data-act="st-found-ui" ${err ? 'disabled' : ''}>Deploy station core here</button></div></div>`;
}

/** Target panel for a selected station of yours. */
export function stationSummary(s: GameState, st: OwnStation): string {
  const stt = stationStatus(s, st);
  const top = GOOD_IDS.filter(g => st.stock[g] >= 1).sort((a, b) => st.stock[b] - st.stock[a]).slice(0, 6);
  return `<div class="dim">Your station · ${st.own.cells.filter(c => c.built).length} modules · power ${stt.powerOut}/${stt.powerUse} · staff ${stt.staff}/${stt.crewNeed}</div>
    <div>${stationActivity(st)}</div>
    <div class="bar hull"><div style="width:${pct(stt.stored, stt.storage)}%"></div></div>
    <div class="dim">Storage ${fmt(stt.stored)}/${fmt(stt.storage)}${top.length ? ': ' + top.map(g => `${Math.floor(st.stock[g])} ${GOODS[g].name}`).join(', ') : ''}</div>
    <div class="actions"><button class="primary" data-act="st-open" data-arg="${st.id}">Manage station</button></div>`;
}

/** Load/unload between your docked ship and your station's storage. */
export function storageTab(s: GameState, st: OwnStation, ps: Ship | undefined): string {
  if (!ps) return '<p class="warn">You need a ship to move cargo.</p>';
  const stats = shipStats(s, ps), cap = storageCap(st), used = stored(st);
  const goods = GOOD_IDS.filter(g => st.stock[g] >= 1 || (ps.cargo[g] ?? 0) >= 0.5 || st.own.trade[g]);
  return `<div class="row"><span>Hold ${Math.floor(cargoUsed(ps.cargo))}/${stats.cargoMax}</span><span>Station storage ${fmt(used)}/${fmt(cap)}</span></div>
    <table><tr><th>Commodity</th><th class="num">In storage</th><th></th><th class="num">In hold</th><th></th></tr>
    ${goods.map(g => {
      const has = st.stock[g] >= 1, held = (ps.cargo[g] ?? 0) >= 0.5;
      return `<tr><td>${goodName(g)}</td><td class="num">${fmt(Math.floor(st.stock[g]))}</td>
        <td><button data-act="st-load" data-arg="${g}:10" ${has ? '' : 'disabled'}>Load 10</button> <button data-act="st-load" data-arg="${g}:all" ${has ? '' : 'disabled'}>All</button></td>
        <td class="num">${Math.floor(ps.cargo[g] ?? 0)}</td>
        <td><button data-act="st-unload" data-arg="${g}:10" ${held ? '' : 'disabled'}>Unload 10</button> <button data-act="st-unload" data-arg="${g}:all" ${held ? '' : 'disabled'}>All</button></td></tr>`;
    }).join('') || '<tr><td colspan="5" class="dim">Storage and hold are empty.</td></tr>'}</table>
    <p class="dim">Moving goods between your own ship and station is free. Construction takes its materials from station storage.</p>`;
}

const ADJ = [-30, -20, -10, 0, 10, 20, 30, 50];

/** The full management screen: grid editor on the left, status, trade and staff on the right. */
export function stationPanel(c: Ctl, st: OwnStation): string {
  const s = c.s!, o = st.own, stt = stationStatus(s, st), R = STATION_GRID_R;
  const sel = c.cellSel, selCell = sel ? cellAt(st, sel.x, sel.y) : undefined;
  const job = constructionState(st);

  // ---- grid ----
  let grid = '<div class="stgrid">';
  for (let y = -R; y <= R; y++) for (let x = -R; x <= R; x++) {
    const cell = cellAt(st, x, y), isSel = sel?.x === x && sel?.y === y;
    if (cell) {
      const d = STATION_MODULES[cell.mod];
      const prog = cell.built ? '' : cell.paid ? `${Math.floor(pct(cell.progress, d.time))}%` : '⏳';
      grid += `<div class="stcell${cell.built ? '' : ' wip'}${cell.on ? '' : ' off'}${isSel ? ' sel' : ''}" data-act="st-cell" data-arg="${x}:${y}" title="${esc(d.name)}"
        style="border-color:${hex(d.color)};background:${hex(d.color)}${cell.built ? '55' : '1c'}"><b>${d.short}</b><span>${prog || (cell.on ? '' : 'off')}</span></div>`;
    } else if (!canPlace(st, x, y)) grid += `<div class="stcell empty${isSel ? ' sel' : ''}" data-act="st-cell" data-arg="${x}:${y}">+</div>`;
    else grid += '<div class="stcell void"></div>';
  }
  grid += '</div>';

  // ---- selected cell ----
  let detail = '<p class="dim">Click a <b>+</b> slot next to the station to add a module, or a module to manage it.</p>';
  if (sel && !selCell && !canPlace(st, sel.x, sel.y)) {
    const opts = STATION_MODULE_IDS.filter(m => m !== 'core');
    detail = `<h4>Build at (${sel.x}, ${sel.y})</h4>` + opts.map(m => {
      const d = STATION_MODULES[m], taken = d.unique && o.cells.some(x => x.mod === m);
      const stats = [d.power ? `<span class="${d.power > 0 ? 'good' : 'warn'}">${d.power > 0 ? '+' : ''}${d.power} power</span>` : '', d.crew ? `${d.crew} staff` : '', d.storage ? `+${d.storage} storage` : '', d.berths ? `+${d.berths} berths` : '', `${d.upkeep} cr/h`].filter(Boolean).join(' · ');
      return `<div class="card mod-opt"><div class="row"><b>${d.name}</b>${taken ? '<span class="dim">one per station</span>' : `<button data-act="st-build" data-arg="${st.id}:${sel.x}:${sel.y}:${m}" ${s.credits >= d.price ? '' : 'disabled'}>Build ${fmt(d.price)} cr</button>`}</div>
        <div class="dim">${d.desc}</div><div class="dim">Materials: ${matsHtml(d.mats)} · ${d.time}s · ${stats}</div></div>`;
    }).join('');
  } else if (selCell) {
    const d = STATION_MODULES[selCell.mod];
    const k = `${st.id}:${selCell.x}:${selCell.y}`;
    const state = selCell.built ? (selCell.on ? '<span class="good">Operating</span>' : '<span class="warn">Switched off</span>')
      : selCell.paid ? `<span class="warn">Under construction ${Math.floor(pct(selCell.progress, d.time))}%</span>`
      : job?.cell === selCell ? `<span class="warn">Waiting for ${matsHtml(job.waiting)} in storage</span>` : '<span class="dim">Queued</span>';
    detail = `<div class="card"><div class="row"><b>${d.name}</b>${state}</div><div class="dim">${d.desc}</div>
      ${d.recipe ? `<div>Recipe: ${matsHtml(d.recipe.input)} → ${matsHtml(d.recipe.output)} every ${d.recipe.time}s at full efficiency</div>` : ''}
      <div class="dim">Power ${d.power > 0 ? '+' : ''}${d.power} · staff ${d.crew} · upkeep ${d.upkeep} cr/h${!selCell.built ? ` · materials ${matsHtml(d.mats)}` : ''}</div>
      <div class="actions">
        ${selCell.mod !== 'core' && selCell.built ? `<button data-act="st-toggle" data-arg="${k}">${selCell.on ? 'Switch off' : 'Switch on'}</button>` : ''}
        ${!selCell.built && job?.cell !== selCell ? `<button data-act="st-rush" data-arg="${k}">Build next</button>` : ''}
        ${selCell.mod !== 'core' ? `<button data-act="st-demolish" data-arg="${k}">${selCell.built ? 'Dismantle (30% back)' : selCell.paid ? 'Cancel (50% back + materials)' : 'Cancel (full refund)'}</button>` : ''}
      </div></div>`;
  }

  // ---- status ----
  const queue = o.cells.filter(x => !x.built);
  const status = `<h3>Status</h3>
    <div class="row"><span>Power</span><span class="${stt.power < 1 ? 'bad' : 'good'}">${stt.powerOut} produced / ${stt.powerUse} used${stt.power < 1 ? ` (${Math.round(stt.power * 100)}%)` : ''}</span></div>
    <div class="row"><span>Staff</span><span class="${stt.staff < stt.crewNeed ? 'warn' : ''}">${stt.staff} working · ${stt.crewNeed} needed · ${stt.berths} berths</span></div>
    <div class="row"><span>Efficiency</span><span>${Math.round(stt.eff * 100)}%</span></div>
    <div class="row"><span>Storage</span><span>${fmt(stt.stored)} / ${fmt(stt.storage)}</span></div>
    <div class="bar hull"><div style="width:${pct(stt.stored, stt.storage)}%"></div></div>
    ${stt.stored >= stt.storage ? '<div class="warn">Storage full: production and trade stall. Lower buy limits, sell output, or build a Cargo Bay.</div>' : ''}
    <div class="row"><span>Upkeep</span><span>${stt.upkeep} cr/h (+ staff wages)</span></div>
    <div class="row"><span>Last hour</span><span><span class="good">+${fmt(o.fin.lastInc)}</span> / <span class="bad">−${fmt(o.fin.lastExp)}</span> cr · this hour <span class="good">+${fmt(o.fin.inc)}</span> / <span class="bad">−${fmt(o.fin.exp)}</span></span></div>
    ${queue.length ? `<h4>Construction queue</h4>${queue.map((x, i) => {
      const d = STATION_MODULES[x.mod];
      return `<div class="row map-link" data-act="st-cell" data-arg="${x.x}:${x.y}"><span>${i + 1}. ${d.name}</span><span class="dim">${x.paid ? Math.floor(pct(x.progress, d.time)) + '%' : i === 0 && job ? 'needs ' + matsText(job.waiting) : matsText(d.mats)}</span></div>`;
    }).join('')}` : ''}
    ${ordersHtml(s, st)}`;

  // ---- trade rules ----
  const port = o.cells.some(x => x.mod === 'tradeport' && x.built && x.on);
  const trade = `<h3>Trade rules</h3>
    <p class="dim">${port ? '<span class="good">Trade Port open:</span> NPC traders and miners buy and sell here under these rules, paid from your credits.' : 'No Trade Port: only your own ships use these rules (Supply haulers, auto-miners).'}</p>
    <table class="rules"><tr><th>Good</th><th class="num">Stock</th><th>Buy</th><th class="num">up to</th><th>Sell</th><th class="num">keep</th><th class="num">Pays / Asks</th></tr>
    ${GOOD_IDS.map(g => {
      const r = o.trade[g]; const a = `${st.id}:${g}`;
      return `<tr><td>${goodName(g)}</td><td class="num">${fmt(Math.floor(st.stock[g]))}</td>
        <td><input type="checkbox" data-change="st-rule" data-arg="${a}:buy" ${r?.buy ? 'checked' : ''}></td>
        <td class="num"><input type="number" min="0" step="50" style="width:64px" data-change="st-rule" data-arg="${a}:limit" value="${r?.limit ?? 300}"></td>
        <td><input type="checkbox" data-change="st-rule" data-arg="${a}:sell" ${r?.sell ? 'checked' : ''}></td>
        <td class="num"><input type="number" min="0" step="50" style="width:64px" data-change="st-rule" data-arg="${a}:keep" value="${r?.keep ?? 0}"></td>
        <td class="num dim">${r?.buy ? priceToSell(s, st, g) : '—'} / ${r?.sell ? priceToBuy(s, st, g) : '—'}</td></tr>`;
    }).join('')}</table>
    <div class="row" style="margin-top:6px"><span>Price adjustment: pay
      <select data-change="st-price" data-arg="${st.id}:buy">${ADJ.map(v => `<option value="${v}" ${o.buyAdj === v ? 'selected' : ''}>${v > 0 ? '+' : ''}${v}%</option>`).join('')}</select>
      · ask <select data-change="st-price" data-arg="${st.id}:sell">${ADJ.map(v => `<option value="${v}" ${o.sellAdj === v ? 'selected' : ''}>${v > 0 ? '+' : ''}${v}%</option>`).join('')}</select></span>
      <span class="dim">Prices still follow stock against your limits.</span></div>`;

  // ---- staff ----
  const staff = stationStaff(s, st), mgr = manager(s, st);
  const people = `<h3>Staff · ${staff.length}/${stt.berths}</h3>
    ${staff.length ? `<div class="row"><span>Manager</span><select data-change="st-manager" data-arg="${st.id}">${mgr ? '' : '<option value="">— none —</option>'}${staff.map(ch => `<option value="${ch.id}" ${mgr?.id === ch.id ? 'selected' : ''}>${esc(ch.name)} (eng ${Math.floor(ch.skills.engineering)}, trade ${Math.floor(ch.skills.trading)})</option>`).join('')}</select></div>
      <div class="dim">${staff.map(ch => esc(ch.name)).join(', ')}</div>
      <p class="dim">The manager's Engineering speeds production and construction; Trading improves the station's prices.</p>`
    : '<p class="dim">No staff. Production modules run at 40% without workers. Assign crew from a docked ship (Crew tab), or hire staff here once a Trade Port is running.</p>'}`;

  // ---- assembly ----
  const yard = o.cells.some(x => x.mod === 'assembly' && x.built && x.on);
  const assembly = yard ? `<h3>${STATION_MODULES.assembly.name}</h3>
    <p class="dim">Ships are built from station storage only, no credits, and come with a captain.</p>
    <table><tr><th>Class</th><th>Materials</th><th></th></tr>
    ${(Object.keys(SHIP_CLASSES) as ShipClass[]).map(k => {
      const miss = shipMatsMissing(st, k), ok = !Object.keys(miss).length;
      return `<tr><td>${SHIP_CLASSES[k].name}</td><td>${shipMatsHtml(st, k)}</td><td><button data-act="st-ship" data-arg="${st.id}:${k}" ${ok ? '' : 'disabled'} title="${ok ? 'Build now' : esc('Missing ' + matsText(miss))}">Build</button></td></tr>`;
    }).join('')}</table>` : '';

  return `<div class="row" style="margin-bottom:6px"><span class="dim">${s.sectors[st.sector].name} · founded station</span><button data-act="st-rename-ui" data-arg="${st.id}">Rename</button></div>
    <div class="cols"><div><h3>Layout</h3>${grid}${detail}${people}</div><div>${status}${trade}${assembly}</div></div>`;
}

/** Modal around the management screen, for running a station from anywhere. */
export function stationModal(c: Ctl, head: (t: string) => string): string {
  const s = c.s!;
  const st = ownedStations(s).find(x => x.id === c.stationId);
  if (!st) { c.modal = null; return ''; }
  return head(`${esc(st.name)} <span class="dim" style="font-size:13px">Your station</span>`) + stationPanel(c, st);
}

/** Crew tab extras at your station: move crew from docked ships onto the station. */
export function staffAssignButton(s: GameState, st: OwnStation, chId: number): string {
  if (chId === s.playerCharId || charById(s, chId) == null || playerChar(s)?.id === chId) return '';
  return `<button data-act="st-staff" data-arg="${chId}" data-x="${st.id}" title="Move to station staff">→ Station</button>`;
}

/** Every good the station wants, who is bringing it, and why nobody is if nobody is; then recent trades. */
function ordersHtml(s: GameState, st: OwnStation): string {
  const coming = inbound(s, st);
  const wanted = GOOD_IDS.filter(g => stationRoom(st, g) >= 1);
  let h = `<h3>Orders & deliveries</h3>`;
  if (!wanted.length) h += '<p class="dim">Nothing on order. Tick <b>Buy</b> on a good below, or queue a module, and the station posts an order.</p>';
  for (const g of wanted) {
    const room = Math.floor(stationRoom(st, g)), build = constructionNeed(st, g) > st.stock[g];
    const mine = coming.filter(i => i.good === g);
    const onWay = mine.reduce((a, i) => a + i.qty, 0);
    const pay = priceToSell(s, st, g), src = cheapestSource(s, st, g);
    const problem = onWay >= room ? null : orderProblem(s, st, g);
    h += `<div class="card order"><div class="row"><span>${goodName(g)} · <b>${room}</b> wanted${build ? ' <span class="warn">(construction)</span>' : ''}</span>
      <span class="dim">pays ${pay} cr${src ? ` · cheapest ${src.price} cr at ${esc(src.st.name)}` : ''}</span></div>`;
    for (const i of mine) h += `<div class="row"><span>🚚 ${esc(i.ship.name)} <span class="dim" style="color:${hex(FACTIONS[i.ship.faction].color)}">${i.mine ? 'your hauler' : FACTIONS[i.ship.faction].short}</span></span><span>${i.qty ? i.qty + ' · ' : ''}${esc(i.stage)}</span></div>`;
    if (problem) h += `<div class="bad">⚠ ${esc(problem)}</div>`;
    else if (onWay < room) h += `<div class="dim">${onWay ? `${room - onWay} more ` : ''}Posted on the Trade Port board: waiting for a trader to take it.</div>`;
    h += '</div>';
  }
  const hist = st.own.hist ?? [];
  if (hist.length) h += `<h4>Recent trade</h4>` + hist.slice().reverse().map(e => `<div class="row"><span><span class="dim">[${gameTime(e.t).slice(-5)}]</span> ${e.dir === 'in' ? '⬇' : '⬆'} ${e.qty} ${GOODS[e.good].name} <span class="dim">${e.dir === 'in' ? 'from' : 'to'} ${esc(e.who)}</span></span><span class="${e.cr ? (e.dir === 'in' ? 'bad' : 'good') : 'dim'}">${e.cr ? (e.dir === 'in' ? '−' : '+') + fmt(e.cr) + ' cr' : 'transfer'}</span></div>`).join('');
  return h;
}
