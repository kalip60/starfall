// Contracts: jobs posted on station boards by the faction that runs the station (design doc §16, "Basic faction contracts").
// Offers live on s.missions with status 'offer'; accepted ones become 'active'. The sim checks them once a second
// (missionTick) and when a ship dies (onShipDestroyed).
import { FACTIONS, FactionId, Good, GOODS, STATION_TYPES } from './data';
import { hops, isPiloted, ownedShips, shipById, stationById } from './sim';
import { Cargo, GameState, log, makeShip, Mission, MissionKind, pick, rand, randi, Ship, spawnWreck, Station } from './state';

export const MAX_ACTIVE = 3;
const OFFERS_PER_STATION = 3;
/** How long an offer stays on the board, in game minutes. */
const OFFER_LIFE = 480;

export const MISSION_KINDS: Record<MissionKind, { name: string; icon: string }> = {
  delivery: { name: 'Supply run', icon: '📦' },
  courier: { name: 'Courier', icon: '✉' },
  bounty: { name: 'Pirate bounty', icon: '⚔' },
  hunt: { name: 'Hunt', icon: '☠' },
  recover: { name: 'Recovery', icon: '🛰' },
};

type RepFaction = Exclude<FactionId, 'player'>;

// ---------------- board ----------------
function offerKinds(st: Station): MissionKind[] {
  if (st.faction === 'syndicate') return ['delivery', 'delivery', 'courier'];
  const k: MissionKind[] = ['delivery', 'delivery', 'courier', 'bounty', 'recover'];
  if (st.faction === 'terran') k.push('hunt', 'bounty');
  return k;
}

function generate(s: GameState, st: Station): Mission | null {
  const kind = pick(offerKinds(st));
  const fac = st.faction as RepFaction;
  const others = s.stations.filter(o => o.id !== st.id && o.faction !== 'syndicate' && o.type !== 'custom');
  const base: Mission = {
    id: s.nextId++, kind, status: 'offer', giver: st.id, faction: fac, title: '', desc: '',
    reward: 0, rep: 3, minRep: -100, expires: s.time + OFFER_LIFE * rand(0.6, 1), deadline: 0, duration: 0, progress: 0, need: 1,
  };
  switch (kind) {
    case 'delivery': {
      // Bring goods the station consumes or refines. Usually to the giver itself, sometimes to a partner station.
      const dest = Math.random() < 0.65 || !others.length ? st : pick(others);
      const wants = STATION_TYPES[dest.type].buys.filter(g => fac !== 'syndicate' || g === 'rare' || g === 'components');
      const good: Good = pick(wants.length ? wants : STATION_TYPES[dest.type].buys);
      const qty = GOODS[good].base > 60 ? randi(8, 25) : randi(20, 70);
      const h = hops(s, st.sector, dest.sector);
      Object.assign(base, {
        good, need: qty, dest: dest.id, duration: 360 + 180 * h,
        reward: Math.round(qty * GOODS[good].base * 1.45 + 350 + 450 * h),
        title: `${qty} ${GOODS[good].name} → ${dest.name}`,
        desc: dest === st ? `${st.name} is short on ${GOODS[good].name}. Deliver ${qty} units here.`
          : `Deliver ${qty} units of ${GOODS[good].name} to our partners at ${dest.name} (${s.sectors[dest.sector].name}).`,
        minRep: fac === 'syndicate' ? -100 : -10,
      });
      break;
    }
    case 'courier': {
      if (!others.length) return null;
      const dest = pick(others);
      const h = hops(s, st.sector, dest.sector);
      Object.assign(base, {
        dest: dest.id, duration: 150 + 160 * h,
        reward: Math.round(600 + 850 * h + rand(0, 300)),
        title: `Sealed package → ${dest.name}`,
        desc: `Carry a sealed package to ${dest.name} in ${s.sectors[dest.sector].name}. No questions asked. Dock there before the deadline.`,
        rep: 2,
      });
      break;
    }
    case 'bounty': {
      const n = randi(2, 5);
      Object.assign(base, {
        need: n, duration: 600 + n * 120, reward: n * randi(800, 1100), rep: 4,
        title: `Destroy ${n} pirates`,
        desc: `The ${FACTIONS[fac].name} pays for every Syndicate raider removed from the lanes. Destroy ${n} pirate ships anywhere in the system. Your fleet's kills count.`,
      });
      break;
    }
    case 'hunt': {
      const name = `${pick(['Red', 'Mad', 'Black', 'One-Eyed', 'Iron', 'Silent'])} ${pick(['Vasko', 'Mirela', 'Teague', 'Okonkwo', 'Lusk', 'Brandt'])}`;
      const lair = pick(s.sectors.filter(x => x.danger === 2).map(x => x.id));
      Object.assign(base, {
        sector: lair, duration: 1200, reward: randi(5000, 7500), rep: 7, minRep: 5, targetName: name,
        title: `Hunt the raider "${name}"`,
        desc: `Syndicate captain ${name} has been gutting convoys. Their corvette and escorts hide in ${s.sectors[lair].name}. Destroy the corvette. The location is shared when you accept.`,
      });
      break;
    }
    case 'recover': {
      const sector = pick(s.sectors.flatMap(x => x.danger ? Array(x.danger).fill(x.id) as number[] : []));
      const what = pick(['flight recorder', 'survey core', 'payroll vault', 'prototype drive']);
      Object.assign(base, {
        sector, duration: 900, reward: randi(1800, 3200), rep: 4,
        title: `Recover a ${what} (${s.sectors[sector].name})`,
        desc: `A ${FACTIONS[fac].short} ship went dark in ${s.sectors[sector].name} carrying a ${what}. Find the wreck and salvage it completely. Whatever cargo you pull out is yours to keep.`,
      });
      break;
    }
  }
  return base;
}

