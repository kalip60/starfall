// Organization panel ship roster: one compact line per ship, multi-select, bulk orders and problem filters.
// Selection and filters are local UI state (on Ctl); orders go through Ctl.act like every other world change.
import { SHIP_CLASSES } from './data';
import { isCrewed, isOtherPilotShip, ownedShips, pilotName, shipStats, stationById } from './sim';
import { cargoUsed, GameState, Ship } from './state';
import { ownedStations } from './stations';
import type { Ctl } from './ui';

const esc = (t: string) => t.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const pct = (a: number, b: number) => Math.max(0, Math.min(100, b ? (a / b) * 100 : 0));

export type RosterFilter = 'idle' | 'nocrew' | 'damaged' | 'combat';
const FILTERS: [RosterFilter, string, string][] = [
  ['idle', 'idle', ''], ['nocrew', 'no crew', 'bad'], ['damaged', 'damaged', 'warn'], ['combat', 'in combat', 'bad'],
];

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

/** The roster in display order: your ship first, then the rest, narrowed by the active filter. */
export function rosterList(c: Ctl): Ship[] {
  const s = c.s!;
  const all = ownedShips(s);
  const list = [...all.filter(sh => sh.id === s.playerShipId), ...all.filter(sh => sh.id !== s.playerShipId)];
  return c.rosterFilter ? list.filter(sh => matches(s, sh, c.rosterFilter!)) : list;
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

/** One glyph for what a ship is doing, with its tooltip. */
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
  }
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

  const list = rosterList(c);
  const pickable = list.filter(sh => selectable(s, sh));
  const allOn = pickable.length > 0 && pickable.every(sh => c.fleetSel.has(sh.id));

  let h = `<h3 class="row"><span>Organization · ${ships.length} ship${ships.length === 1 ? '' : 's'}</span>
    ${pickable.length ? `<button class="mini" data-act="rs-all" title="Select every ship listed">${allOn ? 'None' : 'All'}</button>` : ''}</h3>`;

  // problem chips: click to list and select just those ships
  const chips = FILTERS.map(([f, label, cls]) => [f, label, cls, ships.filter(sh => matches(s, sh, f)).length] as const)
    .filter(([f, , , n]) => n > 0 || c.rosterFilter === f);
  if (chips.length) h += `<div class="chips">${chips.map(([f, label, cls, n]) =>
    `<span class="chip ${cls} ${c.rosterFilter === f ? 'on' : ''}" data-act="rs-filter" data-arg="${f}" title="${c.rosterFilter === f ? 'Show all ships' : `List and select ${label} ships`}">${n} ${label}${c.rosterFilter === f ? ' ✕' : ''}</span>`).join('')}</div>`;

  h += `<div class="roster">`;
  for (const sh of list) {
    const st = shipStats(s, sh); const me = sh.id === s.playerShipId;
    const other = isOtherPilotShip(s, sh.id); const pick = selectable(s, sh);
    const on = c.fleetSel.has(sh.id); const open = c.rosterOpen.has(sh.id);
    const [ico, icls, itip] = activityIcon(s, sh);
    const targeted = c.sel?.kind === 'ship' && c.sel.id === sh.id;
    const hull = pct(sh.hull, st.hullMax), shield = pct(sh.shield, st.shieldMax);
    h += `<div class="rs-row ${me ? 'me' : ''} ${on ? 'on' : ''} ${targeted ? 'tgt' : ''}" data-act="rs-pick" data-arg="${sh.id}"
        title="${esc(sh.name)} · ${SHIP_CLASSES[sh.cls].name} · ${esc(itip)} · Crew ${sh.crew.length}/${SHIP_CLASSES[sh.cls].crewMax} · Cargo ${Math.floor(cargoUsed(sh.cargo))}/${st.cargoMax}">
      <span class="rs-box ${pick ? '' : 'off'}">${me ? '★' : other ? '👤' : on ? '✓' : ''}</span>
      <span class="rs-ico ${icls}">${ico}</span>
      <span class="rs-name">${esc(sh.name)}</span>
      <span class="rs-sec">${s.sectors[sh.sector].name}</span>
      <span class="rs-hp"><i class="sh" style="width:${shield}%"></i><i class="hu ${hull < 35 ? 'low' : hull < 60 ? 'mid' : ''}" style="width:${hull}%"></i></span>
      <span class="rs-exp" data-act="rs-exp" data-arg="${sh.id}" title="${open ? 'Collapse' : 'Details & orders'}">${open ? '▾' : '▸'}</span>
    </div>`;
    if (open) h += card(sh);
    if (other && open) h += `<div class="coop rs-note">👤 Flown by ${esc(pilotName(s, sh.id) ?? '')}</div>`;
  }
  if (!list.length) h += `<p class="dim">No ships match this filter.</p>`;
  h += `</div>`;

  // bulk orders for the selection
  if (c.fleetSel.size) {
    const ids = [...c.fleetSel].join(',');
    h += `<div class="bulk">
      <div class="row"><b>${c.fleetSel.size} selected</b><button class="mini" data-act="rs-clear">Clear</button></div>
      <select class="bulk-order" data-change="orders" data-arg="${ids}"><option value="">Give order…</option>${orderOptions(s).map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select>
      <div class="actions">
        <button data-act="orders" data-arg="${ids}" data-x="follow">Follow me</button>
        <button data-act="orders" data-arg="${ids}" data-x="dock">Dock</button>
        <button data-act="orders" data-arg="${ids}" data-x="idle">Hold</button>
      </div></div>`;
  } else if (pickable.length > 1) {
    h += `<div class="dim rs-help">Click to select · Ctrl/Shift-click for more</div>`;
  }
  return h;
}

/** Click on a roster row: plain click selects (and targets) one ship, Ctrl toggles, Shift selects a range. */
export function pickRow(c: Ctl, id: number, e: MouseEvent) {
  const s = c.s!; const sh = ownedShips(s).find(x => x.id === id); if (!sh) return;
  const pick = selectable(s, sh);
  if (e.shiftKey && pick && c.rosterAnchor != null) {
    const list = rosterList(c).filter(x => selectable(s, x)).map(x => x.id);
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
  c.fleetSel.clear(); c.rosterOpen.clear(); c.rosterFilter = null; c.rosterAnchor = null;
}
