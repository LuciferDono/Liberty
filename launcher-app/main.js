'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, clipboard, session, screen } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const core = require('./lib/core');
const S = require('./lib/sys');

const SMOKE = process.argv.includes('--smoke');
const LOCAL = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
const P = core.makePaths(LOCAL);
const INDEX = path.join(__dirname, 'renderer', 'index.html');

// ---------------------------------------------------------------- where things are
/** Folder the launcher lives in: the portable exe's folder, or this folder in development. */
const appDir = () => process.env.PORTABLE_EXECUTABLE_DIR || (app.isPackaged ? path.dirname(process.execPath) : __dirname);
const resource = (packaged, dev) => (app.isPackaged ? path.join(process.resourcesPath, packaged) : path.join(__dirname, dev));
const HELPER = () => resource('run-capped.ps1', path.join('build', 'run-capped.ps1'));
const BUNDLED_SRC = () => resource(path.join('controls', 'liberty-bindings.ini'), path.join('..', 'launcher', 'controls', 'liberty-bindings.ini'));

/** The bundled bindings file. A portable exe unpacks to a temp folder that vanishes on exit, so the game gets a stable copy. */
function BUNDLED_INI() {
  const src = BUNDLED_SRC();
  if (!app.isPackaged || !S.isFile(src)) return src;
  const dest = path.join(P.ROOT, 'liberty-bindings.default.ini');
  try {
    fs.mkdirSync(P.ROOT, { recursive: true });
    // Keep edits made in game (F10 -> Controls saves this file): copy only when the
    // bundled layout changed since the last copy (a new launcher build ships a new one).
    // File times are no guide: the portable exe unpacks itself afresh at every start.
    const mark = dest + '.bundled';
    const sum = require('crypto').createHash('sha256').update(fs.readFileSync(src)).digest('hex');
    const last = S.isFile(mark) ? fs.readFileSync(mark, 'utf8') : '';
    if (!S.isFile(dest) || last !== sum) { fs.copyFileSync(src, dest); fs.writeFileSync(mark, sum); }
    return dest;
  } catch { return src; }
}

function engineCandidates(s) {
  const a = appDir();
  const list = [];
  if (s.engine_path) list.push(s.engine_path);
  list.push(path.join(a, 'liberty.exe'));
  for (const repo of [path.resolve(a, '..'), path.resolve(a, '..', '..')]) {
    list.push(path.join(repo, 'target', 'release', 'liberty.exe'), path.join(repo, '..', 'target', 'release', 'liberty.exe'));
  }
  return [...new Set(list.map((p) => path.resolve(p)))];
}
const findEngine = (s) => engineCandidates(s).find(S.isFile) || null;
const d3d12Core = (exe) => path.join(path.dirname(exe), 'D3D12', 'D3D12Core.dll');
/** Streamline folder holding sl.interposer.dll: the usual one, else beside the engine. */
function streamlineDir(exe) {
  if (S.isFile(path.join(P.STREAMLINE, 'sl.interposer.dll'))) return P.STREAMLINE;
  if (exe && S.isFile(path.join(path.dirname(exe), 'sl.interposer.dll'))) return path.dirname(exe);
  return null;
}
function shaderDir(exe) {
  if (!exe) return null;
  const d = path.dirname(exe);
  return [path.join(d, 'shader-replace'), path.join(d, '..', 'shader-replace')].map((p) => path.resolve(p)).find(S.isDir) || null;
}
function envFor(s, hw, exe) {
  const sl = streamlineDir(exe);
  return core.buildEnv(s, { fgMax: core.gpuFamily(hw.gpu)[1], paths: { ...P, STREAMLINE: sl || P.STREAMLINE },
    bindings: S.isFile(BUNDLED_INI()) ? BUNDLED_INI() : '', shaderDir: shaderDir(exe), screen: screenPixels() });
}
/** The primary screen in real pixels (Windows' text scaling undone). */
function screenPixels() {
  try { const d = screen.getPrimaryDisplay(); return [Math.round(d.size.width * d.scaleFactor), Math.round(d.size.height * d.scaleFactor)]; } catch { return null; }
}

// ---------------------------------------------------------------- state
let settings = core.clean(null);
let hw = null;
let win = null;
let job = null; // the one running game or shader job
let lastResult = null; // result of the last job in this session

function load() { settings = S.loadSettings(P.SETTINGS_FILE); }
function persist() { settings = core.clean(settings); S.saveSettings(P.SETTINGS_FILE, settings); }
const send = (msg) => { if (win && !win.isDestroyed()) win.webContents.send('evt', msg); };

