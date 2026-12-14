# Liberty

Liberty runs an Xbox Series X|S title natively on Windows, from files you
supply. It is one engine and one launcher: the engine is a fork of
[VODKA](https://github.com/skuza-oss/vodka), itself a fork of
[larp / LarpCity](https://github.com/gamingwithhomie/larp), and the launcher
detects your PC and picks settings for it.

**This repository contains no game files, code or assets.** You need your own
copy of the game. It is not affiliated with or endorsed by the game's developer
or publisher.

## Known issue: GPU stops after a few minutes in the city

On the one PC tested so far (RTX 5060 Laptop 8 GB, driver 616.92), Liberty's
engine lost the GPU device ("device removed", the game closes) 3 to 6 minutes
after reaching the city in 9 of 9 runs with frame generation off. VODKA v0.7.0's
own build ran 8 minutes on the same settings in 2 of 2 runs without it.

What was ruled out, one change at a time: the pipeline banner, the game-clock
check, the Esc change, the DLSS model (K and M), the program's file name, the
cache folder and the replacement shaders. A build of VODKA's exact source with
only the rename also stopped, so the cause is not in Liberty's changes, and
two clean VODKA runs may be chance. GPU crash data (DRED) recorded a hang, not
a page fault. Reports from other PCs are welcome.

## Compared with VODKA and larp

Measured on one laptop (RTX 5060 Laptop 8 GB, Ryzen 9 8945HX, 32 GB RAM),
2026-12-14: same save, same scripted input, Series S profile, DLSS at 0.667
render scale, frame generation off, 30 fps limit. "City" means 5-second windows
with more than 200 draws a frame. larp was not run on these settings, so it
has no numbers in the measured rows.

| | larp (06c7b85) | VODKA v0.7.0 | Liberty | Liberty vs VODKA |
|---|---|---|---|---|
| Render size when "quality" is chosen by name | 1280x720 | 960x544 (name ignored, fell back to performance) | 1280x720 | **+76% pixels** |
| City frame rate, median | not measured | 30.0, 30.0 (2 runs) | 29.0 to 30.0 (7 runs) | about equal |
| City frame rate, 5th percentile | not measured | 22.7, 25.9 | 19.9 to 25.2 | about equal |
| City frame time, 99th percentile | not measured | 37.3, 38.5 ms (DLSS K) | 41.6 ms (K), 41.5 to 51.4 ms (M) | K now the default |
| Peak memory committed | not measured | 19.5, 19.6 GB | 19.2 to 20.0 GB | equal |
| Runs that lost the GPU in 10 min | not measured | 0 of 2 | 7 of 7 | worse (known issue) |
| PC out of memory | possible | possible (69 GB committed seen with all pipelines at start) | not possible: hard cap per game process | launcher |

The 30 fps limit caps both engines, so the frame-rate rows show headroom only
through the low percentiles. At a 60 fps limit Liberty measured 22 to 41 fps in
the city (2 runs, both lost the GPU).

## What Liberty adds

- **A launcher that reads your PC** (`launcher-app/`, Electron). GPU, VRAM, RAM
  and CPU are detected and mapped to recommended settings (console profile,
  DLSS mode, frame generation, texture detail, streaming budget). Also: game
  folder and executable picking, shader and pipeline preparation, save
  backups, and developer options (environment editor, GPU crash data, frame
  timings, extra arguments). The tuning table was measured on one laptop so
  far and is a starting point.
- **No out-of-memory crashes of the PC.** The game runs inside a Windows job
  object with a hard memory cap, set at start so a margin of the PC's memory
  always stays free. If the game ever needs more, only the game stops.
- **Pipelines made as they are drawn** on PCs under 64 GB of RAM.
- **DLSS mode names work** ("quality", "balanced"...), where VODKA silently
  rendered at the performance size.
- **larp's Classic PC keyboard layout** for the title's Default pad scheme:
  Space jumps, B is melee, X or left mouse attacks, F gets in, Shift sprints,
  Ctrl crouches. Esc is Back in menus and the game menu in the world (P always
  opens the game menu). Hold Alt or R and move the mouse for the right stick
  (lockpicking, hotwiring).
- **Fills 16:10 and 21:9 screens.** The launcher asks for an output size with
  the screen's shape (1920x1200 on a 16:10 screen), which starts the engine's
  aspect patches; 16:9 screens keep the title's own size.
- A small "shaders N left" line in the corner in place of the banner across
  the top.

Details and measurements are in `CHANGELOG-LIBERTY.md`.

## Requirements

Windows 10/11 x64, a CPU with AVX2, a Direct3D 12 GPU with shader model 6.6
and mesh shaders. To build: Rust (pinned in `rust-toolchain.toml`), the
DirectX Shader Compiler for the replacement shaders, Node.js 20+ for the
launcher.

## Build

```powershell
cargo build --release -p larp               # target\release\liberty.exe
powershell -File scripts\get-runtimes.ps1   # Direct3D 12 Agility SDK and runtimes beside the exe
cd launcher-app; npm install; npm run dist  # launcher-app\dist\Liberty Launcher.exe
```

The replacement shaders are not in this repository (see `NOTICE.md` and
`docs/asset-policy.md`); without them the engine uses its own translations.

DLSS and DLSS frame generation use NVIDIA Streamline: put its DLLs in
`%LOCALAPPDATA%\Liberty\runtime\streamline`.

## Run

Start `Liberty Launcher.exe`, choose your game folder and executable once,
and press Play. Everything else (cache, saves, logs) lives under
`%LOCALAPPDATA%\Liberty`, and saves are backed up before every start.
`launcher\Liberty.cmd` is the older Python launcher, kept as a fallback.

The engine's own options are the `LARP_*` environment variables and
`settings.ini` keys documented in the source where each is read.

## Licence and attribution

GPL-3.0-or-later. See [LICENSE](LICENSE). Upstream works, authors and
third-party components are listed in [NOTICE.md](NOTICE.md).
