# Liberty launcher

One window for playing Liberty (liberty.exe), its settings, controls, saves and setup checks.
Python 3 standard library only.

## Start

Double-click `Liberty.cmd` (runs `pythonw`, no console). Or `python -I launcher\liberty_launcher.py`.
On the first start (no `launcher.json`) the settings recommended for your PC are applied, and
older data under `%LOCALAPPDATA%\Liberty\vodka` (or `larp`) is copied, never moved, into `game\`.

## Pages

- **Play**: Play / Stop, last run result (peak memory, exit code, log), "Your PC" box and "Use recommended".
- **Graphics**: console, output size, DLSS, frame generation (limited by your card), frame-rate limit, texture detail, stream budget, display mode, skip intro, game-speed check.
- **Controls**: key layout (`liberty` or the engine's own) and the key table.
- **Saves**: back up, restore, open the saves and backups folders.
- **Performance**: pipelines lazy/all, compile workers, memory cap, memory kept free.
- **Setup**: checks (engine, D3D12 runtime, Streamline/DLSS, game file, disk, memory), choose the game .exe, open the logs folder.

Before each start the launcher backs up your saves, lists the game folder, and after the run warns
if it changed. The game runs under a Windows job object that caps its memory.

## Where files live

- Engine: `launcher\liberty.exe` (packaged) or `target\release\liberty.exe`; `D3D12\D3D12Core.dll` beside it (`scripts\get-runtimes.ps1`).
- Settings: `%LOCALAPPDATA%\Liberty\launcher.json`
- Cache, data, logs: `%LOCALAPPDATA%\Liberty\game\{cache,data,logs}` (session logs: `liberty-<stamp>_<label>.log`)
- DLSS: `%LOCALAPPDATA%\Liberty\runtime\streamline` (`sl.interposer.dll` present means DLSS is available)
- Save backups: `%LOCALAPPDATA%\Liberty\backups\saves\<stamp>_<label>`
- Key bindings: `launcher\controls\liberty-bindings.ini`

## Tests

From the repo root: `python -I launcher\tests\test_liberty_launcher.py` (no game, no liberty.exe).