/** Keep each station's board stocked, and drop stale offers. */
function refreshBoard(s: GameState) {
  s.missions = s.missions.filter(m => m.status !== 'offer' || m.expires > s.time);
  for (const st of s.stations) {
    if (st.type === 'custom') continue; // only the factions' charter stations post contracts
    let n = s.missions.filter(m => m.status === 'offer' && m.giver === st.id).length;
    for (let tries = 0; n < OFFERS_PER_STATION && tries < 6; tries++) { const m = generate(s, st); if (m) { s.missions.push(m); n++; } }
  }
}

export const offersAt = (s: GameState, stId: number) => s.missions.filter(m => m.status === 'offer' && m.giver === stId);
export const activeMissions = (s: GameState) => s.missions.filter(m => m.status === 'active');

// ---------------- player actions ----------------
export function acceptMission(s: GameState, id: number, at: Station | undefined): string | null {
  const m = s.missions.find(x => x.id === id);
  if (!m || m.status !== 'offer') return 'That contract is no longer available.';
  if (!at || at.id !== m.giver) return 'Dock at the station that posted the contract to accept it.';
  if (activeMissions(s).length >= MAX_ACTIVE) return `You can run at most ${MAX_ACTIVE} contracts at once.`;
  if (s.rep[m.faction] < m.minRep) return `The ${FACTIONS[m.faction].name} wants a standing of ${m.minRep} for this job.`;
  m.status = 'active';
  m.deadline = s.time + m.duration;
  if (m.kind === 'hunt') {
    const a = rand(0, Math.PI * 2), d = rand(1400, 2600);
    const x = Math.cos(a) * d, y = Math.sin(a) * d;
    const boss = makeShip(s, 'corvette', 'syndicate', 'pirate', m.sector ?? 2, x, y);
    boss.name = `"${m.targetName}"`;
    boss.weapon = 'cannon'; boss.modules.shield = 1; boss.modules.armor = 1; boss.npcSkill = 55;
    boss.hull *= 1.2; boss.shield *= 1.25;
    s.ships.push(boss);
    for (let i = 0; i < 2; i++) s.ships.push(makeShip(s, 'fighter', 'syndicate', 'pirate', m.sector ?? 2, x + rand(-150, 150), y + rand(-150, 150)));
    m.target = boss.id;
  }
  if (m.kind === 'recover') {
    const a = rand(0, Math.PI * 2), d = rand(1700, 2900);
    const cargo: Cargo = { components: randi(10, 25), [pick(['rare', 'metals', 'helium'] as Good[])]: randi(15, 40) };
    spawnWreck(s, m.sector!, Math.cos(a) * d, Math.sin(a) * d, `Wreck of the ${pick(['Lantern', 'Meridian', 'Gull', 'Patience', 'Sable'])} (contract)`, cargo, randi(300, 900), 1e9);
    m.target = s.wrecks[s.wrecks.length - 1].id;
  }
  log(s, `Contract accepted: ${m.title}. Due ${deadlineText(s, m)}.`, 'event');
  return null;
}

export function abandonMission(s: GameState, id: number): string | null {
  const m = s.missions.find(x => x.id === id);
  if (!m || m.status !== 'active') return null;
  fail(s, m, 'abandoned');
  return null;
}

// ---------------- resolution ----------------
function complete(s: GameState, m: Mission, extra = '') {
  s.missions = s.missions.filter(x => x !== m);
  s.credits += m.reward; s.stats.earned += m.reward;
  s.rep[m.faction] = Math.min(100, s.rep[m.faction] + m.rep);
  if (m.faction !== 'syndicate') s.rep.syndicate = Math.max(-100, s.rep.syndicate - (m.kind === 'bounty' || m.kind === 'hunt' ? 2 : 0));
  log(s, `Contract complete: ${m.title}.${extra} Paid ${m.reward.toLocaleString('en-US')} cr, +${m.rep} ${FACTIONS[m.faction].short} standing.`, 'good');
}

