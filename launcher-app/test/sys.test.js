'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const S = require('../lib/sys');
const L = require('../lib/core');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'lib-launcher-'));
const HELPER = path.join(__dirname, '..', 'build', 'run-capped.ps1');

test('settings file keeps unknown keys', () => {
  const d = tmp(); const f = path.join(d, 'x', 'launcher.json');
  assert.deepEqual(S.loadSettings(f), L.DEFAULTS);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify({ console: 'series-x', engine: 'vodka', panel: true }));
  const s = S.loadSettings(f); assert.equal(s.console, 'series-x');
  S.saveSettings(f, { ...s, dlss: 'off' });
  const raw = JSON.parse(fs.readFileSync(f, 'utf8'));
  assert.equal(raw.engine, 'vodka'); assert.equal(raw.panel, true); assert.equal(raw.dlss, 'off'); assert.equal(raw.console, 'series-x');
  fs.writeFileSync(f, '{not json'); assert.deepEqual(S.loadSettings(f), L.DEFAULTS);
  fs.writeFileSync(f, '[1, 2]'); assert.deepEqual(S.loadSettings(f), L.DEFAULTS);
});

test('listing and diff', async () => {
  const d = tmp();
  fs.writeFileSync(path.join(d, 'a.bin'), '1');
  const before = await S.listing(d);
  fs.writeFileSync(path.join(d, 'a.bin'), '22'); fs.mkdirSync(path.join(d, 'sub')); fs.writeFileSync(path.join(d, 'sub', 'b.bin'), '3');
  assert.deepEqual(L.diffListing(before, await S.listing(d)), ['added sub\\b.bin', 'changed a.bin']);
  assert.equal(await S.dirSize(d), 3);
});

test('exe list: largest first', () => {
  const d = tmp();
  fs.writeFileSync(path.join(d, 'small.exe'), '1'); fs.writeFileSync(path.join(d, 'big.exe'), '12345'); fs.writeFileSync(path.join(d, 'x.dll'), '1');
  assert.deepEqual(S.listExes(d).map((e) => e.name), ['big.exe', 'small.exe']);
});

test('saves folder and backups', () => {
  const d = tmp(); const data = path.join(d, 'data'); const bk = path.join(d, 'bk');
  assert.equal(S.findSavesDir(data), null);
  fs.mkdirSync(path.join(data, 'AB12'), { recursive: true });
  const saves = S.findSavesDir(data); assert.equal(saves, path.join(data, 'AB12', 'saves'));
  fs.mkdirSync(saves); fs.writeFileSync(path.join(saves, 'a.sav'), '1');
  const b = S.backupSaves('t', saves, bk, '20260101_000000');
  assert.equal(path.basename(b), '20260101_000000_t'); assert.deepEqual(S.listBackups(bk), ['20260101_000000_t']);
  fs.writeFileSync(path.join(saves, 'a.sav'), '2');
  const before = S.restoreSaves(b, saves, bk);
  assert.equal(fs.readFileSync(path.join(saves, 'a.sav'), 'utf8'), '1'); assert.equal(fs.readFileSync(path.join(before, 'a.sav'), 'utf8'), '2');
  assert.equal(S.saveInfo(saves).files, 1);
});

test('migration copies without deleting', () => {
  const root = tmp();
  fs.mkdirSync(path.join(root, 'vodka', 'data', 'T1', 'saves'), { recursive: true });
  fs.writeFileSync(path.join(root, 'vodka', 'data', 'T1', 'saves', 's.sav'), 'save');
  fs.mkdirSync(path.join(root, 'vodka', 'cache')); fs.writeFileSync(path.join(root, 'vodka', 'cache', 'c.bin'), 'cache');
  fs.mkdirSync(path.join(root, 'larp', 'data', 'T2'), { recursive: true });
  assert.equal(S.migrationPending(root), true);
  assert.equal(S.migrateLegacy(root).length, 2);
  assert.equal(fs.readFileSync(path.join(root, 'game', 'data', 'T1', 'saves', 's.sav'), 'utf8'), 'save');
  assert.ok(fs.existsSync(path.join(root, 'game', 'cache', 'c.bin')) && !fs.existsSync(path.join(root, 'game', 'data', 'T2')));
  assert.ok(fs.existsSync(path.join(root, 'vodka', 'data', 'T1', 'saves', 's.sav')));
  assert.match(fs.readFileSync(path.join(root, 'game', 'logs', 'migration.log'), 'utf8'), /copied/);
  assert.deepEqual(S.migrateLegacy(root), []); assert.equal(S.migrationPending(root), false);
});

test('bundled bindings: copied once, updated only while unedited', () => {
  const d = tmp(); const src = path.join(d, 'src.ini'); const dest = path.join(d, 'x', 'user.ini');
  fs.writeFileSync(src, 'v1');
  assert.equal(S.syncBundledIni(src, dest), dest); assert.equal(fs.readFileSync(dest, 'utf8'), 'v1');
  fs.writeFileSync(src, 'v2'); S.syncBundledIni(src, dest);
  assert.equal(fs.readFileSync(dest, 'utf8'), 'v2', 'an unedited copy follows the bundled file');
  fs.writeFileSync(dest, 'mine'); fs.writeFileSync(src, 'v3'); S.syncBundledIni(src, dest);
  assert.equal(fs.readFileSync(dest, 'utf8'), 'mine', 'an edited copy is kept');
  assert.equal(S.syncBundledIni(path.join(d, 'none.ini'), dest), path.join(d, 'none.ini'));
});

test('last log parse', () => {
  const d = tmp();
  assert.equal(S.lastLog(d), null);
  fs.writeFileSync(path.join(d, 'liberty-1_play.log'), 'x\nthread panicked at y\nmemory: peak 9.5 GB committed of the 14 GB cap\nexit code 0\n');
  const r = S.lastLog(d); assert.equal(r.peakGb, 9.5); assert.equal(r.capGb, 14); assert.equal(r.exitCode, 0); assert.match(r.crash, /panicked/);
});

test('capped helper runs a dummy child and reports peak and exit', { timeout: 60000 }, async () => {
  const lines = [];
  const { done } = S.runCapped({ helper: HELPER, exe: 'cmd.exe', args: ['/c', 'echo hello world & exit 3'], env: process.env, cwd: os.tmpdir(), capGb: 1, onLine: (l) => lines.push(l) });
  const r = await done;
  assert.equal(r.exitCode, 3); assert.ok(r.peakGb >= 0 && r.peakGb < 1); assert.ok(lines.includes('hello world '), JSON.stringify(lines));
});

test('capped helper: process tree can be killed', { timeout: 60000 }, async () => {
  const { child, done } = S.runCapped({ helper: HELPER, exe: 'cmd.exe', args: ['/c', 'ping -n 30 127.0.0.1'], env: process.env, cwd: os.tmpdir(), capGb: 1 });
  await new Promise((r) => setTimeout(r, 2500));
  await S.killTree(child.pid);
  const r = await done; assert.notEqual(r.exitCode, 0);
});
