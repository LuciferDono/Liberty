'use strict';
// Pure logic, ported from launcher/liberty_launcher.py. No electron, no I/O.
const path = require('node:path');

const MIN_CAP_GB = 8;

const DEFAULTS = {
  console: 'series-s', res: '1440', dlss: 'quality', dlss_model: 'fast', framegen: 0,
  ray_tracing: 'on', sharp_textures: true, texture_detail: '0', stream_budget: 2200, display: 'borderless', skip_intro: false,
  key_layout: 'liberty', pipelines: 'lazy', workers: 4, max_memory_gb: 32,
  keep_free_gb: 8, fit_screen: false, game_exe: '', label: 'play', frame_rate: 30, timer_check: true,
  // New in the Electron launcher (the Python launcher ignores these).
  engine_path: '', prompts: 'auto', mnk_bindings: '', prepare_mode: 'fast',
  dev_show: false, dred: false, card_times: false, rust_log: '', card_budget: 0,
  input_script: '', dev_env: {}, extra_args: '',
};
const CHOICES = {
  console: ['series-s', 'series-x'], res: ['1080', '1440', '4k'],
  dlss: ['off', 'dlaa', 'quality', 'balanced', 'performance'], dlss_model: ['sharp', 'fast'],
  framegen: [0, 2, 3, 4], ray_tracing: ['on', 'off'], texture_detail: ['0', '1', '2'], display: ['borderless', 'windowed'],
  key_layout: ['liberty', 'engine'], pipelines: ['lazy', 'all'], frame_rate: [30, 40, 60],
  prompts: ['auto', 'keys', 'xbox', 'playstation'], prepare_mode: ['fast', 'balanced', 'full'],
  rust_log: ['', 'error', 'warn', 'info', 'debug', 'trace'],
};
const RANGES = {
  stream_budget: [0, 16000], workers: [1, 32], max_memory_gb: [4, 64], keep_free_gb: [2, 32],
  card_budget: [0, 262144],
};
const ENV_NAME = /^[A-Z0-9_]{1,64}$/;

// Starting points, to be measured: every number the recommendation uses is here.
const TUNING = {
  // [VRAM upper bound in GB (exclusive), label, settings]
  vram_tiers: [
    [7, 'under 7 GB', { console: 'series-s', dlss: 'performance', texture_detail: '2', stream_budget: 1600 }],
    [10, '7 to 9 GB', { console: 'series-s', dlss: 'quality', texture_detail: '0', stream_budget: 2200 }],
    [16, '10 to 15 GB', { console: 'series-s', dlss: 'quality', texture_detail: '0', stream_budget: 3000 }],
    [Infinity, '16 GB or more', { console: 'series-x', dlss: 'quality', texture_detail: '0', stream_budget: 0 }],
  ],
  // [name contains, frame generation max, frame generation default]; first match wins
  families: [['RTX 50', 4, 3], ['RTX 40', 2, 2], ['RTX 30', 0, 0], ['RTX 20', 0, 0]],
  dlaa: { min_vram_gb: 16, family: 'RTX 50', min_ram_gb: 32 },
  // 60 recommended for no card yet: at 60 the GPU device was removed in 2 of 2 runs on
  // an RTX 5060 Laptop. Add families here once measured.
  frame_rate_60: { min_vram_gb: 12, families: [] }, // else 30
  pipelines_all_ram_gb: 64,
  low_ram_gb: 24,
  cap_gb: 32, cap_low_ram_gb: 14,
  keep_free_gb: 8, keep_free_low_ram_gb: 4,
};