function checks() {
  const exe = findEngine(settings);
  let disk = 0;
  try { const st = fs.statfsSync(fs.existsSync(LOCAL) ? LOCAL : os.homedir()); disk = (st.bavail * st.bsize) / S.GB; } catch { /* unknown */ }
  const cap = core.memoryCapGb(settings.max_memory_gb, hw.commit_free_gb, settings.keep_free_gb);
  const game = settings.game_exe;
  return [
    ['Engine (liberty.exe)', !!exe, 'Not found beside the launcher or in target\\release. Browse for it, or build it with cargo build --release.'],
    ['D3D12 runtime', !!exe && S.isFile(d3d12Core(exe)), 'D3D12\\D3D12Core.dll must sit beside liberty.exe: run scripts\\get-runtimes.ps1 once.'],
    ['Streamline / DLSS', !!streamlineDir(exe), `sl.interposer.dll not found in ${P.STREAMLINE} or beside the engine: put NVIDIA's Streamline files there, or set DLSS to off.`],
    ['Game file chosen', !!game && S.isFile(game), 'Pick the folder that holds your game dump, then choose its .exe.'],
    [`Free disk on the data drive, 20 GB or more (${disk.toFixed(0)} GB free)`, disk >= 20, 'Free some space: shaders and caches grow there.'],
    [`RAM and commit (${hw.ram_free_gb} GB RAM, ${hw.commit_free_gb} GB commit free)`, cap !== null,
      `The game needs a cap of ${core.MIN_CAP_GB} GB or more after keeping ${settings.keep_free_gb} GB free: close heavy apps.`],
  ].map(([what, ok, fix]) => ({ what, ok, fix }));
}

function lastRun() {
  const r = S.lastLog(P.LOGS);
  if (!r) return null;
  return { file: r.file, peakGb: r.peakGb, capGb: r.capGb, exitCode: r.exitCode, crash: r.crash, when: fs.statSync(r.file).mtimeMs };
}

function gameInfo() {
  const exe = settings.game_exe;
  const folder = exe ? path.dirname(exe) : '';
  return { exe, folder, exes: folder ? S.listExes(folder) : [], name: exe ? path.basename(exe) : '' };
}

function getState() {
  const exe = findEngine(settings);
  const [recSettings, recWhy] = core.recommend(hw);
  return {
    settings, hw, choices: core.CHOICES, ranges: core.RANGES, keys: core.LARP_KEYS, fgChoices: core.fgChoices(hw),
    recommended: { settings: recSettings, why: recWhy }, engine: exe, enginePath: settings.engine_path,
    checks: checks(), game: gameInfo(),
    paths: { logs: P.LOGS, cache: P.CACHE_DIR, backups: P.BACKUPS, root: P.ROOT, settings: P.SETTINGS_FILE },
    cap: core.memoryCapGb(settings.max_memory_gb, hw.commit_free_gb, settings.keep_free_gb),
    summary: core.summary(settings, core.gpuFamily(hw.gpu)[1], { paths: P }), lastRun: lastRun(), lastResult,
    busy: job ? { kind: job.kind, startedAt: job.startedAt, capGb: job.capGb } : null,
    migration: S.migrationPending(P.ROOT),
    bindings: { active: settings.mnk_bindings || BUNDLED_INI(), user: !!settings.mnk_bindings },
    version: app.getVersion(),
  };
}

// ---------------------------------------------------------------- jobs (game, shader preparation)
class UserError extends Error {}

async function commitFree() {
  const fresh = await S.detectHardware();
  hw = fresh;
  return fresh.commit_free_gb;
}

/** Common start-up for both jobs: engine, memory cap, one-at-a-time. Returns {exe, cap, free}. */
async function prepareJob() {
  if (job) throw new UserError('Something is already running. Stop it first.');
  const exe = findEngine(settings);
  if (!exe) throw new UserError('liberty.exe not found. Check the System page.');
  if (!S.isFile(d3d12Core(exe))) throw new UserError('D3D12\\D3D12Core.dll is missing beside liberty.exe: run scripts\\get-runtimes.ps1 once.');
  const game = settings.game_exe;
  if (!(game && S.isFile(game))) throw new UserError('Choose your game folder and file on the System page first.');
  if ((await S.runningGames()).length) throw new UserError('liberty.exe is already running.');
  const free = await commitFree();
  const cap = core.memoryCapGb(settings.max_memory_gb, free, settings.keep_free_gb);
  if (cap === null) throw new UserError(`Only ${free.toFixed(1)} GB of memory is free (need ${core.MIN_CAP_GB} GB plus ${settings.keep_free_gb} GB kept for Windows). Close something and retry.`);
  for (const d of [P.CACHE_DIR, P.DATA_DIR, P.LOGS]) fs.mkdirSync(d, { recursive: true });
  return { exe, cap, free, game };
}

