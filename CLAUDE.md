# CLAUDE.md — Gatewarden (Steam release project)

You are working on **Gatewarden**, a 2D action roguelite / tower-defense hybrid ("hordes from every side, one hero, hold the Gate").
The goal of this repository is to **ship the game on Steam** as a Windows desktop app (Linux/Steam Deck optional).

The game itself is finished and balanced (v0.7.0). Most remaining work is **release engineering**: real Steam IDs, a build, an upload, and polish requested by the owner.
Owner: ALFA (non-technical, communicates in Indonesian). Developer: Michael. Keep explanations to the owner short and in Indonesian when asked.

---

## ▶ START HERE — instructions for Claude Code
The owner wants a playable Windows build now, and a Steam release once the Steamworks account is approved.
Do these steps in order and report back to the owner **briefly, in Indonesian**:

1. **Put the project at the repo root** if it isn't already: `package.json` must sit at the root, next to `.github/`. Do not commit `node_modules/` or `dist/`.
2. Run `npm ci` (or `npm install` if there is no lockfile match) and `npm run check`. Four warnings about placeholder Steam IDs are **expected and OK**.
3. Optional but recommended: run `npx electron-builder --win --x64` once locally, to prove the build works in this environment. It works on Linux; no Wine is needed. Don't commit `dist/`.
4. **Commit and push to your current session branch.** The build workflow runs on every branch, so **you do not need a `main` branch**.
5. Report the result to the owner:
   - Give the Actions run URL if you can (`gh run list --branch <branch> --limit 1` or the GitHub UI). Otherwise tell them: "Buka tab Actions di repo GitHub → run 'Build desktop' terbaru → bagian Artifacts → download **Gatewarden-Windows** → ekstrak → jalankan Gatewarden.exe."
   - If you are allowed to push tags, push `v0.7.0`. The Release page then gets a direct `Gatewarden-Windows.zip` download.
6. **Steam IDs:** the owner gets these from partner.steamgames.com *after* paying the US$100 Steam Direct fee and finishing tax/bank/ID verification. Until then, leave the placeholders. Everything except the Steam upload works without them.
   When the owner sends you `AppID`, `Windows depot ID` and `studio name`:
   - Put the AppID in `steam.config.json`.
   - Replace `YOUR_APP_ID` and `YOUR_WINDOWS_DEPOT_ID` in `steam/*.vdf`.
   - Set `author`, `build.copyright` and `build.appId` (`com.<studio>.gatewarden`) in `package.json`.
   - Run `npm run check:release` (it must pass), then commit and push.
   - Then guide the owner through the "Before the first Steam upload" list below, and the secrets for `steam-deploy.yml`.
7. Do not change gameplay or balance unless the owner asks. If you touch `game/index.html`, run a headless smoke test first (see "Test hooks").

## Layout

```
main.js                 Electron main process: window, fullscreen, Steam init/overlay, save file, IPC bridge
preload.js              Exposes window.gwNative to the game (contextIsolation, sandboxed)
steam.config.json       { appId, enableSteam, requireSteam, achievementPrefix }
game/index.html         THE GAME — one self-contained HTML file (canvas + DOM HUD + WebAudio), ~2.8k lines
game/fonts/             Bundled Outfit + Silkscreen woff2 (SIL OFL 1.1) — the game must run offline
build/icon.png          1024×1024 app icon (electron-builder converts it to .ico/.icns)
steam/                  SteamPipe scripts (app_build.vdf, depot_*.vdf), achievements.json/.csv, achievement icons
store/                  Draft Steam store assets: screenshots (1920×1080) and capsules in every required size
scripts/check.js        Pre-build checks (offline, achievements ↔ icons, placeholder IDs)
scripts/upload-steam.*  Build + SteamCMD upload
docs/LAUNCH_CHECKLIST.md  Step-by-step Steam launch plan (Indonesian, for the owner)
store/STORE_PAGE.md     Store page copy (English), tags, system requirements, AI disclosure draft
web/gatewarden-web.html Browser build of the same game (Google Fonts, localStorage) for demos / itch.io
```

## Commands

```bash
npm install            # Electron 45, electron-builder 26, steamworks.js 0.4
npm start              # run the desktop app (dev mode: devtools on F12, "Unlock all" test button visible)
npm run check          # sanity checks (warnings for placeholder IDs)
npm run check:release  # strict: fails until real AppID/depots/studio name are set
npm run dist:win       # -> dist/win-unpacked/Gatewarden.exe   (works on Windows; also on Linux, verified)
npm run dist:linux     # -> dist/linux-unpacked/gatewarden
STEAM_USER=xxx ./scripts/upload-steam.sh   # or scripts\upload-steam.bat on Windows
```

Steam builds use the electron-builder **`dir` target** (an unpacked folder). Steam installs that folder directly, so no installer and no code signing are needed.

## Verified so far (by the previous session)
- `npm install`, `electron-builder --linux` and `--win` both succeed. `steamworks.js` native files (win64/linux64) are in `app.asar.unpacked`.
- The packaged app runs (tested headless with Xvfb). In release mode `gwNative.dev === false`, which hides the "Unlock all" test button.
- Saves go to `<userData>/save/gatewarden-save.json` with an atomic write.
- Without a running Steam client, `steamworks.init` throws. The error is caught and the game runs normally (expected).
- The game loads with bundled fonts and makes no network requests.

## Before the first Steam upload — TODO
1. **Real IDs**:
   - Put the Steam AppID in `steam.config.json` (`appId`).
   - Replace `YOUR_APP_ID` and `YOUR_WINDOWS_DEPOT_ID` in `steam/app_build.vdf` and `steam/depot_windows.vdf`. Do the same for Linux if shipping Linux.
   - Set `author`, `build.copyright` and `build.appId` in `package.json`.
   - Then run `npm run check:release`.
2. **Steamworks partner site** (owner does it or gives you the values):
   - **Stats & Achievements:** create the 28 achievements exactly as in `steam/achievements.csv`. The API name must be `GW_<ID>`. Upload `steam/achievement_icons/*.jpg` (achieved + `_locked`). Publish.
   - **Steam Cloud (Auto-Cloud):** byte quota 10 MB, 10 files. Root `WinAppDataRoaming`, subdirectory `Gatewarden/save`, pattern `*.json`. Linux root: `LinuxXdgConfigHome`, subdirectory `Gatewarden/save`.
   - **Installation > General > Launch options:** Windows executable `Gatewarden.exe`. Linux (optional) executable `gatewarden`.
   - **Depots:** one Windows depot (all languages, Windows OS). Optional Linux depot.
3. Build, upload (`scripts/upload-steam.*`), and set the build live on the `default` branch.
4. Test through the Steam client:
   - The overlay opens (Shift+Tab).
   - Achievements pop.
   - Cloud save syncs between two PCs.
   - A gamepad works.
   - Alt+Enter / F11 toggles fullscreen.
5. Optional: set `requireSteam: true` in `steam.config.json` for release builds. A copied exe then relaunches through Steam (`restartAppIfNecessary`).

## CI (GitHub Actions)
- `.github/workflows/build.yml` runs on **every push to any branch** (including `claude/*` session branches), on PRs, on manual dispatch and on `v*` tags.
  - It builds Windows and uploads `dist/win-unpacked` as the artifact **Gatewarden-Windows**, kept 30 days.
  - A `v*` tag also publishes a GitHub Release with `Gatewarden-Windows.zip` attached: a permanent public download link.
  - Linux builds only on manual dispatch or tags.
- `.github/workflows/steam-deploy.yml` (manual `workflow_dispatch`):
  - Runs `check:release`, builds Windows and uploads it to Steam with `game-ci/steam-deploy@v3`.
  - Needs the repo secrets `STEAM_USERNAME`, `STEAM_CONFIG_VDF` and `STEAM_APP_ID`.
  - The depot is assumed to be AppID+1.
  - It **fails on purpose** until the real Steam IDs are filled in.

## Steam integration — how it works
- `main.js` calls `steamworks.init(appId)` and then `steamworks.electronEnableSteamOverlay()`. Both happen **before** `app.whenReady()`, because the overlay needs Chromium switches applied at startup.
- `preload.js` exposes `window.gwNative`:
  `{dev, steam, version, player, loadSave(), writeSave(str), achieve(id), toggleFullscreen(), setFullscreen(v), quit()}`.
- In the game, `NATIVE = window.gwNative || null` and `DEV = NATIVE ? NATIVE.dev : true`:
  - `loadP()` and `saveP()` use NATIVE when it is present, otherwise localStorage.
  - `unlockAch(id)` calls `NATIVE.achieve(id)`, which maps to Steam API name `GW_` + `id.toUpperCase()`.
  - On boot, every locally unlocked achievement is re-sent to Steam. This is idempotent and catches achievements earned offline.
  - The QUIT button appears only when NATIVE is present.
  - The "Test mode: unlock all" button appears only when `DEV` is true.
- Window blur auto-pauses the battle, which also covers the Steam overlay opening.

**Overlay troubleshooting** (a known Electron caveat): the overlay only appears when the game is launched **from the Steam client**. If it still doesn't render, try Electron's `--in-process-gpu` switch (steamworks.js sets it). As a last resort, pin Electron to an older major that the steamworks.js community has confirmed.

## Game architecture (game/index.html)
A single IIFE, no build step. Edit it directly; it is the source of truth. Approximate line map:

