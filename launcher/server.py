"""Liberty launcher: a small local server for the launcher's page (launcher/web).

Start it with Liberty.cmd in the repository's root (pythonw, no console): it serves the page on
127.0.0.1 only, opens it in an app window of Microsoft Edge (else the default browser), and ends
a little after that window closes. Python's standard library only.

Settings: %LOCALAPPDATA%\\Liberty\\launcher.json. Sessions: %LOCALAPPDATA%\\Liberty\\runs (logs),
metrics\\runs.csv (one row per session), saves_backup (the game's saves, copied before every start).
The game itself is started by run_game.ps1 in a console of its own.
"""
import csv
import ctypes
import json
import os
import re
import secrets
import shutil
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parent
ENGINE = REPO / "engines" / "vnv"
WEB = HERE / "web" / "dist"
RUN_GAME = HERE / "run_game.ps1"
STREAMLINE = ENGINE / "nvidia-sdk" / "Streamline" / "bin" / "x64" / "sl.interposer.dll"
LOCAL = Path(os.environ.get("LOCALAPPDATA", str(Path.home())))
DATA = LOCAL / "Liberty"
SETTINGS_FILE = DATA / "launcher.json"
RUNS = DATA / "runs"
LEDGER = DATA / "metrics" / "runs.csv"
BACKUPS = DATA / "saves_backup"
ENGINE_DATA = LOCAL / "VIctory" / "data"  # where the engine keeps the game's data (its own name for it)
WARM_DONE = LOCAL / "VIctory" / "cache" / "pipelines" / "warm-done.txt"
NEW_CONSOLE = getattr(subprocess, "CREATE_NEW_CONSOLE", 0)
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)

DEFAULTS = {
    "game_exe": "", "console": "series-s", "res": "1440", "dlss": "quality", "framegen": 0, "fps": 1000,
    "windowed": False, "panel": True, "build": "release", "mouse": "native", "keys": "liberty",
    "mouse_speed": 1.0, "invert_y": False, "label": "play", "setup_done": False,
}
CHOICES = {
    "console": ("series-s", "series-x"), "res": ("1440", "1080to1440", "4k"),
    "dlss": ("off", "dlaa", "quality", "balanced", "performance", "ultraperformance"),
    "framegen": (0, 2, 3, 4), "fps": (30, 60, 120, 1000), "build": ("release", "diag"),
    "mouse": ("native", "stick"), "keys": ("liberty", "default"),
}
RANGES = {"mouse_speed": (0.1, 10.0)}
PRESETS = {
    "recommended": {"console": "series-s", "dlss": "quality", "framegen": 0, "mouse": "native", "keys": "liberty"},
    "smooth": {"console": "series-s", "dlss": "quality", "framegen": 3, "mouse": "native", "keys": "liberty"},
    "sharp": {"console": "series-x", "res": "1080to1440", "dlss": "balanced", "framegen": 3, "mouse": "native", "keys": "liberty"},
}


# ---------------------------------------------------------------- settings
def clean(raw):
    """Known keys with valid values; anything else falls back to DEFAULTS."""
    s = dict(DEFAULTS)
    for k, v in (raw or {}).items():
        if k not in DEFAULTS:
            continue
        if k in CHOICES:
            if v in CHOICES[k] and type(v) is type(DEFAULTS[k]):
                s[k] = v
        elif k in RANGES:
            lo, hi = RANGES[k]
            if isinstance(v, (int, float)) and not isinstance(v, bool) and lo <= v <= hi:
                s[k] = float(v)
        elif isinstance(v, type(DEFAULTS[k])):
            s[k] = v
    s["label"] = re.sub(r"[^A-Za-z0-9_-]", "", s["label"])[:24] or "play"
    return s


def load_settings(path=SETTINGS_FILE):
    try:
        return clean(json.loads(Path(path).read_text(encoding="utf-8")))
    except (OSError, ValueError):
        return dict(DEFAULTS)


def save_settings(s, path=SETTINGS_FILE):
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    s = clean(s)
    Path(path).write_text(json.dumps(s, indent=1), encoding="utf-8")
    return s


# ---------------------------------------------------------------- commands
def engine_exe(s):
    return ENGINE / "target" / s["build"] / "victory.exe"