function startJob(kind, o) {
  const log = path.join(P.LOGS, `${o.logName}.log`);
  fs.writeFileSync(log, o.header, 'latin1');
  const out = fs.openSync(log, 'a');
  let pending = [];
  const flush = setInterval(() => { if (pending.length) { send({ type: 'log', kind, lines: pending }); pending = []; } }, 150);
  let closed = false;
  const r = S.runCapped({
    helper: HELPER(), exe: o.exe, args: o.args, env: o.env, cwd: path.dirname(o.exe), capGb: o.cap,
    onLine: (line) => {
      if (!closed) fs.writeSync(out, `${line}\n`);
      pending.push(line);
      if (kind === 'shaders') { const p = core.parseProgress(line); if (p) send({ type: 'progress', ...p }); }
    },
  });
  job = { kind, child: r.child, startedAt: Date.now(), capGb: o.cap, log };
  send({ type: 'state', busy: { kind, startedAt: job.startedAt, capGb: o.cap } });
  r.done.then(async (res) => {
    clearInterval(flush);
    const changed = o.before ? core.diffListing(o.before, await S.listing(o.folder)) : null;
    const lines = [`memory: peak ${res.peakGb ?? '?'} GB committed of the ${o.cap} GB cap`, `exit code ${res.exitCode}`];
    if (changed) lines.push(changed.length ? `WARNING: game folder changed during the run (${changed.length}): ${changed.slice(0, 10).join('; ')}` : 'game folder unchanged.');
    fs.writeSync(out, lines.join('\n') + '\n'); closed = true; fs.closeSync(out);
    const result = { kind, peakGb: res.peakGb, capGb: o.cap, exitCode: res.exitCode, changed, crash: core.crashLine(res.tail), log, cancelled: !!job?.cancelled };
    result.text = core.runStatusText(result);
    lastResult = result;
    job = null;
    send({ type: 'log', kind, lines: pending });
    send({ type: 'done', result, cacheBytes: kind === 'shaders' ? await S.dirSize(P.CACHE_DIR) : undefined });
  });
}

async function playStart() {
  const { exe, cap, free, game } = await prepareJob();
  const s = settings;
  if (s.dlss !== 'off' && !streamlineDir(exe)) throw new UserError('NVIDIA Streamline files are missing (sl.interposer.dll): set DLSS to off, or see the System page.');
  const st = S.stamp();
  const saves = S.findSavesDir(P.DATA_DIR);
  if (saves && S.isDir(saves)) S.backupSaves(s.label, saves, P.BACKUPS, st);
  const folder = path.dirname(game);
  const before = await S.listing(folder);
  const args = core.buildArgs(s);
  const env = { ...process.env, ...envFor(s, hw, exe) };
  const header = `liberty ${args.join(' ')} | res ${s.res}, DLSS ${s.dlss}, frame gen ${env.LARP_FRAME_GENERATION}, pipelines ${s.pipelines}, cap ${cap} GB, ` +
    `texture detail ${s.texture_detail}, keys ${s.key_layout}, ${s.display}\nmemory cap ${cap} GB (${free.toFixed(0)} GB free at start, ${s.keep_free_gb} GB kept for the PC)\n`;
  startJob('game', { exe, args, env, cap, before, folder, header, logName: `liberty-${st}_${s.label}` });
  return { cap };
}

async function shadersStart() {
  const { exe, cap, free, game } = await prepareJob();
  const s = settings;
  const args = core.buildPrepareArgs(s, path.dirname(game));
  const env = { ...process.env, LARP_CACHE_DIR: P.CACHE_DIR, LARP_PIPELINE_WORKERS: String(s.workers) };
  const sd = shaderDir(exe);
  if (sd) env.LARP_SHADER_REPLACE = sd;
  const header = `liberty ${args.join(' ')}\nmemory cap ${cap} GB (${free.toFixed(0)} GB free at start)\n`;
  startJob('shaders', { exe, args, env, cap, header, logName: `prepare-${S.stamp()}` });
  return { cap };
}