// Liberty's keys (controls/liberty-bindings.ini, passed as LARP_MNK_BINDINGS).
const LARP_KEYS = [
  ['Move', 'W A S D'],
  ['Look', 'Mouse'],
  ['Attack / shoot', 'Left mouse'],
  ['Aim', 'Right mouse'],
  ['Sprint', 'Shift'],
  ['Interact', 'E'],
  ['Jump / climb', 'Space'],
  ['Melee', 'X'],
  ['Get in / out of a vehicle', 'F'],
  ['Reload', 'Mouse4 (side button)'],
  ['Cover', 'Q'],
  ['Weapon wheel', 'Tab'],
  ['Camera', 'V'],
  ['Crouch / stealth', 'Ctrl'],
  ['Look behind', 'C, middle mouse'],
  ['Game menu', 'P'],
  ['Esc', 'Back in menus, pause menu in the world'],
  ['Accept / back in menus', 'Enter / Backspace'],
  ['Phone / d-pad', 'Arrow keys'],
  ['Lockpick, hotwire (right stick)', 'Hold Alt, move the mouse'],
  ['Driving', 'W/S gas and brake, Space handbrake, H headlights, N horn'],
  ['Engine menu', 'F10'],
];

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// ---------------------------------------------------------------- settings
/** Known keys with valid values; anything else falls back to DEFAULTS. */
function clean(raw) {
  const s = { ...DEFAULTS, dev_env: {} };
  if (isObj(raw)) {
    if (raw.res === '1080to1440') raw = { ...raw, res: '1440' }; // an option this launcher no longer has
    for (const [k, v] of Object.entries(raw)) {
      if (!Object.hasOwn(DEFAULTS, k)) continue;
      if (Object.hasOwn(CHOICES, k)) {
        if (CHOICES[k].includes(v)) s[k] = v;
      } else if (Object.hasOwn(RANGES, k)) {
        const [lo, hi] = RANGES[k];
        if (isNum(v) && v >= lo && v <= hi) s[k] = Math.trunc(v);
      } else if (k === 'dev_env') {
        if (isObj(v)) {
          const e = {};
          for (const [n, val] of Object.entries(v)) {
            if (ENV_NAME.test(n) && typeof val === 'string' && val.length <= 2048 && !val.includes('\0')) e[n] = val;
          }
          s[k] = e;
        }
      } else if (k === 'extra_args') {
        if (typeof v === 'string' && v.length <= 500 && !/[\x00-\x1f]/.test(v)) s[k] = v;
      } else if (typeof v === typeof DEFAULTS[k]) {
        s[k] = v;
      }
    }
  }
  s.label = (s.label.replace(/[^A-Za-z0-9_-]/g, '')).slice(0, 24) || 'play';
  return s;
}

/** Cleaned settings plus any keys of `raw` this launcher does not know (kept as they were). */
function withUnknown(raw, cleaned) {
  const extra = {};
  if (isObj(raw)) for (const [k, v] of Object.entries(raw)) if (!Object.hasOwn(DEFAULTS, k)) extra[k] = v;
  return { ...extra, ...cleaned };
}

// ---------------------------------------------------------------- hardware
function gpuFamily(name) {
  const up = String(name).toUpperCase();
  for (const [fam, mx, df] of TUNING.families) if (up.includes(fam)) return [fam, mx, df];
  return ['', 0, 0];
}

function fgChoices(hw) {
  const mx = gpuFamily(hw.gpu)[1];
  return [0, ...[2, 3, 4].filter((n) => n <= mx)];
}

const fmtG = (n) => String(Number(n.toFixed(6))); // Python's {:g} for the values used here

