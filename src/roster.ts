// Organization panel ship roster: one compact line per ship, grouped into fleets, with multi-select, bulk orders
// and problem filters. Selection, folding and filters are local UI state (on Ctl); orders and fleet changes go
// through Ctl.act like every other world change.
import { SHIP_CLASSES } from './data';
import { isCrewed, isOtherPilotShip, ownedShips, pilotName, shipStats, stationById } from './sim';
import { cargoUsed, Fleet, GameState, Ship } from './state';
import { ownedStations } from './stations';
import { fleetById, fleetByKey, fleetsOf, MAX_FLEETS } from './fleets';
import type { Ctl } from './ui';

const esc = (t: string) => t.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const pct = (a: number, b: number) => Math.max(0, Math.min(100, b ? (a / b) * 100 : 0));

export type RosterFilter = 'idle' | 'nocrew' | 'damaged' | 'combat';
const FILTERS: [RosterFilter, string, string][] = [
  ['idle', 'idle', ''], ['nocrew', 'no crew', 'bad'], ['damaged', 'damaged', 'warn'], ['combat', 'in combat', 'bad'],
];
/** Fold key of the "Unassigned" group (fleets fold by their id). */
const LOOSE = 0;

/** Ships the player can give orders to from the roster: owned, not your own, not flown by another player. */
export function selectable(s: GameState, sh: Ship) {
  return sh.faction === 'player' && sh.id !== s.playerShipId && !isOtherPilotShip(s, sh.id);
}

function matches(s: GameState, sh: Ship, f: RosterFilter): boolean {
  switch (f) {
    case 'idle': return isCrewed(s, sh) && sh.order.type === 'idle' && sh.id !== s.playerShipId;
    case 'nocrew': return !isCrewed(s, sh);
    case 'damaged': return sh.hull < shipStats(s, sh).hullMax * 0.6;
    case 'combat': return sh.ai.mode === 'combat' || sh.ai.mode === 'flee';
  }
}

interface Group { fleet: Fleet | null; fold: number; ships: Ship[]; all: Ship[] }

/** Your own ship, then one group per fleet, then ships in no fleet. `ships` is narrowed by the filter, `all` is not. */
function grouped(c: Ctl, f = c.rosterFilter): { me: Ship[]; groups: Group[] } {
  const s = c.s!;
  const keep = (sh: Ship) => !f || matches(s, sh, f);
  const owned = ownedShips(s);
  const me = owned.filter(sh => sh.id === s.playerShipId && keep(sh));
  const rest = owned.filter(sh => sh.id !== s.playerShipId);
  const groups: Group[] = [];
  for (const fl of fleetsOf(s)) {
    const all = rest.filter(sh => sh.fleetId === fl.id);
    if (all.length) groups.push({ fleet: fl, fold: fl.id, all, ships: all.filter(keep) });
  }
  const loose = rest.filter(sh => !fleetById(s, sh.fleetId));
  if (loose.length) groups.push({ fleet: null, fold: LOOSE, all: loose, ships: loose.filter(keep) });
  return { me, groups: f ? groups.filter(g => g.ships.length) : groups };
}

const folded = (c: Ctl, g: Group) => !c.rosterFilter && c.rosterFold.has(g.fold);

/** The roster in display order, narrowed by the filter; `visible` also leaves out folded groups (for Shift ranges). */
export function rosterList(c: Ctl, visible = false): Ship[] {
  const { me, groups } = grouped(c);
  return [...me, ...groups.flatMap(g => visible && folded(c, g) ? [] : g.ships)];
}

/** Order choices for owned ships (value, label). */
export function orderOptions(s: GameState): [string, string][] {
  return [['idle', 'Hold / Idle'], ['follow', 'Follow me'], ['mine', 'Auto-mine & sell'], ['trade', 'Auto-trade'], ['patrol', 'Patrol system'], ['dock', 'Dock nearest'],
    ...ownedStations(s).map(st => ['supply:' + st.id, 'Supply ' + esc(st.name)] as [string, string])];
}

/** A dropdown that gives one ship an order. */
export function orderSelect(s: GameState, sh: Ship): string {
  const opts = orderOptions(s);
  const ord = sh.order.type === 'supply' ? 'supply:' + sh.order.stationId : sh.order.type;
  return `<select data-change="order" data-arg="${sh.id}">
    ${opts.map(([v, l]) => `<option value="${v}" ${ord === v ? 'selected' : ''}>${l}</option>`).join('')}
    ${!opts.some(([v]) => v === ord) ? `<option selected>${ord}</option>` : ''}
  </select>`;
}