async function stopJob() {
  if (!job) return false;
  const { response } = await dialog.showMessageBox(win, { type: 'warning', buttons: ['Stop', 'Keep running'], defaultId: 1, cancelId: 1,
    message: job.kind === 'game' ? 'Stop the game?' : 'Cancel shader preparation?',
    detail: job.kind === 'game' ? 'Progress since the last checkpoint will be lost.' : 'Shaders already prepared stay in the cache.' });
  if (response !== 0 || !job) return false;
  job.cancelled = true;
  await S.killTree(job.child.pid);
  return true;
}

// ---------------------------------------------------------------- ipc
const ok = (v) => ({ ok: true, ...v });
const fail = (e) => ({ ok: false, error: e instanceof UserError ? e.message : `Unexpected error: ${e?.message || e}` });
const PATH_KEYS = new Set(['game_exe', 'engine_path', 'mnk_bindings', 'input_script']); // set only through dialogs in main

function handle(channel, fn) {
  ipcMain.handle(channel, async (e, ...args) => {
    // Only our own page may call in.
    if (!win || e.sender !== win.webContents || !e.senderFrame || e.senderFrame.url !== win.webContents.getURL() || !e.senderFrame.url.startsWith('file://')) return fail(new UserError('Blocked.'));
    try { return await fn(...args); } catch (err) { return fail(err); }
  });
}
const plain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isStr = (v, max = 4096) => typeof v === 'string' && v.length <= max && !v.includes('\0');
const FOLDERS = { logs: () => P.LOGS, cache: () => P.CACHE_DIR, backups: () => P.BACKUPS, saves: () => S.findSavesDir(P.DATA_DIR) };

function openFolder(which) {
  const get = FOLDERS[which];
  if (!get) throw new UserError('Unknown folder.');
  const p = get();
  if (!p) throw new UserError('No saves yet. The game makes them at its first checkpoint.');
  fs.mkdirSync(p, { recursive: true });
  return shell.openPath(p);
}
const notepad = (file) => spawn('notepad.exe', [file], { detached: true, stdio: 'ignore', windowsHide: false }).unref();