/** Pure: [settings, reasons] for hardware `hw` ({gpu, vram_gb, ram_gb, ...}). */
function recommend(hw) {
  const t = TUNING;
  const [fam, , fg] = gpuFamily(hw.gpu);
  const vram = hw.vram_gb;
  const ram = Math.round(hw.ram_gb); // installed RAM reads a little low
  const [, label, tier] = t.vram_tiers.find((x) => vram < x[0]);
  const s = { ...tier };
  const why = [`${fmtG(vram)} GB video memory (${label}): ${tier.console}, texture detail ${tier.texture_detail}, ` +
    (tier.stream_budget ? `streamed textures capped at ${tier.stream_budget} MB.` : 'texture streaming left to the engine.')];
  if (fam) {
    why.push(`${hw.gpu}: DLSS ${s.dlss}` + (fg ? `, frame generation ${fg}x.` : ', no frame generation (not supported on this card).'));
  } else {
    s.dlss = 'off';
    why.push(`${hw.gpu}: no NVIDIA RTX, so DLSS and frame generation are off.`);
  }
  s.framegen = fg;
  // Fitting a 16:10 or 21:9 screen renders a wider picture: only for cards with room for it (an 8 GB card
  // went from 30 fps and no crash to 23-28 fps and a GPU removal within 2.5 minutes with it on).
  s.fit_screen = vram >= 12;
  // On <12 GB VRAM cards, turning off ray tracing cuts GPU time ~40% (21.3 ms / ~44 real fps on RTX 5060 Laptop),
  // making a smooth 40 real fps target achievable with headroom.
  s.ray_tracing = vram < 12 ? 'off' : 'on';
  const f60 = t.frame_rate_60;
  s.frame_rate = f60.families.includes(fam) && vram >= f60.min_vram_gb ? 60 : (s.ray_tracing === 'off' && vram >= 7 ? 40 : 30);
  why.push(s.ray_tracing === 'off'
    ? `Ray tracing off for ${fmtG(vram)} GB VRAM: ~40% faster GPU, targeting ${s.frame_rate} real fps.`
    : `Ray tracing on, frame-rate limit ${s.frame_rate} real frames per second.`);
  const d = t.dlaa;
  if (fam && vram >= d.min_vram_gb && fam === d.family && ram >= d.min_ram_gb) {
    s.dlss = 'dlaa';
    why.push('Plenty of video memory and RAM on an RTX 50: DLAA (no upscaling).');
  }
  const low = ram < t.low_ram_gb;
  s.pipelines = ram >= t.pipelines_all_ram_gb ? 'all' : 'lazy';
  s.max_memory_gb = low ? t.cap_low_ram_gb : t.cap_gb;
  s.keep_free_gb = low ? t.keep_free_low_ram_gb : t.keep_free_gb;
  why.push(`${ram} GB RAM: pipelines ${s.pipelines}, game memory cap ${s.max_memory_gb} GB, ${s.keep_free_gb} GB kept free for Windows.`);
  return [s, why];
}

/** Cap for this start: the setting, lowered so keep_free stays free. null if under MIN_CAP_GB. */
function memoryCapGb(settingGb, commitFreeGb, keepFreeGb) {
  const cap = Math.min(Math.trunc(settingGb), Math.trunc(commitFreeGb) - Math.trunc(keepFreeGb));
  return cap >= MIN_CAP_GB ? cap : null;
}

// ---------------------------------------------------------------- paths
function makePaths(localAppData) {
  const root = path.join(localAppData, 'Liberty');
  const game = path.join(root, 'game');
  return {
    ROOT: root, GAME: game, CACHE_DIR: path.join(game, 'cache'), DATA_DIR: path.join(game, 'data'),
    LOGS: path.join(game, 'logs'), STREAMLINE: path.join(root, 'runtime', 'streamline'),
    BACKUPS: path.join(root, 'backups', 'saves'), SETTINGS_FILE: path.join(root, 'launcher.json'),
    PIPELINES: path.join(game, 'cache', 'pipelines'),
  };
}

// ---------------------------------------------------------------- launch pieces
const UPSCALE = { dlaa: 1.0, quality: 0.667, balanced: 0.58, performance: 0.5 };
const RES = { 1080: '1080p', 1440: '1440p', '4k': '4k' };
// Python's str(float): 1.0 prints as "1.0".
const pyFloat = (n) => (Number.isInteger(n) ? n.toFixed(1) : String(n));

/**
 * The LARP_* switches for settings `s`.
 * o: { fgMax = 4, paths, bindings (bundled ini path), shaderDir }
 */
// Output sizes the engine takes (LARP_RESOLUTION) for screens that are not 16:9.
// Those sizes start the engine's built-in aspect patches, so the picture fills
// the screen. Widths stay at 1920 or under so the GPU load stays near 1080p.
const FIT_SIZES = [[1920, 1200], [1680, 1050], [1280, 800], [3440, 1440]];

/** The size to ask for on a w x h screen (real pixels), or null when 16:9 (the title's own) fits. */
function fitResolution(w, h) {
  if (!(w > 0 && h > 0) || Math.abs(w / h - 16 / 9) < 0.02) return null;
  const same = FIT_SIZES.filter(([a, b]) => Math.abs(a / b - w / h) < 0.02 && a <= w);
  const small = same.filter(([a]) => a <= 1920);
  const pool = small.length ? small : same;
  if (!pool.length) return null;
  const [a, b] = pool.reduce((m, x) => (x[0] > m[0] ? x : m));
  return `${a}x${b}`;
}

