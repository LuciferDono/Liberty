"""Liberty launcher: one window for playing, settings, controls, saves and
setup checks. One engine (liberty.exe).

Start it with Liberty.cmd next to this file (pythonw, no console). Python's
standard library only. Settings live in %LOCALAPPDATA%\\Liberty\\launcher.json.
The launcher starts the engine itself: environment switches, a Windows job
object that caps the game's memory, a saves backup before every start and a
before/after listing of the game folder.
"""
import ctypes
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
from ctypes import wintypes
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parent
ENGINE_CANDIDATES = (HERE / "liberty.exe", REPO / "target" / "release" / "liberty.exe")
LOCAL = Path(os.environ.get("LOCALAPPDATA", str(Path.home())))
ROOT = LOCAL / "Liberty"
GAME = ROOT / "game"
CACHE_DIR, DATA_DIR, LOGS = GAME / "cache", GAME / "data", GAME / "logs"
STREAMLINE = ROOT / "runtime" / "streamline"
BACKUPS = ROOT / "backups" / "saves"
SETTINGS_FILE = ROOT / "launcher.json"
BINDINGS_INI = HERE / "controls" / "liberty-bindings.ini"
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)
CREATE_SUSPENDED = 0x4
MIN_CAP_GB = 8

DEFAULTS = {
    "console": "series-s", "res": "1440", "dlss": "quality", "dlss_model": "fast", "framegen": 0,
    "texture_detail": "0", "stream_budget": 2200, "display": "borderless", "skip_intro": False,
    "key_layout": "liberty", "pipelines": "lazy", "workers": 4, "max_memory_gb": 32,
    "keep_free_gb": 8, "fit_screen": True, "game_exe": "", "label": "play", "frame_rate": 30, "timer_check": True,
}
CHOICES = {
    "console": ("series-s", "series-x"), "res": ("1080", "1440", "1080to1440", "4k"),
    "dlss": ("off", "dlaa", "quality", "balanced", "performance"), "dlss_model": ("sharp", "fast"), "framegen": (0, 2, 3, 4),
    "texture_detail": ("0", "1", "2"), "display": ("borderless", "windowed"),
    "key_layout": ("liberty", "engine"), "pipelines": ("lazy", "all"), "frame_rate": (30, 40, 60),
}
RANGES = {"stream_budget": (0, 16000), "workers": (1, 32), "max_memory_gb": (4, 64), "keep_free_gb": (2, 32)}

# Starting points, to be measured: every number the recommendation uses is here.
TUNING = {
    # (VRAM upper bound in GB, exclusive; label; settings)
    "vram_tiers": [
        (7, "under 7 GB", dict(console="series-s", dlss="performance", texture_detail="2", stream_budget=1600)),
        (10, "7 to 9 GB", dict(console="series-s", dlss="quality", texture_detail="0", stream_budget=2200)),
        (16, "10 to 15 GB", dict(console="series-s", dlss="quality", texture_detail="0", stream_budget=3000)),
        (float("inf"), "16 GB or more", dict(console="series-x", dlss="quality", texture_detail="0", stream_budget=0)),
    ],
    # (name contains, frame generation max, frame generation default); first match wins
    "families": [("RTX 50", 4, 3), ("RTX 40", 2, 2), ("RTX 30", 0, 0), ("RTX 20", 0, 0)],
    "dlaa": {"min_vram_gb": 16, "family": "RTX 50", "min_ram_gb": 32},
    # 60 recommended for no card yet: at 60 the GPU device was removed in 2 of 2 runs on
    # an RTX 5060 Laptop (CHANGELOG-LIBERTY.md). Add families here once measured.
    "frame_rate_60": {"min_vram_gb": 12, "families": ()},  # else 30
    "pipelines_all_ram_gb": 64,
    "low_ram_gb": 24,
    "cap_gb": 32, "cap_low_ram_gb": 14,
    "keep_free_gb": 8, "keep_free_low_ram_gb": 4,
}

# Liberty's keys (controls\liberty-bindings.ini, passed as LARP_MNK_BINDINGS).
LARP_KEYS = [
    ("Move", "W A S D"),
    ("Look / aim", "Mouse (1:1)"),
    ("Attack / shoot", "Left mouse, X"),
    ("Aim", "Right mouse, Z"),
    ("Jump / climb", "Space"),
    ("Melee", "B"),
    ("Sprint", "Shift"),
    ("Get in / out, interact", "F, E"),
    ("Crouch", "Ctrl"),
    ("Back", "Backspace"),
    ("Esc", "Back in menus, pause menu in the world"),
    ("Game menu", "P"),
    ("Confirm", "Enter"),
    ("Cover", "Q, middle mouse"),
    ("Weapon wheel", "Tab, mouse wheel"),
    ("Look behind", "C"),
    ("Camera / map", "V, M"),
    ("Focus", "Caps Lock"),
    ("Phone / d-pad", "Arrow keys, T"),
    ("Lockpick, hotwire (right stick)", "Hold Alt or R, move the mouse"),
    ("Driving", "W/S gas and brake, Space handbrake, H headlights, G horn"),
    ("Engine menu", "F10"),
]


# ---------------------------------------------------------------- settings
def clean(raw):
    """Known keys with valid values; anything else falls back to DEFAULTS."""
    s = dict(DEFAULTS)
    for k, v in (raw or {}).items():
        if k not in DEFAULTS:
            continue
        if k in CHOICES:
            if v in CHOICES[k] and not isinstance(v, bool):
                s[k] = v
        elif k in RANGES:
            lo, hi = RANGES[k]
            if isinstance(v, (int, float)) and not isinstance(v, bool) and lo <= v <= hi:
                s[k] = type(DEFAULTS[k])(v)
        elif isinstance(v, type(DEFAULTS[k])):
            s[k] = v
    s["label"] = re.sub(r"[^A-Za-z0-9_-]", "", s["label"])[:24] or "play"
    return s


def load_settings(path=SETTINGS_FILE):
    try:
        return clean(json.loads(Path(path).read_text(encoding="utf-8")))
    except (OSError, ValueError, AttributeError):
        return dict(DEFAULTS)


def save_settings(s, path=SETTINGS_FILE):
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    Path(path).write_text(json.dumps(clean(s), indent=1), encoding="utf-8")


# ---------------------------------------------------------------- hardware
class MemoryStatus(ctypes.Structure):
    _fields_ = [("dwLength", ctypes.c_ulong), ("dwMemoryLoad", ctypes.c_ulong),
                ("ullTotalPhys", ctypes.c_ulonglong), ("ullAvailPhys", ctypes.c_ulonglong),
                ("ullTotalPageFile", ctypes.c_ulonglong), ("ullAvailPageFile", ctypes.c_ulonglong),
                ("ullTotalVirtual", ctypes.c_ulonglong), ("ullAvailVirtual", ctypes.c_ulonglong),
                ("ullAvailExtendedVirtual", ctypes.c_ulonglong)]


def memory_status():
    """GlobalMemoryStatusEx, or None."""
    m = MemoryStatus()
    m.dwLength = ctypes.sizeof(m)
    return m if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(m)) else None


