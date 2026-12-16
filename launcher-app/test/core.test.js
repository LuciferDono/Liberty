'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const L = require('../lib/core');

const P = L.makePaths('C:\\Users\\t\\AppData\\Local');
const BIND = 'C:\\x\\controls\\liberty-bindings.ini';
const env = (s, fgMax = 4) => L.buildEnv(s, { fgMax, paths: P, bindings: BIND });
const hw = (gpu, vram, ram) => ({ gpu, vram_gb: vram, ram_gb: ram, ram_free_gb: ram / 2, commit_gb: ram * 2, commit_free_gb: ram, cpu: 't', threads: 8 });
const rec = (gpu, vram, ram) => L.recommend(hw(gpu, vram, ram));

test('settings fall back on bad values', () => {
  const s = L.clean({ console: 'series-z', framegen: 7, stream_budget: 99999, workers: 8, old_key: 1,
    label: 'my run!/..', skip_intro: 'yes', engine: 'vnv', dlss: 'balanced', display: true });
  assert.equal(s.console, 'series-s'); assert.equal(s.framegen, 0); assert.equal(s.stream_budget, 2200);
  assert.equal(s.workers, 8); assert.equal(s.dlss, 'balanced'); assert.equal(s.display, 'borderless');
  assert.equal(s.label, 'myrun'); assert.equal(s.skip_intro, false);
  assert.ok(!('engine' in s) && !('old_key' in s));
  assert.deepEqual(L.clean(null), L.DEFAULTS);
  assert.equal(L.clean({ framegen: true }).framegen, 0);
  assert.deepEqual(L.clean([1, 2]), L.DEFAULTS);
  assert.equal(L.clean({ workers: true }).workers, 4);
  assert.equal(L.clean({ stream_budget: 2200.9 }).stream_budget, 2200);
  assert.equal(L.clean({ label: '' }).label, 'play');
  assert.equal(L.clean({ label: 'a'.repeat(40) }).label.length, 24);
});

test('new keys validate; unknown keys are kept on save', () => {
  const s = L.clean({ prompts: 'sony', rust_log: 'info', card_budget: -1, dev_env: { LARP_X: '1', bad: '2', A_B: 3 }, extra_args: 'a\nb' });
  assert.equal(s.prompts, 'auto'); assert.equal(s.rust_log, 'info'); assert.equal(s.card_budget, 0);
  assert.deepEqual(s.dev_env, { LARP_X: '1' }); assert.equal(s.extra_args, '');
  const raw = { console: 'series-x', engine: 'vodka', panel: true };
  const out = L.withUnknown(raw, L.clean(raw));
  assert.equal(out.engine, 'vodka'); assert.equal(out.panel, true); assert.equal(out.console, 'series-x');
  assert.ok(L.ENV_NAME.test('LARP_A1') && !L.ENV_NAME.test('larp') && !L.ENV_NAME.test('A=B') && !L.ENV_NAME.test('A'.repeat(65)));
});