def play_command(s):
    """The command line that starts a session with settings `s`."""
    s = clean(s)
    fg = s["framegen"] if s["dlss"] != "off" else 0  # frame generation needs DLSS
    cmd = ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(RUN_GAME),
           "-GameExe", s["game_exe"], "-Console", s["console"], "-Res", s["res"], "-Dlss", s["dlss"],
           "-FrameGen", str(fg), "-Fps", str(s["fps"]), "-Mouse", s["mouse"], "-Keys", s["keys"],
           "-MouseSpeed", str(s["mouse_speed"]), "-Build", s["build"], "-Label", s["label"]]
    for flag, on in (("-InvertY", s["invert_y"]), ("-Panel", s["panel"]), ("-Windowed", s["windowed"])):
        if on:
            cmd.append(flag)
    return cmd


def preload_command(s):
    return [str(engine_exe(dict(s, build="release"))), "preload", str(Path(s["game_exe"]).parent)]


# ---------------------------------------------------------------- system
class MemoryStatus(ctypes.Structure):
    _fields_ = [("dwLength", ctypes.c_ulong), ("dwMemoryLoad", ctypes.c_ulong),
                ("ullTotalPhys", ctypes.c_ulonglong), ("ullAvailPhys", ctypes.c_ulonglong),
                ("ullTotalPageFile", ctypes.c_ulonglong), ("ullAvailPageFile", ctypes.c_ulonglong),
                ("ullTotalVirtual", ctypes.c_ulonglong), ("ullAvailVirtual", ctypes.c_ulonglong),
                ("ullAvailExtendedVirtual", ctypes.c_ulonglong)]


def memory_mb():
    """RAM free, commit free and RAM in all, in MB."""
    m = MemoryStatus()
    m.dwLength = ctypes.sizeof(m)
    if not ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(m)):
        return {"ram_free": None, "commit_free": None, "ram_total": None}
    return {"ram_free": m.ullAvailPhys >> 20, "commit_free": m.ullAvailPageFile >> 20, "ram_total": m.ullTotalPhys >> 20}


def running():
    """Game or shader warm-up processes running now."""
    try:
        out = subprocess.run(["tasklist", "/FO", "CSV", "/NH"], capture_output=True, text=True,
                             creationflags=NO_WINDOW, timeout=10).stdout.lower()
    except (OSError, subprocess.SubprocessError):
        return []
    return [n for n in ("victory.exe", "liberty.exe") if f'"{n}"' in out]


def warmed_for(exe, marker=WARM_DONE):
    """Whether the shaders were warmed by this build of the engine: the warm-up's marker is newer
    than the engine. A new build may translate shaders differently, so its first warm-up redoes them
    (work already done for it is skipped)."""
    marker, exe = Path(marker), Path(exe)
    return marker.is_file() and (not exe.is_file() or marker.stat().st_mtime >= exe.stat().st_mtime)


def checks(s):
    mem = memory_mb()
    commit = mem["commit_free"]
    game = Path(s["game_exe"]) if s["game_exe"] else None
    return [
        {"name": "Game files", "ok": bool(game and game.is_file()),
         "fix": "Choose your copy of the game's executable."},
        {"name": "Liberty engine built", "ok": engine_exe(s).is_file(),
         "fix": "In engines\\vnv: cargo build --release -p victory"},
        {"name": "NVIDIA DLSS files", "ok": STREAMLINE.is_file(),
         "fix": "Optional: engines\\vnv\\target\\release\\victory.exe get-dlss, or set DLSS to off."},
        {"name": "Shaders warmed", "ok": warmed_for(engine_exe(dict(s, build="release"))),
         "fix": "Shaders page: Warm shaders (once after each engine update)."},
        {"name": "25 GB of memory free", "ok": commit is not None and commit >= 25_000,
         "fix": f"{commit} MB free now: close heavy programs before playing."},
    ]


# ---------------------------------------------------------------- saves
def saves_dir(root=ENGINE_DATA):
    """The game's saves folder, if the game has made one."""
    root = Path(root)
    if not root.is_dir():
        return None
    for title in sorted(root.iterdir()):
        if (title / "saves").is_dir():
            return title / "saves"
    return None


