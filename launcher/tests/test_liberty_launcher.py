"""Checks for the Liberty launcher. Run from the repo root: python -I launcher\\tests\\test_liberty_launcher.py
No game and no liberty.exe are started."""
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import liberty_launcher as L  # noqa: E402


def hw(gpu, vram, ram):
    return {"gpu": gpu, "vram_gb": vram, "ram_gb": ram, "ram_free_gb": ram / 2, "commit_gb": ram * 2,
            "commit_free_gb": ram, "cpu": "test cpu", "threads": 8}


def test_settings_fall_back_on_bad_values():
    s = L.clean({"console": "series-z", "framegen": 7, "stream_budget": 99999, "workers": 8, "old_key": 1,
                 "label": "my run!/..", "skip_intro": "yes", "engine": "vnv", "dlss": "balanced", "display": True})
    assert s["console"] == "series-s" and s["framegen"] == 0 and s["stream_budget"] == 2200
    assert s["workers"] == 8 and s["dlss"] == "balanced" and s["display"] == "borderless"
    assert s["label"] == "myrun" and s["skip_intro"] is False and "engine" not in s and "old_key" not in s
    assert L.clean(None) == L.DEFAULTS and L.clean({"framegen": True})["framegen"] == 0
    with tempfile.TemporaryDirectory() as d:
        p = Path(d) / "x" / "launcher.json"
        assert L.load_settings(p) == L.DEFAULTS
        L.save_settings(dict(L.DEFAULTS, console="series-x"), p)
        assert L.load_settings(p)["console"] == "series-x"
        p.write_text("{not json", encoding="utf-8")
        assert L.load_settings(p) == L.DEFAULTS
        p.write_text("[1, 2]", encoding="utf-8")
        assert L.load_settings(p) == L.DEFAULTS


def rec(gpu, vram, ram):
    return L.recommend(hw(gpu, vram, ram))


def test_recommend():
    s, why = rec("NVIDIA GeForce RTX 2060", 6, 16)
    assert (s["console"], s["dlss"], s["texture_detail"], s["stream_budget"], s["framegen"]) == ("series-s", "performance", "2", 1600, 0)
    assert (s["pipelines"], s["max_memory_gb"], s["keep_free_gb"]) == ("lazy", 14, 4) and why
    s, _ = rec("NVIDIA GeForce RTX 3060", 12, 16)
    assert (s["console"], s["dlss"], s["texture_detail"], s["stream_budget"], s["framegen"]) == ("series-s", "quality", "0", 3000, 0)
    s, _ = rec("NVIDIA GeForce RTX 4060 Laptop GPU", 8, 16)
    assert (s["dlss"], s["stream_budget"], s["framegen"], s["max_memory_gb"]) == ("quality", 2200, 2, 14)
    s, _ = rec("NVIDIA GeForce RTX 5060 Laptop GPU", 8, 32)
    assert (s["console"], s["dlss"], s["stream_budget"], s["framegen"]) == ("series-s", "quality", 2200, 3)
    assert (s["pipelines"], s["max_memory_gb"], s["keep_free_gb"]) == ("lazy", 32, 8)
    s, _ = rec("NVIDIA GeForce RTX 4090", 24, 64)
    assert (s["console"], s["dlss"], s["stream_budget"], s["framegen"], s["pipelines"]) == ("series-x", "quality", 0, 2, "all")
    s, _ = rec("AMD Radeon RX 7800 XT", 16, 32)
    assert (s["console"], s["dlss"], s["stream_budget"], s["framegen"]) == ("series-x", "off", 0, 0)
    s, _ = rec("NVIDIA GeForce RTX 5080", 16, 31.7)  # 32 GB of RAM reads a little low
    assert s["dlss"] == "dlaa" and s["framegen"] == 3
    assert rec("NVIDIA GeForce RTX 5080", 16, 16)[0]["dlss"] == "quality"
    assert [rec(g, v, 32)[0]["frame_rate"] for g, v in (("RTX 2060", 6), ("RTX 4060", 8), ("RTX 4070", 12), ("RTX 3080", 12), ("RTX 5090", 32), ("RX 7900", 20))] == [30, 30, 30, 30, 30, 30]
    assert L.clean({"frame_rate": 45})["frame_rate"] == 30 and L.clean({"frame_rate": 60})["frame_rate"] == 60
    assert rec("Intel(R) UHD Graphics", 1, 16)[0]["dlss"] == "off"
    assert L.fg_choices(hw("RTX 4060", 8, 16)) == [0, 2] and L.fg_choices(hw("RTX 5070", 12, 32)) == [0, 2, 3, 4]
    assert L.fg_choices(hw("RTX 3060", 12, 16)) == [0] and L.clean(s) == dict(L.clean(s))
    assert all(k in L.DEFAULTS for k in s)