def _gpus_from_registry():
    """[(name, vram bytes)] from the display class key. Read only."""
    import winreg
    base = r"SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}"
    out = []
    try:
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, base) as key:
            i = 0
            while True:
                try:
                    sub = winreg.EnumKey(key, i)
                except OSError:
                    break
                i += 1
                if not sub.isdigit():
                    continue
                try:
                    with winreg.OpenKey(key, sub) as a:
                        name = winreg.QueryValueEx(a, "DriverDesc")[0]
                        try:
                            vram = winreg.QueryValueEx(a, "HardwareInformation.qwMemorySize")[0]
                        except OSError:
                            vram = 0
                except OSError:
                    continue
                if isinstance(vram, (bytes, bytearray)):
                    vram = int.from_bytes(vram[:8], "little")
                out.append((str(name), int(vram)))
    except OSError:
        pass
    return out


def _gpu_from_smi():
    exe = shutil.which("nvidia-smi")
    if not exe:
        return None
    try:
        out = subprocess.run([exe, "--query-gpu=name,memory.total", "--format=csv,noheader,nounits"],
                             capture_output=True, text=True, creationflags=NO_WINDOW, timeout=10).stdout
        name, mib = [x.strip() for x in out.strip().splitlines()[0].rsplit(",", 1)]
        return name, int(float(mib)) << 20
    except (OSError, subprocess.SubprocessError, ValueError, IndexError):
        return None


def _cpu_name():
    import winreg
    try:
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"HARDWARE\DESCRIPTION\System\CentralProcessor\0") as k:
            return " ".join(str(winreg.QueryValueEx(k, "ProcessorNameString")[0]).split())
    except OSError:
        return "unknown CPU"


def detect_hardware():
    """GPU, VRAM, RAM, commit, CPU. Read only."""
    gpus = _gpus_from_registry()
    name, vram = max(gpus, key=lambda g: g[1]) if gpus else ("unknown GPU", 0)
    if vram == 0:
        smi = _gpu_from_smi()
        if smi:
            name, vram = smi
    m = memory_status()
    gb = lambda b: round(b / 2**30, 1)
    return {"gpu": name, "vram_gb": gb(vram), "cpu": _cpu_name(), "threads": os.cpu_count() or 0,
            "ram_gb": gb(m.ullTotalPhys) if m else 0.0, "ram_free_gb": gb(m.ullAvailPhys) if m else 0.0,
            "commit_gb": gb(m.ullTotalPageFile) if m else 0.0, "commit_free_gb": gb(m.ullAvailPageFile) if m else 0.0}


def gpu_family(name):
    """(family, frame generation max, default); family '' when not a supported RTX."""
    for fam, mx, df in TUNING["families"]:
        if fam in name.upper():
            return fam, mx, df
    return "", 0, 0


def fg_choices(hw):
    return [0] + [n for n in (2, 3, 4) if n <= gpu_family(hw["gpu"])[1]]


def recommend(hw):
    """Pure: (settings dict, human reasons) for hardware `hw` (detect_hardware's shape)."""
    t = TUNING
    fam, _, fg = gpu_family(hw["gpu"])
    vram, ram = hw["vram_gb"], round(hw["ram_gb"])  # installed RAM reads a little low
    _, label, tier = next(x for x in t["vram_tiers"] if vram < x[0])
    s, why = dict(tier), [f"{vram:g} GB video memory ({label}): {tier['console']}, texture detail {tier['texture_detail']}, "
                          + (f"streamed textures capped at {tier['stream_budget']} MB." if tier["stream_budget"] else "texture streaming left to the engine.")]
    if fam:
        why.append(f"{hw['gpu']}: DLSS {s['dlss']}" + (f", frame generation {fg}x." if fg else ", no frame generation (not supported on this card)."))
    else:
        s["dlss"] = "off"
        why.append(f"{hw['gpu']}: no NVIDIA RTX, so DLSS and frame generation are off.")
    s["framegen"] = fg
    f60 = t["frame_rate_60"]
    s["frame_rate"] = 60 if fam in f60["families"] and vram >= f60["min_vram_gb"] else 30
    why.append(f"Frame-rate limit {s['frame_rate']} real frames per second"
               + (" (untested on cards like this one; set 30 if the game stops with a GPU error)." if s["frame_rate"] == 60 else "."))
    d = t["dlaa"]
    if fam and vram >= d["min_vram_gb"] and fam == d["family"] and ram >= d["min_ram_gb"]:
        s["dlss"] = "dlaa"
        why.append("Plenty of video memory and RAM on an RTX 50: DLAA (no upscaling).")
    low = ram < t["low_ram_gb"]
    s["pipelines"] = "all" if ram >= t["pipelines_all_ram_gb"] else "lazy"
    s["max_memory_gb"] = t["cap_low_ram_gb"] if low else t["cap_gb"]
    s["keep_free_gb"] = t["keep_free_low_ram_gb"] if low else t["keep_free_gb"]
    why.append(f"{ram} GB RAM: pipelines {s['pipelines']}, game memory cap {s['max_memory_gb']} GB, {s['keep_free_gb']} GB kept free for Windows.")
    return s, why


def memory_cap_gb(setting_gb, commit_free_gb, keep_free_gb):
    """Cap for this start: the setting, lowered so keep_free stays free. None if under MIN_CAP_GB."""
    cap = min(int(setting_gb), int(commit_free_gb) - int(keep_free_gb))
    return cap if cap >= MIN_CAP_GB else None


# ---------------------------------------------------------------- paths and checks
def engine_exe():
    return next((p for p in ENGINE_CANDIDATES if p.exists()), None)


def d3d12_core(exe=None):
    return (exe or ENGINE_CANDIDATES[-1]).parent / "D3D12" / "D3D12Core.dll"


def dlss_available(streamline=None):
    return ((streamline or STREAMLINE) / "sl.interposer.dll").exists()


def find_saves_dir(data=None):
    """<data>\\<title id folder>\\saves; the title id is whichever folder exists. None if there is none."""
    data = Path(data or DATA_DIR)
    if not data.is_dir():
        return None
    subs = sorted((p for p in data.iterdir() if p.is_dir()), key=lambda p: p.stat().st_mtime, reverse=True)
    return subs[0] / "saves" if subs else None


def checks(s, hw):
    """Setup checks: (what, ok, what to do if not)."""
    exe = engine_exe()
    game = Path(s["game_exe"]) if s["game_exe"] else None
    try:
        disk = shutil.disk_usage(LOCAL if LOCAL.exists() else Path.home()).free / 2**30
    except OSError:
        disk = 0.0
    cap = memory_cap_gb(s["max_memory_gb"], hw["commit_free_gb"], s["keep_free_gb"])
    return [
        ("Engine (liberty.exe)", exe is not None, "Not found next to the launcher or in target\\release: build it with cargo build --release, or use the packaged build"),
        ("D3D12 runtime", d3d12_core(exe).exists(), "D3D12\\D3D12Core.dll must sit beside liberty.exe: run scripts\\get-runtimes.ps1 once"),
        ("Streamline / DLSS", dlss_available(), f"sl.interposer.dll not found in {STREAMLINE}: put NVIDIA's Streamline DLLs there, or set DLSS to off"),
        ("Game file chosen", bool(game and game.exists()), "Choose your own game .exe with the button below"),
        (f"Free disk on the data drive, 20 GB+ ({disk:.0f} GB)", disk >= 20, "Free some space: shaders and caches grow there"),
        (f"RAM / commit ({hw['ram_free_gb']:g} GB RAM, {hw['commit_free_gb']:g} GB commit free)", cap is not None,
         f"The game needs a {MIN_CAP_GB} GB+ cap after keeping {s['keep_free_gb']} GB free: close heavy apps"),
    ]


# ---------------------------------------------------------------- launch pieces
UPSCALE = {"dlaa": 1.0, "quality": 0.667, "balanced": 0.58, "performance": 0.5}


