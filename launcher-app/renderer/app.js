'use strict';
(() => {
  const api = window.liberty;
  const $ = (id) => document.getElementById(id);
  let S = null; // the last state from main
  let page = 'play';
  let busyTimer = null;
  let selBackup = '';
  const logs = { game: [], shaders: [] };
  const LOG_MAX = 400;

  const el = (tag, props = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else if (v !== false && v != null) n.setAttribute(k, v === true ? '' : v);
    }
    for (const c of kids) if (c != null) n.append(c);
    return n;
  };
  const icon = (id) => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); const u = document.createElementNS('http://www.w3.org/2000/svg', 'use'); u.setAttribute('href', `#${id}`); s.append(u); return s; };

  // ---------------------------------------------------------------- calls
  const say = (text, bad = false) => { $('status').textContent = text; $('status').className = bad ? 'err' : ''; };
  async function call(channel, arg) {
    let r;
    try { r = await api.call(channel, arg); } catch (e) { r = { ok: false, error: String(e.message || e) }; }
    if (!r.ok) { say(r.error, true); return null; }
    if (r.state) { S = r.state; renderAll(); }
    return r;
  }
  const save = (patch) => call('settings:set', patch);

  // ---------------------------------------------------------------- formatting
  const fmtBytes = (n) => (n >= 2 ** 30 ? `${(n / 2 ** 30).toFixed(2)} GB` : n >= 2 ** 20 ? `${(n / 2 ** 20).toFixed(0)} MB` : `${Math.max(Math.round(n / 1024), n ? 1 : 0)} KB`);
  const fmtTime = (ms) => { const s = Math.floor(ms / 1000); return `${Math.floor(s / 3600) ? `${Math.floor(s / 3600)}:` : ''}${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };
  const fmtDate = (ms) => (ms ? new Date(ms).toLocaleString([], { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'never');

  // ---------------------------------------------------------------- form controls
  const LABELS = {
    console: { 'series-s': 'Series S', 'series-x': 'Series X' },
    res: { 1080: '1080p', 1440: '1440p', '4k': '4K' },
    dlss: { off: 'Off', dlaa: 'DLAA', quality: 'Quality', balanced: 'Balanced', performance: 'Performance' },
    dlss_model: { sharp: 'Sharp (preset M)', fast: 'Fast (preset K)' },
    framegen: { 0: 'Off', 2: '2x', 3: '3x', 4: '4x' },
    ray_tracing: { on: 'On', off: 'Off (Performance)' },
    frame_rate: { 30: '30', 40: '40 (smooth)', 60: '60 (experimental)' },
    texture_detail: { 0: 'Full detail', 1: 'Reduced', 2: 'Lowest' },
    display: { borderless: 'Borderless', windowed: 'Windowed' },
    pipelines: { lazy: 'Lazy', all: 'All at start' },
    key_layout: { liberty: 'Liberty keys', engine: 'Engine defaults' },
    prompts: { auto: 'Auto', keys: 'Keyboard keys', xbox: 'Xbox', playstation: 'PlayStation' },
    prepare_mode: { fast: 'Fast: translate shaders only', balanced: 'Balanced: also warm drawn pipelines', full: 'Full: a pipeline for every shader' },
    rust_log: { '': 'Engine default', error: 'error', warn: 'warn', info: 'info', debug: 'debug', trace: 'trace' },
  };

  function select(key) {
    let opts = S.choices[key];
    if (key === 'framegen') opts = opts.filter((n) => S.fgChoices.includes(n) || n === S.settings.framegen);
    const sel = el('select', { id: `f-${key}`, 'aria-label': key });
    opts.forEach((v, i) => sel.append(el('option', { value: String(i), text: LABELS[key]?.[v] ?? String(v) })));
    sel.value = String(opts.indexOf(S.settings[key]));
    sel.addEventListener('change', () => save({ [key]: opts[Number(sel.value)] }));
    return sel;
  }
  function number(key, step = 1) {
    const [lo, hi] = S.ranges[key];
    const n = el('input', { type: 'number', id: `f-${key}`, min: lo, max: hi, step, value: S.settings[key], 'aria-label': key });
    n.addEventListener('change', () => { const v = Number(n.value); if (n.value === '' || !Number.isFinite(v) || v < lo || v > hi) { say(`${key.replace(/_/g, ' ')} must be between ${lo} and ${hi}.`, true); n.value = S.settings[key]; } else save({ [key]: Math.trunc(v) }); });
    return n;
  }
  function check(key, text) {
    const c = el('input', { type: 'checkbox', 'aria-label': text });
    c.checked = !!S.settings[key];
    c.addEventListener('change', () => save({ [key]: c.checked }));
    return c;
  }
  function textField(key, ph) {
    const t = el('input', { type: 'text', value: S.settings[key], placeholder: ph || '', spellcheck: 'false', autocomplete: 'off', 'aria-label': key });
    t.addEventListener('change', () => save({ [key]: t.value }));
    return t;
  }
  function formRows(host, rows) {
    host.replaceChildren();
    for (const r of rows) {
      if (r === 'sep') { host.append(el('div', { class: 'fsep' })); continue; }
      const [label, ctl, hint] = r;
      host.append(el('div', { class: 'frow' }, el('div', { class: 'fl' }, el('div', { class: 'lab', text: label }), hint ? el('div', { class: 'hint', text: hint }) : null), el('div', { class: 'fc' }, ctl)));
    }
  }

  // ---------------------------------------------------------------- rendering
  function renderForms() {
    // Rebuilding a form under the user's hands would drop focus: leave the focused one alone.
    const keep = document.activeElement && document.activeElement.closest('.form');
    const draw = (id, rows) => { if (!keep || keep.id !== id) formRows($(id), rows); };
    draw('form-graphics', [
      ['Console', select('console'), 'Series S draws a lighter scene. Series X is sharper and about 1.5x the work.'],
      ['Output size', select('res'), 'Series X only.'],
      ['DLSS', select('dlss'), 'NVIDIA upscaling on RTX cards. DLAA is the sharpest and heaviest, Performance the lightest.'],
      ['DLSS model', select('dlss_model'), 'Sharp is the crisper picture. Fast is a little lighter.'],
      ['Ray tracing', select('ray_tracing'), 'Off cuts ~40% GPU time on 8 GB cards (~44 real fps on RTX 5060 Laptop) at the cost of ray-traced lighting/reflections.'],
      ['Frame generation', select('framegen'), 'Frames shown per frame drawn. Needs DLSS. RTX 40 up to 2x, RTX 50 up to 4x, others none.'],
      ['Frame-rate limit (real frames)', select('frame_rate'), '30 is steady with RT on. 40 holds smoothly with RT off on 8 GB cards. Frame generation multiplies on top.'],
      'sep',
      ['Texture detail', select('texture_detail'), 'Full detail uses the most video memory; Lowest saves it.'],
      ['Sharp DLSS textures (mip bias)', check('sharp_textures', 'Sharp DLSS textures'), 'Sets LARP_MIP_BIAS=auto so textures stay sharp during DLSS upscaling at almost zero FPS cost.'],
      ['Stream budget (MB)', number('stream_budget', 100), 'Video memory for streamed textures. 0 lets the engine decide.'],
      ['Display', select('display'), ''],
      ['Fit 16:10 / 21:9 screen', check('fit_screen', 'Fit 16:10 / 21:9 screen'), 'Off recommended on 8 GB cards: keeps native 16:9 (1280x720) without ultrawide FOV overhead.'],
      ['Skip the intro movie', check('skip_intro', 'Skip the intro movie'), ''],
      ['Check game speed', check('timer_check', 'Check game speed'), 'Logs whether game time runs at real speed.'],
    ]);
    draw('form-memory', [
      ['Pipelines', select('pipelines'), 'Lazy builds only the pipelines the game draws: little memory, a hitch the first time. All builds the whole list at start and needs about 64 GB of RAM.'],
      ['Compile workers', number('workers'), 'Threads that build pipelines. More is faster at first start and uses more memory.'],
      ['Memory cap (GB)', number('max_memory_gb'), 'Windows stops the game\'s own allocations at this size; the rest of the PC keeps its memory.'],
      ['Keep free (GB)', number('keep_free_gb'), `The cap is lowered at start so this much stays free. The game will not start under a ${8} GB cap.`],
    ]);
    draw('form-shaders', [
      ['Mode', select('prepare_mode'), 'Fast is quickest. Full is slowest and uses the most memory.'],
      ['Workers', number('workers'), 'Same setting as Compile workers on the Graphics page.'],
    ]);
    draw('form-controls', [
      ['Keys', select('key_layout'), 'Liberty keys: the layout below. Engine defaults: the engine\'s own.'],
      ['Button prompts', select('prompts'), 'Which button icons the game shows on screen. Auto uses keyboard keys when a bindings file is active.'],
    ]);
    const script = S.settings.input_script;
    draw('form-dev', [
      ['Game timer log', check('timer_check', 'Game timer log'), 'LARP_TIMER_LOG: logs whether game time runs at real speed.'],
      ['GPU crash details (DRED)', check('dred', 'GPU crash details'), 'LARP_D3D12_DRED: records what the GPU was doing if the device is removed.'],
      ['Card time report', check('card_times', 'Card time report'), 'LARP_CARD_TIMES: the graphics card\'s time per frame, by what ran.'],
      ['Log level', select('rust_log'), 'RUST_LOG for the engine.'],
      ['Card budget (MB)', number('card_budget', 100), '--card-budget: pretend the card has this much memory. 0 leaves it off.'],
      ['Input script', el('div', { class: 'row gap' }, el('button', { class: 'btn small', text: 'Choose file...', onclick: () => call('dev:pickInputScript') }),
        script ? el('button', { class: 'btn small', text: 'Clear', onclick: () => call('dev:clearInputScript') }) : null,
        el('span', { class: 'mono dim wrap', text: script || 'none' })), 'LARP_INPUT_SCRIPT'],
      ['Extra arguments', textField('extra_args', 'for example --unimplemented zero'), 'Added to the run command. Double quotes group words.'],
    ]);
  }

  function renderEnvTable() {
    const body = $('envtable').tBodies[0];
    body.replaceChildren();
    for (const [k, v] of Object.entries(S.settings.dev_env)) {
      body.append(el('tr', {}, el('td', { class: 'mono', text: k }), el('td', { class: 'mono wrap', text: v }),
        el('td', {}, el('button', { class: 'btn small', text: 'Remove', 'aria-label': `Remove ${k}`, onclick: () => { const e = { ...S.settings.dev_env }; delete e[k]; save({ dev_env: e }); } }))));
    }
    if (!body.rows.length) body.append(el('tr', {}, el('td', { colspan: 3, class: 'dim', text: 'None.' })));
  }

  function renderPlay() {
    $('summary').textContent = S.summary;
    const busy = S.busy;
    $('btn-play').disabled = !!busy;
    $('btn-stop').disabled = !(busy && busy.kind === 'game');
    $('btn-prep').disabled = !!busy;
    $('btn-prep-cancel').disabled = !(busy && busy.kind === 'shaders');
    $('btn-clear').disabled = !!busy;
    if (document.activeElement !== $('label')) $('label').value = S.settings.label;
    $('capline').textContent = S.cap === null
      ? `Not enough free memory to start: ${S.hw.commit_free_gb} GB commit free, ${S.settings.keep_free_gb} GB kept free, 8 GB cap needed.`
      : `Memory cap for the next start: ${S.cap} GB (${S.hw.commit_free_gb} GB commit free when last checked).`;
    const r = S.lastResult && S.lastResult.kind === 'game' ? S.lastResult : null;
    const lr = S.lastRun;
    if (r) { $('lastrun').textContent = r.text; } else if (lr) { $('lastrun').textContent = `${lr.peakGb != null ? `Peak ${lr.peakGb} GB of ${lr.capGb} GB cap. ` : 'No result recorded (still running, or it ended abruptly). '}Exit ${lr.exitCode ?? 'unknown'}.`; } else { $('lastrun').textContent = 'No game run yet.'; }
    const crash = (r && r.crash) || (lr && lr.crash) || '';
    $('lastcrash').hidden = !crash; $('lastcrash').textContent = crash;
    const path = (r && r.log) || (lr && lr.file) || '';
    $('lastlogpath').textContent = path; $('btn-openlog').disabled = !path;
    $('play-log-card').hidden = !(busy && busy.kind === 'game') && !logs.game.length;
    $('shaders-log-card').hidden = !logs.shaders.length;
    $('memory').textContent = busy ? `Running: ${busy.kind === 'game' ? 'game' : 'shader preparation'}, cap ${busy.capGb} GB` : `${S.hw.ram_free_gb} GB RAM free, ${S.hw.commit_free_gb} GB commit free`;
    clearInterval(busyTimer);
    if (busy) { busyTimer = setInterval(tick, 1000); tick(); }
  }
  function tick() {
    if (S && S.busy && S.busy.kind === 'shaders') $('prog-time').textContent = fmtTime(Date.now() - (S.busy?.startedAt ?? Date.now()));
  }

  function renderSystem() {
    const ul = $('checks'); ul.replaceChildren();
    for (const c of S.checks) {
      const li = el('li', { class: c.ok ? 'yes' : 'no' }, el('span', { class: 'mark', 'aria-hidden': 'true' }, icon(c.ok ? 'i-ok' : 'i-no')),
        el('span', {}, c.what, el('span', { class: 'sr', text: c.ok ? ' (ok)' : ' (needs attention)' })));
      if (!c.ok) li.append(el('span', { class: 'fix', text: c.fix }));
      ul.append(li);
    }
    $('gamefolder').textContent = S.game.folder || 'None chosen yet.';
    const sel = $('exe-select'); sel.replaceChildren();
    S.game.exes.forEach((e) => sel.append(el('option', { value: e.name, text: `${e.name} (${fmtBytes(e.size)})` })));
    sel.value = S.game.name; sel.disabled = !S.game.exes.length;
    $('enginepath').textContent = S.engine || 'Not found. Looked beside the launcher and in target\\release.';
    $('migrate-row').hidden = !S.migration;
    const h = S.hw;
    const specs = [['Graphics card', h.gpu], ['Video memory', `${h.vram_gb} GB`], ['RAM', `${h.ram_gb} GB (${h.ram_free_gb} GB free)`],
      ['Commit', `${h.commit_gb} GB (${h.commit_free_gb} GB free)`], ['CPU', h.cpu], ['Threads', String(h.threads)]];
    const dl = $('specs'); dl.replaceChildren();
    for (const [k, v] of specs) dl.append(el('dt', { text: k }), el('dd', { text: v }));
    const why = $('why'); why.replaceChildren();
    for (const w of S.recommended.why) why.append(el('li', { text: w }));
    $('chk-dev').checked = S.settings.dev_show;
    $('nav-dev').hidden = !S.settings.dev_show;
    if (!S.settings.dev_show && page === 'dev') go('system');
    $('navfoot').textContent = `Launcher ${S.version}`;
  }

  function renderControls() {
    const tb = $('keytable').tBodies[0]; tb.replaceChildren();
    const rows = S.settings.key_layout === 'liberty' ? S.keys : [['Engine layout', 'The engine\'s own defaults; F10 opens its menu']];
    for (const [a, k] of rows) tb.append(el('tr', {}, el('td', { text: a }), el('td', { text: k })));
    $('ini-active').textContent = S.bindings.active + (S.bindings.user ? ' (your copy)' : ' (bundled)');
    $('btn-iniuse').disabled = !S.bindings.user;
  }

  function renderAll() { renderForms(); renderEnvTable(); renderPlay(); renderSystem(); renderControls(); $('cachepath').textContent = S.paths.cache; }

  // ---------------------------------------------------------------- pages
  function go(name) {
    page = name;
    for (const sec of document.querySelectorAll('.page')) sec.hidden = sec.id !== `page-${name}`;
    for (const b of document.querySelectorAll('.navitem')) { if (b.dataset.page === name) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); }
    if (name === 'saves') loadSaves();
    if (name === 'shaders') loadCache();
    $('page-' + name).scrollIntoView?.();
    document.querySelector('.content').scrollTop = 0;
  }

  async function loadSaves() {
    const r = await call('saves:list'); if (!r) return;
    $('savesinfo').textContent = r.info ? `Your saves: ${r.info.files} files, ${fmtBytes(r.info.size)}, last written ${fmtDate(r.info.newest)}.` : 'No saves yet. The game makes them at its first checkpoint.';
    const tb = $('backuptable').tBodies[0]; tb.replaceChildren();
    for (const b of r.backups) {
      const tr = el('tr', { tabindex: '0', 'aria-selected': String(b.name === selBackup) }, el('td', { class: 'mono', text: b.name }), el('td', { class: 'num', text: String(b.files) }), el('td', { text: b.files ? fmtDate(b.newest) : 'empty' }));
      const pick = () => { selBackup = b.name; for (const x of tb.rows) x.setAttribute('aria-selected', String(x === tr)); $('btn-restore').disabled = false; };
      tr.addEventListener('click', pick);
      tr.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
      tb.append(tr);
    }
    if (!r.backups.some((b) => b.name === selBackup)) { selBackup = ''; $('btn-restore').disabled = true; }
    $('nobackups').hidden = r.backups.length > 0;
  }

  async function loadCache() {
    const r = await call('shaders:cacheSize'); if (!r) return;
    $('cachesize').textContent = `${fmtBytes(r.bytes)} in the cache, of which ${fmtBytes(r.pipelines)} is pipelines.`;
  }

  function appendLog(kind, lines) {
    if (!lines.length) return;
    const buf = logs[kind]; buf.push(...lines); if (buf.length > LOG_MAX) buf.splice(0, buf.length - LOG_MAX);
    const pre = $(`log-${kind}`);
    const stick = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 24;
    pre.textContent = buf.join('\n');
    if (stick) pre.scrollTop = pre.scrollHeight;
    $(kind === 'game' ? 'play-log-card' : 'shaders-log-card').hidden = false;
  }

  // ---------------------------------------------------------------- events from main
  api.onEvent((m) => {
    if (m.type === 'log') appendLog(m.kind, m.lines);
    else if (m.type === 'progress') {
      $('prog').max = Math.max(m.total, 1); $('prog').value = m.done;
      $('prog-count').textContent = `${m.done.toLocaleString()} of ${m.total.toLocaleString()} shaders (${Math.floor((m.done / Math.max(m.total, 1)) * 100)}%)`;
    } else if (m.type === 'state') {
      if (m.busy) { S.busy = m.busy; renderPlay(); }
    } else if (m.type === 'done') {
      const r = m.result;
      say(r.cancelled ? 'Stopped.' : r.text);
      if (r.kind === 'shaders') {
        $('prep-result').textContent = r.cancelled ? 'Cancelled. Shaders already prepared stay in the cache.' : `Finished. Exit ${r.exitCode}.`;
        $('prog-count').textContent = r.cancelled ? 'Cancelled.' : `Done in ${fmtTime(Date.now() - (S.busy?.startedAt ?? Date.now()))}.`;
        if (m.cacheBytes != null) $('cachesize').textContent = `${fmtBytes(m.cacheBytes)} in the cache.`;
      }
      call('state:get');
    }
  });

  // ---------------------------------------------------------------- wiring
  for (const b of document.querySelectorAll('.navitem')) b.addEventListener('click', () => go(b.dataset.page));
  $('label').addEventListener('change', () => save({ label: $('label').value }));
  $('btn-play').addEventListener('click', async () => {
    logs.game.length = 0; $('log-game').textContent = '';
    say('Starting...');
    const r = await call('play:start');
    if (r) { say(`Starting. Memory cap ${r.cap} GB. The game window opens in about a minute.`); await call('state:get'); }
  });
  $('btn-stop').addEventListener('click', () => call('job:stop'));
  $('btn-openlog').addEventListener('click', () => call('log:openLast'));
  const recommend = async () => { const r = await call('settings:recommend'); if (r) say('Recommended settings applied.'); };
  $('btn-recommend').addEventListener('click', recommend);
  $('btn-recommend-g').addEventListener('click', recommend);
  $('btn-redetect').addEventListener('click', async () => { say('Detecting hardware...'); if (await call('hw:detect')) say('Hardware detected again.'); });
  $('btn-folder').addEventListener('click', () => call('setup:pickFolder'));
  $('exe-select').addEventListener('change', () => call('setup:setExe', $('exe-select').value));
  $('btn-engine').addEventListener('click', () => call('setup:browseEngine'));
  $('btn-migrate').addEventListener('click', async () => { const r = await call('setup:migrate'); if (r) say(r.done.length ? r.done.join(' ') : 'Nothing to migrate.'); });
  $('chk-dev').addEventListener('change', () => save({ dev_show: $('chk-dev').checked }));

  $('btn-prep').addEventListener('click', async () => {
    logs.shaders.length = 0; $('log-shaders').textContent = ''; $('prog').value = 0; $('prep-result').textContent = '';
    $('prog-count').textContent = 'Starting...'; $('prog-time').textContent = '';
    const r = await call('shaders:start');
    if (r) { say(`Preparing shaders. Memory cap ${r.cap} GB.`); await call('state:get'); } else $('prog-count').textContent = 'Idle.';
  });
  $('btn-prep-cancel').addEventListener('click', () => call('job:stop'));
  $('btn-clear').addEventListener('click', async () => { const r = await call('shaders:clearPipelines'); if (r && !r.cancelled) { say(`Pipeline cache cleared (${fmtBytes(r.freedBytes)}).`); loadCache(); } });
  $('btn-opencache').addEventListener('click', () => call('folder:open', 'cache'));
  $('btn-opencache2').addEventListener('click', () => call('folder:open', 'cache'));
  $('btn-openlogs').addEventListener('click', () => call('folder:open', 'logs'));

  $('btn-ini').addEventListener('click', () => call('controls:openIni'));
  $('btn-inicopy').addEventListener('click', async () => { const r = await call('controls:userCopy'); if (r) say(`Using your copy: ${r.file}`); });
  $('btn-iniuse').addEventListener('click', () => call('controls:useBundled'));

  $('btn-backup').addEventListener('click', async () => { const r = await call('saves:backup'); if (r) { say(r.name ? `Backed up to ${r.name}.` : 'No saves to back up yet.'); loadSaves(); } });
  $('btn-opensaves').addEventListener('click', () => call('folder:open', 'saves'));
  $('btn-openbackups').addEventListener('click', () => call('folder:open', 'backups'));
  $('btn-restore').addEventListener('click', async () => { const r = await call('saves:restore', selBackup); if (r && !r.cancelled) { say(`Restored.${r.before ? ` Your previous saves are in ${r.before}.` : ''}`); loadSaves(); } });

  $('btn-envadd').addEventListener('click', async () => {
    const name = $('env-name').value.trim(); const value = $('env-value').value;
    if (!/^[A-Z0-9_]{1,64}$/.test(name)) { $('env-error').textContent = 'Name must be 1 to 64 characters: A to Z, 0 to 9 and underscore.'; return; }
    $('env-error').textContent = '';
    if (await save({ dev_env: { ...S.settings.dev_env, [name]: value } })) { $('env-name').value = ''; $('env-value').value = ''; }
  });
  $('btn-preview').addEventListener('click', async () => { const r = await call('dev:preview'); if (r) { const p = $('preview'); p.hidden = false; p.textContent = r.text; } });
  $('btn-diag').addEventListener('click', async () => { const r = await call('dev:copyDiagnostics'); if (r) say(`Diagnostics copied to the clipboard (${r.lines} lines).`); });
  $('btn-reset').addEventListener('click', async () => { const r = await call('settings:reset'); if (r && !r.cancelled) say('Settings reset to defaults.'); });

  // ---------------------------------------------------------------- start
  (async () => {
    const r = await call('state:get');
    if (!r) return;
    go(S.settings.game_exe && S.game.exes.length ? 'play' : 'system');
    if (S.busy) say('A job is running.');
  })();
})();