def test_env_and_args():
    s = dict(L.DEFAULTS, game_exe="G:\\x\\game.exe", console="series-x", res="1080to1440", dlss="dlaa", framegen=4,
             texture_detail="2", skip_intro=True, display="windowed", workers=6, stream_budget=3000)
    e = L.build_env(s)
    assert e["LARP_RESOLUTION"] == "1440p" and e["LARP_UPSCALER"] == "dlss" and e["LARP_UPSCALER_SCALE"] == "1.0"
    assert e["LARP_FRAME_GENERATION"] == "4x" and e["LARP_FRAME_GENERATOR"] == "dlss"
    assert e["LARP_DISPLAY_MODE"] == "windowed" and e["LARP_PIPELINE_WORKERS"] == "6" and e["LARP_LAZY_PIPELINES"] == "1"
    assert e["LARP_SKIP_INTRO"] == "1" and e["LARP_TEXTURE_DETAIL"] == "2"
    assert e["LARP_STREAMLINE_DIR"] == e["LARP_DLSS_PATH"] == str(L.STREAMLINE)
    assert Path(e["LARP_MNK_BINDINGS"]).name == "liberty-bindings.ini" and "LARP_CONTROLS_INI" not in e
    assert e["LARP_FRAME_RATE"] == "30" and e["LARP_TIMER_LOG"] == "1" and e["LARP_PROMPTS"] == "auto"
    assert [L.build_env(dict(s, dlss=d))["LARP_UPSCALER_SCALE"] for d in ("quality", "balanced", "performance")] == ["0.667", "0.58", "0.5"]
    assert L.build_env(dict(s, frame_rate=60))["LARP_FRAME_RATE"] == "60" and "LARP_TIMER_LOG" not in L.build_env(dict(s, timer_check=False))
    assert L.build_env(s, fg_max=2)["LARP_FRAME_GENERATION"] == "2x"  # limited by the card
    off = L.build_env(dict(s, dlss="off", key_layout="engine", pipelines="all", console="series-s", texture_detail="0"))
    assert off["LARP_UPSCALER"] == "off" and off["LARP_FRAME_GENERATION"] == "off" and "LARP_FRAME_GENERATOR" not in off
    assert not {"LARP_DLSS_PATH", "LARP_MNK_BINDINGS", "LARP_LAZY_PIPELINES", "LARP_RESOLUTION", "LARP_TEXTURE_DETAIL"} & off.keys()
    assert L.build_args(s) == ["run", "G:\\x\\game.exe", "--execute", "--console", "series-x", "--stream-budget", "3000"]
    assert "--stream-budget" not in L.build_args(dict(s, stream_budget=0))


def test_cap_and_listing():
    assert L.memory_cap_gb(32, 40.7, 8) == 32 and L.memory_cap_gb(32, 20.3, 8) == 12
    assert L.memory_cap_gb(32, 15, 8) is None and L.memory_cap_gb(14, 22, 4) == 14
    with tempfile.TemporaryDirectory() as d:
        (Path(d) / "a.bin").write_bytes(b"1")
        before = L.listing(d)
        (Path(d) / "a.bin").write_bytes(b"22")
        (Path(d) / "b.bin").write_bytes(b"3")
        assert L.diff_listing(before, L.listing(d)) == ["added b.bin", "changed a.bin"]