| Section | What |
|---|---|
| ~336 `data` | `UNIT/UDEF` (recruitable army), `ED` (enemies & bosses), `HEROES`, `CARDS`, `EVOS`, `RELICS`, `MAPS`, `PERM` (Sanctum), `ACH`, `SKILLS`, `POOL`, `ASC`, `DAILY_MODS`, `QUEST_T`, difficulty curves `hpMult/atkMult` |
| ~549 `persistent save` | `P` object, `SAVE_KEY='gatewarden.save.v1'`, `defaultP()`, deep-merge `loadP()`. **Never break the save shape**: add new fields to `defaultP()` only. |
| ~560 `run state` | `S` (current run), helpers `hs()` (hero stats), `abilCd/abilInfo`, costs |
| ~620 `audio` | `AU` (synth SFX), `TRACKS` / `MUS` (procedural music sequencer) |
| ~684 `drawing` | Vector sprites: `drawHero`, `drawEnemy` (cached into sprite sheets at boot) |
| ~1145 `hero` | `tryAttack(src)` (wind-up) → `doStrike()` (damage); `ATK_T` timings, `heroPose()` animation curve, `drawSmear()` |
| ~1365 `skills` | `castAbility(k)` with keys `q`, `e`, `shock` (R ultimate), `f` (pool skill picked at level 5); `castSkill(id)` |
| ~1477 `combat` | `hitEnemy`, `killEnemy` (rewards, combos, splits), `damageAlly`, `coreDamage` |
| ~1551 `spawning` | `spawnPool(wave)`, `spawnTick` (+ mid-wave events: treasure goblin / ambush / elite) |
| ~1598 `bosses` | telegraphs (`tele`), bullets, `bossAI` patterns (`slam/ring/charge/rain/radial/blink/summon`) |
| ~1706 `battle update` | units, wolves, fires, meteors, ultimates, enemies, separation, projectiles |
| ~1972 `render` | everything drawn on the 1600×900 canvas (stage is CSS-scaled to the window) |
| ~2238 `progression` | level-up cards, evolutions, chests/relics |
| ~2310 `meta` | achievements, shards, hero mastery, bounties, daily challenge, ascension unlocks |
| ~2398 `flow` | `startWave / endWave / openShop / gameOver / newRun / continueRun` |
| ~2496 `menus` | title (+ Daily & Bounties side panel), hero select (mastery, skins, ascension), Sanctum, achievements, settings, pause |
| ~2665 `input` / `gamepad` / `loop` | keyboard/mouse (`doAct` dispatcher for `data-act` buttons), gamepad polling + menu focus navigation, fixed-step loop |

**Test hooks:** `window.__G` exposes `S, P, F, newRun, startWave, endWave, castAbility, spawnEnemy, update, render, …`. Two flags matter:
- `__G.TEST.auto = true` turns on the bot autopilot.
- `__G.TEST.turbo = 45` runs 45 simulation steps per frame with no rendering. That gives very fast headless balance runs, about 15 s for a full 20-wave run in Chromium/Playwright.

Keep these hooks: they power balance testing. DevTools are disabled in packaged builds.

**Pacing changes (after v0.7.0, owner request "game feels boring"):**
- Each run starts with a "Starting Power" pick: 3 weapon cards (`S.pending=1` in `newRun`, `lv===1` branch in `openLevelUp`).
- Waves 1–4 spawn more enemies (`EARLY_A/EARLY_B` in the spawn rate, bigger opening pack) and enemy types arrive about one wave earlier (`basePool`).
- Waves 3+ get a random theme (`THEMES`, `pickTheme`) that boosts one enemy type; maps bias the pool (`MAPS[k].bias`).
- Mid-wave events start at wave 1; waves 6+ get a second event at 80%.
- All three maps are unlocked from the start, in the Steam build and the web demo (owner request).
- Daily Challenge and Bounties panels on the title screen show only in the desktop (Steam) build (`sideHTML` returns '' without `NATIVE`).
- Bot sims (random card picks, buys every shop offer, no Sanctum): median end wave 10 before and after these changes.

**Open world (owner request):**
- The world is `WW`×`WH` (3200×1800) with the Gate at its centre. `CAM` follows the hero (`updateCam`); `render()` draws everything in world space under a camera transform, then HUD layers in screen space.
- The stage fills the window: `fit()` sets the view width `VW` (1200–2400) from the window aspect ratio; the height is always 900.
- Enemies spawn on a ring around the Gate (`SPX`/`SPY` in `edgePoint`), not at the world edge, so travel time stays close to the old arena.
- `buildBG` paints the whole world once per map, including `scenery()` (trees, ruins, pools, crystals, lava…). `MINI` is a downscaled copy used by `drawMini()` (minimap top-right + an arrow to the Gate when it is off screen).
- Mouse position is stored in screen space (`F.mouse.sx/sy`) and converted to world space every frame.
- Music on/off: `P.settings.musicOn`, `toggleMusic()`, HUD button `#musicBtn`, title button, key M.

**Skills (owner request):** `SK_POW=1.25` and `SK_CD=0.8` make every skill and ultimate 25% stronger with 20% shorter cooldowns; `castFX()` adds the cast burst, shake and a brief colour flash. Bot sims after this: median end wave 11.

**World content (owner request "make it fun for hours"):**
- `scenery()` now builds y-sorted sprites (`SCN`) with circle colliders (`OBST`, `pushOut`) and records pools (`POOLS`, `inPool`). Pools: Moonlit Ruins heals the hero, Frozen Pass gives +30% speed (`F.onIce`), Hellforge lava burns the hero and ground enemies. Flying enemies and bosses ignore obstacles.
- Per wave (`spawnWorld`): 2 shrines (`SHRINES`: fury, haste, mend, fortune; buffs in `F.buff`, applied in `hs()`), from wave 3 an enemy nest (`ED.nest`, `nestAI`; killing it cuts the spawn rate by 20% for the wave), and a 40% chance of a far "lost chest" that vanishes at wave end.
- New cards: Corpse Blast, Frostbite, Echo Strike, Gate Sentinel, Glass Cannon, plus one hero-only card each (`hc`, `hr`, `ha`, `hw`, gated by `req`).
- Story: one-time intro (`showIntro`, `P.intro`) and boss quotes (`BOSS_LINE`).
- Bot sims after this (Captain, Moonlit Ruins, 8 runs): end waves 12–20, one win. Other hero/map pairs: 8–18.
- Not done: recorded audio (all sound is still synthesised).

**v0.8.0 additions:**
- Unlockable cards: `UNLOCKS` (9 cards gated by lifetime stats or hero mastery, stored in `P.unl`), checked in `unlockHTML()` on every end screen and listed under "Card collection" on the Achievements screen. `pickCards` skips locked cards. Bot sims must set `P.unl` to compare balance.
- First-time tips (`P.tips`): shrine banner in wave 1, one toast per map pool. How to Play has a row about the minimap, shrines, nests and pools.
- `spawnPoint()` re-rolls spawn points until one is off screen (purple rift effect if none is).
- Touch controls (`TOUCH`, `initTouch`, `touchAuto`, `drawTouch`): left-side drag = joystick (writes `PAD.mx/my`), auto-attack on the nearest enemy, skill buttons tap to cast. `?touch` in the URL forces touch mode for testing. Menus are still desktop-sized, so phones are playable but small.
- Fixed: armed (targeted) skills cast at screen coordinates instead of world coordinates after the open-world change.
- `store/screenshots/*.png` were regenerated from this build (drafts made with the bot, not hand-picked).

**Retention systems (owner request "reasons to keep playing"):**
- Warden Rank: account XP `P.rxp` from every run (`finishRun`), `rankInfo()`, shards on each rank-up; bar on the title and end screens (`rankBarHTML`).
- Daily login bonus with a 7-day streak (`P.login`, `loginInfo`, `claimLogin`); button on the title while unclaimed.
- New-record bonus per map (`S.prevBest`, `retainHTML`) and a "beat your record" line in the wave 1 banner.
- MISSIONS screen (`showMissions`) shows the Daily Challenge and Bounties in every build, so the web demo has them again without side panels on the title.

**Pacts, training, records:**
- After boss waves 5, 10 and 15 (`afterCollect` → `openPact`, not in daily runs) the player may take one of two pacts or walk away. A pact is one of `DAILY_MODS` pushed into `S.mods` for the rest of the run, plus 40 gold. Bot sims must answer the `pact` modal (`pickPact`).
- First run only: a "Training" checklist (`TUT`, `F.tut`, `drawTut`) for move, kill, dash, skill, shrine; +30 gold when complete (`P.tips.tut`).
- Records row on the Achievements screen (`P.rec`: best combo, most kills, highest level; best wave per map from `P.best`).

**Content variety (owner request "everything is the same"):**
- Fourth map `marsh` (Witchmarsh): own scenery branch in `scenery()`, toxic pools that slow and poison the hero (`F.heroSlow`), purple Gate. `MAP_ORDER` is ruins, frost, marsh, hell; all open from the start, also in the web demo.
- Eight map-exclusive enemies, two per map (`MAPS[k].extra` = `{type:[minWave,weight]}`, added in `spawnPool`). They are tinted variants of existing sprites: `ED[k].base` + `ED[k].tint` (a canvas filter applied in `buildImages`). New behaviour flags: `chill` (slows the hero on hit), `leech` (heals on hit), `deathBoom` (explodes on death).
- Ranger is unlocked from the start (`defaultP().heroes`).
- Bot sims after this: ruins 13–20, marsh 6–20, frost (Ranger) 9, hell (Warden) 10–17.

**Battlefield changes every wave (owner request):** `S.scene` is the land shown in the current wave; `startWave` sets it to the next entry of `MAP_ORDER` (starting from the chosen map `S.map` in wave 1) and rebuilds the background (about 0.1–0.2 s). `scn()` returns it and drives terrain, pools, the Gate colour, ambient particles and the enemy pool (`bias`, `extra`). `S.map` still decides enemy HP, spawn rate, shard multiplier, records, ascension and achievements. Bot sims after this (Captain, start Moonlit Ruins, 6 runs): 9–20, one win.

