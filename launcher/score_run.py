"""Summarise one Liberty run log into tracked numbers.

Usage: python -I score_run.py <run.log> [label]
Reads <run.log> and <run>.mem.csv (if present). Prints a report, writes
<run>.metrics.json, and appends one row to the ledger so every run
can be compared against earlier ones. The ledger is %LOCALAPPDATA%\Liberty\metrics\runs.csv.
"""
import csv
import os
import json
import re
import statistics
import sys
from pathlib import Path

ANSI = re.compile(r"\x1b\[[0-9;]*m")
TS = re.compile(r"^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d+)Z")
LEDGER = Path(os.environ.get("LOCALAPPDATA", str(Path.home()))) / "Liberty" / "metrics" / "runs.csv"

FRAME = {
    "fps": r"([\d.]+) fps,",
    "frame_ms": r"([\d.]+) ms/frame",
    "prep_ms": r"\(([\d.]+) preparing",
    "copies_ms": r"copies ([\d.]+) ms",
    "copies_mb": r"copies [\d.]+ ms ([\d.]+) MB",
    "tex_ms": r"textures ([\d.]+) ms [\d.]+ MB",
    "gpu_ms": r"; ([\d.]+) on the GPU",
    "back_ms": r"([\d.]+) copying back",
    "back_mb": r"copying back ([\d.]+) MB",
    "draws": r"(\d+) draws/frame",
    "no_pipeline": r"dropped (\d+) without a host pipeline",
    "being_made": r"\((\d+) being made\)",
    "tex_waiting": r"uploaded so far \([\d.]+ MB\), (\d+) waiting",
}
FT = re.compile(
    r"frame times \(\w+\): (\d+) frames, p50 ([\d.]+) ms, p95 ([\d.]+), p99 ([\d.]+), longest ([\d.]+); "
    r"over 50 ms (\d+), over 100 ms (\d+), over 250 ms (\d+); over twice the median (\d+)"
)


def secs(stamp):
    h, m, s = stamp[11:].split(":")
    return int(h) * 3600 + int(m) * 60 + float(s)


def mean(v):
    return round(statistics.fmean(v), 1) if v else None


def median(v):
    return round(statistics.median(v), 1) if v else None