def test_job_object_cap_and_layouts():
    import ctypes
    if sys.platform != "win32":
        return
    assert ctypes.sizeof(L._Basic) == 64 and ctypes.sizeof(L._Io) == 48 and ctypes.sizeof(L._Ext) == 144
    code = ("import sys\nkeep = []\n"
            "try:\n    for _ in range(8): keep.append(bytearray(256 << 20))\n"
            "except MemoryError:\n    print('MemoryError', len(keep)); sys.exit(3)\n"
            "print('allocated 2 GB'); sys.exit(0)\n")
    proc, job = L.start_capped([sys.executable, "-I", "-c", code], 1 << 30, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    out = proc.communicate(timeout=60)[0].decode()
    assert proc.returncode == 3 and "MemoryError" in out, (proc.returncode, out)
    assert 0 < L.job_peak_bytes(job) <= (1 << 30) + (64 << 20)
    # No cap in the way: the same child finishes.
    proc, job = L.start_capped([sys.executable, "-I", "-c", "print(1)"], 4 << 30, stdout=subprocess.PIPE)
    assert proc.communicate(timeout=60)[0].strip() == b"1" and proc.returncode == 0


def test_migration_copies_without_deleting():
    with tempfile.TemporaryDirectory() as d:
        root = Path(d)
        (root / "vodka" / "data" / "T1" / "saves").mkdir(parents=True)
        (root / "vodka" / "data" / "T1" / "saves" / "s.sav").write_bytes(b"save")
        (root / "vodka" / "cache").mkdir()
        (root / "vodka" / "cache" / "c.bin").write_bytes(b"cache")
        (root / "larp" / "data" / "T2").mkdir(parents=True)
        (root / "larp" / "cache").mkdir()
        (root / "larp" / "cache" / "l.bin").write_bytes(b"x")
        done = L.migrate_legacy(root)
        assert len(done) == 2
        assert (root / "game" / "data" / "T1" / "saves" / "s.sav").read_bytes() == b"save"
        assert (root / "game" / "cache" / "c.bin").exists() and not (root / "game" / "data" / "T2").exists()  # vodka first
        assert (root / "vodka" / "data" / "T1" / "saves" / "s.sav").exists() and (root / "larp" / "cache" / "l.bin").exists()
        assert "copied" in (root / "game" / "logs" / "migration.log").read_text(encoding="utf-8")
        assert L.migrate_legacy(root) == []  # destination not empty any more: nothing to do
        # larp is used when vodka is absent
        root2 = root / "b"
        (root2 / "larp" / "data" / "T2").mkdir(parents=True)
        (root2 / "larp" / "data" / "T2" / "q").write_bytes(b"q")
        assert len(L.migrate_legacy(root2)) == 1 and (root2 / "game" / "data" / "T2" / "q").exists()


def test_saves_folder_and_backups():
    with tempfile.TemporaryDirectory() as d:
        data = Path(d) / "data"
        assert L.find_saves_dir(data) is None
        (data / "AB12").mkdir(parents=True)
        saves = L.find_saves_dir(data)
        assert saves == data / "AB12" / "saves"
        saves.mkdir()
        (saves / "a.sav").write_bytes(b"1")
        b = L.backup_saves("t", saves, Path(d) / "bk", "20260101_000000")
        assert b.name == "20260101_000000_t" and L.list_backups(Path(d) / "bk") == [b]
        (saves / "a.sav").write_bytes(b"2")
        before = L.restore_saves(b, saves, Path(d) / "bk")
        assert (saves / "a.sav").read_bytes() == b"1" and (before / "a.sav").read_bytes() == b"2"


def test_last_run_parse():
    with tempfile.TemporaryDirectory() as d:
        assert L.last_run(d) is None
        (Path(d) / "liberty-1_play.log").write_text("x\nmemory: peak 9.5 GB committed of the 14 GB cap\nexit code 0\n")
        p, peak, code = L.last_run(d)
        assert "9.5 GB" in peak and "14 GB" in peak and code == "0"


def test_key_table():
    assert ("Esc", "Back in menus, pause menu in the world") in L.LARP_KEYS


def test_ui_builds_and_follows_settings():
    import tkinter as tk
    try:
        root = tk.Tk()
    except tk.TclError:
        print("skipped: no display")
        return
    root.withdraw()
    try:
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "launcher.json"
            app = L.App(root, settings_path=path, hw=hw("NVIDIA GeForce RTX 4060 Laptop GPU", 8, 16))
            assert path.exists() and L.load_settings(path)["framegen"] == 2  # first start: recommended applied
            assert app.book.select() == str(app.pages["Setup"])  # no game file yet
            app.vars["dlss"].set("off")
            assert "no DLSS" in app.summary.get() and "frame generation" not in app.summary.get()
            app.use_recommended()
            assert L.load_settings(path)["dlss"] == "quality" and "Recommended" in app.reasons.get()
            root.update()
    finally:
        root.destroy()


def test_fit_screen():
    assert [L.fit_resolution(*x) for x in ((2560, 1600), (1920, 1080), (3440, 1440), (1280, 800))] == ["1920x1200", None, "3440x1440", "1280x800"]
    s = L.clean(dict(L.DEFAULTS, game_exe="x", fit_screen=True))
    assert L.build_env(s, 4, (2560, 1600))["LARP_RESOLUTION"] == "1920x1200"
    assert "LARP_RESOLUTION" not in L.build_env(dict(s, fit_screen=False), 4, (2560, 1600))
    assert L.DEFAULTS["fit_screen"] is False


if __name__ == "__main__":
    tests = [v for k, v in sorted(globals().items()) if k.startswith("test_")]
    for t in tests:
        t()
        print("ok", t.__name__)
    print(f"{len(tests)} passed")
