# Liberty

Liberty runs an Xbox Series X|S title natively on Windows, from files the user
supplies. The title's x86-64 code runs unchanged inside our process; Liberty
supplies the platform underneath it and converts the title's data, ahead of time
where it can and on first use where it must (shaders). See
[docs/architecture.md](docs/architecture.md).

**This repository contains no game files, code or assets.** You need your own
copy of the game. It is not affiliated with or endorsed by the game's developer
or publisher.

## Play

1. Build the engine once: `cd enginesnv` then `cargo build --release -p victory`
   (Rust and the Visual Studio Build Tools; see `engines/vnv/README.md`).
2. Double-click **`Liberty.cmd`** (needs Python 3). The launcher opens in its own window.
3. **Setup**: choose your copy of the game's executable and a starting preset, then
   **Shaders**: warm them once (about 20 minutes), then **Play**.

The launcher keeps everything in `%LOCALAPPDATA%\Liberty`: settings, session logs and
scores, and a copy of your saves taken before every session. Controls: the native 1:1
mouse, and either the Liberty key layout or the engine's own (Controls page).

Two engines live here. **Liberty engine (X)** (`engines/vnv`) is the one the launcher plays.
The engine under `crates/` and `apps/` is Liberty's own, in progress: it boots the title
and loads the world, but rendering there is incomplete and slow. Notes:
[docs/notes.md](docs/notes.md).

## Build

Requirements: Windows 10/11 x64, a CPU with AVX2, a Direct3D 12 GPU with shader
model 6.6 (and mesh shaders for the world), Rust (pinned in
`rust-toolchain.toml`).

```powershell
cargo xtask install-hooks                  # asset-policy check on every commit
copy liberty.example.toml liberty.toml     # then set your paths (outside the repo)
cargo test --workspace                     # needs no game data
cargo build --release -p liberty
```

The title needs several GiB of available Windows commit at startup. If
`crashes.log` reports Windows error 1455, close other applications or increase
the paging file size.

## Run

```powershell
target\release\liberty.exe config          # check your paths
target\release\liberty.exe run <game dir>\<the title's exe> --execute
```

Other commands: `inspect`, `census`, `lib-exports`, `shader-info`, `translate`,
`warm`, `precompile-graphics`, `saves`. Run `liberty --help` for the options.

The window caption shows the frame rate. Saves, settings and `crashes.log` are
kept under the data folder (default `%LOCALAPPDATA%\Liberty\data`), derived data
under the cache folder. Keyboard and mouse input is described in
[docs/input.md](docs/input.md). Logging: `LIBERTY_LOG=liberty_loader=trace,info`.

A build with diagnostics (`cargo build --profile diag -p liberty --features
diagnostics`) enables the debugging switches described in the comments where
each `LIBERTY_*` variable is read.

## Licence and attribution

GPL-3.0-or-later. See [LICENSE](LICENSE). Upstream works, authors and
third-party components are listed in [NOTICE.md](NOTICE.md).