/** One glyph for what a ship is doing, its colour class and tooltip. */
function activityIcon(s: GameState, sh: Ship): [string, string, string] {
  if (sh.faction === 'player' && !isCrewed(s, sh)) return ['⊘', 'bad', 'No crew'];
  const m = sh.ai.mode;
  if (m === 'combat') return ['⚔', 'bad', 'In combat'];
  if (m === 'flee') return ['!', 'warn', 'Fleeing'];
  if (sh.dockedAt != null && (sh.order.type === 'dock' || sh.order.type === 'idle')) return ['⚓', 'dim', 'Docked · ' + (stationById(s, sh.dockedAt)?.name ?? '')];
  if (sh.id === s.playerShipId && !sh.autopilot) return ['✈', '', 'Manual control'];
  switch (sh.order.type) {
    case 'idle': return ['·', 'dim', 'Idle'];
    case 'follow': return ['»', '', 'Following'];
    case 'mine': return ['⛏', '', m === 'sell' ? 'Mining · selling' : 'Mining'];
    case 'trade': return ['⇄', '', 'Trading'];
    case 'patrol': return ['◎', '', 'Patrolling'];
    case 'dock': return ['⚓', '', 'Heading to dock'];
    case 'goto': return ['→', '', 'Travelling'];
    case 'attack': return ['✕', 'bad', 'Attacking'];
    case 'supply': return ['⬢', '', 'Supplying ' + (stationById(s, sh.order.stationId)?.name ?? '')];
    case 'siege': return ['✕', 'bad', 'Attacking ' + (stationById(s, sh.order.stationId)?.name ?? '')];
  }
}

function shipRow(c: Ctl, sh: Ship, card: (sh: Ship) => string): string {
  const s = c.s!;
  const st = shipStats(s, sh); const me = sh.id === s.playerShipId;
  const other = isOtherPilotShip(s, sh.id); const pick = selectable(s, sh);
  const on = c.fleetSel.has(sh.id); const open = c.rosterOpen.has(sh.id);
  const [ico, icls, itip] = activityIcon(s, sh);
  const targeted = c.sel?.kind === 'ship' && c.sel.id === sh.id;
  const hull = pct(sh.hull, st.hullMax), shield = pct(sh.shield, st.shieldMax);
  let h = `<div class="rs-row ${me ? 'me' : ''} ${on ? 'on' : ''} ${targeted ? 'tgt' : ''}" data-act="rs-pick" data-arg="${sh.id}"
      title="${esc(sh.name)} · ${SHIP_CLASSES[sh.cls].name} · ${esc(itip)} · Crew ${sh.crew.length}/${SHIP_CLASSES[sh.cls].crewMax} · Cargo ${Math.floor(cargoUsed(sh.cargo))}/${st.cargoMax}">
    <span class="rs-box ${pick ? '' : 'off'}">${me ? '★' : other ? '👤' : on ? '✓' : ''}</span>
    <span class="rs-ico ${icls}">${ico}</span>
    <span class="rs-name">${esc(sh.name)}</span>
    <span class="rs-sec">${c.s!.sectors[sh.sector].name}</span>
    <span class="rs-hp"><i class="sh" style="width:${shield}%"></i><i class="hu ${hull < 35 ? 'low' : hull < 60 ? 'mid' : ''}" style="width:${hull}%"></i></span>
    <span class="rs-exp" data-act="rs-exp" data-arg="${sh.id}" title="${open ? 'Collapse' : 'Details & orders'}">${open ? '▾' : '▸'}</span>
  </div>`;
  if (open) h += card(sh);
  if (other && open) h += `<div class="coop rs-note">👤 Flown by ${esc(pilotName(s, sh.id) ?? '')}</div>`;
  return h;
}