def main():
    log = Path(sys.argv[1])
    label = sys.argv[2] if len(sys.argv) > 2 else log.stem
    lines = [ANSI.sub("", l) for l in log.read_text(encoding="utf-8", errors="replace").splitlines()]
    start = next((secs(m.group(1)) for l in lines if (m := TS.match(l))), None)
    world = None
    frames, ft, inputs = [], [], {}
    pipes_after, translated_after, guard = 0, 0, None
    hm_world, hm_last = None, None
    fg = []  # (t, presents with frame generation on, frames shown by it)
    mouse = []  # (reads moving, past full, dropped counts)
    for l in lines:
        m = TS.match(l)
        t = secs(m.group(1)) - start if m and start is not None else None
        if world is None and "fast boot: in world" in l:
            world = t
        if "ms/frame (" in l:
            row = {k: (float(x.group(1)) if (x := re.search(p, l)) else None) for k, p in FRAME.items()}
            row["t"] = t
            if world is None and (row["draws"] or 0) >= 1000:
                world = t
            frames.append(row)
        elif (x := FT.search(l)) and world is not None and t is not None and t >= world:
            ft.append([float(v) for v in x.groups()])
        elif "input trace: the title reads" in l:
            held = re.search(r"held=(\S*)", l)
            key = held.group(1) if held else ""
            inputs[key] = inputs.get(key, 0) + 1
        elif world is not None and t is not None and t >= world:
            if "host pipeline shaders" in l or "host mesh pipeline shaders" in l:
                pipes_after += 1
            elif "shader translated stage" in l:
                translated_after += 1
        if (x := re.search(r"shaders from the cache and translated so far hits=(\d+) misses=(\d+)", l)):
            hm_last = (int(x.group(1)), int(x.group(2)))
            if world is None or (t is not None and t <= world):
                hm_world = hm_last
        if (x := re.search(r"DLSS Frame Generation: (\d+) presents with it on, (\d+) off, (\d+) frames shown by it", l)) and t is not None and world is not None and t >= world:
            fg.append((t, int(x.group(1)), int(x.group(3))))
        if "mouse look: title reads in 5 s" in l and (x := re.search(r"moving=(\d+) past_full=(\d+).*dropped_counts=([\d.]+)", l)):
            mouse.append((int(x.group(1)), int(x.group(2)), float(x.group(3))))
        if "RAM GUARD" in l or "MEMORY GUARD" in l:
            guard = l.strip()[-120:]
    world_frames = [f for f in frames if world is not None and f["t"] is not None and f["t"] >= world and (f["draws"] or 0) >= 1000]
    out = {"label": label, "log": log.name, "world_s": round(world, 1) if world is not None else None,
           "world_frame_lines": len(world_frames), "guard": guard}
    for k in FRAME:
        vals = [f[k] for f in world_frames if f[k] is not None]
        out[k] = median(vals)
    out["fps_mean"] = mean([f["fps"] for f in world_frames if f["fps"]])
    if ft:
        n = sum(r[0] for r in ft)
        out.update({
            "ft_frames": int(n),
            "ft_p50": median([r[1] for r in ft]),
            "ft_p95": median([r[2] for r in ft]),
            "ft_p99": median([r[3] for r in ft]),
            "ft_longest": max(r[4] for r in ft),
            "ft_over50_pct": round(100 * sum(r[5] for r in ft) / n, 1),
            "ft_over100_pct": round(100 * sum(r[6] for r in ft) / n, 1),
            "ft_over250": int(sum(r[7] for r in ft)),
            "ft_spikes_pct": round(100 * sum(r[8] for r in ft) / n, 1),
        })
    out["shader_cache_hits"] = hm_last[0] if hm_last else None
    out["shaders_translated_live"] = hm_last[1] if hm_last else None
    out["shaders_translated_live_in_world"] = (hm_last[1] - (hm_world[1] if hm_world else 0)) if hm_last else None
    if len(fg) >= 2:
        span = fg[-1][0] - fg[0][0]
        out["fg_shown_fps"] = round(sum(f[2] for f in fg[1:]) / span, 1) if span > 0 else None
        out["fg_on_pct"] = round(100 * sum(1 for f in fg if f[1] > 0) / len(fg), 1)
    if mouse:
        moving = sum(m[0] for m in mouse)
        out["mouse_past_full_pct"] = round(100 * sum(m[1] for m in mouse) / moving, 1) if moving else None
        out["mouse_dropped_counts"] = round(sum(m[2] for m in mouse))
    out["pipelines_made_in_world"] = pipes_after
    out["shaders_translated_in_world"] = translated_after
    out["input_states"] = len(inputs)
    out["input_lt_a"] = sum(c for k, c in inputs.items() if "LT" in k.split("+") and "A" in k.split("+"))
    out["input_a"] = sum(c for k, c in inputs.items() if "A" in k.split("+"))
    out["input_lt"] = sum(c for k, c in inputs.items() if "LT" in k.split("+"))
    mem = log.with_suffix(".mem.csv")
    if mem.exists():
        rows = list(csv.DictReader(mem.open(encoding="utf-8-sig")))

        def col(name):
            return [float(r[name]) for r in rows if r.get(name) not in (None, "")]

        for name, key, fn in [("avail_mb", "min_avail_mb", min), ("free_commit_mb", "min_free_commit_mb", min),
                              ("game_private_mb", "peak_private_mb", max), ("gpu_dedicated_mb", "peak_gpu_dedicated_mb", max),
                              ("gpu_shared_mb", "peak_gpu_shared_mb", max)]:
            v = col(name)
            out[key] = fn(v) if v else None

    # Checks against what earlier sessions measured.
    checks = []

    def check(name, ok, detail):
        checks.append((name, "PASS" if ok else ("FAIL" if ok is False else "n/a"), detail))

    fm = out.get("frame_ms")
    check("frame time 50 ms or less (20 fps or more)",
          None if fm is None else fm <= 50, f"median {fm} ms (compare the same place in the game only)")
    # A pipeline the driver's cache holds is still asked for and still logged, so
    # this count alone is not stutter: it is reported, not judged. Stutter is
    # judged by the frame times below. Translations in the world are judged:
    # a translation found in the cache is not logged as translated.
    check("pipelines asked for after the world (info: a cached one is still counted)",
          None, f"{pipes_after} asked for in the world")
    live = out["shaders_translated_live"]
    check("no shader translated live (all from the shader cache)",
          None if live is None else live == 0,
          f"cache hits {out['shader_cache_hits']}, translated live {live} ({out['shaders_translated_live_in_world']} after the world)")
    check("no frame over 250 ms after the world (no hard stutter)",
          None if "ft_over250" not in out else out["ft_over250"] == 0,
          f"{out.get('ft_over250')} frames over 250 ms, {out.get('ft_over100_pct')}% over 100 ms, p99 {out.get('ft_p99')} ms")
    check("LT + A reached the game together (hold right mouse, press E)",
          None if not inputs else out["input_lt_a"] > 0, f"LT+A seen {out['input_lt_a']}x; A {out['input_a']}x; LT {out['input_lt']}x")
    shown = out.get("fg_shown_fps")
    check("50-60 fps shown (with frame generation if on)",
          None if (shown is None and out.get("fps") is None) else (shown or out.get("fps") or 0) >= 50,
          f"shown by frame generation {shown} fps; rendered (median) {out.get('fps')} fps; the game reacts at the rendered rate")
    mfc = out.get("min_free_commit_mb")
    check("RAM: free commit stayed above 1500 MB", None if mfc is None else mfc > 1500, f"min free commit {mfc} MB, min available {out.get('min_avail_mb')} MB")
    out["checks"] = [{"check": c, "result": r, "detail": d} for c, r, d in checks]

    log.with_suffix(".metrics.json").write_text(json.dumps(out, indent=1), encoding="utf-8")
    LEDGER.parent.mkdir(exist_ok=True)
    flat = {k: v for k, v in out.items() if k != "checks"}
    new = not LEDGER.exists()
    fields = list(flat)
    if not new:
        with LEDGER.open(encoding="utf-8") as f:
            fields = next(csv.reader(f))
        for k in flat:
            if k not in fields:
                fields.append(k)
    rows = [] if new else list(csv.DictReader(LEDGER.open(encoding="utf-8")))
    rows.append(flat)
    with LEDGER.open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=fields)
        w.writeheader()
        w.writerows(rows)

    print(f"== {label} ({log.name})")
    for k, v in flat.items():
        print(f"  {k}: {v}")
    print("  checks:")
    for c, r, d in checks:
        print(f"    [{r}] {c}: {d}")
    print(f"  ledger: {LEDGER}")


if __name__ == "__main__":
    main()