# Output sizes the engine takes (LARP_RESOLUTION) for screens that are not 16:9.
# Those sizes start the engine's built-in aspect patches, so the picture fills
# the screen. Widths stay at 1920 or under so the GPU load stays near 1080p.
FIT_SIZES = ((1920, 1200), (1680, 1050), (1280, 800), (3440, 1440))


def fit_resolution(w, h):
    """The size to ask for on a w x h screen, or None when 16:9 (the title's own) fits."""
    if not (w and h) or abs(w / h - 16 / 9) < 0.02:
        return None
    same = [(a, b) for a, b in FIT_SIZES if abs(a / b - w / h) < 0.02 and a <= w]
    small = [x for x in same if x[0] <= 1920]
    pick = max(small or same, default=None)
    return f"{pick[0]}x{pick[1]}" if pick else None


def screen_size():
    """The primary screen's size in pixels (not scaled by Windows' text size)."""
    try:
        class DEVMODE(ctypes.Structure):
            _fields_ = [("n", ctypes.c_wchar * 32), ("v", ctypes.c_ushort * 4), ("f", ctypes.c_ulong),
                        ("u", ctypes.c_byte * 16), ("c", ctypes.c_short * 5), ("fn", ctypes.c_wchar * 32),
                        ("lp", ctypes.c_ushort), ("bpp", ctypes.c_ulong), ("w", ctypes.c_ulong), ("h", ctypes.c_ulong),
                        ("rest", ctypes.c_byte * 64)]
        d = DEVMODE()
        d.v[2] = ctypes.sizeof(DEVMODE)  # dmSize
        if ctypes.windll.user32.EnumDisplaySettingsW(None, -1, ctypes.byref(d)):
            return int(d.w), int(d.h)
    except (OSError, AttributeError):
        pass
    return None


def build_env(s, fg_max=4, screen=None):
    """The LARP_* switches for settings `s`."""
    s = clean(s)
    e = {"LARP_CACHE_DIR": str(CACHE_DIR), "LARP_DATA_DIR": str(DATA_DIR),
         "LARP_PIPELINE_WORKERS": str(s["workers"]), "LARP_DISPLAY_MODE": s["display"],
         "LARP_FRAME_RATE": str(s["frame_rate"]), "LARP_PROMPTS": "auto"}
    if s["timer_check"]:
        e["LARP_TIMER_LOG"] = "1"
    if s["pipelines"] == "lazy":
        e["LARP_LAZY_PIPELINES"] = "1"
    res = {"1080": "1080p", "1440": "1440p", "1080to1440": "1440p", "4k": "4k"}[s["res"]] if s["console"] == "series-x" else None
    if res:  # the output size is chosen for Series X only; Series S keeps the title's own
        e["LARP_RESOLUTION"] = res
    fit = fit_resolution(*screen) if s["fit_screen"] and screen else None
    if fit:
        e["LARP_RESOLUTION"] = fit
    fg = min(s["framegen"], fg_max)
    if s["dlss"] == "off":
        e["LARP_UPSCALER"] = "off"
        fg = 0  # frame generation needs an upscaler
    else:
        e.update(LARP_DLSS_PATH=str(STREAMLINE), LARP_STREAMLINE_DIR=str(STREAMLINE), LARP_UPSCALER="dlss",
                 LARP_UPSCALER_SCALE=str(UPSCALE[s["dlss"]]),
                 # 'sharp' is larp's DLSS model (preset M), 'fast' VODKA's default (K).
                 LARP_DLSS_PRESET="M" if s["dlss_model"] == "sharp" else "K")
    e["LARP_FRAME_GENERATION"] = f"{fg}x" if fg else "off"
    if fg:
        e["LARP_FRAME_GENERATOR"] = "dlss"
    if s["skip_intro"]:
        e["LARP_SKIP_INTRO"] = "1"
    if s["texture_detail"] != "0":
        e["LARP_TEXTURE_DETAIL"] = s["texture_detail"]
    if s["key_layout"] == "liberty":
        e["LARP_MNK_BINDINGS"] = str(BINDINGS_INI)
    shaders = shader_dir()
    if shaders:
        e["LARP_SHADER_REPLACE"] = str(shaders)
    return e


def shader_dir():
    """The compiled replacement shaders: beside the exe (packaged) or the build's target\\shader-replace."""
    exe = engine_exe()
    if not exe:
        return None
    for d in (exe.parent / "shader-replace", exe.parent.parent / "shader-replace"):
        if d.is_dir():
            return d
    return None


def build_args(s):
    s = clean(s)
    a = ["run", s["game_exe"], "--execute", "--console", s["console"]]
    return a + (["--stream-budget", str(s["stream_budget"])] if s["stream_budget"] > 0 else [])


def summary(s, fg_max=4):
    e = build_env(s, fg_max)
    s = clean(s)
    parts = [s["console"].replace("-", " ").title() + (f" at {s['res']}" if s["console"] == "series-x" else "")]
    parts.append("no DLSS" if s["dlss"] == "off" else f"DLSS {s['dlss']}")
    if e["LARP_FRAME_GENERATION"] != "off":
        parts.append(f"frame generation {e['LARP_FRAME_GENERATION']}")
    parts += ["engine keys" if s["key_layout"] == "engine" else "Liberty keys", s["display"],
              f"pipelines {s['pipelines']}", f"memory cap {s['max_memory_gb']} GB"]
    return ", ".join(parts) + "."


def listing(folder):
    """{relative path: (size, mtime_ns)} of every file under folder."""
    out = {}
    for dp, _, files in os.walk(folder):
        for n in files:
            p = os.path.join(dp, n)
            try:
                st = os.stat(p)
            except OSError:
                continue
            out[os.path.relpath(p, folder)] = (st.st_size, st.st_mtime_ns)
    return out


def diff_listing(before, after):
    return ([f"added {k}" for k in sorted(after.keys() - before.keys())]
            + [f"removed {k}" for k in sorted(before.keys() - after.keys())]
            + [f"changed {k}" for k in sorted(k for k in before.keys() & after.keys() if before[k] != after[k])])


def running_games():
    try:
        out = subprocess.run(["tasklist", "/FO", "CSV", "/NH"], capture_output=True, text=True,
                             creationflags=NO_WINDOW, timeout=10).stdout.lower()
    except (OSError, subprocess.SubprocessError):
        return []
    return [n for n in ("liberty.exe",) if f'"{n}"' in out]


# ---------------------------------------------------------------- job object
class _Basic(ctypes.Structure):  # JOBOBJECT_BASIC_LIMIT_INFORMATION, 64 bytes on x64
    _fields_ = [("PerProcessUserTimeLimit", ctypes.c_longlong), ("PerJobUserTimeLimit", ctypes.c_longlong),
                ("LimitFlags", wintypes.DWORD), ("MinimumWorkingSetSize", ctypes.c_size_t),
                ("MaximumWorkingSetSize", ctypes.c_size_t), ("ActiveProcessLimit", wintypes.DWORD),
                ("Affinity", ctypes.c_size_t), ("PriorityClass", wintypes.DWORD), ("SchedulingClass", wintypes.DWORD)]


class _Io(ctypes.Structure):  # IO_COUNTERS, 48 bytes
    _fields_ = [(n, ctypes.c_ulonglong) for n in ("ReadOps", "WriteOps", "OtherOps", "ReadBytes", "WriteBytes", "OtherBytes")]


