# Engines

Liberty ships two engines; the Liberty launcher picks one.

- **Liberty** (`crates/`, `apps/`): our own engine.
- **Liberty engine (X)** (`engines/vnv`): based on trustno1-coder/VIctory-NVIDIA (foxhound base), GPL-3.0-or-later, imported whole on 2026-11-28 at the upstream commit in `engines/vnv.UPSTREAM`. It is its own Cargo workspace (`cd engines/vnv && cargo build --release --locked -p victory`), with its own `VICTORY_*` switches, kept as upstream has them so that their updates come in cleanly. Our own changes to it are ordinary commits on top.

Update from upstream: `engines/update-vnv.sh`. Branch `vnv-upstream` holds only their snapshots; the script commits their newest there and merges it into the current branch, so our own commits to `engines/vnv` are kept (git stops only where both sides changed the same lines).

## Our changes to engines/vnv

Liberty's keyboard and mouse mapping, fast boot and focus-loss switch, ported with their switches renamed `LIBERTY_*` to `VICTORY_*`:

- `crates/victory-core/src/kbm.rs` (new): the `[controls]` settings and the keyboard and mouse pad (`VICTORY_KBM`, on by default; `VICTORY_MOUSE_SENS`, `VICTORY_MOUSE_INVERT_Y`, `VICTORY_KEYMAP`), with its tests.
- `crates/victory-core/src/fastboot.rs` (new): `VICTORY_FAST_BOOT` and its watch of the world and the pause menu, with its tests.
- `crates/victory-core/src/lib.rs`, `src/config.rs`, `Cargo.toml`: the two modules, `[controls]` read from victory.toml, `tracing`.
- `crates/victory-hle/src/modules/controls.rs` (new), `modules/mod.rs`: the controls module.
- `crates/victory-hle/src/modules/gameinput.rs`: keyboard and mouse on the pad (on the one pad with `VICTORY_ONE_PAD`), raw mouse input, cursor capture, title reads carrying the mouse motion, fast boot's keys, `VICTORY_KBM_SCRIPT` (diagnostics builds). Their scripted keys (`VICTORY_KEYS`, `VICTORY_KEYS_FILE`) still play by the stand-in pad's table.
- `crates/victory-hle/src/modules/lifecycle.rs`: the cursor's window messages, `VICTORY_IGNORE_FOCUS_LOSS`; their `VICTORY_MOUSE_CAPTURE` stands aside while `VICTORY_KBM` is on.
- `crates/victory-hle/Cargo.toml`: `victory-core`, the `Win32_UI_Input` feature.
- `crates/victory-gpu/src/queue.rs`, `src/draw.rs`, `src/frame.rs`, `Cargo.toml`: fast boot's hooks (draws per present, render-target binds, frame pacing).
- `apps/victory/src/run.rs`: `[controls]` configured before the title starts.
- `scripts/play-foxhound.ps1`: `VICTORY_KBM = '1'`.
- `Cargo.lock`: the new dependencies between their crates.