function registerIpc() {
  handle('state:get', () => ok({ state: getState() }));
  handle('hw:detect', async () => { hw = await S.detectHardware(); return ok({ state: getState() }); });
  handle('settings:set', (patch) => {
    if (!plain(patch)) throw new UserError('Bad request.');
    const keys = Object.keys(patch);
    if (keys.length > 40 || keys.some((k) => !Object.hasOwn(core.DEFAULTS, k) || PATH_KEYS.has(k))) throw new UserError('Bad setting.');
    settings = core.clean({ ...settings, ...patch });
    persist();
    return ok({ state: getState() });
  });
  handle('settings:recommend', () => {
    const [rec, why] = core.recommend(hw);
    settings = core.clean({ ...settings, ...rec }); persist();
    return ok({ state: getState(), why });
  });
  handle('settings:reset', async () => {
    const { response } = await dialog.showMessageBox(win, { type: 'question', buttons: ['Reset', 'Cancel'], defaultId: 1, cancelId: 1,
      message: 'Reset all settings to defaults?', detail: 'Your game file and engine choices are kept.' });
    if (response !== 0) return ok({ state: getState(), cancelled: true });
    const keep = { game_exe: settings.game_exe, engine_path: settings.engine_path };
    settings = core.clean(keep); persist();
    return ok({ state: getState() });
  });

  handle('setup:pickFolder', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Choose the folder with your game dump', properties: ['openDirectory'] });
    if (r.canceled || !r.filePaths[0]) return ok({ state: getState(), cancelled: true });
    const folder = r.filePaths[0];
    const exes = S.listExes(folder);
    if (!exes.length) throw new UserError('No .exe files in that folder.');
    settings.game_exe = path.join(folder, exes[0].name); persist(); // the largest is preselected
    return ok({ state: getState() });
  });
  handle('setup:setExe', (name) => {
    if (!isStr(name, 260) || name !== path.basename(name)) throw new UserError('Bad file name.');
    const folder = gameInfo().folder;
    if (!folder || !S.listExes(folder).some((e) => e.name === name)) throw new UserError('That file is not in the chosen folder.');
    settings.game_exe = path.join(folder, name); persist();
    return ok({ state: getState() });
  });
  handle('setup:browseEngine', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Find liberty.exe', properties: ['openFile'], filters: [{ name: 'Executable', extensions: ['exe'] }] });
    if (r.canceled || !r.filePaths[0]) return ok({ state: getState(), cancelled: true });
    if (!S.isFile(r.filePaths[0])) throw new UserError('Not a file.');
    settings.engine_path = r.filePaths[0]; persist();
    return ok({ state: getState() });
  });
  handle('setup:migrate', () => { const done = S.migrateLegacy(P.ROOT); return ok({ done, state: getState() }); });

  handle('play:start', () => playStart().then((r) => ok(r)));
  handle('job:stop', async () => ok({ stopped: await stopJob() }));
  handle('shaders:start', () => shadersStart().then((r) => ok(r)));
  handle('shaders:cacheSize', async () => ok({ bytes: await S.dirSize(P.CACHE_DIR), pipelines: await S.dirSize(P.PIPELINES) }));
  handle('shaders:clearPipelines', async () => {
    if (job) throw new UserError('Stop the running job first.');
    const target = path.resolve(P.PIPELINES);
    if (target !== path.resolve(LOCAL, 'Liberty', 'game', 'cache', 'pipelines')) throw new UserError('Unexpected path.');
    const bytes = await S.dirSize(target);
    const { response } = await dialog.showMessageBox(win, { type: 'warning', buttons: ['Delete', 'Cancel'], defaultId: 1, cancelId: 1,
      message: 'Clear the pipeline cache?', detail: `${target}\n${(bytes / S.GB).toFixed(2)} GB will be deleted. The game rebuilds pipelines as it draws them. The shader cache and your saves are not touched.` });
    if (response !== 0) return ok({ cancelled: true });
    fs.rmSync(target, { recursive: true, force: true });
    return ok({ freedBytes: bytes });
  });

  handle('controls:openIni', () => { const f = settings.mnk_bindings || BUNDLED_INI(); if (!S.isFile(f)) throw new UserError('Bindings file not found.'); notepad(f); return ok({}); });
  handle('controls:userCopy', () => {
    const dest = path.join(P.ROOT, 'liberty-bindings.ini');
    fs.mkdirSync(P.ROOT, { recursive: true });
    if (!S.isFile(dest)) fs.copyFileSync(BUNDLED_INI(), dest); // never overwrites an edited copy
    settings.mnk_bindings = dest; persist();
    return ok({ state: getState(), file: dest });
  });
  handle('controls:useBundled', () => { settings.mnk_bindings = ''; persist(); return ok({ state: getState() }); });

  handle('saves:list', () => {
    const saves = S.findSavesDir(P.DATA_DIR);
    const info = saves && S.isDir(saves) ? S.saveInfo(saves) : null;
    const backups = S.listBackups(P.BACKUPS).map((name) => ({ name, ...S.saveInfo(path.join(P.BACKUPS, name)) }));
    return ok({ info, backups });
  });
  handle('saves:backup', () => {
    const saves = S.findSavesDir(P.DATA_DIR);
    const dest = saves ? S.backupSaves('manual', saves, P.BACKUPS) : null;
    return ok({ name: dest ? path.basename(dest) : null });
  });
  handle('saves:restore', async (name) => {
    if (!isStr(name, 200) || !S.listBackups(P.BACKUPS).includes(name)) throw new UserError('Select a backup from the list.');
    const saves = S.findSavesDir(P.DATA_DIR);
    if (!saves) throw new UserError('No saves folder yet: start the game once first.');
    if (job || (await S.runningGames()).length) throw new UserError('Close the game first: it keeps the saves open.');
    const { response } = await dialog.showMessageBox(win, { type: 'warning', buttons: ['Restore', 'Cancel'], defaultId: 1, cancelId: 1,
      message: 'Restore this backup?', detail: `${name} will replace your saves. Your current saves are backed up first.` });
    if (response !== 0) return ok({ cancelled: true });
    const before = S.restoreSaves(path.join(P.BACKUPS, name), saves, P.BACKUPS);
    return ok({ before: before ? path.basename(before) : null });
  });
  handle('folder:open', async (which) => { if (!isStr(which, 20)) throw new UserError('Bad request.'); const err = await openFolder(which); if (err) throw new UserError(err); return ok({}); });
  handle('log:openLast', () => { const r = S.lastLog(P.LOGS); if (!r) throw new UserError('No session logs yet.'); notepad(r.file); return ok({}); });

  handle('dev:pickInputScript', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Choose an input script', properties: ['openFile'] });
    if (r.canceled || !r.filePaths[0]) return ok({ state: getState(), cancelled: true });
    settings.input_script = r.filePaths[0]; persist();
    return ok({ state: getState() });
  });
  handle('dev:clearInputScript', () => { settings.input_script = ''; persist(); return ok({ state: getState() }); });
  handle('dev:preview', () => {
    const exe = findEngine(settings) || 'liberty.exe';
    const full = envFor(settings, hw, exe);
    const gen = envFor({ ...settings, dev_show: false }, hw, exe);
    const args = core.buildArgs(settings);
    const lines = [`cwd  ${path.dirname(exe)}`, `cmd  ${[exe, ...args].map(core.quoteArg).join(' ')}`, '', 'env (added to the inherited environment):',
      ...Object.keys(full).sort().map((k) => `  ${k}=${full[k]}${k in gen && gen[k] === full[k] ? '' : '   [developer]'}`)];
    return ok({ text: lines.join('\n') });
  });
  handle('dev:copyDiagnostics', () => {
    const r = S.lastLog(P.LOGS);
    const text = ['Liberty launcher diagnostics', `launcher ${app.getVersion()}  electron ${process.versions.electron}  ${os.release()}`, '',
      'Hardware', JSON.stringify(hw, null, 1), '', 'Settings', JSON.stringify(settings, null, 1), '',
      `Last log${r ? ` (${r.file}), last 80 lines` : ''}`, r ? S.tailLines(r.text, 80).join('\n') : 'none'].join('\n');
    clipboard.writeText(text);
    return ok({ lines: text.split('\n').length });
  });
}