test('recommend', () => {
  let [s, why] = rec('NVIDIA GeForce RTX 2060', 6, 16);
  assert.deepEqual([s.console, s.dlss, s.texture_detail, s.stream_budget, s.framegen], ['series-s', 'performance', '2', 1600, 0]);
  assert.deepEqual([s.pipelines, s.max_memory_gb, s.keep_free_gb], ['lazy', 14, 4]); assert.ok(why.length);
  [s] = rec('NVIDIA GeForce RTX 3060', 12, 16);
  assert.deepEqual([s.console, s.dlss, s.texture_detail, s.stream_budget, s.framegen], ['series-s', 'quality', '0', 3000, 0]);
  [s] = rec('NVIDIA GeForce RTX 4060 Laptop GPU', 8, 16);
  assert.deepEqual([s.dlss, s.stream_budget, s.framegen, s.max_memory_gb], ['quality', 2200, 2, 14]);
  [s] = rec('NVIDIA GeForce RTX 5060 Laptop GPU', 8, 32);
  assert.deepEqual([s.console, s.dlss, s.stream_budget, s.framegen], ['series-s', 'quality', 2200, 3]);
  assert.deepEqual([s.pipelines, s.max_memory_gb, s.keep_free_gb], ['lazy', 32, 8]);
  [s] = rec('NVIDIA GeForce RTX 4090', 24, 64);
  assert.deepEqual([s.console, s.dlss, s.stream_budget, s.framegen, s.pipelines], ['series-x', 'quality', 0, 2, 'all']);
  [s] = rec('AMD Radeon RX 7800 XT', 16, 32);
  assert.deepEqual([s.console, s.dlss, s.stream_budget, s.framegen], ['series-x', 'off', 0, 0]);
  [s] = rec('NVIDIA GeForce RTX 5080', 16, 31.7); // 32 GB of RAM reads a little low
  assert.equal(s.dlss, 'dlaa'); assert.equal(s.framegen, 3);
  assert.equal(rec('NVIDIA GeForce RTX 5080', 16, 16)[0].dlss, 'quality');
  const fr = [['RTX 2060', 6], ['RTX 4060', 8], ['RTX 4070', 12], ['RTX 3080', 12], ['RTX 5090', 32], ['RX 7900', 20]].map(([g, v]) => rec(g, v, 32)[0].frame_rate);
  assert.deepEqual(fr, [30, 40, 30, 30, 30, 30]);
  assert.equal(rec('NVIDIA GeForce RTX 5060 Laptop GPU', 8, 32)[0].ray_tracing, 'off');
  assert.equal(rec('NVIDIA GeForce RTX 4090', 24, 64)[0].ray_tracing, 'on');
  assert.equal(L.clean({ frame_rate: 45 }).frame_rate, 30); assert.equal(L.clean({ frame_rate: 60 }).frame_rate, 60);
  assert.equal(rec('Intel(R) UHD Graphics', 1, 16)[0].dlss, 'off');
  assert.deepEqual(L.fgChoices(hw('RTX 4060', 8, 16)), [0, 2]);
  assert.deepEqual(L.fgChoices(hw('RTX 5070', 12, 32)), [0, 2, 3, 4]);
  assert.deepEqual(L.fgChoices(hw('RTX 3060', 12, 16)), [0]);
  assert.deepEqual(L.clean(s), L.clean(L.clean(s)));
  assert.ok(Object.keys(s).every((k) => k in L.DEFAULTS));
  assert.deepEqual(L.gpuFamily('GeForce RTX 4070 Ti'), ['RTX 40', 2, 2]); assert.deepEqual(L.gpuFamily('Radeon'), ['', 0, 0]);
  assert.match(rec('NVIDIA GeForce RTX 4060', 8, 16)[1][0], /^8 GB video memory \(7 to 9 GB\): series-s, texture detail 0, streamed textures capped at 2200 MB\.$/);
});

