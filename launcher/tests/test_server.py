"""Checks for the Liberty launcher's server. Run: python -I launcher\\tests\\test_server.py"""
import json
import sys
import tempfile
import threading
import time
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import server as S  # noqa: E402


def test_settings_fall_back_on_bad_values():
    s = S.clean({"console": "series-z", "framegen": 7, "mouse_speed": 50, "mouse": "native", "keys": "default",
                 "label": "my run!/..", "windowed": "yes", "bogus": 1, "dlss": "balanced", "fps": True})
    assert s["console"] == "series-s" and s["framegen"] == 0 and s["mouse_speed"] == 1.0
    assert s["keys"] == "default" and s["dlss"] == "balanced" and s["fps"] == 1000
    assert s["label"] == "myrun" and s["windowed"] is False and "bogus" not in s
    with tempfile.TemporaryDirectory() as d:
        p = Path(d) / "x" / "launcher.json"
        assert S.load_settings(p) == S.DEFAULTS
        S.save_settings(dict(S.DEFAULTS, console="series-x", mouse_speed=2), p)
        assert S.load_settings(p)["console"] == "series-x" and S.load_settings(p)["mouse_speed"] == 2.0
        p.write_text("{not json", encoding="utf-8")
        assert S.load_settings(p) == S.DEFAULTS


def test_play_command():
    s = dict(S.DEFAULTS, game_exe=r"D:\game\title.exe")
    cmd = S.play_command(s)
    assert cmd[:5] == ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File"] and cmd[5] == str(S.RUN_GAME)
    a = dict(zip(cmd[6::2], cmd[7::2]))
    assert a["-GameExe"] == r"D:\game\title.exe" and a["-Console"] == "series-s" and a["-Dlss"] == "quality"
    assert a["-Mouse"] == "native" and a["-Keys"] == "liberty" and a["-FrameGen"] == "0" and a["-Fps"] == "1000"
    assert "-Panel" in cmd and "-Windowed" not in cmd and "-InvertY" not in cmd
    cmd = S.play_command(dict(s, dlss="off", framegen=3, windowed=True, panel=False, invert_y=True))
    assert cmd[cmd.index("-FrameGen") + 1] == "0", "frame generation needs DLSS"
    assert cmd[-2:] == ["-InvertY", "-Windowed"]
    assert S.preload_command(s)[1:] == ["preload", r"D:\game"]
    assert S.RUN_GAME.is_file()


def test_backup_and_restore_keep_the_current_saves():
    with tempfile.TemporaryDirectory() as d:
        root, backups = Path(d) / "data", Path(d) / "backups"
        saves = root / "ABCD1234" / "saves"
        (saves / "slot").mkdir(parents=True)
        assert S.saves_dir(root) == saves and S.saves_dir(Path(d) / "none") is None
        (saves / "slot" / "0").write_text("first", encoding="utf-8")
        b1 = S.backup_saves("one", saves, backups)
        (saves / "slot" / "0").write_text("second", encoding="utf-8")
        time.sleep(1.1)  # names carry the second
        before = S.restore_saves(b1.name, saves, backups)
        assert (saves / "slot" / "0").read_text(encoding="utf-8") == "first"
        assert (before / "slot" / "0").read_text(encoding="utf-8") == "second"
        assert [p.name for p in S.list_backups(backups)] == [before.name, b1.name]
        for bad in ("..", "../x", "nope"):
            try:
                S.restore_saves(bad, saves, backups)
                raise AssertionError(f"restored {bad}")
            except ValueError:
                pass


def test_shaders_count_as_warmed_only_after_the_engine_build():
    import os
    with tempfile.TemporaryDirectory() as d:
        exe, marker = Path(d) / "victory.exe", Path(d) / "warm-done.txt"
        assert not S.warmed_for(exe, marker)
        marker.write_text("x"), exe.write_text("x")
        os.utime(marker, (1000, 1000)), os.utime(exe, (2000, 2000))
        assert not S.warmed_for(exe, marker), "an engine built after the warm-up needs another"
        os.utime(marker, (3000, 3000))
        assert S.warmed_for(exe, marker)


def test_recent_runs_newest_first():
    with tempfile.TemporaryDirectory() as d:
        p = Path(d) / "runs.csv"
        p.write_text("label,fps,frame_ms,extra\na,10,100,x\nb,20,50,y\n", encoding="utf-8")
        rows = S.recent_runs(5, p)
        assert [r["label"] for r in rows] == ["b", "a"] and rows[0]["fps"] == "20" and rows[0]["ft_p99"] == ""
        assert S.recent_runs(5, Path(d) / "none.csv") == []


def test_the_server_answers_and_refuses_foreign_posts():
    with tempfile.TemporaryDirectory() as d:
        path = Path(d) / "launcher.json"

        class H(S.Handler):
            settings_path = path

        srv = S.ThreadingHTTPServer(("127.0.0.1", 0), H)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        base = f"http://127.0.0.1:{srv.server_address[1]}"
        try:
            def get(path, key=H.token, host=None):
                req = urllib.request.Request(base + path, headers={"X-Liberty-Token": key})
                if host:
                    req.add_header("Host", host)
                try:
                    return json.load(urllib.request.urlopen(req))
                except urllib.error.HTTPError as e:
                    return dict(json.load(e), status=e.code)

            st = get("/api/state")
            assert st["settings"] == S.DEFAULTS and len(st["checks"]) == 5 and st["memory"]["ram_total"] > 0
            assert get("/api/state", key="guess")["status"] == 403, "no key, no state"
            assert get("/api/state", host="evil.example:80")["status"] == 403, "another host name (DNS rebinding)"

            def post(action, body, header=True):
                req = urllib.request.Request(base + "/api/" + action, data=json.dumps(body).encode(), method="POST")
                if header:
                    req.add_header("X-Liberty-Token", H.token)
                try:
                    return json.load(urllib.request.urlopen(req))
                except urllib.error.HTTPError as e:
                    return dict(json.load(e), status=e.code)

            r = post("settings", {"game_exe": "C:\evil.exe", "dlss": "off"})
            assert r["state"]["settings"]["game_exe"] == "", "the game's path comes from the file dialog only"
            r = post("settings", {"dlss": "off", "keys": "default"})
            assert r["ok"] and r["state"]["settings"]["dlss"] == "off" and r["state"]["settings"]["keys"] == "default"
            assert post("settings", {"dlss": "on"}, header=False)["status"] == 403
            assert S.load_settings(path)["dlss"] == "off", "a refused post changes nothing"
            r = post("preset", {"name": "smooth"})
            assert r["ok"] and r["state"]["settings"]["framegen"] == 3 and r["state"]["settings"]["setup_done"]
            r = post("play", {})
            assert not r["ok"] and "executable" in r["message"], r
            assert post("nonsense", {})["status"] == 400
        finally:
            srv.shutdown()


if __name__ == "__main__":
    tests = [v for k, v in sorted(globals().items()) if k.startswith("test_")]
    for t in tests:
        t()
        print("ok", t.__name__)
    print(f"{len(tests)} passed")
