# Starfall — MVP

A small playable slice of the design in `design.md`. Built with TypeScript, PixiJS and Vite.

```
npm install
npm run dev      # http://localhost:5173
npm run build    # production build in dist/
```

## Controls
Mouse steers (the nose follows the cursor) · W/S thrust · A/D strafe · X brake · left click or Space fire · hold R mine or salvage · E dock/undock · Enter station menu ·
Tab cycle hostile targets · click to select · wheel zoom · right-drag pan · F refocus ·
C crew · M system map · H help · N mute · P pause · 1/2/3 speed · F5 quick save · Esc menu

## What's in
- One system, three sectors (Frontier, Industrial Belt, Outer Rim) linked by jump gates
- 8 stations (hub, outpost, refinery, shipyard) with stock, production recipes, consumption and supply/demand pricing
- Finite asteroids for six raw resources; fields slowly regrow
- 5 ship classes, 4 weapons, 5 upgradeable module types
- Real-time combat: shields, hull, projectiles, homing missiles, destruction, wrecks you can salvage
- NPC miners, traders, patrols and pirates in a fully simulated world that runs in every sector
- 3 factions with reputation, hostility, docking refusal and pirate bounties
- Characters: attributes, nine skills that improve with use, backgrounds, roles, injuries, healing
- Crew hiring, transfers, wages; buy ships, crew them, and give them orders (follow, auto-mine, auto-trade, patrol, dock, attack)
- Autopilot for your own ship; move your captain to another ship
- Permadeath: escape pods, succession to the most senior crew member, stranded recovery, game over
- Random events: unknown signals, pirate ambushes, rich deposits
- Procedural Web Audio sound (no asset files): weapons, hits, explosions and jumps placed by distance and left/right position; engine and mining-beam loops; an ambient drone tuned per sector that turns tense when hostiles are near; UI and alert cues. N mutes; volume sliders are in Save/Load and on the title screen
- Player-owned modular stations: deploy a station core in open space (35,000 cr + 30 Refined Metals and 10 Components in your hold), then grow it module by module on a 7×7 grid: solar arrays, cargo bays, habitat rings, smelter, component fab, fuel cell plant, ice cracker, mining drone bay, trade port, defense turrets, shipyard (construct ships from station materials alone, no credits) and repair bay. Modules are paid in credits and built from materials delivered to station storage; power and staffing set efficiency; managers, trade rules (buy up to / sell above), price adjustments, Supply haulers, NPC trade through the Trade Port, hourly upkeep and a per-station ledger
- Autosave every minute and when the tab closes, plus 3 manual slots (localStorage), with save versioning

## Not in yet (from the design doc)
Named fleets and formations, station combat (stations can not be attacked yet), faction contracts, IndexedDB storage, the React UI layer.

## Code map
- `src/data.ts`: data definitions (goods, ships, weapons, modules, stations, skills, backgrounds)
- `src/state.ts`: game state types and world generation
- `src/sim.ts`: simulation (movement, AI, combat, economy, crew), separate from rendering
- `src/render.ts`: PixiJS renderer (sprites, pooled FX particles)
- `src/assets.ts`: texture manifest and loader for the SVG art in `public/assets/` (ships, stations, gate, asteroids, wrecks, planets, nebula, FX, goods icons). `*_trim.svg` layers are white and tinted at runtime with the faction colour; asteroid `*_ore.svg` layers take the resource colour
- `src/stations.ts`: player-owned modular stations (founding, construction, production, trade rules, staff, turrets, upkeep)
- `src/ui.ts`: DOM HUD, panels and dialogs; `src/stationUI.ts`: station management screens
- `src/save.ts`: save and load
- `src/audio.ts`: synthesized sound effects and ambient audio
- `src/main.ts`: game loop and input
- `src/net.ts`: co-op host/guest logic; `src/link.ts`: peer-to-peer transport

## Co-op multiplayer

One player hosts and their browser runs the world; friends join and each fly their own ship in the host's
organization (credits, reputation and the fleet are shared).

Co-op is peer-to-peer (WebRTC via PeerJS), so it works from any static host, including GitHub Pages: no server needed.
PeerJS's free public broker only introduces the browsers; game traffic goes directly between them.

1. Host: start or load a game, open **Save/Load** → **Host co-op**, and share the code or link.
2. Friends: open the link (or enter the code under **Join a co-op session** on the title screen) and press **Join**.

Only the host can save. A guest who rejoins with the same name gets their captain back. A few very strict
networks (some corporate or mobile carrier NATs) can block direct WebRTC connections.

## Deploying
Pushing to `main` builds and deploys to GitHub Pages via `.github/workflows/pages.yml`.
`npm run build && npm run serve` serves the build locally on port 8080.