function buildEnv(s, o = {}) {
  const fgMax = o.fgMax ?? 4;
  const P = o.paths || {}; // summary() needs no paths
  s = clean(s);
  const e = {
    LARP_CACHE_DIR: P.CACHE_DIR, LARP_DATA_DIR: P.DATA_DIR, LARP_PIPELINE_WORKERS: String(s.workers),
    LARP_DISPLAY_MODE: s.display, LARP_FRAME_RATE: String(s.frame_rate), LARP_PROMPTS: s.prompts,
  };
  if (s.timer_check) e.LARP_TIMER_LOG = '1';
  if (s.pipelines === 'lazy') e.LARP_LAZY_PIPELINES = '1';
  if (s.console === 'series-x') e.LARP_RESOLUTION = RES[s.res]; // Series S keeps the title's own
  const fit = s.fit_screen && o.screen ? fitResolution(o.screen[0], o.screen[1]) : null;
  if (fit) e.LARP_RESOLUTION = fit; // fill a 16:10 or 21:9 screen
  let fg = Math.min(s.framegen, fgMax);
  if (s.dlss === 'off') {
    e.LARP_UPSCALER = 'off';
    fg = 0; // frame generation needs an upscaler
  } else {
    Object.assign(e, {
      LARP_DLSS_PATH: P.STREAMLINE, LARP_STREAMLINE_DIR: P.STREAMLINE, LARP_UPSCALER: 'dlss',
      LARP_UPSCALER_SCALE: pyFloat(UPSCALE[s.dlss]),
      // 'sharp' is larp's DLSS model (preset M), 'fast' VODKA's default (K).
      LARP_DLSS_PRESET: s.dlss_model === 'sharp' ? 'M' : 'K',
    });
  }
  e.LARP_FRAME_GENERATION = fg ? `${fg}x` : 'off';
  if (fg) e.LARP_FRAME_GENERATOR = 'dlss';
  if (s.skip_intro) e.LARP_SKIP_INTRO = '1';
  if (s.ray_tracing === 'off') e.LARP_RT = 'off';
  if (s.sharp_textures && s.dlss !== 'off') e.LARP_MIP_BIAS = 'auto';
  if (s.texture_detail !== '0') e.LARP_TEXTURE_DETAIL = s.texture_detail;
  if (s.key_layout === 'liberty') {
    const b = s.mnk_bindings || o.bindings;
    if (b) e.LARP_MNK_BINDINGS = b;
  }
  if (o.shaderDir) e.LARP_SHADER_REPLACE = o.shaderDir;
  if (s.dev_show) { // developer options count only while their page is switched on
    if (s.dred) e.LARP_D3D12_DRED = '1';
    if (s.card_times) e.LARP_CARD_TIMES = '1';
    if (s.rust_log) e.RUST_LOG = s.rust_log;
    if (s.input_script) e.LARP_INPUT_SCRIPT = s.input_script;
    Object.assign(e, s.dev_env); // the free editor overrides everything generated above
  }
  return e;
}

/** Splits extra CLI args on spaces; double quotes group. */
function splitArgs(str) {
  const out = [];
  const re = /"([^"]*)"|(\S+)/g;
  let m;
  while ((m = re.exec(str || ''))) out.push(m[1] ?? m[2]);
  return out;
}

function buildArgs(s) {
  s = clean(s);
  const a = ['run', s.game_exe, '--execute', '--console', s.console];
  if (s.stream_budget > 0) a.push('--stream-budget', String(s.stream_budget));
  if (s.dev_show) {
    if (s.card_budget > 0) a.push('--card-budget', String(s.card_budget));
    a.push(...splitArgs(s.extra_args));
  }
  return a;
}

/** Arguments for `liberty.exe prepare-shaders` (never run against a game folder from tests). */
function buildPrepareArgs(s, gameFolder) {
  s = clean(s);
  return ['prepare-shaders', gameFolder, '--prepare-mode', s.prepare_mode, '--jobs', String(s.workers)];
}

