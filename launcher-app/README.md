# Liberty Launcher (Electron)

Windows launcher for `liberty.exe`. Replaces the Tk launcher in `../launcher/`. It reads and writes the same
`%LOCALAPPDATA%\Liberty\launcher.json` (same keys and validation; new keys are added, unknown keys are kept).
Plain HTML/CSS/JS, no UI framework. Dependencies: `electron` and `electron-builder` (dev only).

## Build and run
```
npm install
npm test                          # node:test, pure logic and helpers; never starts the game
npm start                         # run from source
npx electron-builder --win portable   # dist\Liberty Launcher.exe
```
Smoke mode (no window, exits 0): `npx electron . --smoke`, or `dist\win-unpacked\Liberty Launcher.exe --smoke`.
It prints hardware, recommendation and the env for the saved settings as JSON. The portable wrapper does not
forward stdout, so with the portable exe use `"Liberty Launcher.exe" --smoke --smoke-out=<file>`.

The engine is found at `<launcher folder>\liberty.exe`, `<repo>\target\release\liberty.exe` or
`<repo>\..\target\release\liberty.exe`, or browse for it on the System page. The game folder is chosen on the
System page; the largest `.exe` in it is preselected.

## How it runs things
Every child (game, shader preparation) runs through `build/run-capped.ps1` with cwd = the folder of
`liberty.exe`: a Windows job object caps committed memory at min(cap setting, free commit - keep free), refused
under 8 GB. The helper puts itself in the job and starts the engine as its child, then prints `peak=` and `exit=`.
Windows PowerShell 5.1 rejects a bare `--`, so the command is given as `-Exe` and `-ArgLine`:
`powershell -File build\run-capped.ps1 -CapGB 1 -Exe cmd -ArgLine "/c ping -n 2 127.0.0.1"`.

## Developer options
Switch on "Show developer options" on the System page to get the Dev page. Its settings (`LARP_D3D12_DRED`,
`LARP_CARD_TIMES`, `RUST_LOG`, `--card-budget`, `LARP_INPUT_SCRIPT`, extra CLI args, free env editor) count only
while that switch is on. Env names must match `^[A-Z0-9_]{1,64}$`, and they override the generated env.
"Show final command and env" prints exactly what Play would start.
