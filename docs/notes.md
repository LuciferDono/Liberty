# Technical notes

Notes on switches, measurements and findings that are not described next to the
code that reads them. All numbers come from single machines and single saves.

## Heap map for a capped view heap

NVIDIA hardware takes at most 1,000,000 shader-visible views; the title's view
heap has 1,245,184 slots. On a capped host, the first ~737,855 title slots
are kept at their own index and every view past them reads the null slot.

Measured on an RTX 4080 (a scan of the title's heap, every 30 s in the world):

- 650k to 700k title slots hold a view, up to slot 1,245,182.
- With the usual 2^18 dynamic slots, about 335,000 live views sit past the
  mirrored range, so bindless reads of them come back null.

The heap map:

- keeps title slots `0..131,071` at their own index (tables need that);
- gives every title slot past that which holds a view a slot of a pool
  (606,782 slots) while it holds the view;
- keeps the dynamic slots and the guard exactly where they were;
- has translated shaders look `ResourceDescriptorHeap` indices past the window
  up in a map (one word per title slot; 0 is the null slot). Tables past the
  window go through the fresh-descriptor path.

Switches:

- `LIBERTY_HEAP_MAP=0`: no map.
- `LIBERTY_HEAP_WINDOW=<n>`: the identity window (default 131,072).

In the current tree few views past the window are actually read (the pool stays
under 65,536 slots), so the effect is small and not yet shown by a matched A/B.

## Per-program switch for one wave64 form

The exact wave64 form "without skips, scalars followed" is on for every program
or, with `LIBERTY_WAVE_DEEP_SKIPS=0`, off for every program. On a 32-lane host,
22 programs end in it: 14 cascade-shadow tiled renderers (including the hair
ones), 4 visibility-buffer classification/resolve programs, 2 skinned-attach
particle updates, a ray pre-pass and a lightning point selection. Keeping those
22 out of the form brings back the cell's ceiling and the walls' and the
uniform's colours on an RTX 4080. So it is chosen per program, by the hash the
log names a shader by (`#hash` in `liberty translate --list`):

- `LIBERTY_WAVE_DEEP_SKIPS_NOT=<hash>,<hash>,...`: off for the listed programs;
- `LIBERTY_WAVE_DEEP_SKIPS_ONLY=<hash>,...`: off for every program not listed;
- `LIBERTY_WAVE_DEEP_SKIPS=0`: off for all.

A program's decision is part of its own shader cache key, so a new list
translates again only the programs whose decision it changes. To find the
programs offline: `LIBERTY_HOST_WAVE=32 LIBERTY_WAVE_WHY=1 liberty translate --list`;
a program in that form prints
`WAVE64-RETRY #<hash> without skips, scalars followed: wave Some(32)` last.

### The 14 cascade-shadow programs

```
LIBERTY_WAVE_DEEP_SKIPS_NOT=922e1d0ee1e19a85,d7db57731ada919b,ab5455fc6abb804f,be6ce5d849d51127,191ecaed66eea3b1,31d703207b51549a,56f3bf2d9388e5a7,804b342cb4b9d1e9,abd7a22106898c66,1d44a723bdebbf27,b4b0427232707598,240cb516c1af0bc3,466ec41d3f9d24c0,65de113e23fa4fdd
```

What each piece does (one run each, same scene):

- `LIBERTY_SHADER_LOOP_LIMIT=32` (used against hangs) smears the hair; without
  it the hair is right.
- The 14 cascade-shadow tiled renderers are wrong in the deep-skips form: with
  them in it the cell's ceiling is missing (sky shows through) and the room is
  dark.
- The other 8 are better in it: keeping all 22 out brings the ceiling back but
  leaves the room much darker than keeping only the 14 out.
- Which of the 14 is responsible is not yet bisected (5 `CS_ShadowRenderTiledCascades*`
  against 9 `CS_ShadowRenderTiledMisc*`).

Best settings so far on an RTX 4080: no `LIBERTY_SHADER_LOOP_LIMIT`,
`LIBERTY_SHADER_OPT=0`, and only the 14 cascade-shadow programs kept out of the
deep-skips form. The prison cell then renders almost normally (walls, ceiling,
lights, floor, posters, the uniform's colour and print, clean hair, the yard
through the window) at about 2 to 2.5 fps. Some artifacts remain (dark bands
and rectangles on some frames), and areas lit only by ray-traced light stay
dark.

## Measurements on an RTX 4080 (driver 621.01, Windows 11, Series X profile)

| tree | untranslated programs | draws per frame (max) | device removal |
|---|---|---|---|
| older base | 17 | 5,272 | none in 23 min |
| newer base | 9 | 6,728 | none in 6 min |
| newer base + heap map | 9 | 6,454 | none in 5 min |
| + heap map, no loop limit, all 22 programs out of the deep-skips form | 12 | 7,182 | none in 7 min |
| + heap map, no loop limit, the 14 cascade-shadow programs out | 12 | ~6,900 | none |

## Shader clean-up passes

The clean-up passes over translated modules (`LIBERTY_SHADER_OPT`) leave the
first room's walls, roof and floor out of the picture on an RTX 4080 (A/B on the
same save: with them, sky shows where the walls are; with `LIBERTY_SHADER_OPT=0`
the walls are there), and on an AMD RX 7800 XT the same happens with them on.
They are off by default.