test('env and args', () => {
  const s = { ...L.DEFAULTS, game_exe: 'G:\\x\\game.exe', console: 'series-x', res: '1440', dlss: 'dlaa', framegen: 4,
    texture_detail: '2', skip_intro: true, display: 'windowed', workers: 6, stream_budget: 3000 };
  const e = env(s);
  assert.equal(e.LARP_RESOLUTION, '1440p'); assert.equal(e.LARP_UPSCALER, 'dlss'); assert.equal(e.LARP_UPSCALER_SCALE, '1.0');
  assert.equal(e.LARP_FRAME_GENERATION, '4x'); assert.equal(e.LARP_FRAME_GENERATOR, 'dlss');
  assert.equal(e.LARP_DISPLAY_MODE, 'windowed'); assert.equal(e.LARP_PIPELINE_WORKERS, '6'); assert.equal(e.LARP_LAZY_PIPELINES, '1');
  assert.equal(e.LARP_SKIP_INTRO, '1'); assert.equal(e.LARP_TEXTURE_DETAIL, '2');
  assert.equal(e.LARP_STREAMLINE_DIR, P.STREAMLINE); assert.equal(e.LARP_DLSS_PATH, P.STREAMLINE);
  assert.equal(path.win32.basename(e.LARP_MNK_BINDINGS), 'liberty-bindings.ini'); assert.ok(!('LARP_CONTROLS_INI' in e));
  assert.equal(e.LARP_FRAME_RATE, '30'); assert.equal(e.LARP_TIMER_LOG, '1'); assert.equal(e.LARP_PROMPTS, 'auto');
  assert.deepEqual(['quality', 'balanced', 'performance'].map((d) => env({ ...s, dlss: d }).LARP_UPSCALER_SCALE), ['0.667', '0.58', '0.5']);
  assert.equal(env({ ...s, frame_rate: 60 }).LARP_FRAME_RATE, '60'); assert.ok(!('LARP_TIMER_LOG' in env({ ...s, timer_check: false })));
  assert.equal(env({ ...s, ray_tracing: 'off' }).LARP_RT, 'off'); assert.ok(!('LARP_RT' in env({ ...s, ray_tracing: 'on' })));
  assert.equal(env({ ...s, sharp_textures: true, dlss: 'quality' }).LARP_MIP_BIAS, 'auto');
  assert.ok(!('LARP_MIP_BIAS' in env({ ...s, sharp_textures: false, dlss: 'quality' })));
  assert.equal(env(s, 2).LARP_FRAME_GENERATION, '2x'); // limited by the card
  assert.equal(env({ ...s, dlss_model: 'sharp' }).LARP_DLSS_PRESET, 'M'); assert.equal(e.LARP_DLSS_PRESET, 'K'); // K by default: smoother
  const off = env({ ...s, dlss: 'off', key_layout: 'engine', pipelines: 'all', console: 'series-s', texture_detail: '0' });
  assert.equal(off.LARP_UPSCALER, 'off'); assert.equal(off.LARP_FRAME_GENERATION, 'off'); assert.ok(!('LARP_FRAME_GENERATOR' in off));
  for (const k of ['LARP_DLSS_PATH', 'LARP_MNK_BINDINGS', 'LARP_LAZY_PIPELINES', 'LARP_RESOLUTION', 'LARP_TEXTURE_DETAIL']) assert.ok(!(k in off), k);
  assert.deepEqual(L.buildArgs(s), ['run', 'G:\\x\\game.exe', '--execute', '--console', 'series-x', '--stream-budget', '3000']);
  assert.ok(!L.buildArgs({ ...s, stream_budget: 0 }).includes('--stream-budget'));
  assert.equal(env({ ...s, prompts: 'playstation' }).LARP_PROMPTS, 'playstation');
  assert.equal(env({ ...s, mnk_bindings: 'C:\\u\\my.ini' }).LARP_MNK_BINDINGS, 'C:\\u\\my.ini');
  assert.equal(L.buildEnv(s, { paths: P, shaderDir: 'D:\\sr' }).LARP_SHADER_REPLACE, 'D:\\sr');
});

test('developer options apply only while switched on, and override', () => {
  const s = { ...L.DEFAULTS, game_exe: 'g.exe', dred: true, card_times: true, rust_log: 'debug', input_script: 'C:\\i.txt',
    card_budget: 6000, extra_args: 'a "b c"', dev_env: { LARP_FRAME_RATE: '15', MY_VAR: 'x' } };
  const hidden = env(s);
  assert.ok(!('LARP_D3D12_DRED' in hidden) && !('RUST_LOG' in hidden) && hidden.LARP_FRAME_RATE === '30');
  assert.ok(!L.buildArgs(s).includes('--card-budget'));
  const on = env({ ...s, dev_show: true });
  assert.equal(on.LARP_D3D12_DRED, '1'); assert.equal(on.LARP_CARD_TIMES, '1'); assert.equal(on.RUST_LOG, 'debug');
  assert.equal(on.LARP_INPUT_SCRIPT, 'C:\\i.txt'); assert.equal(on.LARP_FRAME_RATE, '15'); assert.equal(on.MY_VAR, 'x');
  assert.deepEqual(L.buildArgs({ ...s, dev_show: true }).slice(5), ['--stream-budget', '2200', '--card-budget', '6000', 'a', 'b c']);
  assert.deepEqual(L.splitArgs('  x "y z" w '), ['x', 'y z', 'w']);
  assert.deepEqual(L.buildPrepareArgs({ ...L.DEFAULTS, prepare_mode: 'balanced', workers: 6 }, 'D:\\g'),
    ['prepare-shaders', 'D:\\g', '--prepare-mode', 'balanced', '--jobs', '6']);
});