**Eight lands:** `MAP_ORDER` is ruins, cave, frost, dunes, marsh, grave, storm, hell. The four newer ones (cave, dunes, grave, storm) are data-driven: `MAPS[k].kit` = pool colours + a list of scenery items drawn by the generic branch at the top of `scenery()`; `MAPS[k].gate` is the Gate colour. Pool effects per land are in `worldTick` (cave: skills recharge faster; dunes: quicksand slows hero and ground enemies; grave: +30% damage, `F.inWell`; storm: shocks ground enemies). Each has two tinted exclusive enemies in `MAPS[k].extra`. The land picker on hero select is a compact 4×2 grid; the description of the selected land shows in the info line. Map thumbnails for all eight are built at boot (start-up about 1.7 s in headless Chromium). In the website copy `DEMO_MAPS` must be a literal list: it is declared before `MAP_ORDER`. Bot sims: Captain from ruins 10–20; Warden from storm 10–15; Arcanist from grave 7–15.

**Land bosses, land music, new shapes, fifth hero:**
- Bosses at waves 5, 10 and 15 depend on the land of that wave: `LAND_BOSS[sceneAt(w)]` in `bossFor`. Five are tinted variants (`crystalcol`, `frostwitch`, `sandking`, `plaguewitch`, `stormlord`) with their own patterns and summons. Any boss can appear at any of those waves, so `spawnEnemy` sets boss HP and attack from the wave tier (`BH`, `BA`, `ED[k].tier`), not from the boss type. Wave 20 is always the Demon Lord.
- Music: `MAPS[k].mus=[semitones,tempoFactor]` transposes and re-times the battle and boss tracks per land (`MUS.tr`, `MUS.bm`, set in `syncMusic`). Still synthesised.
- Three new enemy drawings in `drawEnemy`: `ghost`, `beetle`, `crystalgolem` (used by Grave Wraith, Grave Wisp, Scarab, Geode Golem).
- Fifth hero `shade` (costs 200 shards, in the web demo too): uses the rogue unit sprite via `HEROES[k].spr` / `sprOf()`, sword weapon, +20% crit (`H.crit`), skills tornado and poison, new ultimate `shadow` (Death Mark) in `castUlt`, hero card `hs`.
- Bot sims: Captain 9–20, Shade 9–12, Ranger from frost 7–13, Warden from hell 10–16, Arcanist from marsh 8–20.

**Route choice, defenses, perimeter formation:**
- Route: `openShop` rolls `S.routeOpts` (two other lands, the second marked `danger`). The shop shows one button per road; `startWave(pick)` uses it (no argument = the safe road, which is what Enter and the bot do). A dangerous road sets `S.danger`: enemies +20% HP (`hpMult`), +40% gold (`goldMult`), a bonus chest at wave end. The fixed rotation (`sceneAt`) is now only the fallback, and boss labels in the shop come from `LAND_BOSS[option]`.
- Defenses: `TOWERS` (arrow, frost, spike), stored in `S.towers` so they persist across waves, lands and save/continue. `buildTower(k)` builds at the hero's position (keys 1·2·3 in battle or the `#towerBar` buttons), or upgrades one within 70 px (max level 3). Limit `towerMax()` = 3 + wave/3, max 10. Logic in `towerTick`, drawing in `drawTower` (y-sorted) and `drawTraps` (ground). Defenses have health (`towerHp`, scales with level and wave): Gate-seeking ground enemies stop and attack a tower or pylon in their path (`towerNear`, `hitTower` in the enemy loop), bosses crush any within 120 px, and spike traps wear down as they deal damage. At 0 HP a defense is destroyed. Each new wave restores 40% (`towersNewWave`); upgrading fully repairs, and pressing the key on a max-level one repairs for 10 gold. The bot never builds.
- Army formation cycles guard → wide (perimeter ring) → follow (`posts`, `toggleFormation`).
- Not done: localisation, online leaderboards, key rebinding.
- Bot sims (safe road, no towers): Captain 12–20, Ranger from frost 8–10, Warden from cave 11–20, Shade from hell 6–8.

**Consolidation pass (no new features):**
- Staged unlocks per run: defenses from wave 2 (`renderTowerBar`, `buildTower`), road choice when leaving wave 2 (`openShop`), nests from wave 3, pacts after wave 5. A one-time hint explains the road choice (`P.tips.route`); the shrine banner waits until the training checklist is done.
- Balance measured with a bot that builds defenses and takes dangerous roads (scratch harness, not in the repo; it needs `__G.buildTower`, `startWave(1)`, `pickPact`). Results, Captain from Moonlit Ruins, 8 runs each: no towers 10–20 (median 15), with towers 13–20 (median 15.5), dangerous roads 8–20 (median 11.5) against safe 10–20 (median 11) in the same batch. To get there the dangerous road became +35% HP, +15% damage, 50% chest (`hpMult`, `atkMult`, `endWave`), arrow tower damage is `(8+2.6·wave)` and tower health bases are 115/90/80.
- Performance, worst case (wave 18, ~150 enemies, defenses, full army, 1920×1080, headless Chromium): update 1.6 ms + render 3.1 ms per frame. No optimisation was needed.
- The bot still does not walk to shrines, so shrine strength is unmeasured.

**Experience pass:**
- Ultimates no longer raise the big banner; they show a floating label above the hero. The hero has a filled ring and a bobbing marker above the head. Frost pylon range rings are fainter.
- Level-ups no longer interrupt the fight: a pulsing `#lvBtn` ("LEVEL UP — PRESS C") appears and the player opens the card pick with C or a click; it opens by itself after 14 s, at wave end, for the starting power, or when `P.settings.autoLevel`, `TEST.auto` or `TEST.turbo` is set (so bot sims are unchanged).
- Endings: `F.endFx` drives a short sequence before the result dialog (`endTick`, `drawEndFx`): defeat = the Gate shatters, red vignette, camera on the Gate, 3 s; victory or demo complete = fireworks, a light pillar on the Gate, 3.6 s. Result dialogs use `.endWin` / `.endLose`.
- Heroes can be bought from the first minute: every save gets a one-time gift of 200 Soul Shards (`P.gift`, in `boot`), and all five heroes are purchasable in the web demo (`DEMO_HEROES`). The demo is now limited only by the 10-wave cap.

**Army variety (owner request "different characters with different skills"):**
- Five new recruitable units, tinted variants of the old sprites (`UNIT[k].base`, `.tint`, applied in `buildImages`): Paladin (`thorn`: reflects damage, in `damageAlly`), Sniper (`elite`: double damage to elites and bosses, long range), Berserker (`rage`: faster when hurt, `leech`), Frost Mage (`slow` on projectile hit and splash), War Priest (`bless`: healed units get `blessT`, +25% damage). Each belongs to an old class for synergies and relics via `UNIT[k].cls` / `ucls()` (`synCount`, `unitStats`).
- `rollOffers`: no duplicate in one roll unless the player already owns that type (then at most two); owned types below 3 stars get a higher weight so merging stays reachable. Shop cards always show the unit's skill text.
- Tower numbers after re-measuring with the new units: arrow damage `(7+2.1·wave)`, health bases 95/75/70. Bot, Captain from Moonlit Ruins, 8 runs: no towers 9–20 (median 15.5), with towers 7–20 (median 12.5); run-to-run variance is large.

**Own artwork for the newer characters:** `drawHero` has dedicated cases for `paladin`, `sniper`, `berserker`, `frostmage`, `warpriest` and the hero `shade`. Those units carry `UNIT[k].own=1` (no tint; `base` is kept only for portrait scaling), and Shade no longer borrows the rogue sprite (`HEROES.shade.spr` removed).

**Character voices:** each hero has a quote (`HEROES[k].quote`, shown on hero select) and speech lines in `BARK[hero]` (start, low, boss, elite, shrine, win); units have lines in `UBARK[type]` and a personal name (`u.nm` from `UNAMES`, set in `summon`, kept through `mergeAll`, shown in the army tooltip; old saves without `nm` still work). `say(ent,txt,col,who)` adds a bubble to `F.barks` (max 3, one per entity), `barkLater` queues one, `barkTick` (called from `worldTick`) runs the queue, the low-health line and idle unit chatter, `drawBarks` draws in world space. Nothing is said while `TEST.turbo` is set.

**Hero Shop (owner request):** `showHeroShop()` (`MENU='heroshop'`, title button `data-act="heroshop"`) lists all five heroes with stats, skills, quote and a buy button (`.shopBuy`, calls the existing `unlockHero`, which returns to the shop when opened from there). Hero select still sells heroes too.

**Heroes for hire (owner request "heroes you can buy like army characters"):** five army units `xcaptain`, `xranger`, `xshade`, `xarcanist`, `xwarden` (`HIRE`, `UNIT[k].hero` = the hero whose artwork and voice they use; class via `cls`). `rollOffers` puts one in shop slot 5 whenever one is available (not the hero being played, not already in the army). Each is unique: no merging, needs a free army slot (`canRecruit`, `buyOffer`), costs 40–44 base gold, roughly a 2★ unit with a signature trait. Bot, Captain from Moonlit Ruins, 8 runs: 9–20 (median 14.5), unchanged within noise.

**Shop during battle (owner request):** key B or the `#shopBtn` button under the hero panel (top left, battle only) calls `toggleFieldShop()`, which sets `S.modal='fshop'` (the battle pauses like any modal) and shows `renderShop()` with a "FIELD SHOP" header and a BACK TO BATTLE button. `shopOpen()` replaces the old `S.phase==='shop'` checks in buy, sell, train, reroll and repair. Mid-battle purchases call `syncField(false)` so they do not revive or heal the army. `startWave` rolls fresh offers so wave 1 has a shop too. The bot never opens it.