## Integer render targets and blending

D3D12 refuses a mesh pipeline `[mesh f5e50eb2108c425b, pixel ce3f0432a08f1d35]`
because the title enables blending on an `R8_UINT` target; blending is turned
off on integer targets. Measured on an RTX 4080 (same save,
`LIBERTY_SHADER_OPT=0`, the 14 programs out, no loop limit): at the window the
walls are present and lit where the tree without the fix showed sky; the mean
brightness of world frames 61 to 65 (scale 0 to 255) was 61 to 65 against 20 to
22 without it.

## AMD notes (Radeon RX 7800 XT, one machine)

State on that machine: the prologue's cutscene and the first room are drawn,
with the player moving, at 2 to 3 frames per second. Runs of 8 minutes mostly
end without a device loss; one ended with `DXGI_ERROR_DEVICE_HUNG` after about
5.5 minutes, cause unknown. Fixes found there:

- Texture views are told apart by the memory their mips really take, so
  textures streamed in part are not taken for one another and are uploaded from
  their first mip that is there.
- Views of placed textures the host lost sight of are put back
  (`LIBERTY_TEXTURE_SWEEP`).
- Dispatches of more than 65,535 groups are made in two parts (the final gather
  at 2560x1440 asks for 115,200).
- DirectStorage requests read their page array when they run, and wait for it.
- The list of pipelines to make early keeps what earlier runs listed, and
  compute pipelines get their own waiting time while a world loads.
- View indices past the host heap are clamped on AMD too.
- Programs that stop the AMD driver's compiler, or take it minutes and tens of
  GB, are left out (ray-tracing resolves).
- Diagnostics: `LIBERTY_NULL_MAGENTA`, `liberty warm`, more captures.

## Other switches

- Windows 10 Agility SDK opt-in; automatic input (`LIBERTY_AUTO_INPUT`); a live
  press file with stick tokens; capture-every and frame dumps; fast boot
  (`LIBERTY_FAST_BOOT`, testing only); save slots (`LIBERTY_SAVE_SLOT`).
- A host descriptor-words table (descriptors read as numbers).
- Exposure, ambient and shadow-mask stand-ins (off by default).
- `LIBERTY_SHADER_OPT` and the relay (`LIBERTY_RELAY=1|2`) are off by default.
- `LIBERTY_RAYTRACING=off` answers the title's ray-tracing query with "none".
- Test switches such as `LIBERTY_TEST_NO_GPU`.
- Keyboard and mouse played like a PC game (`LIBERTY_KBM`, see `input.md`).
- A splash inside the title's window; pipelined DirectStorage reads;
  precompiled graphics and compute pipelines (`LIBERTY_PRECOMPILED_PSO`);
  linked mesh/pixel pairs; a geometry-stage path for merged ES-GS programs;
  ReBAR host copies (`LIBERTY_REBAR`).
- Opt-in speed switches for indirect clamps, barriers, synchronisation and
  memory copies (`LIBERTY_INDIRECT_*`, `LIBERTY_BARRIER_*`,
  `LIBERTY_SYNC_PRECISE`, `LIBERTY_KNOWN_WRITES`, `LIBERTY_FAST_HASH`,
  `LIBERTY_COPY_BACK_ONLY_READBACK`, and others; each is described in a comment
  where it is read).
- The ray-tracing node test (`image_bvh_intersect_ray`,
  `image_bvh64_intersect_ray`) is emulated as inline DXIL in
  `crates/liberty-shader/src/emit/intersect.rs`.

## Known problems

- Everything in shadow is black: the game's ray-traced bounce light and
  ray-traced lamp and sun shadows do not run yet.
- The interior of the first gameplay room is sometimes not drawn after the
  cutscene hands over to gameplay.
- One mesh pipeline is refused by the driver (`f5e50eb2108c425b` with pixel
  `ce3f0432a08f1d35`, E_INVALIDARG).
- About 360 draws per frame are dropped while the ray-tracing structure builder
  is off (the default).
- Frame rate in the world is 2 to 4 fps; about 24 GB of memory is in use.
- Many changes are specific to one title and one GPU; some are marked
  `shortcut:` in the code where they approximate what the console does.