/** Fleet (or "Unassigned") header: fold arrow, number key, name, size, what its ships are doing, and fleet controls. */
function groupHead(c: Ctl, g: Group): string {
  const s = c.s!;
  const pickable = g.all.filter(sh => selectable(s, sh));
  const on = pickable.length > 0 && pickable.every(sh => c.fleetSel.has(sh.id));
  const counts = new Map<string, [string, number]>();
  for (const sh of g.all) { const [ico, cls] = activityIcon(s, sh); const k = ico + cls; counts.set(k, [`<span class="${cls}">${ico}</span>`, (counts.get(k)?.[1] ?? 0) + 1]); }
  const sum = [...counts.values()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([i, n]) => `${i}${n}`).join(' ');
  const hull = g.all.reduce((a, sh) => a + pct(sh.hull, shipStats(s, sh).hullMax), 0) / g.all.length;
  const fold = folded(c, g);
  const fl = g.fleet;
  let h = `<div class="fl-head ${on ? 'on' : ''}" data-act="fl-pick" data-arg="${g.fold}" title="${fl ? `Click to select ${esc(fl.name)} · key ${fl.key} (Shift+${fl.key} adds the selection)` : 'Click to select ships in no fleet'}">
    <span class="rs-exp" data-act="fl-fold" data-arg="${g.fold}" title="${fold ? 'Show ships' : 'Hide ships'}">${fold ? '▸' : '▾'}</span>
    ${fl ? `<span class="fl-key">${fl.key}</span>` : ''}
    <span class="fl-name">${fl ? esc(fl.name) : 'Unassigned'}</span>
    <span class="fl-sum">${g.all.length} · ${sum}</span>
    <span class="rs-hp" title="Average hull ${Math.round(hull)}%"><i class="hu ${hull < 35 ? 'low' : hull < 60 ? 'mid' : ''}" style="width:${hull}%"></i></span>
  </div>`;
  if (fl && pickable.length) h += `<div class="fl-ctl">
    <select data-change="fl-order" data-arg="${fl.id}"><option value="">Fleet order…</option>${orderOptions(s).map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select>
    <button class="mini" data-act="fl-rename-ui" data-arg="${fl.id}" title="Rename fleet">✎</button>
    <button class="mini" data-act="fl-disband-ui" data-arg="${fl.id}" title="Disband fleet (ships stay yours)">✕</button>
  </div>`;
  return h;
}

/**
 * The ship roster for the Organization panel.
 * `card(sh)` renders the full ship card shown when a row is expanded.
 */
export function renderRoster(c: Ctl, card: (sh: Ship) => string): string {
  const s = c.s!;
  const ships = ownedShips(s);
  // forget selections of ships that are gone, captured or now flown by someone else
  for (const id of [...c.fleetSel]) { const sh = ships.find(x => x.id === id); if (!sh || !selectable(s, sh)) c.fleetSel.delete(id); }
  for (const id of [...c.rosterOpen]) if (!ships.some(x => x.id === id)) c.rosterOpen.delete(id);

  const { me, groups } = grouped(c);
  const pickable = rosterList(c).filter(sh => selectable(s, sh));
  const allOn = pickable.length > 0 && pickable.every(sh => c.fleetSel.has(sh.id));
  const hasFleets = groups.some(g => g.fleet);

  let h = `<h3 class="row"><span>Organization · ${ships.length} ship${ships.length === 1 ? '' : 's'}</span>
    ${pickable.length ? `<button class="mini" data-act="rs-all" title="Select every ship listed">${allOn ? 'None' : 'All'}</button>` : ''}</h3>`;

  // problem chips: click to list and select just those ships
  const chips = FILTERS.map(([f, label, cls]) => [f, label, cls, ships.filter(sh => matches(s, sh, f)).length] as const)
    .filter(([f, , , n]) => n > 0 || c.rosterFilter === f);
  if (chips.length) h += `<div class="chips">${chips.map(([f, label, cls, n]) =>
    `<span class="chip ${cls} ${c.rosterFilter === f ? 'on' : ''}" data-act="rs-filter" data-arg="${f}" title="${c.rosterFilter === f ? 'Show all ships' : `List and select ${label} ships`}">${n} ${label}${c.rosterFilter === f ? ' ✕' : ''}</span>`).join('')}</div>`;

  h += `<div class="roster">`;
  for (const sh of me) h += shipRow(c, sh, card);
  for (const g of groups) {
    // with no fleets yet, the loose ships need no header
    if (hasFleets || g.fleet) h += groupHead(c, g);
    if (!folded(c, g) || !(hasFleets || g.fleet)) for (const sh of g.ships) h += shipRow(c, sh, card);
  }
  if (!me.length && !groups.length) h += `<p class="dim">No ships match this filter.</p>`;
  h += `</div>`;

  // bulk orders for the selection
  if (c.fleetSel.size) {
    const ids = [...c.fleetSel].join(',');
    const fleets = fleetsOf(s);
    h += `<div class="bulk">
      <div class="row"><b>${c.fleetSel.size} selected</b><button class="mini" data-act="rs-clear">Clear</button></div>
      <select class="bulk-order" data-change="orders" data-arg="${ids}"><option value="">Give order…</option>${orderOptions(s).map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select>
      <select class="bulk-order" data-change="fl-assign" data-arg="${ids}"><option value="">Assign to fleet…</option>
        ${fleets.length < MAX_FLEETS ? '<option value="new">＋ New fleet</option>' : ''}
        ${fleets.map(f => `<option value="${f.id}">${f.key} · ${esc(f.name)}</option>`).join('')}
        ${[...c.fleetSel].some(id => fleetById(s, ships.find(x => x.id === id)?.fleetId)) ? '<option value="none">Remove from fleet</option>' : ''}
      </select>
      <div class="actions">
        <button data-act="orders" data-arg="${ids}" data-x="follow">Follow me</button>
        <button data-act="orders" data-arg="${ids}" data-x="dock">Dock</button>
        <button data-act="orders" data-arg="${ids}" data-x="idle">Hold</button>
      </div></div>`;
  } else if (pickable.length > 1) {
    h += `<div class="dim rs-help">Click to select · Ctrl/Shift-click for more${hasFleets ? ' · 1–9 select a fleet' : ''}</div>`;
  }
  return h;
}