test('cap and listing diff', () => {
  assert.equal(L.memoryCapGb(32, 40.7, 8), 32); assert.equal(L.memoryCapGb(32, 20.3, 8), 12);
  assert.equal(L.memoryCapGb(32, 15, 8), null); assert.equal(L.memoryCapGb(14, 22, 4), 14);
  const before = new Map([['a.bin', [1, 10]], ['gone.bin', [1, 1]], ['same.bin', [5, 5]]]);
  const after = new Map([['a.bin', [2, 11]], ['b.bin', [1, 1]], ['same.bin', [5, 5]]]);
  assert.deepEqual(L.diffListing(before, after), ['added b.bin', 'removed gone.bin', 'changed a.bin']);
  assert.deepEqual(L.diffListing(before, before), []);
});

test('output parsing', () => {
  assert.deepEqual(L.parseProgress('PROGRESS 12/3400'), { done: 12, total: 3400 });
  assert.equal(L.parseProgress('prepared 1/2'), null);
  assert.deepEqual(L.parseRunResult('x\npeak=17.3\nexit=0\n'), { peakGb: 17.3, exitCode: 0 });
  assert.deepEqual(L.parseRunResult('nothing'), { peakGb: null, exitCode: null });
  assert.equal(L.parseRunResult('exit=-1073740791').exitCode, -1073740791);
  assert.match(L.crashLine('ok\nthread main panicked at x\n'), /panicked/); assert.equal(L.crashLine('fine'), '');
  const f = L.parseLogFooter('x\nmemory: peak 9.5 GB committed of the 14 GB cap\nexit code 0\n');
  assert.deepEqual(f, { peakGb: 9.5, capGb: 14, exitCode: 0 });
  assert.equal(L.runStatusText({ peakGb: 17.3, capGb: 29, exitCode: 0, changed: [] }), 'Peak 17.3 GB of 29 GB cap. Exit 0. Game folder unchanged.');
  assert.match(L.runStatusText({ peakGb: 1, capGb: 8, exitCode: 1, changed: ['added x'] }), /Game folder changed \(1\): added x\./);
});

test('quoteArg', () => {
  assert.equal(L.quoteArg('a'), 'a'); assert.equal(L.quoteArg('a b'), '"a b"'); assert.equal(L.quoteArg(''), '""');
  assert.equal(L.quoteArg('C:\\x y\\'), '"C:\\x y\\\\"'); assert.equal(L.quoteArg('a"b'), '"a\\"b"');
});

test('key table', () => {
  assert.equal(L.clean({ res: '1080to1440' }).res, '1440');
  assert.ok(L.LARP_KEYS.some(([a, b]) => a === 'Esc' && b === 'Back in menus, pause menu in the world'));
});

test('summary', () => {
  assert.equal(L.summary({ ...L.DEFAULTS, dlss: 'quality', framegen: 2 }, 2), 'Series S, DLSS quality, frame generation 2x, Liberty keys, borderless, pipelines lazy, memory cap 32 GB.');
  assert.equal(L.summary({ ...L.DEFAULTS, console: 'series-x', res: '4k', dlss: 'off', framegen: 4, key_layout: 'engine' }),
    'Series X at 4k, no DLSS, engine keys, borderless, pipelines lazy, memory cap 32 GB.');
});

test('fit to screen', () => {
  assert.equal(L.DEFAULTS.fit_screen, false);
  assert.equal(rec('NVIDIA GeForce RTX 5060 Laptop GPU', 8, 32)[0].fit_screen, false);
  assert.equal(rec('NVIDIA GeForce RTX 4090', 24, 64)[0].fit_screen, true);
  assert.deepEqual([[2560, 1600], [1920, 1080], [3440, 1440], [1280, 800], [2560, 1440]].map(([w, h]) => L.fitResolution(w, h)), ['1920x1200', null, '3440x1440', '1280x800', null]);
  const s = { ...L.DEFAULTS, game_exe: 'G:\\x\\game.exe', fit_screen: true };
  assert.equal(L.buildEnv(s, { screen: [2560, 1600] }).LARP_RESOLUTION, '1920x1200');
  assert.ok(!('LARP_RESOLUTION' in L.buildEnv({ ...s, fit_screen: false }, { screen: [2560, 1600] })));
});