function fail(s: GameState, m: Mission, why: 'expired' | 'abandoned' | 'escaped') {
  s.missions = s.missions.filter(x => x !== m);
  const loss = why === 'abandoned' ? 3 : 5;
  s.rep[m.faction] = Math.max(-100, s.rep[m.faction] - loss);
  if (m.kind === 'recover') s.wrecks = s.wrecks.filter(w => w.id !== m.target);
  const reason = why === 'expired' ? 'the deadline passed' : why === 'escaped' ? 'someone else got to the target first' : 'you walked away';
  log(s, `Contract failed: ${m.title} — ${reason}. −${loss} ${FACTIONS[m.faction].short} standing.`, 'bad');
}

/** Ships a player is flying that are docked at the station. */
function pilotedDockedAt(s: GameState, stId: number): Ship[] {
  return ownedShips(s).filter(sh => sh.dockedAt === stId && isPiloted(s, sh.id));
}

export function missionTick(s: GameState) {
  const T = s.timers;
  T.board = (T.board ?? 0) - 1;
  if (T.board <= 0) { T.board = 45; refreshBoard(s); }

  for (const m of activeMissions(s)) {
    if (m.kind === 'courier' && pilotedDockedAt(s, m.dest!).length) { complete(s, m, ' Package handed over.'); continue; }
    if (m.kind === 'delivery') {
      const ship = pilotedDockedAt(s, m.dest!).find(sh => (sh.cargo[m.good!] ?? 0) >= m.need - m.progress);
      if (ship) {
        const n = m.need - m.progress;
        ship.cargo[m.good!]! -= n; if (ship.cargo[m.good!]! < 0.5) delete ship.cargo[m.good!];
        const dest = stationById(s, m.dest);
        if (dest) dest.stock[m.good!] += n;
        m.progress = m.need;
        complete(s, m, ` Unloaded ${n} ${GOODS[m.good!].name} from the ${ship.name}.`);
        continue;
      }
    }
    if (m.kind === 'recover' && !s.wrecks.some(w => w.id === m.target)) { complete(s, m, ' The salvage is yours.'); continue; }
    if (m.kind === 'hunt' && !shipById(s, m.target)) { fail(s, m, 'escaped'); continue; }
    if (s.time > m.deadline) fail(s, m, 'expired');
  }
}

/** Called by the sim before a ship is removed. killer is the ship that landed the last hit, if any. */
export function onShipDestroyed(s: GameState, ship: Ship, killer?: Ship) {
  const ours = killer?.faction === 'player';
  for (const m of activeMissions(s)) {
    if (m.kind === 'hunt' && m.target === ship.id && ours) complete(s, m, ` ${m.targetName} is dead.`);
    else if (m.kind === 'bounty' && ours && ship.faction === 'syndicate') {
      m.progress++;
      if (m.progress >= m.need) complete(s, m);
      else log(s, `Bounty progress: ${m.progress}/${m.need} pirates.`, 'info');
    }
  }
}

// ---------------- helpers for UI / render ----------------
export function deadlineText(s: GameState, m: Mission) {
  const left = Math.max(0, (m.status === 'active' ? m.deadline : s.time + m.duration) - s.time);
  const h = Math.floor(left / 60), min = Math.floor(left % 60);
  return h ? `${h}h ${String(min).padStart(2, '0')}m` : `${min}m`;
}

export function progressText(s: GameState, m: Mission): string {
  switch (m.kind) {
    case 'delivery': {
      const have = Math.max(0, ...ownedShips(s).filter(sh => isPiloted(s, sh.id)).map(sh => Math.floor(sh.cargo[m.good!] ?? 0)));
      return `${Math.min(have, m.need)}/${m.need} ${GOODS[m.good!].name} aboard · deliver to ${stationById(s, m.dest)?.name ?? '?'}`;
    }
    case 'courier': return `Dock at ${stationById(s, m.dest)?.name ?? '?'}`;
    case 'bounty': return `${m.progress}/${m.need} pirates destroyed`;
    case 'hunt': { const t = shipById(s, m.target); return t ? `Last seen: ${s.sectors[t.sector].name}` : 'Target lost'; }
    case 'recover': return `Salvage the wreck in ${s.sectors[m.sector!].name}`;
  }
}

/** Where the contract wants you to go: a station, ship or wreck, for map markers and "set course". */
export function missionTarget(s: GameState, m: Mission): { kind: 'station' | 'ship' | 'wreck'; id: number; sector: number; x: number; y: number } | null {
  if (m.kind === 'delivery' || m.kind === 'courier') {
    const st = stationById(s, m.dest); return st ? { kind: 'station', id: st.id, sector: st.sector, x: st.x, y: st.y } : null;
  }
  if (m.kind === 'hunt') { const t = shipById(s, m.target); return t ? { kind: 'ship', id: t.id, sector: t.sector, x: t.x, y: t.y } : null; }
  if (m.kind === 'recover') { const w = s.wrecks.find(x => x.id === m.target); return w ? { kind: 'wreck', id: w.id, sector: w.sector, x: w.x, y: w.y } : null; }
  return null;
}
