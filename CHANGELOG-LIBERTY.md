# Liberty changes on top of VODKA

VODKA's own history is in `CHANGELOG.md`. This file lists what Liberty changes,
with what was measured. Measurements are from one laptop (RTX 5060 Laptop
8 GB, Ryzen 9 8945HX, 32 GB RAM, driver 616.92), one run each unless stated,
so they are indications, not benchmarks.

## 2026-12-14: Liberty on VODKA v0.7.0

### Engine

- **DLSS mode names work again.** `LARP_UPSCALER_SCALE=quality` (or balanced,
  performance, native) is taken as larp took it. VODKA accepted only a number
  and silently fell back to performance: every VODKA run here rendered at
  960x544 for a 1080p output whatever was asked. Measured after: 1280x720 at
  quality.
- **Pipeline progress moved out of the way.** VODKA's 40-column "Compiling
  pipelines" bar across the top of the picture is now one dim "shaders N left"
  line in the bottom right corner.
- **Esc does both jobs.** In the title's menus (front end, pause, map, shops)
  Esc is Back, as in larp; in the world it opens the pause menu (settings,
  saves, photo mode), as in VODKA. Not yet checked by hand in game.
- **Game clock check** (`LARP_TIMER_LOG=1`): logs game time per real time
  every 30 s and warns if the game runs fast. Measured: 1.00 in the world at
  both 30 and 60 fps limits.
- **Name.** The engine is `liberty.exe`; user-facing text says Liberty.

### Launcher (`launcher/`)

- Detects GPU, VRAM, RAM and CPU and picks settings per tier (table
  `TUNING`): RTX 20/30 get DLSS without frame generation, RTX 40 up to 2x,
  RTX 50 up to 4x; under 7 GB of VRAM the lighter textures and budget.
- Runs the game inside a Windows job object with a hard memory cap, lowered
  at start so 8 GB of the PC's commit stays free. Measured peaks: 17.3 GB
  (30 fps limit, 7 min) and 19.0-19.8 GB (60 fps limit), cap 29-31 GB.
- Pipelines made as they are drawn under 64 GB of RAM. Before (VODKA v0.5.5,
  all pipelines at start): 69 GB committed and the PC ran out of memory.
- larp's DLSS model (preset M) by default; VODKA's K is one click away.
- Liberty's keys in the engine's own `bindings.ini` format
  (`launcher/controls/liberty-bindings.ini`). The earlier `controls.ini`
  layout was never read by VODKA.
- Saves backed up before each start; the game folder is checked unchanged
  after each run; earlier VODKA/larp saves and caches are copied (never moved)
  on first start.

### Measurements (unattended runs through the launcher, same save and input)

| Engine, settings | Runs | City fps median | 99th pct frame time | Ended |
|---|---|---|---|---|
| Liberty, 30 limit, FG 3x, DLSS M | 1 | 30.0 | 34.6 ms | stopped by the test after 4.3 min in the city |
| Liberty, 60 limit, FG off, DLSS M | 2 | 30.3, 28.8 (windows 10-61) | 52.1, 53.0 ms | GPU device removed, 4-5 min in the city |
| Liberty, 30 limit, FG off, DLSS M | 6 | 29.0-30.0 | 41.5-51.4 ms | GPU device removed, 3-6 min in the city, every run |
| Liberty, 30 limit, FG off, DLSS K | 1 | 30.0 | 41.6 ms | GPU device removed, 5.0 min |
| VODKA v0.7.0 build, 30 limit, FG off, DLSS K | 2 | 30.0, 30.0 | 37.3, 38.5 ms | stopped by the test after 8 min, no error |

The title's own frame-rate setting (`LARP_FRAME_RATE`) reaches its frame
interval and its game step: the game clock stayed at real speed (ratio 1.00)
at both 30 and 60. 60 does not hold in the city on this laptop.

### Known issue: device removed after a few minutes in the city

See the README. The Liberty runs above that lost the GPU include builds with
each Liberty change removed in turn (banner, clock check, Esc, DLSS model),
the same bytes under VODKA's file name, VODKA's cache folder, and a build of
VODKA's exact source with only the rename. All stopped the same way; VODKA's
own build did not in 2 runs. DRED: no page fault, no failing command list.

### After the measurements

- DLSS model K is the default again (M one click away): its 99th percentile
  frame time was lower in these runs (37-42 ms against 41-51 ms).
- Keyboard layout: larp's Classic PC layout (Space jump, B melee, X / left
  mouse attack, F get in, Shift sprint, Ctrl crouch), which suits the title's
  Default pad scheme; VODKA's default layout assumes the other scheme, so
  Shift jumped and Space did melee. One addition: Esc, Back in menus, also
  opens the game menu in the world.
- Fit to screen (on by default): on a screen that is not 16:9 the launcher sets
  `LARP_RESOLUTION` to a size of the screen's shape, widths up to 1920 (1920x1200
  on 16:10), which starts the engine's aspect patches. Not yet tried in game. The role of a press is fixed when Esc goes
  down, so the menu it opens is not closed again by the same press. Not yet
  tried by hand.
- Electron launcher (`launcher-app/`): game folder and executable picking,
  hardware detection and recommended settings, the memory cap, shader and
  pipeline preparation (`liberty prepare-shaders`), save backups, developer
  options. Unit tested (18 tests); Play and shader preparation not yet run
  against the game.
- Every card is recommended a 30 fps limit until 40/60 are measured stable.