class _Ext(ctypes.Structure):  # JOBOBJECT_EXTENDED_LIMIT_INFORMATION, 144 bytes on x64
    _fields_ = [("Basic", _Basic), ("Io", _Io), ("ProcessMemoryLimit", ctypes.c_size_t),
                ("JobMemoryLimit", ctypes.c_size_t), ("PeakProcessMemoryUsed", ctypes.c_size_t),
                ("PeakJobMemoryUsed", ctypes.c_size_t)]


JOB_EXTENDED_LIMIT = 9
JOB_LIMIT_JOB_MEMORY = 0x200


def _k32():
    k = ctypes.WinDLL("kernel32", use_last_error=True)
    k.CreateJobObjectW.restype, k.CreateJobObjectW.argtypes = wintypes.HANDLE, [wintypes.LPVOID, wintypes.LPCWSTR]
    k.SetInformationJobObject.argtypes = [wintypes.HANDLE, ctypes.c_int, wintypes.LPVOID, wintypes.DWORD]
    k.QueryInformationJobObject.argtypes = [wintypes.HANDLE, ctypes.c_int, wintypes.LPVOID, wintypes.DWORD, wintypes.LPVOID]
    k.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
    k.CloseHandle.argtypes = [wintypes.HANDLE]
    return k


def create_job(cap_bytes):
    """A job object whose processes may commit at most cap_bytes together. No kill-on-close."""
    k = _k32()
    job = k.CreateJobObjectW(None, None)
    if not job:
        raise ctypes.WinError(ctypes.get_last_error())
    e = _Ext()
    e.Basic.LimitFlags = JOB_LIMIT_JOB_MEMORY
    e.JobMemoryLimit = int(cap_bytes)
    if not k.SetInformationJobObject(job, JOB_EXTENDED_LIMIT, ctypes.byref(e), ctypes.sizeof(e)):
        raise ctypes.WinError(ctypes.get_last_error())
    return job


def job_peak_bytes(job):
    e = _Ext()
    ok = _k32().QueryInformationJobObject(job, JOB_EXTENDED_LIMIT, ctypes.byref(e), ctypes.sizeof(e), None)
    return e.PeakJobMemoryUsed if ok else 0


def start_capped(cmd, cap_bytes, **kw):
    """Starts cmd suspended, puts it in a capped job, resumes it. (Popen, job)."""
    k = _k32()
    job = create_job(cap_bytes)
    kw["creationflags"] = kw.get("creationflags", 0) | CREATE_SUSPENDED | NO_WINDOW
    proc = subprocess.Popen(cmd, **kw)
    try:
        if not k.AssignProcessToJobObject(job, int(proc._handle)):
            raise ctypes.WinError(ctypes.get_last_error())
        nt = ctypes.WinDLL("ntdll")
        nt.NtResumeProcess.argtypes = [wintypes.HANDLE]
        nt.NtResumeProcess(int(proc._handle))
    except Exception:
        proc.kill()
        raise
    return proc, job


class LaunchError(Exception):
    pass


class Run:
    """One game session: the process, its log, and (when done) the result."""
    def __init__(self):
        self.proc = self.log = None
        self.cap_gb = 0
        self.result = None  # set by the watcher thread: dict(peak_gb, code, changed)


def start_game(s, hw):
    """Backs up saves, starts liberty.exe under the memory cap, returns a Run. Raises LaunchError."""
    s = clean(s)
    exe = engine_exe()
    if exe is None:
        raise LaunchError("liberty.exe not found. Check the Setup page.")
    if not d3d12_core(exe).exists():
        raise LaunchError("D3D12\\D3D12Core.dll is missing beside liberty.exe: run scripts\\get-runtimes.ps1 once.")
    game = Path(s["game_exe"]) if s["game_exe"] else None
    if not (game and game.is_file()):
        raise LaunchError("Choose your game file on the Setup page first.")
    if s["dlss"] != "off" and not dlss_available():
        raise LaunchError("NVIDIA Streamline files are missing (sl.interposer.dll): set DLSS to off, or see Setup.")
    if running_games():
        raise LaunchError("liberty.exe is already running.")
    m = memory_status()
    commit_free = (m.ullAvailPageFile / 2**30) if m else hw["commit_free_gb"]
    cap = memory_cap_gb(s["max_memory_gb"], commit_free, s["keep_free_gb"])
    if cap is None:
        raise LaunchError(f"Only {commit_free:.1f} GB of memory is free (need {MIN_CAP_GB} GB plus {s['keep_free_gb']} GB kept for Windows): close something and retry.")
    for d in (CACHE_DIR, DATA_DIR, LOGS):
        d.mkdir(parents=True, exist_ok=True)
    stamp = time.strftime("%Y%m%d_%H%M%S")
    log = LOGS / f"liberty-{stamp}_{s['label']}.log"
    saves = find_saves_dir()
    if saves and saves.exists():
        backup_saves(s["label"], saves, BACKUPS, stamp)
    before = listing(game.parent)
    args = build_args(s)
    what = (f"liberty {' '.join(args)} | res {s['res']}, DLSS {s['dlss']}, frame gen {build_env(s, hw_fg_max(hw))['LARP_FRAME_GENERATION']}, "
            f"pipelines {s['pipelines']}, cap {cap} GB, texture detail {s['texture_detail']}, keys {s['key_layout']}, {s['display']}")
    log.write_text(what + f"\nmemory cap {cap} GB ({commit_free:.0f} GB free at start, {s['keep_free_gb']} GB kept for the PC)\n",
                   encoding="ascii", errors="replace")
    env = dict(os.environ, **build_env(s, hw_fg_max(hw), screen_size()))
    with open(log, "ab") as out:
        try:
            proc, job = start_capped([str(exe)] + args, cap * 2**30, cwd=str(exe.parent), env=env,  # never the game folder
                                     stdout=out, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL)
        except OSError as e:
            raise LaunchError(f"Could not start liberty.exe: {e}")
    run = Run()
    run.proc, run.log, run.cap_gb = proc, log, cap
    threading.Thread(target=_watch, args=(run, job, before, game.parent), daemon=True).start()
    return run


def hw_fg_max(hw):
    return gpu_family(hw["gpu"])[1]


def _watch(run, job, before, game_dir):
    code = run.proc.wait()
    peak = job_peak_bytes(job) / 2**30
    changed = diff_listing(before, listing(game_dir))
    lines = [f"memory: peak {peak:.1f} GB committed of the {run.cap_gb} GB cap", f"exit code {code}"]
    lines.append("game folder unchanged." if not changed else
                 f"WARNING: game folder changed during the run ({len(changed)}): " + "; ".join(changed[:10]))
    with open(run.log, "a", encoding="ascii", errors="replace") as f:
        f.write("\n".join(lines) + "\n")
    _k32().CloseHandle(job)
    run.result = {"peak_gb": round(peak, 1), "code": code, "changed": changed}


def last_run(logs=None):
    """(log path, peak text, exit code text) of the newest session log, or None."""
    logs = Path(logs or LOGS)
    found = sorted(logs.glob("liberty-*.log"), key=lambda p: p.stat().st_mtime) if logs.exists() else []
    if not found:
        return None
    text = found[-1].read_text(encoding="ascii", errors="replace")
    peak = re.search(r"memory: peak ([\d.]+) GB committed of the (\d+) GB cap", text)
    code = re.search(r"exit code (-?\d+)", text)
    return found[-1], (f"peak {peak[1]} GB of the {peak[2]} GB cap" if peak else "still running or ended without a result"), \
        (code[1] if code else "-")