**Gate health bar and self-repair (owner request):** `drawCoreBar` draws a health bar with numbers above the Gate in the world, and `drawHeroBar` a small pink one above the hero. Army units, enemies and defenses now show their health bars at all times, not only when damaged; bosses also carry a named bar above the head in addition to the big HUD bar. After `REGEN_WAIT` (5 s) without damage the Gate regains 0.3% of its maximum per second (`F.coreHitT`, `F.coreRegen`, in `worldTick`), and towers and pylons regain 1.2% per second (`t.hitT`, `t.regen`, in `towerTick`; spike traps do not, they wear by design). A green "+" shows while repairing. Bot, Captain from Moonlit Ruins, 8 runs: 9–20 (median 13.5), within the usual spread.

**Revive countdown (owner request):** when the hero falls, `drawRespawn` shows a screen-space panel above the Gate with a ring and the seconds left (`F.heroRespawn`, `RESPAWN_T`=4). It replaces the old toast; the top-left bar still shows "RESPAWN Ns".

**Healing at the Gate (owner idea):** inside `BASE_R` (200 px, the dashed green ring drawn in `drawCoreBar`) the hero regains `BASE_HEAL_H` = 3% of max health per second and army units `BASE_HEAL_U` = 1.2% per second (`worldTick`, `F.atBase`). Bot, Captain from Moonlit Ruins, 8 runs: 9–20 (median 12), within the usual spread.

**Easier start (owner feedback "too hard", lost at wave 3 after spending all gold):** on Normal (Ascension 0, not the daily) `ease(w)` = 0.55 at wave 1 rising to 1.0 at wave 10 scales the spawn rate and the damage the Gate takes. Once per run the Gate survives a killing blow (`S.lastStand`, in `coreDamage`): it returns to 35% health and a shockwave destroys normal enemies within 520 px (bosses lose 12%). Ascension 1+ and the daily are unchanged. Bot, Captain from Moonlit Ruins, 8 runs: 10–20 (median 14.5), one win. A human who struggles is the real test; none has been run.

**Gate guards (owner request "cannon or tower you can buy and place near the Gate"):** the shop (between waves and the field shop) has a GATE GUARDS row with a picture per defense (`timg(k)` renders `drawTower` into a data URL; buttons are `.gcard` in `.guardRow`). `buyGuard(k)` (`GUARD_KEYS` = cannon, arrow, frost, wall) puts a defense on one of `GUARD_SLOTS` = 8 fixed posts on a ring of radius `GUARD_R` = 268, outside the healing ring (`guardPos`; `towersNewWave` re-seats older guards). When all posts are taken it upgrades the lowest-level guard of that kind (max level 3). Guards are ordinary `S.towers` entries (`t.guard`, `t.slot`; health, self-repair, enemies attack them) but do not count toward `towerMax()` and cannot be upgraded with keys 1·2·3. `drawTower` was redrawn after the owner called the first art ugly (gradients, brickwork, roofed tower with flag, spoked cannon wheels, faceted crystal with orbiting shards, crenellated wall with a shield; gold pips under the bar show levels above 1). Guard-only defenses: `cannon` (50 gold, a shell every 2.1 s that hits ground enemies in an 85+ px blast, `(13+3.6·wave)` damage) and `wall` (Barricade, 30 gold, no attack, health base 260, blocks like any tower through `towerNear`). The bot never buys guards, so bot numbers are unchanged; their strength in human hands is unmeasured.

**Every defense attacks, with animation (owner request):** tower shots are now real projectiles in `F.tshots` (`tshot`, `tshotTick`, `tshotPos`, `drawTShots`): the arrow tower fires an arrow, the cannon lobs a ball on an arc that explodes on landing, the frost pylon fires an ice shard every 1.5 s (`t.cd2`; damage plus 1.6 s slow, on top of its aura), and the barricade has a hooded archer standing inside it (drawn behind the wall, the bow in front; owner request, it first had a ballista) who aims with `t.aim`, draws with `t.shot` and fires an arrow at the nearest enemy within 250+ px every 1.1 s, flying ones included, and also stabs ground enemies within about 82 px (added after the owner saw it standing idle next to ghosts and bats). Damage lands when the shot arrives. `t.kick` drives the recoil, muzzle flash, crystal flare and spike thrust in `drawTower`. The guard tower also has an archer under its roof (`guardArcher(c,x,hy,a,sh,part)`: part 0 = body and head, drawn behind the battlements; part 1 = bow and hands, drawn in front) who aims and draws like the barricade archer. On a shot the frost crystal swells, throws out rays and its shards spin wide; the cannon rolls back and puffs smoke. Bot numbers are unchanged in kind (the bot builds none of these); guard strength with a human is still unmeasured.

**Tidy-up pass after the guard features (no new features):**
- Guard balance, measured with a bot that buys two guards per shop before units (scratch harness `sim2.js guards`, needs `__G.buyGuard`): the first version won 6 of 8 runs against 1 of 8 without guards. Now `guardCost` = base × (1 + `GUARD_STEP` 0.3 × guards of that kind bought this run, `S.guardN`, so re-buying destroyed ones gets dearer) × (1 + `GUARD_WAVE` 0.05 × wave), and guards deal `GUARD_POW` = 0.85 of tower damage. Result, Captain from Moonlit Ruins, 10 runs each: guards 11–20 (median 15, 2 wins), no guards 10–20 (median 15, 1 win).
- Teaching: Training has a sixth step "Open the shop"; How to Play has rows for the shop (B), heroes for hire, Gate guards, the healing ring, self-repair and the last stand; one-time hints `P.tips.guard` (banner when a guard is affordable and none is owned) and `P.tips.heal` (toast when hurt away from the Gate).
- Late-wave clutter: with more than 40 enemies alive, undamaged normal enemies draw their health bar at 35% opacity; unit chatter stops above 50 enemies; tower sounds are throttled (`twSnd`), the cannon no longer booms on firing, and its landing shake is smaller.
- Still open: keys 1·2·3 field defenses and shop guards remain two systems (How to Play now says so); land enemies and five land bosses are still tinted variants; audio is synthesised.

