# Liberty engine (X)

The Xbox Series runtime Liberty plays with: it loads the title's executable, answers the console's
system calls on Windows, and translates its GPU work (command buffers and shaders) to Direct3D 12.
It is started by the Liberty launcher (`launcher/`); nothing here needs to be run by hand.

- Build: `cargo build --release --locked -p victory` (this folder is its own Cargo workspace).
- Shaders and pipelines made ahead of play: `target\release\victory.exe preload <game folder>`.
- Switches: the `VICTORY_*` environment variables, read where they are used (`grep -r VICTORY_`).

## Credits and licence

Based on VIctory-NVIDIA by trustno1-coder (https://github.com/trustno1-coder/VIctory-NVIDIA),
GPL-3.0-or-later; see `LICENSE`. Liberty's changes are listed in `../README.md` and in the history
of this repository, and are under the same licence.