# ---------------------------------------------------------------- saves
def save_info(folder):
    files = [p for p in Path(folder).rglob("*") if p.is_file()]
    return len(files), sum(p.stat().st_size for p in files), max((p.stat().st_mtime for p in files), default=0)


def backup_saves(label, saves, backups=BACKUPS, stamp=None):
    if not Path(saves).exists():
        return None
    dest = Path(backups) / f"{stamp or time.strftime('%Y%m%d_%H%M%S')}_{label}"
    shutil.copytree(saves, dest)
    return dest


def list_backups(backups=BACKUPS):
    b = Path(backups)
    return sorted((p for p in b.iterdir() if p.is_dir()), reverse=True) if b.exists() else []


def restore_saves(src, saves, backups=BACKUPS):
    """Puts backup `src` in place of the saves; the current saves are backed up first."""
    before = backup_saves("before_restore", saves, backups)
    if Path(saves).exists():
        shutil.rmtree(saves)
    shutil.copytree(src, saves)
    return before


# ---------------------------------------------------------------- first-start migration
def migrate_legacy(root=ROOT):
    """If game\\data (or game\\cache) is empty, COPIES the older vodka (then larp) data (cache) in.
    Nothing is moved or deleted. Returns the log lines, also written to game\\logs\\migration.log."""
    root = Path(root)
    done = []
    for kind in ("data", "cache"):
        dest = root / "game" / kind
        if dest.exists() and any(dest.iterdir()):
            continue
        for old in ("vodka", "larp"):
            src = root / old / kind
            if src.is_dir() and any(src.iterdir()):
                shutil.copytree(src, dest, dirs_exist_ok=True)
                done.append(f"copied {src} -> {dest} ({sum(1 for p in dest.rglob('*') if p.is_file())} files); original left in place")
                break
    if done:
        logs = root / "game" / "logs"
        logs.mkdir(parents=True, exist_ok=True)
        with open(logs / "migration.log", "a", encoding="utf-8") as f:
            f.write("\n".join(f"{time.strftime('%Y-%m-%d %H:%M:%S')} {x}" for x in done) + "\n")
    return done


# ---------------------------------------------------------------- window
# Dusk: ink violet ground, one neon-sign pink for actions, sun amber only in
# the skyline. The skyline header is the one loud thing; the rest is quiet.
SKY = ["#21123D", "#3A1856", "#6B2163", "#B23A6E", "#F0687A", "#FFB347"]
INK, PANEL, FIELD, LINE = "#1C1233", "#271A45", "#36255E", "#4A3577"
TEXT, MUTED, NEON, NEON_HOVER = "#F6EEFF", "#B9A8D9", "#FF5C8A", "#FF7EA2"
OK, BAD, SUN, NIGHT = "#6BE3A4", "#FF8A80", "#FFB347", "#140B26"
NAV = ("Play", "Graphics", "Controls", "Saves", "Performance", "Setup")


def mix(a, b, t):
    pa = [int(a[i:i + 2], 16) for i in (1, 3, 5)]
    pb = [int(b[i:i + 2], 16) for i in (1, 3, 5)]
    return "#" + "".join(f"{round(x + (y - x) * t):02x}" for x, y in zip(pa, pb))


def gradient(stops, t):
    t = min(max(t, 0.0), 1.0) * (len(stops) - 1)
    i = min(int(t), len(stops) - 2)
    return mix(stops[i], stops[i + 1], t - i)