**v0.9.0 (difficulty, guard management, achievements, store refresh):**
- Difficulty: `P.settings.diff` (`easy` / `normal` / `hard`, default normal), chosen on hero select in the Ascension row (`diffCtl`, actions `diffUp` / `diffDown`), copied to `S.diff` in `newRun`. `diffK()` returns it, or null on Ascension 1+ and the daily (where difficulty does not apply). `DIFFS[k]` = enemy HP factor (0.85 / 1 / 1.1), shard factor (0.8 / 1 / 1.25) and how many killing blows the Gate survives (`ls` 2 / 1 / 0, `S.lastStand` is now a count). `ease(w)`: easy 0.44→0.8 and never fully off, normal as before, hard none. Saved runs without `S.diff` count as normal.
- Guards: `sellGuard(slot)` from the POSTED chips under the guard row (refund `guardRefund` = 40% of base cost × level; the price counter `S.guardN` does not go back down). `guardRange(k,lv)` is shown in the buy tooltip, and a dashed range ring shows for 5 s after buying or upgrading (`t.showR`, drawn in `drawTShots`).
- Achievements 22–24: `guards8` (all 8 posts filled), `hire3` (3 hired heroes in the army), `wrath` (clear the wave in which the Gate's Wrath fired, `S.lsWave`). Steam entries are in `steam/achievements.csv` / `.json` with icons `GW_GUARDS8`, `GW_HIRE3`, `GW_WRATH` (+ `_locked`).
- Store: `store/STORE_PAGE.md` rewritten for 5 heroes, 8 lands, 9 bosses, hired heroes, the anytime shop, Gate guards and difficulty; `store/screenshots/*.png` regenerated from this build (bot-made drafts, not hand-picked). `05_evolution.png` was renamed `05_new_skill.png` because it shows the level-5 skill pick, not an evolution.
- Difficulty measured with the bot, Captain from Moonlit Ruins, 8 runs each: easy 17–20 (5 wins), hard 8–20 (median 11, 1 win); normal from the previous pass 10–20 (median 15, 1 win in 10). Version is 0.9.0 in `package.json`, the lockfile and `VERSION`.

**Barricade healing ring and tower trickle (owner request):** every barricade has its own dashed green ring (`WALL_R` = 105 px, drawn in `drawCoreBar`). Inside it the hero regains `WALL_HEAL_H` = 1.2% of max health per second and army units `WALL_HEAL_U` = 0.4% (`F.atWall`, in `worldTick`; the Gate ring wins when both apply, they do not stack). All defenses except spike traps also regain `TOWER_TRICKLE` = 0.15% per second while under attack, on top of the 1.2% after 5 quiet seconds. The first numbers (1.5% / 0.8% / 0.4%) let the guard bot win 5 of 8; with these it is 11–20, median 15.5, 2 wins in 10, the same as before the feature.

**Four free guards, each with a keeper (owner request):** `freeGuards()` (flag `S.freeG`; also called once from `startWave` for a run continued from a save made before this feature, which is how the owner first met it: no towers after CONTINUE) in `newRun` posts a level-1 cannon, barricade, guard tower and frost pylon on posts 0, 2, 4 and 6 (`postGuard`; they do not count in `S.guardN`, so the first purchase still costs the base price). Every guard, free or bought, has a keeper character (`KEEPER[kind]`: Gun Captain = berserker sprite, Tower Knight = paladin, Ice Warden = frost mage, ranged, Shieldbearer = knight). `keeperTick` (from `towerTick`) keeps it within `KEEP_R` = 150 px of its tower: melee keepers walk to the nearest ground enemy and strike every 0.9 s, the Ice Warden fires an ice shard every 1.4 s; damage `(6+1.8·wave)` × level factor × `GUARD_POW`. Keepers cannot be hurt or targeted and exist only while their tower stands (`t.kp`, reset each wave). `drawKeepers` draws them with the unit sprite sheets and a gold ring. Bot, Captain from Moonlit Ruins, 10 runs each: no purchases 12–20 (median 15, 3 wins; before 10–20, median 15, 1 win), guard-buying bot 12–20 (median 16.5, 3 wins).

**Healing ring on every guard (owner request), and the retune it forced:** the ring from the barricade now surrounds every guard tower (`WL` in `worldTick` is all `t.guard`; rings drawn in `drawCoreBar`). Inside one the hero regains `WALL_HEAL_H` = 0.8% per second and army units `WALL_HEAL_U` = 0.1%; the towers themselves keep `TOWER_TRICKLE`. With rings plus a keeper on every bought guard, the guard-buying bot won 7 of 10, so: ring healing was cut to the values above, keeper damage is `(4.2+1.25·wave)`, `GUARD_POW` is 0.68, and `guardCost` = base × 1.2 × (1 + `GUARD_STEP` 0.45 × bought) × (1 + `GUARD_WAVE` 0.07 × wave). Final measurement, Captain from Moonlit Ruins, 12 runs each: guard-buying bot 13–20 (median 18.5, 5 wins), no purchases 10–20 (median 13.5, 3 wins). Guards are still the stronger investment; tune further only with human play data. Earlier guard numbers in this file (0.85, step 0.3, ring 1.2% / 0.4%) are superseded.

**Title menu tidy-up (owner request):** the title buttons are now `.menuBtns.tm`: CONTINUE and NEW RUN / PLAY full width, then a two-column `.tmGrid` (Hero Shop, Sanctum, Missions, Awards n/24, Settings, How to Play), a slim `.tmRow` (daily bonus when unclaimed, music, QUIT on desktop) and, in the demo, the wishlist button. The modal no longer touches the top and bottom of the stage (margins about 70–110 px). "ACHIEVEMENTS" is labelled "AWARDS" on this button only; the screen itself is unchanged.

**Layout pass at the owner's window size (1920×880):** the Achievements screen filled the whole height and its BACK button sat under a toast; it now uses four columns with tighter rows (margins about 80 px). Toasts moved from bottom centre to top centre (`#toasts` top 104 px) so they never cover a menu's bottom buttons. Banners are hidden while any overlay is open (`#stage.ovOpen #banner`), which removes the big "THE GATE HAS FALLEN" text showing behind the result dialog. Hero select has smaller portraits and land cards (margins about 22 px, was 11). Title, Sanctum, Missions, Hero Shop, Settings, Pause, shop and result screens were checked and left as they are.

**Keeping the player busy (owner request "what keeps players playing"): rally, wave challenges, road events.**
- Rally: allies (anything that calls `hitEnemy` with source `'unit'`: army, towers, keepers, thorns) deal `RALLY` = +15% damage to enemies within `RALLY_R` = 235 px of the living hero. A dotted pink ring around the hero shows the area (drawn in `drawHeroBar`). All three kinds of ring (Gate, guard, rally) were made thicker and brighter after the owner said they were hard to see. The point is that standing in the fight matters even with a large automatic army.
- Wave challenges: from wave 2, on non-boss, non-daily waves, `mkChal()` (called in `startWave`) sets `WV.ch` to one of: slay N in 25 s, keep the Gate untouched for 35 s (`coreDamage` sets `ch.hit`), or reach an N-kill combo. `chalTick` (from `worldTick`) pays `10+2.2·wave` gold on success; `drawChal` shows a chip at the top centre (y 100). Toasts moved down to top 140 px to stay clear of it.
- Road events: after a non-boss wave from wave 2 (45% chance, once per wave via `S.evWave`, not in the daily) `afterCollect` calls `openEvent()`: modal `event` with two choices from `EVENTS` (merchant, altar, deserter, engineer, gambler, stars). `pickEvent(i)` applies it and calls `afterCollect()` again, so a granted level opens the card pick before the shop. Keys 1·2. A choice with `can()` false is greyed out. Bot harnesses must answer the `event` modal (`sim2.js` does).
- Bot after this, Captain from Moonlit Ruins, 12 runs each: no purchases 10–20 (median 16, 3 wins); guard-buying bot 13–20 with 8 wins in one batch and 4 in the batch before it (the bonuses were slightly larger then). Batches of 12 swing that much, so further tuning by bot is guesswork; Normal is on the easy side for a player who invests in guards, and Hard exists for them.
- Not done from the same list: more long-term unlocks, per-hero challenges, leaderboards, recorded audio.

**Sell for the price paid (owner request):** bought units and hired heroes carry `u.paid` (set by `summon(type,star,paid)` from `buyOffer`); `sellValue(u)` returns it. A merged unit's `paid` is the sum of the three it was made from. Units without `paid` (the two starting soldiers, runs saved earlier) sell for the current shop price of that unit, `unitCost(type)` × 1, 3 or 9 by star (the owner wants no sale ever below the buy price); a deserter from a road event has `paid` 0. Guards work the same way: `t.paid` accumulates purchase and upgrades and `guardRefund` returns it; the four free guards refund nothing. Selling a soldier is now a visible two-step: clicking an army card in the shop selects it (`SHOPSEL`, action `usel`, class `.usel`) and shows a `.sellBar` under the army grid with what was paid, a SELL button with the price and KEEP; the old hover-only × button is gone because the owner could not find it. The army header says "click a soldier to sell" and the guard chips say "POSTED · CLICK TO SELL". Shop polish in the same pass: disabled buttons are less dim, the guard header is shorter, and toasts sit at the very top while any overlay is open (`#stage.ovOpen #toasts`) so they do not cover the shop.

**Shop buttons made plain (owner did not understand Reroll, Repair Gate and Training):** the two wide buttons are now "NEW SOLDIERS" (same `rerollShop`, clearer name, tooltip) and "HEAL EVERYTHING" (`repairGate` now costs `healCost()` = 1.5 × the old repair price and restores Gate +35%, hero, living army units and all defenses to full; a fallen hero revives at once; `needsHeal()` enables it). Training is headed "UPGRADES" and its three items are named Hero Damage, Hero Health and Gate Health (keys `atk` / `hp` / `gate` unchanged). `repairCost` is no longer used by the shop. The full heal is available mid-battle through the field shop; its effect on balance has not been measured (the bot never opens the field shop). **Both wide buttons were then removed** at the owner's word ("not important"): the shop has no reroll and no heal button now. `rerollShop`, `repairGate`, `healCost` and `needsHeal` remain in the code but nothing in the UI calls them; offers still refresh every wave.

**Recruit cards in the hero-card style (owner request):** shop offer cards (`.rcard.rc2`) now show portrait, name, a coloured title, three stat bars (`unitBars`: HP, DMG as attack ÷ cooldown, RNG) and one skill line with an icon, taken from `UINFO[type]` = [title, icon, skill]; "YOU OWN n" or "BUY → MERGES INTO ★★" sits above the price. The old "HP 150 · ATK 10" line and paragraph are gone; the full description is in the tooltip. A new unit type needs a `UINFO` entry (it falls back to role and description).

**Unit prices and stats made "worth it" (owner request):** value per gold was listed for every unit (effective health = hp ÷ (1 − armor), damage per second = atk ÷ cd × (1 + crit)) and the outliers moved. Cheaper: Mage 15, Paladin 15, Berserker 15, Frost Mage 16, War Priest 15, Dragon 55. Stronger: Mage 65 hp / 19 atk, Paladin 190 / 10, Sniper 60 / 38, Berserker 105 / 12, Frost Mage 65 / 15, War Priest 85 hp and heal 14, Dragon 700 / 44. Hired heroes used to give less per gold than the basic unit of their class; now Captain 440 / 30, Ranger 200 / 34, Shade 230 / 24, Arcanist 180 / 46, Warden 560 / 26 at unchanged prices (40–44). Bot after this, Captain from Moonlit Ruins, 12 runs, buys every offer: 11–20 (median 14.5, 3 wins), the same band as before.

**No army limit (owner request "it should be unlimited"):** `canRecruit` no longer checks `S.armyMax` (only a hard safety cap `ARMY_HARD` = 40). Two brakes replace the cap, because a plain unlimited army let the bot win 12 of 12: (1) `armyTax()` multiplies `unitCost` by 1.3 for every soldier from the 8th on (`ARMY_FREE` 8, `ARMY_STEP` 0.3, compounding, so the 12th costs about 3.7× and the 16th about 10×); (2) `hordeMul()` gives enemies +9% health per soldier above 8 (`ARMY_HORDE`, applied in `hpMult`). Scaling enemy numbers instead was tried and made the game easier (more kills, more gold and XP). The shop header shows "no limit · next costs +N%"; the army grid switches to 8 then 10 columns with smaller cards (`.am8`, `.am10`) above 10 and 24 soldiers. The Royal Banner relic now reads "Soldiers cost 15% less" (`unitCost`). The starting soldiers' sell price ignores the army tax. Bot, Captain from Moonlit Ruins, 8 runs, buys every offer: 12–20 (median 19, 1 win); before the change 11–20 (median 14.5, 3 wins in 12). The harness time limit per run had to go from 170 s to 500 s, since larger armies slow the turbo sim; batches run with the old limit were cut short and are not comparable.

**v0.10.0 — the "big update" (owner: "it is just killing monsters, nothing special"). Three ideas give the game an identity; all three were built.**
- **A. Tame the horde.** Every enemy type except nests, the treasure goblin and slimelets gets a recruitable twin generated right after `ED`: `UNIT['m_'+k]` / `UDEF['m_'+k]` (`MONS`, `UNIT[k].mon`; stats derived from the enemy: about 2.3× health, 1.7× attack; bosses use fixed tiers and cost 70–125, `unlock` wave 6). `beastKill(type)` (from `killEnemy`) counts lifetime kills in `P.beast`; at `MON_NEED[type]` (20–80 by health, 2 for bosses) it sets `P.tame[type]` and raises a banner. `rollOffers` puts a tamed monster in shop slot 4 (20% chance of a tamed boss from wave 6). Tamed units draw with the enemy sprite sheets (`SPR`) and a green ring (`drawUnitEnt`, `MK`), merge like any unit (`mergeAll` loops `ORDER.concat(MONS)`) and use `EIMG` as portrait. `showBeast()` is the Bestiary (title button `beast`, 35 entries, 9 columns). Settings moved to the slim row on the title to make room.
- **B. The Gate fights back.** After waves 2, 5, 10 and 15 (`GP_WAVES`, not in the daily) `afterCollect` opens modal `gatepow` (`openGatePower` / `pickGatePower`, keys 1–3): one of three unowned `GATE_POW`: `laser` (beam every second), `storm` (4 lightning strikes every 6 s), `time` (slow within 340 px), `pulse` (shockwave every 9 s), `heart` (Gate +1% per second, ring heals twice as fast), `forge` (guards and keepers +35%, through `gpow()` which replaced direct uses of `GUARD_POW`). `S.gatePow` holds them; `gateTick` (from `worldTick`) runs them with timers in `F.gp`; `drawGatePow` shows the icons orbiting the crystal; the shop's THIS RUN row has a GATE chip.
- **C. Play as any hero you hire.** `swapHero()` (TAB or X, or `#swapBtn` beside the shop button, shown only with a hired hero, not in the daily): the next living hired hero and the player swap places and identities: `S.hero` becomes the hired hero's key, the army unit becomes `'x'+oldHero`, a fresh `makeHero()` takes the unit's position, `setupRunUI()` rebuilds portrait and skill bar. Health carries over as a ratio (at least 35%), 5 s cooldown (`F.swapCd`), cards, level and the F skill stay with the run. Mastery XP at the end goes to whichever hero is in control then.
- Achievements 25–28: `tame10`, `tameboss`, `gate4`, `swap5` (Steam entries and icons added). How to Play has a row for each idea. `sim2.js` answers the `gatepow` modal.
- Bot after all three (Captain from Moonlit Ruins, 8 runs, buys every offer including tamed monsters, random Gate powers, never swaps): 10–20 (median 13.5, 1 win), the same band as before the update. Swapping heroes and choosing monsters deliberately are unmeasured.

**Readable road buttons (owner: "the font hurts my eyes"):** the wave / road buttons in the shop (`.routeBtn`) and every `.contInfo` sub-label now use Outfit instead of the Silkscreen pixel font: 17 px bold for the label, 13.5 px for the line under it, with a dark text shadow on the pink button. Silkscreen stays for titles and short tags. If the owner complains about small pixel text elsewhere, switch that element to Outfit the same way rather than enlarging Silkscreen.

**Free guards come back every wave (owner asked what happens when they fall):** the four free guards carry `t.free`. `freeGuards()` now runs at the start of every wave (`startWave`): for each kind in `FREE_KINDS` (cannon, wall, arrow, frost) with no living free guard it posts a new level-1 one on an empty post and a toast says how many were rebuilt. Bought guards return too (owner: "always back, and the ones I buy as well"): when a guard dies `towerTick` records it in `S.fallen` ({k, lv, slot, paid, free}) and `freeGuards()` reposts every entry at its old post and level at the start of the next wave; the shop's POSTED line shows how many are waiting. A sold guard is not recorded. Guard-buying bot after this, 8 runs: 11–20 (median 15.5, 3 wins), no worse than its earlier batches. Runs saved before this flag existed get their unpaid guards marked free on the next wave. Bot, Captain from Moonlit Ruins, 8 runs: 12–20 (median 14.5, 2 wins), inside the usual band.

**Landing page (owner request "premium landing page before the game"):** `website/site/index.html` is now a marketing landing page (self-contained, local fonts, images in `assets/shots/*.jpg` made from `store/screenshots` at 1280×720, reads `config.js`: with `steamUrl` set every `[data-steam]` button becomes "★ Wishlist on Steam"). The web demo itself moved to **`website/site/play.html`**; the landing's play buttons link to it. So the three game copies to patch are `game/index.html`, `website/site/play.html` and `web/gatewarden-web.html`. `check-site.py` checks both pages; nginx, vercel and `_headers` serve `play.html` no-cache. When features or counts change (heroes, lands, bosses, bestiary, achievements), update the landing text too. Body text is Outfit; Silkscreen only for the small section tags. Second pass (owner: "make it better"): hero stage with the Gate crystal and the five heroes, monster marquee, interactive hero roster, eight land cards, bestiary grid, sticky play button on phones. Its artwork is exported from the game itself into `assets/art/` (`hero_*.png` and `mon_*.png` via `__G.drawHero` / `__G.drawEnemy`, `land_0..7.jpg` from the hero-select land cards) and `assets/shots/*.jpg` are 1600×900 captures of `play.html`; scratch scripts `art.js` and `shots2.js` (not in the repo) made them, so re-export when art changes. Silkscreen is also used for the big GATEWARDEN logo. Asset paths built in the landing's JS go through the `ART` variable so `check-site.py` does not mistake them for missing files. Third pass: a real gameplay clip (`assets/gameplay.mp4`, 22 s, 1024×576, recorded with Playwright `recordVideo` from `play.html` and encoded with ffmpeg; plays muted when scrolled into view), FAQ, scroll progress bar, cursor spotlight on cards. **Domain: gatewarden.fun** (A record to the VPS 187.77.120.136, `www` CNAME): canonical, `og:image`, JSON-LD, `sitemap.xml` and `nginx/gatewarden.conf` all use it. The FAQ says price and date are not announced; change it when they are. The game's public address is `/play` (owner: no `.html` in the URL): the landing links to `href="play"`, nginx maps `/play` to `play.html` and redirects `/play.html` to `/play`; Vercel (`cleanUrls`), Netlify and GitHub Pages serve extensionless URLs on their own. A plain `python3 -m http.server` does not, so local tests open `play.html` directly.

**Mascot logo (owner chose concept "M5" after rejecting two typographic batches as flat, with ugly letters and a boring crystal):** an esports-style crest: Captain in front, the helmeted Warden and hooded Shade behind, a shield with crossed sword and hammer, three stars, a glossy teal ribbon with GATEWARDEN (Teko 700) and a pink "HOLD THE GATE" pill, all inside a white sticker outline with a teal glow. Master files are in `store/logo/` (`gatewarden-logo-transparent.png` 1600×1300, `-dark.png`, `-1000.png`, `gatewarden-icon.png` = Captain in a round badge). On the website: `assets/logo.webp` (hero `<h1>` image and the final call-to-action), and the icon replaces `favicon-32.png`, `icon-192.png`, `icon-512.png`, `apple-touch-icon.png`; `og-image.jpg` is the logo on navy. The logo was drawn as SVG by scratch scripts (`logos/gen3.js` mascots, `gen4.js` crest; not in the repo), so edits mean redrawing or editing the PNGs. The same logo is on the in-game title screen (`GW_LOGO`: `game/logo.webp` for the desktop build, `assets/logo.webp` on the website, none in `web/gatewarden-web.html`, which keeps the text wordmark; the image falls back to the wordmark if it fails to load), in `build/icon.png` (the round Captain icon) and in the Steam capsules in `store/capsules/` (logo over a blurred battle screenshot; `library_hero` and `page_background` are unchanged, as Steam wants those without a logo).

**"Fix everything I can" pass (after the logo):**
- Endless mode already existed (`S.endless`, button on the victory screen, HUD shows "· ENDLESS"); nothing was added.
- Save: `startWave` saves the run with `resume:{pick}` before the wave begins, so shop purchases are kept. `continueRun` restores the shop state and, when `S.resume` is set, starts that wave again at once. A wave in progress is restarted from its beginning, not resumed at the exact moment (enemies and timers are not serialised). The CONTINUE label shows the wave that will restart.
- Tamed bosses: every 4th attack (`u.bsk`, in `unitAttack`) calls `bossSkill(u,k)` with `k` = the boss's base type (`bossMoveOf`): king = Royal Slam (area 150, ×2.2), colossus = Bone Quake (190, ×1.8, 1.1 s freeze on non-bosses), witch = Hex Volley (five nearest within 440, ×1.7 each), demon = Hellfire Ring (240, ×2.6). Names and one-line descriptions are in `BOSS_MOVE` (defined before the tamed-unit loop, which puts them into the unit description). Balance with these moves has not been re-measured with the bot.
- `store/screenshots/` regenerated from this build, ten 1920×1080 shots (scratch `store2.js`): battle with tamed monsters and Gate powers, boss fight, Hellforge, Frozen Pass, new skill with the recommended pick, field shop, hero select, title with the logo, Gate power choice, Bestiary. Still bot-made, not hand-picked.

**Recorded audio, trailer, Steam kit, phone shop (owner: "you find the sound and music, trailer, Steam page, HTTPS, and do the phone work; skip languages"):**
- Audio: `RMUS` (music) and `RSFX` (effects) play MP3 files through HTML audio elements from `AUD_DIR` (`audio/` in `game/`, `assets/audio/` on the website, empty in `web/gatewarden-web.html`, which therefore stays fully synthesised). `MUS.play(name)` first tries `RMUS.play` (title and shop → `menu.mp3`, battle → `battle.mp3`, boss → `boss.mp3`, 0.25 s cross-fade); the per-land transpose (`MAPS[k].mus`) applies only to the synth fallback. `AU.click / swish / slashHit / coin / buy / cast (big) / summon / block / boss / chest` try `RSFX.play` first. Any file that fails to load is marked bad and the old synth sound plays instead; nothing plays under `TEST.turbo`. Volumes follow the Settings sliders, the music toggle and M. All files are CC0 from OpenGameArt; sources are listed in `game/audio/CREDITS.txt` (copied to the site). About 5 MB per copy. Every other sound is still synthesised.
- Trailer: `store/trailer/gatewarden-trailer-1080p.mp4` (29 s, 1920×1080, 30 fps, CC0 music "Determined Pursuit") and a 720p copy at `website/site/assets/trailer.mp4`, which replaced the silent gameplay clip on the landing page (plays on click, with sound, pauses when scrolled away). It was captured frame by frame (scratch `trailer/cap.js` overrides `requestAnimationFrame` and steps the game at exactly 30 fps, screenshotting each frame) because Playwright's live recording is low-bitrate; captions and title cards are rendered HTML (`cards.js`), assembled with ffmpeg.
- Steam page: cannot be created without the owner's Steamworks account. The kit is complete in `store/` (text, AI disclosure updated for the human-made CC0 audio, audio credits, capsules, ten screenshots, trailer, logo) and `docs/LAUNCH_CHECKLIST.md` points to each file.
- HTTPS: verified from here that `https://gatewarden.fun` and `www` serve a valid certificate, HTTP redirects to HTTPS, `/play` works and `/play.html` redirects to it.
- Phone shop: on touch the shop hides the header sentence, section sub-texts, stat bars, card titles, key numbers, empty army slots and the THIS RUN row, and cards lose their minimum height, so it nearly fits one screen (about 50 px of scroll at 844×340). Card key numbers and skill key letters are hidden on touch; buttons are at least 46 px tall.

**Languages (owner: "add some languages"): English, Indonesian, Spanish, Simplified Chinese.**
- The code still writes every string in English. Translation happens when text reaches the screen: `L(s)` looks the string up in `LD` (the loaded dictionary); `L1` also tries the key with numbers replaced by `#` ("WAVE # / #"), an all-caps index built by `LIDX` (so "Moonlit Ruins" also covers "MOONLIT RUINS"), and a leading emoji / trailing "▶ ! ★" stripped; `L` then tries the parts around " — ", " · " and ": ". Anything without an entry stays English.
- A `MutationObserver` on `#stage` calls `LDOM` on the changed elements inside its own callback (a microtask, so the text is translated before the frame is painted; doing it in `requestAnimationFrame` made the wave header flicker between English and the translation), which translates text nodes and remembers the English original on the node (`__en`, `__tr`), so switching language re-translates in place. Canvas text is translated by wrappers around `ctx.fillText` / `strokeText` / `measureText` on the main canvas. Nothing runs when the language is English.
- Dictionaries: `game/lang/<code>.js` and `website/site/assets/lang/<code>.js` (`window.GW_LANG_<code>={english:translation}`, about 1,000 entries each, loaded on demand by `setLang`). `web/gatewarden-web.html` has `LANG_DIR=''` and stays English. `P.settings.lang` stores the choice; on first run the browser language is used if supported. Settings has a Language row with one button per language (`.langPick`, action `lang` with the language code as argument; the current one is highlighted).
- To add or fix text: edit the language files (both folders). To add a language: add it to `LANGS` in all three copies and add the two files. To find untranslated text, open the game with `?langrec` (every string seen is collected in `window.__LMISS`) and `__G.LDUMP()` lists the data-table strings; scratch `i18n/collect.js` did both.
- Known gaps: unit personal names and sentences built from several variable parts are English only. Enemy elite prefixes are joined by code, so word order in those names follows English. The translations were machine-made and not reviewed by native speakers; CJK text uses the system font because the bundled fonts have no Chinese glyphs.

**Second "fix everything" pass: key rebinding, tamed boss balance, landing page languages, speech lines.**
- Key rebinding: Settings → CHANGE KEYS opens `showKeys()` (`MENU='keys'`, not shown on touch). `P.settings.keys` holds only the overrides `{action: KeyboardEvent.code}`; defaults are in `BIND_DEF` (up, down, left, right, attack, dash, q, e, shock, f, shop, swap, level, army, speed), labels in `BIND_NAME`. `keyCanon(code)` maps a pressed key back to the default code of its action (and returns `'Unbound'` for a default key whose action was moved), so the gameplay part of the keydown handler tests `ec` instead of `e.code`; menu keys (digits, Enter, Escape, F11, M) are fixed and cannot be assigned. Binding a key already in use swaps the two actions. A capture-phase keydown listener takes the next key while `KEYWAIT` is set. Skill bar labels come from `keyName(bindOf(...))`. Mouse buttons and gamepad are not rebindable.
- Tamed bosses measured with a bot that has them tamed from the start (scratch `sim3.js`, Captain from Moonlit Ruins, 8 runs, buys every offer): with the first boss moves 13–20 (median 17, 2 wins); after lowering the moves (king ×1.7, colossus ×1.5, witch ×1.3 per target, demon ×2.0) 14–20 (median 20, 3 wins), so the bosses themselves were the issue, not only the moves; after raising their price to 100 / 120 / 135 / 175 (was 70 / 85 / 95 / 125): 12–20 (median 15.5, 3 wins), back near the usual band. Earlier numbers for boss moves and prices in this file are superseded. Batches of 8 swing widely.
- Landing page languages: `index.html` has its own small engine (`gwLang`, `gwApply`): dictionaries `assets/lang/site-<code>.js` (`window.GW_SITE_<code>`), keyed by the English **innerHTML** of each text element (tags such as `<em>` are part of the key and of the translation). A select in the header (`#lang`) switches; the choice is stored in `localStorage['gw.lang']`, which the game also reads on first run and writes in `setLang`, so the landing page and the game agree. Text set by scripts (hero roster, Steam buttons) is re-translated because those functions call `gwApply()`. If landing text is edited, its key changes: update the three site files too.
- Game dictionaries gained 91 entries: the Controls screen and the hero and soldier speech lines (`BARK`, `UBARK`).

**Result screens, sharing, home link, community links, visitor numbers (owner: "fix 4 to 10"):**
- Dictionaries may hold regular-expression sentences under the key `"~"`: a list of `[pattern, template]` (anchored, `$1`… are filled with the captured parts, each translated on its own). `LIDX` compiles them into `LPAT`, and `L1` tries them after the plain lookups. They cover "X held Y until wave N.", the victory sentence, "Next (LV n): …" and "Best on X: wave N". The lose, win and demo-complete screens, the rank line and the demo buttons are now translated.
- Share: every result screen has "↗ SHARE" (`shareRun`): the phone share sheet on touch, otherwise the text plus `https://gatewarden.fun` is copied and a toast confirms.
- Home: `HOME_URL` is `'./'` in `website/site/play.html` only, which adds a "⌂ HOME" button to the title row back to the landing page.
- Landing page community row: `config.js` has `discordUrl` and `notifyUrl` (both empty). When one is an `https://` address, "Join our Discord" / "Get launch news by email" appear under the final call to action; other values are ignored.
- Visitor numbers: `website/scripts/stats.sh` reads the nginx access log on the VPS and prints, per day, unique visitors and how many opened the landing page and the game. No tracking script and no outside service.
- `__G.gameOver` and `__G.showVictory` are exposed for tests (forcing a defeat through play was unreliable).
- Not done because they need people: native-speaker review of Spanish and Chinese, and capsule art by an illustrator.

**Diamonds and the Diamond Shop (owner: "let players buy diamonds, skins, a top-up feature"):**
- `P.gems` (Diamonds, 💎) is a second currency for premium skins. `P.own` records bought items. Earned in play through `addGems`: rank-up +5, daily bonus +2, winning a run +10.
- **Changed at the owner's word ("not only looks; skins that add damage, and every hero has their own skins"):** premium skins are per hero and give stats. `HSKIN[hero]` lists three skins each (a colour key from `SKINS` plus a hero-specific name, e.g. captain: Flame Captain, Frost Commander, Gate Champion); `HSK_TIER` sets price and bonus by position: 60 💎 = +5% damage, 110 = +8% damage and +5% health, 170 = +12% damage and +10% health. Ownership is `P.own['hero:key']`; `skinBonus(hero)` returns the bonus of the skin that hero is wearing and `hs()` multiplies attack and max health by it. `buySkin('hero:key')` buys and equips, or equips an owned one; the hero must be unlocked. A hero the player does not own shows a pink box with the hero picture, the note "You do not have this hero yet" and an "UNLOCK HERO · 💎 n" button instead of a lock icon (`heroGem(h)` = 40% of the shard price: Shade 80, Arcanist 100, Warden 140; `buyHeroGem`); heroes can still be bought with Soul Shards as before. The shop (`showGems`) shows the 15 skins in five hero columns; hero select shows that hero's three next to the mastery skins. The owner was told that selling power in a paid Steam game risks bad reviews and chose it anyway. Bot runs wear no premium skin, so balance numbers describe a player without them.
- **Top-up is not connected to any payment.** `TOPUP` lists three packs (80 / 250 / 600 for US$0.99 / 2.99 / 5.99, placeholder prices) and `gemTopup(id)` calls `NATIVE.buyGems(id)` if the desktop bridge ever provides it, else opens `CFG.topupUrl` if it is an https address, else shows "Top-up opens with the Steam release". Nothing grants Diamonds for money yet, and there is deliberately no client-side "grant" hook.
- What real payment needs (not built): on Steam, the Microtransaction API (needs the AppID, a publisher Web API key and a small server that calls `InitTxn` / `FinalizeTxn`; in-game purchases must go through Steam Wallet there). On the website, a payment provider (Midtrans, Xendit, Stripe…) plus a server and player accounts, because saves live in the browser and can be edited.
- Translated in all three languages (skin names stay English).

**Player accounts on the website (owner: "login / create account, set a name, show an ID"):**
- Server: `website/server/server.js`, plain Node 18+, no packages, listens on `127.0.0.1:8787`; nginx forwards `/api/` to it (`website/nginx/gatewarden.conf`). `bash website/server/install.sh` on the VPS installs Node if needed, a systemd service `gatewarden-accounts` (user `gatewarden`, data in `/var/lib/gatewarden/users.json`), and adds the `/api/` block to the live nginx file in place (so certbot's HTTPS lines stay). It is safe to run again after each pull. **The owner must run it once; until then the game shows no account button.**
- API: `POST /api/register {username,password,name}`, `/api/login`, `/api/logout`, `GET /api/me`, `POST /api/name`, `GET` / `PUT /api/save`, `GET /api/health`. Passwords are scrypt hashes; tokens are random, stored hashed, valid 60 days; 12 login attempts per 10 minutes per address. Player ID is `GW-` + six digits, unique. Usernames are 3-20 of `a-z 0-9 _` (lower-cased), names 2-16 characters and changeable. There is no email and **no password reset**: a forgotten password means editing `users.json` by hand.
- Game side (all three copies carry the code; only `website/site/play.html` has an address: `ACC_API` from `config.js` `apiUrl: "/api"`, `''` elsewhere and in the desktop build): `accCheck()` asks `/health` once from `showTitle`; when it answers, `accChip()` shows a chip in the top right of the title ("LOG IN · CREATE ACCOUNT", or name + ID). `showAccount()` (`MENU='account'`) has log in / create tabs, and when logged in: ID with COPY, name field with SAVE NAME, LOG OUT. The session is `localStorage['gw.acc'] = {token,user}`. The keydown and keyup handlers return early when the target is an input (Enter submits the form).
- Cloud save: on login and on each visit `accSync` fetches the account's save; the copy with more account XP (`rxp`) wins (the account's replaces the local one only on the title screen, otherwise the local one is uploaded). `saveP()` uploads at most every 20 s (`accUpload`). Logging out leaves the local save in the browser. Logging into a second account on the same browser can therefore copy local progress into it.
- Limits: the save is still written by the browser, so Diamonds and progress can be edited by a determined player; real purchases will need the server to own the Diamond balance. Names have no bad-word filter and are not shown to other players yet (no leaderboard). The Steam build has no login (Steam is the identity).
- Tested here with the server on a local port and the page's `/api` calls routed to it (scratch `acct.js`): create account, change name, ID on the title, wrong password, second browser gets the save, log out. Not tested on the VPS.

**Recommended pick (owner request "new skill or anything should have a recommendation"):** `recPick(kind, ids)` scores the choices on the level-up / starting power / new skill screens (`'card'`, `'skill'`), relic chests (`'relic'`) and Gate powers (`'gate'`) from the run state (Gate or hero hurt, army size and classes, guards, wave, evolutions within reach, hero-only cards) and returns `{i, why}` in `REC`; `recC(i)` adds class `.rec` and `recH(i)` the "★ RECOMMENDED" pill (`.recTag`) plus a one-line reason (`.recWhy`, Outfit font). It is advice only: nothing is pre-selected, keys and the bot are unchanged. Pacts and road events have no recommendation because they are trade-offs. A new skill, relic or Gate power should get an entry in the `SK` / `RL` / `GP` tables inside `recPick` (otherwise it scores as a neutral 40–45).

**How to Play as picture cards (owner: "make it simple, with banners, short and easy words"):** `howHTML(back)` now shows two pages of six cards (`HOWPG`, tabs and NEXT via action `howPg`; `HOWBACK` remembers where BACK goes): page 1 "The basics" (protect the Gate, move and attack, dash and skills, red means danger, level up, heal at the Gate), page 2 "Army & Gate" (shop, Gate guards, tame monsters, Gate powers, swap hero, win the run). Each card (`.hwc`) has a picture banner (`.hban`, built from `IMG`, `EIMG`, `timg()` and emoji), a title, one short sentence and key chips (`.hkeys`); a footer line lists the remaining keys. The sixteen long rows are gone; details the cards leave out (shrines, nests, roads, pacts, challenges) are taught by the in-game hints instead. Keep new entries to one plain sentence.

**Plain-words pass on the other screens (owner: "easier to understand, not only How to Play"):** the shop's section headers are numbered and written as actions with one plain sentence each, in Outfit instead of pixel caps: "1 BUY SOLDIERS", "2 POWER UP", "3 GUARD THE GATE", "YOUR ARMY", "TEAM BONUS" (was Synergies), and the header line says what was earned in a sentence; a bought offer reads "BOUGHT ✓". Hero select's land header and the Sanctum and Missions subtitles were rewritten the same way, and the Sanctum upgrades are named by what they do (Hero Damage, Hero Health, Gate Health, More Gold, More XP, Move Speed, Starting Gold, Card Rerolls; `PERM` keys unchanged). CSS: `.shop .sec`, `.secT`. Rule for new UI text: name things by what they do, one short sentence, Outfit for anything longer than a tag.

**Less clutter in battle (owner: "too much spam on screen"):** a guard's healing ring is drawn only while the hero is within `WALL_R`×2.1 of it (bright when standing inside); the Gate ring is unchanged. The rally ring is thinner and fainter (alpha .3). `say()` shows one speech bubble at a time and at most one every 8 s (`F.barkAt`). The "fallen guards rebuilt" toast is gone (the shop's POSTED line still shows them). Health bars were left as they are because the owner asked for them on everything. Before adding any new on-screen marker, check a late wave with guards and a full army. The two icon rows in the bottom corners are folded (`.hfold`, state in `FOLD`): `renderBuild` shows one "MY UPGRADES n" button bottom left and `renderTowerBar` one "BUILD 1·2·3" button bottom right; the icons (`.hpop`) appear on hover, or stay open after a click (`data-fold`). Keys 1·2·3 work whether it is open or not.

