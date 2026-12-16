# Liberty

Liberty runs an Xbox Series X|S title natively on Windows, from files you
supply. It is one engine and one launcher: the engine is a fork of
[VODKA](https://github.com/skuza-oss/vodka), itself a fork of
[larp / LarpCity](https://github.com/gamingwithhomie/larp), and the launcher
detects your PC and picks settings for it.

**This repository contains no game files, code or assets.** You need your own
copy of the game. It is not affiliated with or endorsed by the game's developer
or publisher.

## Measured performance & stability (RTX 5060 Laptop 8 GB, Ryzen 9 8945HX, 32 GB RAM)

All measurements use the same save, scripted input, Series S profile (`1280x720`
internal via DLSS Quality Preset K), `fit_screen` off, and a shared shader cache:

| Configuration | Real FPS (median / steady) | Displayed FPS | Present p99 | Stability |
|---|---|---|---|---|
| Stock VODKA v0.7.0 (no NVIDIA shader-heap profile, FG off) | 29.8 | 29.8 | 44.7 ms | Lost GPU (`0x887A0005`) at 2.8 min |
| Liberty `x86-64-v3` + per-app `nvprofile` (RT on, FG off) | 30.0 (25.0 p5) | 30.0 | 39.3 ms | **Zero crashes (10 min full run)** |
| Liberty `x86-64-v3` + `nvprofile` (`RT off`, 60 fps target, FG off) | 31.4 median / **43.5 steady** | **43.5** | 45.9 ms | **Zero crashes (5 min full run)** |
| Liberty `x86-64-v3` + `nvprofile` (`RT off`, 40 fps cap, DLSS FG 3x) | 30.2 median / **37.7 steady** | **~113** | **30.9–33.1 ms** | **Zero crashes (5 min full run)** |

On 8 GB VRAM GPUs, `Series X` profiles (1440p/4K) overflow VRAM (~11–14 fps);
`Series S` with **Ray Tracing Off** and **Sharp DLSS textures (`LARP_MIP_BIAS=auto`)**
gives the best balance of visual clarity and smooth frame rates.

## What Liberty adds

- **A launcher that reads your PC** ([launcher-app/](launcher-app/), Electron).
  Detects GPU, VRAM, RAM, and CPU to pick recommended settings (profile, DLSS,
  ray tracing, frame generation, frame-rate limit, texture detail, streaming
  budget), manages save backups, prepares shaders, and includes a Dev tools page.
- **No out-of-memory crashes of the PC.** The game runs inside a Windows job
  object with a hard memory cap, leaving a configurable margin free for Windows.
- **Per-app NVIDIA stability fix & undo.** `liberty.exe nvprofile` sets the
  enlarged shader-heap bit (`0x001abc0f = 0x40000000`) for `liberty.exe` alone
  (fixing `0x887A0005` GPU hangs on NVIDIA drivers); `liberty.exe nvprofile --remove`
  clears it.
- **Ray Tracing toggle & Sharp DLSS textures.** Switch Ray Tracing Off in the
  launcher (`LARP_RT=off`) to cut ~40% GPU time on 8 GB cards, with
  `LARP_MIP_BIAS=auto` enabled by default when DLSS is active.
- **PC-friendly controls** (`launcher/controls/liberty-bindings.ini`, copied to
  `%LOCALAPPDATA%\Liberty\liberty-bindings.default.ini` without overwriting
  in-game edits):
  - `W A S D` move, `Shift` sprint / `A`, `Space` jump / climb, `X` melee,
    `Mouse4` (side button) reload, `F` enter/exit vehicle, `Q` cover,
    `Tab` weapon wheel, `Ctrl` crouch, `C` / `Mouse3` look behind, `CapsLock` focus,
    `P` game menu, `Esc` Back in menus / Pause in the world.
  - Flight: `Mouse1` / `Mouse2` throttle up / down, `W` / `S` pitch nose down / up,
    `A` / `D` roll, `Q` / `E` yaw, `G` landing gear.
  - Hold `Alt` + move mouse for right-stick minigames (lockpicking, hotwiring).
- **8 GB-safe screen fitting & native `x86-64-v3` release builds.** `fit_screen`
  defaults off under 12 GB VRAM to avoid ultrawide overhead, and release builds
  target `x86-64-v3` with fat LTO and single codegen unit.

## Setup on a New PC

### 1. Prerequisites
- **OS:** Windows 10/11 x64
- **Hardware:** CPU with AVX2 (`x86-64-v3`), Direct3D 12 GPU with Shader Model 6.6 and mesh shaders
- **Build tools:**
  - [Rust](https://rustup.rs/) (toolchain pinned in `rust-toolchain.toml`) + Visual Studio C++ Build Tools
  - DirectX Shader Compiler (`dxc.exe` from the Windows 10/11 SDK or Vulkan SDK) if compiling replacement shaders
  - [Node.js 20+](https://nodejs.org/) (for building the Electron launcher)

### 2. Clone and Build
```powershell
git clone https://github.com/LuciferDono/Liberty.git
cd Liberty

# 1. Build the engine (target\release\liberty.exe)
cargo build --release -p larp

# 2. Download Direct3D 12 Agility SDK runtimes beside liberty.exe
powershell -ExecutionPolicy Bypass -File scripts\get-runtimes.ps1

# 3. Build the portable launcher (launcher-app\dist\Liberty Launcher.exe)
cd launcher-app
npm install
npm run dist
```

### 3. Optional Runtimes & Replacement Shaders
- **NVIDIA DLSS / Frame Generation:** Place NVIDIA Streamline DLLs (`sl.interposer.dll`, `sl.dlss_g.dll`, etc.) in `%LOCALAPPDATA%\Liberty\runtime\streamline` (or beside `liberty.exe`).
- **Replacement shaders (optional):** This repository excludes decompiled replacement shaders (`docs/asset-policy.md`). Without `shader-replace\` beside `liberty.exe`, the engine uses its own runtime shader translations.

### 4. One-Time NVIDIA Driver Fix (Recommended for NVIDIA GPUs)
Run once in an **Administrator** PowerShell / Command Prompt to prevent `0x887A0005` (`DXGI_ERROR_DEVICE_REMOVED`) GPU hangs. This writes only a per-application profile for `liberty.exe` and affects no other game:
```powershell
.\target\release\liberty.exe nvprofile
```
To revert it later:
```powershell
.\target\release\liberty.exe nvprofile --remove
```

### 5. First Launch
1. Start `launcher-app\dist\Liberty Launcher.exe`.
2. On **System**, choose your game folder and `.exe`, then click **Use recommended**.
3. On **Shaders**, click **Prepare shaders** (`Fast` mode is quickest) to pre-translate shaders into `%LOCALAPPDATA%\Liberty\game\cache`.
4. Return to **Play** and click **Play**. Saves, caches, and logs live in `%LOCALAPPDATA%\Liberty`, and saves are automatically backed up before every launch.

## Licence and attribution

GPL-3.0-or-later. See [LICENSE](LICENSE). Upstream works, authors and
third-party components are listed in [NOTICE.md](NOTICE.md).