/** Click on a roster row: plain click selects (and targets) one ship, Ctrl toggles, Shift selects a range. */
export function pickRow(c: Ctl, id: number, e: MouseEvent) {
  const s = c.s!; const sh = ownedShips(s).find(x => x.id === id); if (!sh) return;
  const pick = selectable(s, sh);
  if (e.shiftKey && pick && c.rosterAnchor != null) {
    const list = rosterList(c, true).filter(x => selectable(s, x)).map(x => x.id);
    const a = list.indexOf(c.rosterAnchor), b = list.indexOf(id);
    if (a >= 0 && b >= 0) { for (let i = Math.min(a, b); i <= Math.max(a, b); i++) c.fleetSel.add(list[i]); return; }
  }
  if ((e.ctrlKey || e.metaKey) && pick) {
    if (c.fleetSel.has(id)) c.fleetSel.delete(id); else c.fleetSel.add(id);
    c.rosterAnchor = id;
    return;
  }
  // plain click: this ship alone, shown in the target panel; again to let go
  const only = c.fleetSel.size === 1 && c.fleetSel.has(id);
  const targeted = c.sel?.kind === 'ship' && c.sel.id === id;
  c.fleetSel.clear();
  if (only || (!pick && targeted)) { if (targeted) c.sel = null; c.rosterAnchor = null; return; }
  if (pick) { c.fleetSel.add(id); c.rosterAnchor = id; }
  c.sel = id === s.playerShipId ? null : { kind: 'ship', id };
  c.mapSel = sh.sector;
}

/** Select a whole fleet (fold key: fleet id, or 0 for ships in no fleet). Ctrl adds it; clicking a selected fleet again lets go. */
export function pickFleet(c: Ctl, fold: number, add = false) {
  const s = c.s!;
  const g = grouped(c, null).groups.find(x => x.fold === fold); if (!g) return;
  const ids = g.all.filter(sh => selectable(s, sh)).map(sh => sh.id);
  const exact = ids.length === c.fleetSel.size && ids.every(id => c.fleetSel.has(id));
  if (!add) c.fleetSel.clear();
  if (!exact || add) for (const id of ids) c.fleetSel.add(id);
  c.rosterAnchor = null;
}

/** Number key: select exactly fleet N. Returns false if there is no such fleet. */
export function pickFleetKey(c: Ctl, key: number): boolean {
  const f = fleetByKey(c.s!, key); if (!f) return false;
  c.fleetSel.clear();
  pickFleet(c, f.id, true);
  return true;
}

export function toggleFold(c: Ctl, fold: number) {
  if (c.rosterFold.has(fold)) c.rosterFold.delete(fold); else c.rosterFold.add(fold);
}

/** Problem chip: list just those ships and select them; click again to go back to all. */
export function toggleFilter(c: Ctl, f: RosterFilter) {
  const s = c.s!;
  if (c.rosterFilter === f) { c.rosterFilter = null; return; }
  c.rosterFilter = f;
  c.fleetSel.clear();
  for (const sh of rosterList(c)) if (selectable(s, sh)) c.fleetSel.add(sh.id);
  c.rosterAnchor = null;
}

export function toggleAll(c: Ctl) {
  const s = c.s!;
  const pickable = rosterList(c).filter(sh => selectable(s, sh));
  const allOn = pickable.every(sh => c.fleetSel.has(sh.id));
  c.fleetSel.clear();
  if (!allOn) for (const sh of pickable) c.fleetSel.add(sh.id);
  c.rosterAnchor = null;
}

/** Forget roster selection and view state (new game, load, joining a session). */
export function resetRoster(c: Ctl) {
  c.fleetSel.clear(); c.rosterOpen.clear(); c.rosterFold.clear(); c.rosterFilter = null; c.rosterAnchor = null;
}