def folder_info(folder):
    files = [p for p in Path(folder).rglob("*") if p.is_file()]
    newest = max((p.stat().st_mtime for p in files), default=0)
    return {"files": len(files), "kb": sum(p.stat().st_size for p in files) // 1024, "newest": newest}


def backup_saves(label, saves=None, backups=BACKUPS):
    saves = saves or saves_dir()
    if not saves or not Path(saves).exists():
        return None
    dest = Path(backups) / f"{time.strftime('%Y%m%d_%H%M%S')}_{label}"
    shutil.copytree(saves, dest)
    return dest


def list_backups(backups=BACKUPS):
    b = Path(backups)
    return sorted((p for p in b.iterdir() if p.is_dir()), reverse=True) if b.exists() else []


def restore_saves(name, saves=None, backups=BACKUPS):
    """Puts backup `name` in place of the saves; the current saves are backed up first."""
    saves = Path(saves or saves_dir())
    src = Path(backups) / name
    if not re.fullmatch(r"[A-Za-z0-9_-]+", name) or not src.is_dir():
        raise ValueError(f"no backup named {name}")
    before = backup_saves("before_restore", saves, backups)
    if saves.exists():
        shutil.rmtree(saves)
    shutil.copytree(src, saves)
    return before


# ---------------------------------------------------------------- sessions
RUN_COLUMNS = ["label", "fps", "frame_ms", "fg_shown_fps", "ft_p99", "ft_over250", "min_free_commit_mb", "log"]


def recent_runs(n=20, path=LEDGER):
    try:
        with open(path, encoding="utf-8") as f:
            rows = list(csv.DictReader(f))
    except OSError:
        return []
    return [{k: r.get(k) or "" for k in RUN_COLUMNS} for r in rows[-n:]][::-1]


def state(settings_path=SETTINGS_FILE):
    s = load_settings(settings_path)
    saves = saves_dir()
    return {
        "settings": s,
        "presets": PRESETS,
        "checks": checks(s),
        "memory": memory_mb(),
        "running": running(),
        "saves": dict(folder_info(saves), path=str(saves)) if saves else None,
        "backups": [dict(folder_info(p), name=p.name) for p in list_backups()],
        "warmed": WARM_DONE.stat().st_mtime if WARM_DONE.is_file() else None,
        "warm_current": warmed_for(engine_exe(dict(s, build="release"))),
        "runs": recent_runs(),
    }


# ---------------------------------------------------------------- actions
def pick_game_exe():
    """A Windows file dialog for the game's executable; '' when cancelled."""
    import tkinter as tk
    from tkinter import filedialog
    root = tk.Tk()
    root.withdraw()
    root.attributes("-topmost", True)
    path = filedialog.askopenfilename(title="Choose the game's executable", filetypes=[("Programs", "*.exe")])
    root.destroy()
    return str(Path(path)) if path else ""


def act(action, body, settings_path=SETTINGS_FILE):
    """Runs one action; returns (ok, message)."""
    s = load_settings(settings_path)
    busy = running()
    if action == "settings":
        # The game's executable comes from the file dialog only (pick-game), never from a page.
        change = {k: v for k, v in (body or {}).items() if k != "game_exe"}
        save_settings(dict(s, **change), settings_path)
        return True, "Saved."
    if action == "preset":
        p = PRESETS.get((body or {}).get("name"))
        if not p:
            return False, "No such preset."
        save_settings(dict(s, **p, setup_done=True), settings_path)
        return True, "Set up. Press Play when ready."
    if action == "pick-game":
        path = pick_game_exe()
        if path:
            save_settings(dict(s, game_exe=path), settings_path)
            return True, "Game found."
        return False, "No file chosen."
    if action == "play":
        if busy:
            return False, "A game or a shader warm-up is already running."
        if not s["game_exe"] or not Path(s["game_exe"]).is_file():
            return False, "Choose the game's executable first (Setup)."
        if not engine_exe(s).is_file():
            return False, "The Liberty engine is not built yet."
        subprocess.Popen(play_command(s), creationflags=NEW_CONSOLE, cwd=str(REPO))
        return True, "Starting. The game window opens in about a minute."
    if action == "stop":
        for n in busy:
            subprocess.run(["taskkill", "/IM", n, "/F"], creationflags=NO_WINDOW, capture_output=True)
        return True, "Stopped." if busy else "Nothing was running."
    if action == "warm":
        if busy:
            return False, "Close the game first."
        if not s["game_exe"]:
            return False, "Choose the game's executable first (Setup)."
        subprocess.Popen(preload_command(s), creationflags=NEW_CONSOLE, cwd=str(ENGINE))
        return True, "Warming shaders in the console window."
    if action == "backup":
        dest = backup_saves("manual")
        return (True, f"Backed up as {dest.name}.") if dest else (False, "No saves yet.")
    if action == "restore":
        if busy:
            return False, "Close the game first: it keeps the saves open."
        try:
            before = restore_saves((body or {}).get("name", ""))
        except (ValueError, OSError) as e:
            return False, str(e)
        return True, f"Restored. Your previous saves are kept as {before.name if before else 'nothing (there were none)'}."
    if action == "open":
        what = (body or {}).get("what")
        target = {"runs": RUNS, "backups": BACKUPS, "saves": saves_dir()}.get(what)
        if what == "log":
            logs = sorted(RUNS.glob("*.log"), key=lambda p: p.stat().st_mtime) if RUNS.exists() else []
            target = logs[-1] if logs else None
        if not target:
            return False, "Nothing there yet."
        if Path(target).suffix != ".log":
            Path(target).mkdir(parents=True, exist_ok=True)
        os.startfile(target)
        return True, "Opened."
    return False, f"Unknown action {action}."


# ---------------------------------------------------------------- server
LAST_PING = [0.0]
TYPES = {".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml",
         ".png": "image/png", ".ico": "image/x-icon", ".woff2": "font/woff2", ".json": "application/json"}


class Handler(BaseHTTPRequestHandler):
    settings_path = SETTINGS_FILE
    # A random key made at each start and given to the launcher's window in its address: the API
    # answers only requests that carry it, from this host name. Another page in a browser (even
    # one that re-points its own name at 127.0.0.1) neither knows the key nor sends this Host.
    token = secrets.token_urlsafe(24)

    def trusted(self):
        host = (self.headers.get("Host") or "").split(":")[0]
        if host not in ("127.0.0.1", "localhost"):
            return False
        origin = self.headers.get("Origin")
        if origin and origin.split("//")[-1].split(":")[0] not in ("127.0.0.1", "localhost"):
            return False
        return secrets.compare_digest(self.headers.get("X-Liberty-Token") or "", self.token)

    def log_message(self, *args):
        pass

    def send(self, code, body, kind="application/json"):
        data = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path.startswith("/api/"):
            if not self.trusted():
                return self.send(403, {"ok": False, "message": "Refused."})
            LAST_PING[0] = time.monotonic()
            if self.path == "/api/state":
                return self.send(200, state(self.settings_path))
            return self.send(200, {"ok": True})
        rel = self.path.split("?")[0].lstrip("/") or "index.html"
        f = (WEB / rel).resolve()
        if not str(f).startswith(str(WEB.resolve())) or not f.is_file():
            f = WEB / "index.html"
        if not f.is_file():
            return self.send(404, b"The launcher's page is not built (launcher/web: npm run build).", "text/plain")
        return self.send(200, f.read_bytes(), TYPES.get(f.suffix, "application/octet-stream"))

    def do_POST(self):
        if not self.path.startswith("/api/") or not self.trusted():
            return self.send(403, {"ok": False, "message": "Refused."})
        LAST_PING[0] = time.monotonic()
        length = int(self.headers.get("Content-Length") or 0)
        try:
            body = json.loads(self.rfile.read(length) or b"{}")
        except ValueError:
            body = {}
        ok, message = act(self.path[len("/api/"):], body, self.settings_path)
        return self.send(200 if ok else 400, {"ok": ok, "message": message, "state": state(self.settings_path)})


def open_window(url):
    """An app window of Microsoft Edge (its own profile), else the default browser."""
    for base in (os.environ.get("ProgramFiles(x86)"), os.environ.get("ProgramFiles"), str(LOCAL)):
        edge = Path(base or "") / "Microsoft" / "Edge" / "Application" / "msedge.exe"
        if base and edge.is_file():
            profile = DATA / "window"
            subprocess.Popen([str(edge), f"--app={url}", f"--user-data-dir={profile}", "--window-size=1180,780",
                              "--no-first-run", "--disable-features=Translate"])
            return
    os.startfile(url)


def main(argv=sys.argv[1:]):
    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    url = f"http://127.0.0.1:{server.server_address[1]}/?key={Handler.token}"
    threading.Thread(target=server.serve_forever, daemon=True).start()
    if "--no-window" not in argv:
        open_window(url)
    print(url, flush=True)
    started = time.monotonic()
    # Ends once the page stopped asking (its window closed): it asks every 2 s.
    while True:
        time.sleep(2)
        quiet = time.monotonic() - (LAST_PING[0] or started)
        if quiet > (60 if not LAST_PING[0] else 15):
            break
    server.shutdown()
    return 0


if __name__ == "__main__":
    sys.exit(main())
