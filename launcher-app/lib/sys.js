'use strict';
// Side-effecting helpers (files, processes, hardware). No electron: testable with node alone.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');
const { StringDecoder } = require('node:string_decoder');
const core = require('./core');

const GB = 2 ** 30;
const round1 = (n) => Math.round(n * 10) / 10;
const exists = (p) => { try { fs.accessSync(p); return true; } catch { return false; } };
const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const stamp = (d = new Date()) => {
  const z = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}_${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}`;
};

// ---------------------------------------------------------------- settings file
function readRaw(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}
function loadSettings(file) { return core.clean(readRaw(file)); }
function saveSettings(file, s) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const out = JSON.stringify(core.withUnknown(readRaw(file), core.clean(s)), null, 1);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, out, 'utf8');
  fs.renameSync(tmp, file);
}

// ---------------------------------------------------------------- hardware
function run(file, args, timeout = 15000) {
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, timeout, maxBuffer: 4 << 20, encoding: 'utf8' },
      (err, stdout) => resolve(err ? null : stdout));
  });
}
const HW_PS = `
$ErrorActionPreference = 'SilentlyContinue'
$base = 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}'
$g = @()
foreach ($k in Get-ChildItem $base) {
  if ($k.PSChildName -notmatch '^\\d+$') { continue }
  $p = Get-ItemProperty $k.PSPath
  $v = $p.'HardwareInformation.qwMemorySize'
  if ($v -is [byte[]]) { $b = New-Object byte[] 8; [Array]::Copy($v, $b, [Math]::Min(8, $v.Length)); $v = [BitConverter]::ToUInt64($b, 0) }
  if ($p.DriverDesc) { $g += [pscustomobject]@{ name = [string]$p.DriverDesc; vram = [double]$v } }
}
$os = Get-CimInstance Win32_OperatingSystem
$cpu = (Get-CimInstance Win32_Processor | Select-Object -First 1).Name
[pscustomobject]@{ gpus = @($g); commitTotalKB = [double]$os.TotalVirtualMemorySize; commitFreeKB = [double]$os.FreeVirtualMemory; cpu = [string]$cpu } | ConvertTo-Json -Compress -Depth 4
`;

async function gpuFromSmi() {
  const out = await run('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits'], 10000);
  if (!out) return null;
  const line = out.trim().split(/\r?\n/)[0] || '';
  const i = line.lastIndexOf(',');
  const mib = parseFloat(line.slice(i + 1));
  return i > 0 && Number.isFinite(mib) ? [line.slice(0, i).trim(), Math.trunc(mib) * 2 ** 20] : null;
}

/** GPU, VRAM, RAM, commit, CPU. Read only. Same shape as the Python launcher. */
async function detectHardware() {
  const out = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(HW_PS, 'utf16le').toString('base64')]);
  let j = {};
  try { j = JSON.parse(out); } catch { /* fall back below */ }
  const gpus = (Array.isArray(j.gpus) ? j.gpus : []).filter((g) => g && g.name);
  let [name, vram] = ['unknown GPU', 0];
  if (gpus.length) { const g = gpus.reduce((a, b) => (b.vram > a.vram ? b : a)); [name, vram] = [g.name, g.vram]; }
  if (vram === 0) { const smi = await gpuFromSmi(); if (smi) [name, vram] = smi; }
  const ramFree = os.freemem();
  const cpus = os.cpus();
  return {
    gpu: name, vram_gb: round1(vram / GB),
    cpu: String(j.cpu || cpus[0]?.model || 'unknown CPU').replace(/\s+/g, ' ').trim(),
    threads: cpus.length || os.availableParallelism?.() || 0,
    ram_gb: round1(os.totalmem() / GB), ram_free_gb: round1(ramFree / GB),
    commit_gb: j.commitTotalKB ? round1(j.commitTotalKB * 1024 / GB) : 0,
    // No commit figure (PowerShell failed): free RAM, which is the safe side.
    commit_free_gb: j.commitFreeKB ? round1(j.commitFreeKB * 1024 / GB) : round1(ramFree / GB),
  };
}

// ---------------------------------------------------------------- files
/** Map of relative path -> [size, mtimeNs] for every file under folder. */
async function listing(folder) {
  const out = new Map();
  let ents;
  try { ents = await fsp.readdir(folder, { recursive: true, withFileTypes: true }); } catch { return out; }
  const files = ents.filter((e) => e.isFile());
  for (let i = 0; i < files.length; i += 64) {
    await Promise.all(files.slice(i, i + 64).map(async (e) => {
      const p = path.join(e.parentPath ?? e.path, e.name);
      try { const st = await fsp.stat(p, { bigint: true }); out.set(path.relative(folder, p), [String(st.size), String(st.mtimeNs)]); } catch { /* vanished */ }
    }));
  }
  return out;
}

async function dirSize(folder) {
  let total = 0;
  let ents;
  try { ents = await fsp.readdir(folder, { recursive: true, withFileTypes: true }); } catch { return 0; }
  const files = ents.filter((e) => e.isFile());
  for (let i = 0; i < files.length; i += 128) {
    const sizes = await Promise.all(files.slice(i, i + 128).map((e) => fsp.stat(path.join(e.parentPath ?? e.path, e.name)).then((s) => s.size, () => 0)));
    for (const n of sizes) total += n;
  }
  return total;
}

/** .exe files directly in `folder`: [{name, size}], largest first. */
function listExes(folder) {
  try {
    return fs.readdirSync(folder, { withFileTypes: true })
      .filter((e) => e.isFile() && /\.exe$/i.test(e.name))
      .map((e) => ({ name: e.name, size: fs.statSync(path.join(folder, e.name)).size }))
      .sort((a, b) => b.size - a.size || a.name.localeCompare(b.name));
  } catch { return []; }
}

// ---------------------------------------------------------------- saves
function findSavesDir(data) {
  if (!isDir(data)) return null;
  const subs = fs.readdirSync(data, { withFileTypes: true }).filter((e) => e.isDirectory())
    .map((e) => ({ p: path.join(data, e.name), m: fs.statSync(path.join(data, e.name)).mtimeMs }))
    .sort((a, b) => b.m - a.m);
  return subs.length ? path.join(subs[0].p, 'saves') : null;
}
function saveInfo(folder) {
  let n = 0; let size = 0; let newest = 0;
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) { const st = fs.statSync(p); n++; size += st.size; newest = Math.max(newest, st.mtimeMs); }
    }
  };
  try { walk(folder); } catch { /* missing */ }
  return { files: n, size, newest };
}
function backupSaves(label, saves, backups, st) {
  if (!saves || !isDir(saves)) return null;
  const dest = path.join(backups, `${st || stamp()}_${label}`);
  fs.mkdirSync(backups, { recursive: true });
  fs.cpSync(saves, dest, { recursive: true, errorOnExist: true, force: false });
  return dest;
}
function listBackups(backups) {
  if (!isDir(backups)) return [];
  return fs.readdirSync(backups, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort().reverse();
}
/** Puts backup `src` in place of the saves; the current saves are backed up first. */
function restoreSaves(src, saves, backups) {
  const before = backupSaves('before_restore', saves, backups);
  fs.rmSync(saves, { recursive: true, force: true });
  fs.cpSync(src, saves, { recursive: true });
  return before;
}

/** COPIES older vodka (then larp) data/cache into game\\data, game\\cache when those are empty. Never moves. */
function migrationPending(root) {
  return ['data', 'cache'].some((kind) => {
    const dest = path.join(root, 'game', kind);
    if (isDir(dest) && fs.readdirSync(dest).length) return false;
    return ['vodka', 'larp'].some((old) => { const s = path.join(root, old, kind); return isDir(s) && fs.readdirSync(s).length > 0; });
  });
}
function migrateLegacy(root) {
  const done = [];
  for (const kind of ['data', 'cache']) {
    const dest = path.join(root, 'game', kind);
    if (isDir(dest) && fs.readdirSync(dest).length) continue;
    for (const old of ['vodka', 'larp']) {
      const src = path.join(root, old, kind);
      if (isDir(src) && fs.readdirSync(src).length) {
        fs.cpSync(src, dest, { recursive: true });
        let n = 0; const count = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) e.isDirectory() ? count(path.join(d, e.name)) : n++; };
        count(dest);
        done.push(`copied ${src} -> ${dest} (${n} files); original left in place`);
        break;
      }
    }
  }
  if (done.length) {
    const logs = path.join(root, 'game', 'logs');
    fs.mkdirSync(logs, { recursive: true });
    const t = new Date().toISOString().replace('T', ' ').slice(0, 19);
    fs.appendFileSync(path.join(logs, 'migration.log'), done.map((x) => `${t} ${x}`).join('\n') + '\n');
  }
  return done;
}

const sha256 = (file) => require('node:crypto').createHash('sha256').update(fs.readFileSync(file)).digest('hex');
/**
 * Keeps `dest` (the copy the game reads) in step with the bundled `src` and returns the path to use.
 * A copy the player edited in game is never overwritten; one still as last copied follows `src`.
 */
function syncBundledIni(src, dest) {
  if (!isFile(src)) return src;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const mark = `${dest}.bundled`;
  const sum = sha256(src);
  if (!isFile(dest)) { fs.copyFileSync(src, dest); fs.writeFileSync(mark, sum); return dest; }
  const last = isFile(mark) ? fs.readFileSync(mark, 'utf8') : '';
  if (last !== sum && sha256(dest) === last) { fs.copyFileSync(src, dest); fs.writeFileSync(mark, sum); }
  return dest;
}

function lastLog(logs) {
  if (!isDir(logs)) return null;
  const found = fs.readdirSync(logs).filter((n) => /^liberty-.*\.log$/.test(n))
    .map((n) => ({ n, m: fs.statSync(path.join(logs, n)).mtimeMs })).sort((a, b) => a.m - b.m);
  if (!found.length) return null;
  const file = path.join(logs, found[found.length - 1].n);
  const text = fs.readFileSync(file, 'utf8');
  return { file, text, ...core.parseLogFooter(text), crash: core.crashLine(text) };
}

function tailLines(text, n) { return text.split(/\r?\n/).filter((l, i, a) => l !== '' || i < a.length - 1).slice(-n); }

// ---------------------------------------------------------------- processes
/** Names of liberty.exe processes running, via tasklist. */
async function runningGames() {
  const out = await run('tasklist', ['/FO', 'CSV', '/NH'], 10000);
  return out && /^"liberty\.exe"/im.test(out) ? ['liberty.exe'] : [];
}

function killTree(pid) {
  return new Promise((resolve) => execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => resolve()));
}

/**
 * Runs exe under a memory cap via build/run-capped.ps1. Output lines go to onLine.
 * Returns { child, done } where done resolves { peakGb, exitCode, tail }.
 */
function runCapped({ helper, exe, args, env, cwd, capGb, onLine }) {
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', helper,
    '-CapGB', String(capGb), '-WorkDir', cwd, '-Exe', exe, '-ArgLine', args.map(core.quoteArg).join(' ')],
  { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let tail = [];
  const feed = (line) => { tail.push(line); if (tail.length > 600) tail = tail.slice(-400); onLine?.(line); };
  const pump = (stream) => {
    const dec = new StringDecoder('utf8');
    let rest = '';
    stream.on('data', (b) => {
      rest += dec.write(b);
      const parts = rest.split(/\r?\n|\r(?!\n)/);
      rest = parts.pop();
      parts.forEach(feed);
    });
    stream.on('end', () => { rest += dec.end(); if (rest) feed(rest); });
  };
  pump(child.stdout); pump(child.stderr);
  const done = new Promise((resolve) => {
    child.on('error', (e) => { feed(`could not start the helper: ${e.message}`); resolve({ peakGb: null, exitCode: null, tail: tail.join('\n') }); });
    child.on('close', (code) => {
      const r = core.parseRunResult(tail.join('\n'));
      resolve({ peakGb: r.peakGb, exitCode: r.exitCode ?? code, tail: tail.join('\n') });
    });
  });
  return { child, done };
}

module.exports = {
  GB, stamp, exists, isFile, isDir, readRaw, loadSettings, saveSettings, detectHardware, listing, dirSize, listExes,
  findSavesDir, saveInfo, backupSaves, listBackups, restoreSaves, migrationPending, migrateLegacy, syncBundledIni, lastLog, tailLines,
  runningGames, killTree, runCapped,
};