// ---------------------------------------------------------------- window
function createWindow() {
  win = new BrowserWindow({
    width: 1100, height: 720, minWidth: 900, minHeight: 600, backgroundColor: '#0d0a13', title: 'Liberty', icon: path.join(__dirname, 'renderer', 'logo.png'), show: false, autoHideMenuBar: true, resizable: true, maximizable: true, fullscreenable: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true,
      webSecurity: true, allowRunningInsecureContent: false, spellcheck: false },
  });
  win.removeMenu();
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.on('will-attach-webview', (e) => e.preventDefault());
  // No menu means no built-in F11: toggle full screen here. Maximize, resize and full screen are all free (no fixed ratio or size).
  win.webContents.on('before-input-event', (e, i) => { if (i.type === 'keyDown' && i.key === 'F11') { win.setFullScreen(!win.isFullScreen()); e.preventDefault(); } });
  win.once('ready-to-show', () => win.show());
  win.on('close', (e) => { if (job) { e.preventDefault(); dialog.showMessageBox(win, { type: 'info', message: 'A job is still running.', detail: 'Stop it first, then close the launcher.' }); } });
  win.loadFile(INDEX);
}

async function smoke() {
  hw = await S.detectHardware();
  load();
  const exe = findEngine(settings);
  const [rec, why] = core.recommend(hw);
  const out = {
    launcher: app.getVersion(), electron: process.versions.electron, hardware: hw,
    settings_file: P.SETTINGS_FILE, settings_exist: S.isFile(P.SETTINGS_FILE), settings,
    engine: exe, helper: HELPER(), helper_found: S.isFile(HELPER()), bindings: BUNDLED_INI(), bindings_found: S.isFile(BUNDLED_INI()),
    recommended: rec, why, cap_gb: core.memoryCapGb(settings.max_memory_gb, hw.commit_free_gb, settings.keep_free_gb),
    env: envFor(settings, hw, exe), args: core.buildArgs(settings),
  };
  const text = JSON.stringify(out, null, 1) + '\n';
  const i = process.argv.findIndex((a) => a.startsWith('--smoke-out='));
  if (i >= 0) fs.writeFileSync(process.argv[i].slice('--smoke-out='.length), text);
  else fs.writeSync(1, text);
  app.exit(0);
}

if (SMOKE) {
  app.whenReady().then(smoke).catch((e) => { fs.writeSync(2, `${e?.stack || e}\n`); app.exit(1); });
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(async () => {
    session.defaultSession.setPermissionRequestHandler((_wc, _p, cb) => cb(false));
    registerIpc();
    hw = await S.detectHardware();
    const first = !S.isFile(P.SETTINGS_FILE);
    load();
    if (first) { settings = core.clean({ ...settings, ...core.recommend(hw)[0] }); persist(); } // first start: the recommended settings
    createWindow();
  });
  app.on('window-all-closed', () => app.quit());
}