function summary(s, fgMax = 4, o = {}) {
  const e = buildEnv(s, { ...o, fgMax });
  s = clean(s);
  const title = s.console.replace('-', ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  const parts = [title + (s.console === 'series-x' ? ` at ${s.res}` : '')];
  parts.push(s.dlss === 'off' ? 'no DLSS' : `DLSS ${s.dlss}`);
  if (e.LARP_FRAME_GENERATION !== 'off') parts.push(`frame generation ${e.LARP_FRAME_GENERATION}`);
  if (s.ray_tracing === 'off') parts.push('RT off');
  if (s.frame_rate !== 30) parts.push(`${s.frame_rate} fps`);
  parts.push(s.key_layout === 'engine' ? 'engine keys' : 'Liberty keys', s.display,
    `pipelines ${s.pipelines}`, `memory cap ${s.max_memory_gb} GB`);
  return parts.join(', ') + '.';
}

// ---------------------------------------------------------------- listings
/** a, b: Map or object of relative path -> [size, mtimeNs]; "added/removed/changed" lines. */
function diffListing(before, after) {
  const A = before instanceof Map ? before : new Map(Object.entries(before));
  const B = after instanceof Map ? after : new Map(Object.entries(after));
  const sorted = (xs) => xs.sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
  return [
    ...sorted([...B.keys()].filter((k) => !A.has(k))).map((k) => `added ${k}`),
    ...sorted([...A.keys()].filter((k) => !B.has(k))).map((k) => `removed ${k}`),
    ...sorted([...A.keys()].filter((k) => B.has(k) && String(A.get(k)) !== String(B.get(k)))).map((k) => `changed ${k}`),
  ];
}

// ---------------------------------------------------------------- output parsing
/** "PROGRESS 120/4000" -> {done, total}, else null. */
function parseProgress(line) {
  const m = /^PROGRESS (\d+)\/(\d+)\s*$/.exec(line);
  return m ? { done: Number(m[1]), total: Number(m[2]) } : null;
}

/** Last peak=/exit= lines of a helper run. */
function parseRunResult(text) {
  const peak = [...String(text).matchAll(/^peak=([\d.]+)\s*$/gm)].pop();
  const code = [...String(text).matchAll(/^exit=(-?\d+)\s*$/gm)].pop();
  return { peakGb: peak ? Number(peak[1]) : null, exitCode: code ? Number(code[1]) : null };
}

const CRASH_RE = /(panic|fatal|unhandled|access violation|exception|device (was )?removed|DXGI_ERROR|crash)/i;
/** First line that looks like a crash, or ''. */
function crashLine(text) {
  return String(text).split(/\r?\n/).find((l) => CRASH_RE.test(l))?.trim().slice(0, 240) ?? '';
}

/** Parses a launcher log's footer; null fields when the run has no result yet. */
function parseLogFooter(text) {
  const peak = /memory: peak ([\d.]+) GB committed of the (\d+) GB cap/.exec(text);
  const code = /exit code (-?\d+)/.exec(text);
  return { peakGb: peak ? Number(peak[1]) : null, capGb: peak ? Number(peak[2]) : null, exitCode: code ? Number(code[1]) : null };
}

function runStatusText(r) {
  const parts = [];
  if (r.peakGb != null) parts.push(`Peak ${r.peakGb} GB${r.capGb ? ` of ${r.capGb} GB cap` : ''}.`);
  parts.push(`Exit ${r.exitCode ?? 'unknown'}.`);
  if (r.changed) parts.push(r.changed.length ? `Game folder changed (${r.changed.length}): ${r.changed.slice(0, 5).join('; ')}.` : 'Game folder unchanged.');
  return parts.join(' ');
}

/** Quote one argument for a Windows command line (CommandLineToArgvW rules). */
function quoteArg(a) {
  if (a !== '' && !/[\s"]/.test(a)) return a;
  let out = '"';
  let bs = 0;
  for (const c of a) {
    if (c === '\\') { bs++; continue; }
    if (c === '"') out += '\\'.repeat(bs * 2 + 1) + '"';
    else out += '\\'.repeat(bs) + c;
    bs = 0;
  }
  return out + '\\'.repeat(bs * 2) + '"';
}

module.exports = {
  MIN_CAP_GB, DEFAULTS, CHOICES, RANGES, TUNING, LARP_KEYS, ENV_NAME, UPSCALE,
  clean, withUnknown, gpuFamily, fgChoices, recommend, memoryCapGb, makePaths,
  buildEnv, fitResolution, buildArgs, buildPrepareArgs, splitArgs, summary, diffListing,
  parseProgress, parseRunResult, crashLine, parseLogFooter, runStatusText, quoteArg,
};
