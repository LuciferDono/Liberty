# NOTICE

## Liberty

Liberty is a runtime that runs an Xbox Series X|S title natively on Windows from files the user supplies. No game files, code or assets are included.

License: GPL-3.0-or-later. See `LICENSE`.

## Derived from

Liberty is derived from the following GPL-3.0-or-later works:

0. **VIctory-NVIDIA** by trustno1-coder. https://github.com/trustno1-coder/VIctory-NVIDIA. The engine in `engines/vnv` (see its README and LICENSE).

1. **VIctory**. https://github.com/Marvisak/VIctory. Copyright: Marvisak and contributors.
2. **fxceless/victory-fork**. https://github.com/fxceless/victory-fork. Copyright: fxceless.
3. **VIcky**. https://github.com/Xeltax/VIcky. Copyright: Xeltax and contributors.
4. **victory-amd**, a fork of fxceless/victory-fork. https://github.com/myokex/victory-amd. Copyright: myokex, with contributions from uiliannn, sagouindupm, lukka, DoubleD17 and AscilCH.
5. **AnyXboxX**. https://github.com/LooperSalty/victory. Copyright: LooperSalty.
6. **ScarlettPort**. Copyright: ZigZagBoi1 and Ziggy. Upstream URL: not stated in the source files.

Community contributors (commits in the upstream range): Xeltax, fever308, iurysf, fxceless, UNYTIX, sedzz, ruvenesh, marquezini, gdawid94, Matheus, Looper_Salty, Last Thylacine, Christian Blomert, Bennet0k, Adrito, myokex, sagouindupm, uiliannn, lukka, DoubleD17, AscilCH, Ziggy.

Community pull requests taken on top: VIctory #1215; victory-fork #156, #173, #191, #141, #187, #147, #95, #92, #177, #47, #45, #42, #48. Authors keep their credit where the commit was applied as is.

Where the code carries a pointer to this file, the pointed-to part was ported from or prompted by the works above.

## Third-party components

- **opus-pure** 0.2.4, BSD-3-Clause. Used for the Opus audio decoder.
- **BCPack constant tables** (`crates/liberty-formats/src/bcpack-tables.bin`). Constant data of the BCPack format, not covered by the repository licence. See `docs/asset-policy.md`.
- **XCL** by ivall and contributors, GPL-2.0-only (https://github.com/ivall/xcl). `crates/liberty-loader/src/console_insn.rs` and `console_insn_decode.rs` are derived from XCL and stay under GPL-2.0-only, with this credit; they are to be replaced by a rewrite.
- Other crates.io dependencies listed in `Cargo.toml` and `Cargo.lock`: licences not checked here.

## Modifications

Liberty modifies the works above. Modifications were made on 2026-11-25.
