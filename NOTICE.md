# NOTICE

## Liberty

Liberty runs an Xbox Series X|S title natively on Windows from files the user supplies. No game files, code or assets are included.

License: GPL-3.0-or-later. See `LICENSE`.

## Built on

Liberty's engine is a fork of the following GPL-3.0-or-later works. Their code is kept under its original licence and authors. Internal names (`larp-*` crates, `LARP_*` switches) are left as they are so upstream updates keep merging.

1. **VODKA**. https://github.com/skuza-oss/vodka. Copyright: skuza-oss and contributors. Liberty's engine source is VODKA v0.7.0 (commit `ad61e45`), see `UPSTREAM`. VODKA is a fork of larp.
2. **larp / LarpCity**. https://github.com/gamingwithhomie/larp (releases: https://github.com/larpcity/larp). Copyright: gamingwithhomie and contributors. larp is a modified VIctory.
3. **VIctory** and its forks. https://github.com/Marvisak/VIctory (Marvisak and contributors); fxceless/victory-fork (fxceless); VIcky (Xeltax and contributors); victory-amd (myokex, uiliannn, sagouindupm, lukka, DoubleD17, AscilCH); AnyXboxX (LooperSalty); ScarlettPort (ZigZagBoi1 and Ziggy); VIctory-NVIDIA (trustno1-coder and contributors).

Community contributors credited by the works above keep their credit; see each project's history.

## Not included

The replacement shaders (`shaders/replace/`, `shaders/disabled/`) of VODKA and larp are translations or rewrites of the title's own shader programs. Under Liberty's asset policy (`docs/asset-policy.md`) they are never committed here; `scripts/update-vodka.sh` places them in a local working copy from VODKA's repository.

VODKA's own launcher (`launcher/`, Tauri) and its GitHub workflows are not included. Liberty has its own launcher (`launcher/`).

## Third-party components

- **libdeflate** 1.27 (`third-party/libdeflate-1.27`), MIT. See its `COPYING`.
- **Opus** 1.5.2 (`third-party/opus-1.5.2`), BSD-3-Clause. See its `COPYING`.
- **mimalloc**, MIT (crates.io dependency).
- **BCPack constant tables** (`crates/larp-formats/src/bcpack-tables.bin`). Constant data of the BCPack format, not covered by the repository licence. See `docs/asset-policy.md`.
- Runtime files downloaded by the user, not included: Microsoft Direct3D 12 Agility SDK, NVIDIA Streamline / DLSS. Their own licences apply.
- Other crates.io dependencies are listed in `Cargo.toml` and `Cargo.lock` under their own licences.

## Modifications

Liberty modifies VODKA. The changes are in this repository's history and listed in `CHANGELOG-LIBERTY.md`. First modified on 2026-12-14.