def skyline(width, height, k=1.0, quiet=0, seed=7):
    """Buildings as (x0, top, x1) and lit windows as (x, y) for a header of this
    size at scale `k`; towers left of `quiet` stay low (the wordmark sits there).
    A fixed seed: the same skyline every start."""
    import random
    rnd = random.Random(seed)
    buildings, windows, x = [], [], 0
    while x < width:
        w = round(rnd.randint(26, 58) * k)
        tall = 36 if x < quiet else 96
        top = height - round(rnd.randint(18, tall) * k)
        buildings.append((x, top, x + w))
        step_y, step_x = round(11 * k), round(9 * k)
        for wy in range(top + step_y, height - step_y // 2, step_y):
            for wx in range(x + round(6 * k), x + w - round(6 * k), step_x):
                if rnd.random() < 0.16:
                    windows.append((wx, wy))
        x += w + round(rnd.choice((0, 0, 2, 4)) * k)
    return buildings, windows


class App:
    def __init__(self, root, settings_path=SETTINGS_FILE, hw=None):
        import tkinter as tk
        import tkinter.font as tkfont
        from tkinter import ttk
        self.tk, self.ttk, self.root = tk, ttk, root
        families = set(tkfont.families(root))
        self.display = "Bahnschrift SemiBold Condensed" if "Bahnschrift SemiBold Condensed" in families else "Segoe UI Semibold"
        self.heading = "Bahnschrift" if "Bahnschrift" in families else "Segoe UI Semibold"
        self.k = max(root.winfo_fpixels("1i") / 96.0, 1.0)
        self.settings_path = Path(settings_path)
        self.hw = hw or detect_hardware()
        first = not self.settings_path.exists()
        self.s = load_settings(self.settings_path)
        if first:  # first start: the recommended settings
            self.s = clean(dict(self.s, **recommend(self.hw)[0]))
            save_settings(self.s, self.settings_path)
        self.vars, self.run = {}, None
        root.title("Liberty")
        root.configure(bg=INK)
        root.geometry(f"{self.dp(1120)}x{self.dp(760)}")
        root.minsize(self.dp(1040), self.dp(700))
        self.style()
        self.header()
        self.status = tk.StringVar(value="Ready.")
        self.mem = tk.StringVar()
        bar = tk.Frame(root, bg=NIGHT)
        bar.pack(fill="x", side="bottom")
        tk.Label(bar, textvariable=self.status, bg=NIGHT, fg=TEXT, anchor="w", font=("Segoe UI", 9)).pack(side="left", padx=18, pady=7)
        tk.Label(bar, textvariable=self.mem, bg=NIGHT, fg=MUTED, anchor="e", font=("Segoe UI", 9)).pack(side="right", padx=18)
        body = tk.Frame(root, bg=INK)
        body.pack(fill="both", expand=True)
        nav = tk.Frame(body, bg=PANEL, width=self.dp(170))
        nav.pack(side="left", fill="y")
        nav.pack_propagate(False)
        # The pages sit in a notebook with its tabs hidden; the side list picks one.
        self.book = ttk.Notebook(body, style="Pages.TNotebook")
        self.book.pack(side="left", fill="both", expand=True)
        self.pages, self.nav_items = {}, {}
        for name in NAV:
            f = ttk.Frame(self.book, padding=(self.dp(32), self.dp(24), self.dp(24), self.dp(16)))
            self.book.add(f, text=name)
            self.pages[name] = f
        for name in NAV:
            getattr(self, "page_" + name.lower())(self.pages[name])
        for i, name in enumerate(NAV):
            item = tk.Label(nav, text=name, bg=PANEL, fg=MUTED, anchor="w", padx=22, pady=11,
                            font=(self.heading, 12), cursor="hand2", takefocus=1, highlightthickness=1,
                            highlightbackground=PANEL, highlightcolor=NEON)
            item.pack(fill="x", pady=(18 if i == 0 else 0, 0), side="bottom" if name == "Setup" else "top")
            item.bind("<Button-1>", lambda _e, n=name: self.show(n))
            item.bind("<Return>", lambda _e, n=name: self.show(n))
            item.bind("<space>", lambda _e, n=name: self.show(n))
            item.bind("<Enter>", lambda _e, w=item: w.configure(fg=TEXT))
            item.bind("<Leave>", lambda _e, w=item, n=name: w.configure(fg=TEXT if self.current == n else MUTED))
            self.nav_items[name] = item
        self.current = None
        game = self.s["game_exe"]
        self.show("Play" if game and Path(game).exists() else "Setup")
        root.bind("<Destroy>", lambda e: e.widget is root and root.after_cancel(self._tick), add="+")
        self.tick()

    # -- look
    def style(self):
        st = self.ttk.Style(self.root)
        st.theme_use("clam")
        st.configure(".", background=INK, foreground=TEXT, fieldbackground=FIELD, font=("Segoe UI", 10),
                     bordercolor=LINE, lightcolor=FIELD, darkcolor=FIELD, focuscolor=NEON, troughcolor=PANEL)
        st.configure("TFrame", background=INK)
        st.configure("TLabel", background=INK, foreground=TEXT)
        st.configure("Muted.TLabel", foreground=MUTED)
        st.configure("Title.TLabel", font=(self.heading, 20))
        st.configure("Lead.TLabel", font=("Segoe UI", 11), foreground=TEXT)
        st.configure("Box.TLabelframe", background=INK, bordercolor=LINE)
        st.configure("Box.TLabelframe.Label", background=INK, foreground=MUTED)
        st.layout("Pages.TNotebook.Tab", [])
        st.configure("Pages.TNotebook", background=INK, borderwidth=0, tabmargins=0)
        st.configure("TButton", background=FIELD, foreground=TEXT, borderwidth=1, padding=(14, 7))
        st.map("TButton", background=[("disabled", PANEL), ("active", LINE)], foreground=[("disabled", MUTED)])
        st.configure("Play.TButton", background=NEON, foreground=NIGHT, font=(self.display, 22), padding=(54, 12))
        st.map("Play.TButton", background=[("disabled", "#5A2A4A"), ("active", NEON_HOVER)], foreground=[("disabled", MUTED)])
        for w in ("TCombobox", "TSpinbox", "TEntry"):
            st.configure(w, fieldbackground=FIELD, background=FIELD, foreground=TEXT, arrowcolor=TEXT,
                         insertcolor=TEXT, selectbackground=LINE, selectforeground=TEXT, padding=4)
        st.map("TCombobox", fieldbackground=[("readonly", FIELD)], foreground=[("readonly", TEXT)],
               selectbackground=[("readonly", FIELD)], selectforeground=[("readonly", TEXT)])
        for w in ("TCheckbutton", "TRadiobutton"):
            st.configure(w, background=INK, foreground=TEXT, indicatorbackground=FIELD, indicatorforeground=NEON)
            st.map(w, background=[("active", INK)], indicatorbackground=[("selected", FIELD)])
        st.configure("Treeview", background=PANEL, fieldbackground=PANEL, foreground=TEXT, rowheight=self.dp(24), borderwidth=0)
        st.configure("Treeview.Heading", background=FIELD, foreground=MUTED, borderwidth=0, font=("Segoe UI", 9))
        st.map("Treeview", background=[("selected", LINE)], foreground=[("selected", TEXT)])
        st.map("Treeview.Heading", background=[("active", LINE)])
        self.root.option_add("*TCombobox*Listbox.background", FIELD)
        self.root.option_add("*TCombobox*Listbox.foreground", TEXT)
        self.root.option_add("*TCombobox*Listbox.selectBackground", LINE)

    def dp(self, n):
        return round(n * self.k)

    def header(self):
        dp = self.dp
        c = self.tk.Canvas(self.root, height=dp(150), bg=INK, highlightthickness=0)
        c.pack(fill="x")

        def draw(_=None):
            c.delete("all")
            w, h = max(c.winfo_width(), dp(1040)), dp(150)
            for y in range(h):
                c.create_line(0, y, w, y, fill=gradient(SKY, y / h))
            sx = w - dp(200)  # the sun sits low, half behind the towers
            c.create_oval(sx - dp(62), dp(22), sx + dp(62), dp(146), fill=SUN, outline="")
            buildings, windows = skyline(w, h, self.k, quiet=dp(400))
            for x0, top, x1 in buildings:
                c.create_rectangle(x0, top, x1, h, fill=NIGHT, outline="")
            for wx, wy in windows:
                c.create_rectangle(wx, wy, wx + dp(3), wy + dp(4), fill="#FFD27A", outline="")
            c.create_text(dp(30), dp(44), text="Liberty", anchor="w", fill=TEXT, font=(self.display, 40))
            c.create_text(dp(33), dp(84), text="Your own copy, running natively", anchor="w", fill="#FBE3F0",
                          font=("Segoe UI", 11))
        c.bind("<Configure>", draw)
        draw()

    def show(self, name):
        self.current = name
        self.book.select(self.pages[name])
        for n, item in self.nav_items.items():
            on = n == name
            item.configure(bg=INK if on else PANEL, fg=TEXT if on else MUTED,
                           highlightbackground=INK if on else PANEL)
        if name == "Setup":
            self.fill_checks()
        elif name == "Saves":
            self.fill_saves()
        elif name == "Play":
            self.fill_last_run()

    # -- helpers
    def var(self, key, kind):
        v = kind(value=self.s[key])
        v.trace_add("write", lambda *_: self.changed(key, v))
        self.vars[key] = v
        return v

    def changed(self, key, v):
        try:
            value = type(DEFAULTS[key])(v.get())
        except (ValueError, self.tk.TclError):
            return  # half-typed number: wait for the rest
        self.s = clean(dict(self.s, **{key: value}))
        save_settings(self.s, self.settings_path)
        self.refresh_summary()
        if key == "key_layout":
            self.fill_keys()

    def title(self, parent, text, lead=""):
        self.ttk.Label(parent, text=text, style="Title.TLabel").grid(row=0, column=0, columnspan=3, sticky="w")
        if lead:
            self.ttk.Label(parent, text=lead, style="Muted.TLabel", wraplength=self.dp(680), justify="left").grid(
                row=1, column=0, columnspan=3, sticky="w", pady=(4, 18))

    def row(self, parent, r, text, widget, note=""):
        self.ttk.Label(parent, text=text).grid(row=r, column=0, sticky="w", pady=6, padx=(0, 18))
        widget.grid(row=r, column=1, sticky="w", pady=6)
        if note:
            self.ttk.Label(parent, text=note, style="Muted.TLabel", wraplength=self.dp(400), justify="left").grid(
                row=r, column=2, sticky="w", padx=(16, 0))

    def combo(self, parent, key, kind=None, values=None):
        kind = kind or self.tk.StringVar
        return self.ttk.Combobox(parent, textvariable=self.var(key, kind), values=values or CHOICES[key], state="readonly", width=14)

    def spin(self, parent, key, step):
        lo, hi = RANGES[key]
        return self.ttk.Spinbox(parent, textvariable=self.var(key, self.tk.IntVar), from_=lo, to=hi, increment=step, width=10)

    def say(self, text):
        self.status.set(text)

    def apply(self, values):
        self.s = clean(dict(self.s, **values))
        save_settings(self.s, self.settings_path)
        for k in values:
            if k in self.vars:
                self.vars[k].set(self.s[k])  # the controls follow; saving again is harmless
        self.refresh_summary()

    # -- pages
    def page_play(self, f):
        ttk = self.ttk
        self.summary = self.tk.StringVar()
        self.title(f, "Ready to play")
        ttk.Label(f, textvariable=self.summary, style="Lead.TLabel", wraplength=self.dp(680), justify="left").grid(
            row=1, column=0, columnspan=3, sticky="w", pady=(6, 18))
        buttons = ttk.Frame(f)
        buttons.grid(row=2, column=0, columnspan=3, sticky="w")
        self.play_btn = ttk.Button(buttons, text="Play", style="Play.TButton", command=self.play)
        self.play_btn.pack(side="left")
        self.stop_btn = ttk.Button(buttons, text="Stop game", command=self.stop)
        self.stop_btn.pack(side="left", padx=(16, 8))
        ttk.Button(buttons, text="Open last log", command=self.open_last_log).pack(side="left")
        self.last_run = self.tk.StringVar()
        ttk.Label(f, textvariable=self.last_run, style="Muted.TLabel", wraplength=self.dp(680), justify="left").grid(
            row=3, column=0, columnspan=3, sticky="w", pady=(14, 0))
        box = ttk.LabelFrame(f, text="Your PC", style="Box.TLabelframe", padding=(self.dp(14), self.dp(8)))
        box.grid(row=4, column=0, columnspan=3, sticky="we", pady=(18, 0))
        h = self.hw
        recs, _ = recommend(h)
        for i, (k, v) in enumerate((("Graphics card", h["gpu"]), ("Video memory", f"{h['vram_gb']:g} GB"),
                                    ("RAM", f"{h['ram_gb']:g} GB ({h['ram_free_gb']:g} GB free)"),
                                    ("CPU", h["cpu"]), ("Threads", str(h["threads"])),
                                    ("Tier", f"{recs['console'].replace('-', ' ').title()}, texture streaming "
                                             + (f"{recs['stream_budget']} MB" if recs["stream_budget"] else "by the engine")))):
            ttk.Label(box, text=k, style="Muted.TLabel").grid(row=i, column=0, sticky="w", padx=(0, 18))
            ttk.Label(box, text=v).grid(row=i, column=1, sticky="w")
        ttk.Button(box, text="Use recommended", command=self.use_recommended).grid(row=0, column=2, rowspan=2, padx=(40, 0))
        self.reasons = self.tk.StringVar()
        ttk.Label(f, textvariable=self.reasons, style="Muted.TLabel", wraplength=self.dp(700), justify="left").grid(
            row=5, column=0, columnspan=3, sticky="w", pady=(10, 0))
        self.refresh_summary()
        self.fill_last_run()

    def use_recommended(self):
        s, why = recommend(self.hw)
        self.apply(s)
        self.reasons.set("Recommended for this PC (starting points):\n" + "\n".join("- " + w for w in why))
        self.say("Recommended settings applied.")

    def fill_last_run(self):
        if not hasattr(self, "last_run"):
            return
        r = last_run()
        self.last_run.set("No game run yet." if not r else f"Last run: {r[1]}, exit code {r[2]}. Log: {r[0].name}")

    def page_graphics(self, f):
        tk, ttk = self.tk, self.ttk
        self.title(f, "Graphics", "Changes apply the next time you press Play.")
        self.row(f, 2, "Console", self.combo(f, "console"), "Series S draws a lighter scene. Series X is sharper and about 1.5x the work.")
        self.row(f, 3, "Output size", self.combo(f, "res"), "Series X only. 1080to1440 is lighter than 1440.")
        self.row(f, 4, "DLSS", self.combo(f, "dlss"), "NVIDIA upscaling (RTX cards). dlaa is the sharpest and heaviest; performance the lightest.")
        self.row(f, 5, "Frame generation", self.combo(f, "framegen", tk.IntVar, fg_choices(self.hw)),
                 "Frames shown per frame drawn. Needs DLSS. Limited by your card: RTX 40 up to 2x, RTX 50 up to 4x, others none.")
        self.row(f, 10, "Frame-rate limit (real frames)", self.combo(f, "frame_rate", tk.IntVar),
                 "30 is steady. 40/60 are experimental: on an RTX 5060 Laptop (8 GB) 60 gave 22-41 fps in the city and the GPU stopped after 4 min in 2 of 2 runs. Frame generation multiplies on top.")
        self.row(f, 6, "Texture detail", self.combo(f, "texture_detail"), "0 is full detail, 2 the lowest (saves video memory).")
        self.row(f, 7, "Stream budget (MB)", self.spin(f, "stream_budget", 100), "Video memory for streamed textures. 0 lets the engine decide.")
        self.row(f, 8, "Display", self.combo(f, "display"))
        self.row(f, 9, "", ttk.Checkbutton(f, text="Skip the intro movie", variable=self.var("skip_intro", tk.BooleanVar)))
        self.row(f, 11, "", ttk.Checkbutton(f, text="Check game speed (logs whether game time runs at real speed)",
                                            variable=self.var("timer_check", tk.BooleanVar)))
        self.row(f, 12, "DLSS model", self.combo(f, "dlss_model"),
                 "sharp: larp's model (preset M), the crisper picture. fast: VODKA's default (preset K), a little lighter.")

    def page_controls(self, f):
        ttk = self.ttk
        self.title(f, "Controls", "Keyboard and mouse, laid out like the usual PC open-world keys.")
        self.row(f, 2, "Keys", self.combo(f, "key_layout"), "liberty: the layout below. engine: the engine's own defaults.")
        self.keys_tree = ttk.Treeview(f, columns=("key",), show="tree headings", height=len(LARP_KEYS), selectmode="none")
        self.keys_tree.heading("#0", text="Action", anchor="w")
        self.keys_tree.heading("key", text="Key", anchor="w")
        self.keys_tree.column("#0", width=self.dp(240))
        self.keys_tree.column("key", width=self.dp(420))
        self.keys_tree.grid(row=3, column=0, columnspan=3, sticky="w", pady=(12, 0))
        self.fill_keys()

    def fill_keys(self):
        if not hasattr(self, "keys_tree"):
            return
        self.keys_tree.delete(*self.keys_tree.get_children())
        rows = LARP_KEYS if self.s["key_layout"] == "liberty" else [("Engine layout", "the engine's own defaults; F10 opens its menu")]
        for action, key in rows:
            self.keys_tree.insert("", "end", text=action, values=(key,))

    def page_saves(self, f):
        ttk = self.ttk
        self.title(f, "Saves", "The game saves at its own checkpoints and missions, not when you quit. "
                   "Liberty copies your saves before every session.")
        self.saves_info = self.tk.StringVar()
        ttk.Label(f, textvariable=self.saves_info, style="Lead.TLabel").grid(row=2, column=0, sticky="w")
        self.backup_list = ttk.Treeview(f, columns=("files", "newest"), show="tree headings", height=9, selectmode="browse")
        for col, text, w in (("#0", "Backup", 320), ("files", "Files", 70), ("newest", "Newest save inside", 200)):
            self.backup_list.heading(col, text=text, anchor="w")
            self.backup_list.column(col, width=self.dp(w))
        self.backup_list.grid(row=3, column=0, sticky="w", pady=12)
        self.no_backups = ttk.Label(f, text="No backups yet. One is made each time you press Play, or use Back up now.",
                                    style="Muted.TLabel")
        b = ttk.Frame(f)
        b.grid(row=5, column=0, sticky="w")
        ttk.Button(b, text="Back up now", command=self.backup_now).pack(side="left")
        ttk.Button(b, text="Restore selected backup", command=self.restore_selected).pack(side="left", padx=8)
        ttk.Button(b, text="Open saves folder", command=self.open_saves).pack(side="left")
        ttk.Button(b, text="Open backups folder", command=lambda: self.open_folder(BACKUPS)).pack(side="left", padx=8)
        self.fill_saves()

    def fill_saves(self):
        saves = find_saves_dir()
        if saves and saves.exists():
            n, size, newest = save_info(saves)
            when = time.strftime("%d %b %Y, %H:%M", time.localtime(newest)) if newest else "never"
            self.saves_info.set(f"Your saves: {n} files, {max(size // 1024, 1)} KB, last written {when}.")
        else:
            self.saves_info.set("No saves yet. The game makes them at its first checkpoint.")
        self.backup_list.delete(*self.backup_list.get_children())
        backups = list_backups()
        for p in backups:
            n, _, newest = save_info(p)
            self.backup_list.insert("", "end", iid=str(p), text=p.name,
                                    values=(n, time.strftime("%d %b %Y, %H:%M", time.localtime(newest)) if newest else "empty"))
        if backups:
            self.no_backups.grid_remove()
        else:
            self.no_backups.grid(row=4, column=0, sticky="w", pady=(0, 10))

    def page_performance(self, f):
        tk = self.tk
        self.title(f, "Performance", "How much memory the game may take, and how it builds its shaders.")
        self.row(f, 2, "Pipelines", self.combo(f, "pipelines"),
                 "lazy builds only the shader pipelines the game draws (little memory, a hitch the first time). "
                 "all builds the whole list at start: needs a lot of memory (about 64 GB RAM).")
        self.row(f, 3, "Compile workers", self.spin(f, "workers", 1), "Threads that build pipelines. More is faster at first start and uses more memory.")
        self.row(f, 4, "Memory cap (GB)", self.spin(f, "max_memory_gb", 1),
                 "Windows stops the game's own allocations at this size; the rest of the PC keeps its memory.")
        self.row(f, 5, "Keep free (GB)", self.spin(f, "keep_free_gb", 1),
                 f"The cap is lowered at start so this much stays free. The game will not start under {MIN_CAP_GB} GB of cap.")

    def page_setup(self, f):
        ttk = self.ttk
        self.title(f, "Setup", "Liberty checks what it needs. Anything marked needs one step, shown beside it.")
        self.check_box = ttk.Frame(f)
        self.check_box.grid(row=2, column=0, columnspan=3, sticky="w")
        b = ttk.Frame(f)
        b.grid(row=3, column=0, columnspan=3, sticky="w", pady=(18, 0))
        ttk.Button(b, text="Choose game file...", command=self.choose_game).pack(side="left")
        ttk.Button(b, text="Open logs folder", command=lambda: self.open_folder(LOGS)).pack(side="left", padx=8)
        self.game_label = self.tk.StringVar()
        ttk.Label(f, textvariable=self.game_label, style="Muted.TLabel", wraplength=self.dp(700)).grid(
            row=4, column=0, columnspan=3, sticky="w", pady=(10, 0))
        self.fill_checks()

    def fill_checks(self):
        for w in self.check_box.winfo_children():
            w.destroy()
        self.game_label.set("Game file: " + (self.s["game_exe"] or "none chosen yet"))
        for i, (what, ok, fix) in enumerate(checks(self.s, self.hw)):
            self.tk.Label(self.check_box, text="✓" if ok else "✗", fg=OK if ok else BAD, bg=INK,
                          font=("Segoe UI Semibold", 12)).grid(row=i, column=0, padx=(0, 10), pady=3)
            self.ttk.Label(self.check_box, text=what).grid(row=i, column=1, sticky="w")
            if not ok:
                self.ttk.Label(self.check_box, text=fix, style="Muted.TLabel", wraplength=self.dp(520), justify="left").grid(
                    row=i, column=2, sticky="w", padx=16)

    # -- actions
    def refresh_summary(self):
        if hasattr(self, "summary"):
            self.summary.set(summary(self.s, hw_fg_max(self.hw)))

    def choose_game(self):
        from tkinter import filedialog
        p = filedialog.askopenfilename(parent=self.root, title="Choose your game file", filetypes=[("Executable", "*.exe")])
        if p:
            self.s = clean(dict(self.s, game_exe=str(Path(p))))
            save_settings(self.s, self.settings_path)
            self.fill_checks()
            self.say("Game file set.")

    def play(self):
        try:
            self.run = start_game(self.s, self.hw)
        except LaunchError as e:
            self.say(str(e))
            return
        self.play_btn.state(["disabled"])
        self.say(f"Starting. Memory cap {self.run.cap_gb} GB. The game window opens in about a minute.")

    def stop(self):
        if running_games() and self.ask("Stop the game?", "Progress since the game's last checkpoint will be lost."):
            subprocess.run(["taskkill", "/IM", "liberty.exe", "/F"], creationflags=NO_WINDOW, capture_output=True)
            self.say("Game stopped.")

    def backup_now(self):
        saves = find_saves_dir()
        dest = backup_saves("manual", saves) if saves else None
        self.say(f"Backed up to {dest.name}." if dest else "No saves to back up yet.")
        self.fill_saves()

    def restore_selected(self):
        sel, saves = self.backup_list.selection(), find_saves_dir()
        if not sel:
            self.say("Select a backup in the list first.")
        elif saves is None:
            self.say("No saves folder yet: start the game once first.")
        elif running_games():
            self.say("Close the game first: it keeps the saves open.")
        elif self.ask("Restore this backup?", f"{Path(sel[0]).name} will replace your saves. Your current saves are backed up first."):
            before = restore_saves(Path(sel[0]), saves)
            self.say("Restored." + (f" Your previous saves are in {before.name}." if before else ""))
            self.fill_saves()

    def open_saves(self):
        saves = find_saves_dir()
        if saves is None:
            self.say("No saves yet.")
        else:
            self.open_folder(saves)

    def open_last_log(self):
        r = last_run()
        if r:
            os.startfile(r[0])
        else:
            self.say("No session logs yet.")

    def open_folder(self, p):
        Path(p).mkdir(parents=True, exist_ok=True)
        os.startfile(p)

    def ask(self, title, text):
        from tkinter import messagebox
        return messagebox.askokcancel(title, text, parent=self.root)

    def tick(self):
        busy = running_games()
        avail, commit = memory_status(), None
        if avail:
            commit = avail.ullAvailPageFile >> 20
            avail = avail.ullAvailPhys >> 20
        self.mem.set((f"Memory free: {avail:,} MB RAM, {commit:,} MB commit" if avail is not None else "")
                     + ("   Running: liberty.exe" if busy else ""))
        self.play_btn.state(["disabled"] if busy else ["!disabled"])
        self.stop_btn.state(["!disabled"] if busy else ["disabled"])
        if self.run and self.run.result:  # the watcher thread finished
            r, self.run = self.run.result, None
            self.say(f"Game closed: exit code {r['code']}, peak {r['peak_gb']} GB." + (" Game folder changed, see the log." if r["changed"] else ""))
            self.fill_last_run()
        self._tick = self.root.after(2000, self.tick)


def main():
    import tkinter as tk
    try:
        ctypes.windll.shcore.SetProcessDpiAwareness(1)  # crisp text on scaled displays
    except (AttributeError, OSError):
        pass
    migrate_legacy()
    root = tk.Tk()
    App(root)
    root.mainloop()


if __name__ == "__main__":
    sys.exit(main())