**Phones and bigger skill buttons (owner: "font too small, change the font, and the website game must be playable on a phone"):**
- Skill buttons are 66 px with the key in an Outfit pill (12.5 px) and the cooldown number in Outfit 23 px (was 8.5 px Silkscreen).
- The logical screen height is now a variable `VH` (900 on desktop, **600 on touch devices**, set in `fit()` next to `VW`); every former literal 900 / 450 in camera, drawing and input code uses it. On a phone this makes the battle, HUD and menus 1.5× larger. Use `VH`, never 900, in new screen-space code.
- Touch CSS (`html.touch`): top HUD panels scaled .85 so they do not overlap at the narrower width, menus scroll inside the screen (`.modal` max-height, `overflow-y:auto`) with the bottom button row sticky, hover tooltips hidden. Portrait shows "Turn your phone sideways to play" (`html.portrait`, toggled in `fit()`). The first tap asks for fullscreen and a landscape lock where the browser allows it (Android; iOS ignores it).
- Phone tidy-up after the owner's iPhone screenshot (START RUN floating in the middle of hero select): `position:sticky` inside the scaled stage is misplaced by iOS Safari, so it is not used. Instead `overlay()` on touch wraps everything in a modal except a trailing `.mbtns` row into `.mscroll` (the only scrolling part); the modal is a flex column and the button row is a fixed footer. `fit()` sizes from `visualViewport` on touch (the iOS address bar makes `innerHeight` / `100vh` unreliable) and pins `#wrap` to it. `VH` is 600 only when the longer screen side is under 950 CSS px; tablets keep the 900 layout. On phones the wave banner is smaller and hero cards hide their description. Every screen was captured at 844×334 (iPhone landscape with the address bar showing): none overflows, long ones scroll with their buttons always visible.
- Second phone pass (owner's iPhone screenshots of the title and battle): because of the `.mscroll` wrapper, selectors written as `.modal>X` no longer match on touch, so the title's button column and rank bar are centred explicitly (`.touch .mscroll>.menuBtns`, `.rankBar` 380 px). The keyboard hint row (`.keys`) is hidden on touch, which lets the title fit without scrolling. The Training checklist is drawn on the right under the minimap on touch (`drawTut`), clear of the joystick. When adding a modal, do not rely on `.modal>` child selectors.
- Tested in an emulated iPhone 13 landscape (844×390) with real taps: start a run, pick a card, joystick, skill, shop. Not tested on a physical phone; menus are scrollable rather than redesigned, and small text (about 9 px on a phone) remains in places.

**Balance reference** (bot, no upgrades, Moonlit Ruins): runs end around waves 11–20 and occasionally win. With Sanctum upgrades at level 4, it is mostly a win. Hellforge at near-max upgrades is about 50/50. Re-run bot sims after any number change.

## Conventions
- Keep the game a single offline HTML file. No CDNs.
- Keep the visual identity: dark navy/purple UI with teal (#3ef2d0) and pink (#ff5fa2) accents. **No black-and-gold and no light/white backgrounds** (owner preference).
- Text in the game is English. Localization (Indonesian, Chinese, …) is a later task: extract strings first if asked.
- After changing gameplay, run a headless smoke test: load, start a run, autopilot to the first shop, and expect no `pageerror`.
- Commit messages short. Do not commit `node_modules/` or `dist/`.
