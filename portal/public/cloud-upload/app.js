const providers = { '115': '115 网盘', baidu: '百度网盘' };
const state = {
  selected: ['115'],
  paths: { '115': '/Navigation-Uploads', baidu: '/Navigation-Uploads' },
  pathTouched: { '115': false, baidu: false },
  mode: 'file',
  folderPath: '/',
  browseProvider: '115',
  files: [],
  accounts: [],
  favorites: [],
  jobs: [],
  total: 0,
  offset: 0,
  active: 0,
  uploading: false,
  polling: null,
  busy: false
};

const $ = id => document.getElementById(id);
const CHUNK_BYTES = 4 * 1024 * 1024;
const MAX_BYTES = 4 * 1024 * 1024 * 1024;

function showError(message) {
  const node = $('error');
  node.textContent = message || '';
  node.hidden = !message;
  if (message) node.scrollIntoView({ block: 'nearest' });
}

function setStatus(message, target = 'status') {
  const node = $(target);
  if (node) node.textContent = message || '';
}

function notify(message, type = 'info') {
  window.portalUI?.toast?.[type]?.(message);
}

async function api(path, options = {}) {
  const init = { method: options.method || 'GET', ...options };
  if (options.json !== undefined) {
    init.body = JSON.stringify(options.json);
    init.headers = { 'Content-Type': 'application/json' };
    delete init.json;
  }
  const response = await fetch('/api/cloud-upload' + path, init);
  if (response.status === 401) { location.href = '/login/'; throw new Error('请先登录'); }
  let data = null;
  try { data = await response.json(); } catch { throw new Error('服务响应异常，请刷新重试'); }
  if (!response.ok || data.ok === false) throw new Error(data.error || '请求失败（HTTP ' + response.status + '）');
  return data;
}

function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value >= 1024 ** 3) return (value / 1024 ** 3).toFixed(2) + ' GB';
  if (value >= 1024 ** 2) return (value / 1024 ** 2).toFixed(1) + ' MB';
  if (value >= 1024) return (value / 1024).toFixed(0) + ' KB';
  return value + ' B';
}

function formatDuration(seconds) {
  const value = Math.max(0, Math.floor(Number(seconds) || 0));
  if (!value) return '';
  const hours = Math.floor(value / 3600), minutes = Math.floor((value % 3600) / 60), secs = value % 60;
  return (hours ? hours + ':' + String(minutes).padStart(2, '0') : String(minutes)) + ':' + String(secs).padStart(2, '0');
}

function normalizePath(value) {
  let text = String(value || '').trim().replace(/\\/g, '/');
  if (!text.startsWith('/')) text = '/' + text;
  const segments = text.split('/').filter(Boolean);
  return segments.length ? '/' + segments.join('/') : '/';
}

function parentPath(value) {
  const text = normalizePath(value);
  if (text === '/') return '/';
  const parts = text.split('/').filter(Boolean);
  parts.pop();
  return parts.length ? '/' + parts.join('/') : '/';
}

function accountOf(provider) {
  return state.accounts.find(item => item.provider === provider) || null;
}

function targets() {
  return state.selected.map(provider => ({ provider, targetPath: normalizePath(state.paths[provider]) }));
}

/* ---------- Accounts ---------- */

function renderBadges() {
  const host = $('account-badges');
  host.textContent = '';
  for (const provider of Object.keys(providers)) {
    const account = accountOf(provider);
    const badge = document.createElement('span');
    badge.className = 'cu-badge' + (account?.bound ? ' ok' : ' warn');
    badge.textContent = providers[provider] + '：' + (account?.bound ? (account.account || '已绑定') : '未绑定');
    host.append(badge);
  }
}

function renderAccounts() {
  const host = $('accounts');
  host.textContent = '';
  for (const provider of Object.keys(providers)) {
    const account = accountOf(provider);
    const card = document.createElement('article');
    card.className = 'cu-account';

    const header = document.createElement('header');
    const title = document.createElement('h3');
    title.textContent = providers[provider];
    const badge = document.createElement('span');
    badge.className = 'cu-badge ' + (account?.bound ? 'ok' : 'warn');
    badge.textContent = account?.bound ? (account.source === 'gateway' ? '已复用 OpenList 网关' : account.status === 'connected' ? '已绑定' : account.status) : '未绑定';
    header.append(title, badge);

    const info = document.createElement('p');
    info.className = 'cu-hint';
    if (account?.source === 'gateway') {
      info.textContent = '复用 OpenList 已授权的' + providers[provider] + '账号，可浏览并选择网盘任意已有目录；默认上传到 '
        + (account.defaultPath || '/') + '（物理路径 ' + (account.rootPath || '') + '）。';
    } else if (account?.bound) {
      info.textContent = '账号：' + (account.account || '未命名') + (account.appReady ? '' : '（服务器未配置开放平台应用，仅支持刷新令牌）');
    } else if (account?.gatewayConfigured && account.gatewayError) {
      info.textContent = account.gatewayError + '；挂载后自动生效，也可直接绑定账号。';
    } else {
      info.textContent = account?.appReady ? '可通过扫码/授权码绑定，也可填写刷新令牌。' : '服务器尚未配置开放平台应用凭据，只能填写刷新令牌绑定。';
    }

    const actions = document.createElement('div');
    actions.className = 'cu-actions';
    const bind = document.createElement('button');
    bind.type = 'button';
    bind.className = 'btn ghost';
    bind.textContent = account?.source === 'gateway' ? '绑定其他' + providers[provider] + '账号' : account?.bound ? '重新绑定' : '绑定账号';
    bind.addEventListener('click', () => openBindDialog(provider));
    actions.append(bind);
    if (account?.bound && account.canUnbind !== false) {
      const unlink = document.createElement('button');
      unlink.type = 'button';
      unlink.className = 'btn ghost danger';
      unlink.textContent = '解绑';
      unlink.addEventListener('click', async () => {
        const ok = await window.portalUI.confirm('解绑后将无法上传到该网盘，已上传完成的任务不受影响。确定解绑？');
        if (!ok) return;
        try { await api('/accounts/' + provider, { method: 'DELETE' }); await loadAccounts(); notify('已解绑', 'success'); }
        catch (error) { showError(error.message); }
      });
      actions.append(unlink);
    }
    const detail = document.createElement('p');
    detail.className = 'cu-hint';
    if (account?.error) detail.textContent = account.error;
    else if (account?.updatedAt) detail.textContent = '更新于 ' + new Date(account.updatedAt).toLocaleString('zh-CN');

    card.append(header, info, detail, actions);
    host.append(card);
  }
}

async function loadAccounts() {
  const data = await api('/accounts');
  state.accounts = data.accounts || [];
  renderBadges();
  renderAccounts();
  applyDefaults();
}

/* ---------- Provider selection and target paths ---------- */

function renderProviderTabs() {
  for (const button of $('provider-tabs').querySelectorAll('button')) {
    button.setAttribute('aria-pressed', String(state.selected.includes(button.dataset.provider)));
  }
}

function toggleProvider(provider) {
  if (state.selected.includes(provider)) {
    if (state.selected.length === 1) { showError('至少保留一个网盘'); return; }
    state.selected = state.selected.filter(item => item !== provider);
  } else {
    state.selected = [...state.selected, provider];
  }
  renderProviderTabs();
  applyDefaults();
  renderFavorites();
}

function applyDefaults() {
  for (const provider of state.selected) {
    if (state.pathTouched[provider]) continue;
    const account = accountOf(provider);
    state.paths[provider] = account?.bound ? (account.defaultPath || '/') : '/';
  }
  renderTargets();
}

function renderTargets() {
  const host = $('target-rows');
  host.textContent = '';
  for (const provider of state.selected) {
    const row = document.createElement('div');
    row.className = 'cu-target-row';
    row.dataset.provider = provider;

    const label = document.createElement('span');
    label.className = 'cu-target-name';
    label.textContent = providers[provider];

    const input = document.createElement('input');
    input.dataset.provider = provider;
    input.maxLength = 500;
    input.value = state.paths[provider] || '/';
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.setAttribute('aria-label', providers[provider] + ' 目标文件夹');

    const browse = document.createElement('button');
    browse.type = 'button';
    browse.className = 'btn ghost';
    browse.dataset.browse = provider;
    browse.textContent = '浏览';

    const favorite = document.createElement('button');
    favorite.type = 'button';
    favorite.className = 'btn ghost';
    favorite.dataset.fav = provider;
    favorite.textContent = '收藏';

    row.append(label, input, browse, favorite);
    host.append(row);
  }
}

function targetInput(provider) {
  return $('target-rows').querySelector('input[data-provider="' + provider + '"]');
}

function setTargetPath(provider, value) {
  state.paths[provider] = normalizePath(value);
  state.pathTouched[provider] = true;
  const input = targetInput(provider);
  if (input) input.value = state.paths[provider];
}

/* ---------- Favorites ---------- */

function renderFavorites() {
  const host = $('favorites');
  host.textContent = '';
  const items = state.favorites.filter(item => state.selected.includes(item.provider));
  if (!items.length) {
    const hint = document.createElement('p');
    hint.className = 'cu-hint';
    hint.textContent = '还没有快捷路径。选择具体文件夹后点该网盘行的「收藏」，批量上传时可一键切换。';
    host.append(hint);
    return;
  }
  for (const item of items) {
    const chip = document.createElement('span');
    chip.className = 'cu-favorite';
    const pick = document.createElement('button');
    pick.type = 'button';
    pick.className = 'pick';
    pick.title = item.path;
    pick.append(document.createTextNode(providers[item.provider] + ' · ' + item.label));
    const pathLabel = document.createElement('span');
    pathLabel.textContent = item.path;
    pick.append(pathLabel);
    pick.addEventListener('click', () => setTargetPath(item.provider, item.path));
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'remove';
    remove.title = '删除快捷路径';
    remove.setAttribute('aria-label', '删除快捷路径 ' + item.label);
    remove.textContent = '×';
    remove.addEventListener('click', async () => {
      try { await api('/favorites/' + item.id, { method: 'DELETE' }); await loadFavorites(); }
      catch (error) { showError(error.message); }
    });
    chip.append(pick, remove);
    host.append(chip);
  }
}

async function loadFavorites() {
  const data = await api('/favorites');
  state.favorites = data.favorites || [];
  renderFavorites();
}

async function saveFavorite(provider) {
  const targetPath = normalizePath(state.paths[provider]);
  if (targetPath === '/') { showError('请先选择具体的目标文件夹再收藏'); return; }
  const label = await window.portalUI.prompt('快捷名称（留空使用文件夹名）', targetPath.split('/').filter(Boolean).pop() || targetPath);
  if (label === null) return;
  try {
    await api('/favorites', { method: 'POST', json: { provider, path: targetPath, label: String(label || '').trim() } });
    await loadFavorites();
    notify('已收藏目标文件夹', 'success');
    showError('');
  } catch (error) { showError(error.message); }
}

/* ---------- Local files ---------- */

function renderFiles() {
  const host = $('file-list');
  host.textContent = '';
  state.files.forEach((file, index) => {
    const item = document.createElement('li');
    const name = document.createElement('input');
    name.className = 'cu-file-name';
    name.maxLength = 180;
    name.value = file.uploadName || file.name;
    name.setAttribute('aria-label', '上传后的文件名');
    name.addEventListener('input', () => { file.uploadName = name.value; });
    const size = document.createElement('span');
    size.textContent = formatBytes(file.size);
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '移除';
    remove.addEventListener('click', () => { state.files.splice(index, 1); renderFiles(); });
    item.append(name, size, remove);
    host.append(item);
  });
  $('upload-files').disabled = state.uploading || !state.files.length;
  $('clear-files').disabled = state.uploading || !state.files.length;
}

function addFiles(list) {
  for (const file of list) {
    if (!file || !file.size) continue;
    if (file.size > MAX_BYTES) { showError('「' + file.name + '」超过 4GB 上限，未加入队列'); continue; }
    if (state.files.some(item => item.name === file.name && item.size === file.size)) continue;
    file.uploadName = file.name;
    state.files.push(file);
  }
  renderFiles();
}

/* ---------- Jobs ---------- */

function jobStateLabel(stateName) {
  return ({ done: '已完成', failed: '失败', cancelled: '已取消', receiving: '等待分片', queued: '排队中', uploading: '上传中' })[stateName] || stateName;
}

function renderJobs() {
  const host = $('jobs');
  host.textContent = '';
  if (!state.jobs.length) {
    const hint = document.createElement('p');
    hint.className = 'cu-hint';
    hint.textContent = '还没有上传任务。本地文件先传到服务器，再由服务器上传到所选网盘；关闭页面后任务仍会继续。';
    host.append(hint);
  }
  for (const job of state.jobs) {
    const card = document.createElement('article');
    card.className = 'cu-job';

    const head = document.createElement('div');
    head.className = 'cu-job-head';
    const name = document.createElement('strong');
    name.textContent = job.name;
    const badge = document.createElement('span');
    badge.className = 'cu-job-state ' + (job.state === 'done' ? 'done' : job.state === 'failed' ? 'failed'
      : ['uploading', 'queued'].includes(job.state) ? 'active' : '');
    badge.textContent = jobStateLabel(job.state);
    head.append(name, badge);

    const jobTargets = job.targets?.length ? job.targets : [{ provider: job.provider, providerName: job.providerName,
      targetPath: job.targetPath, state: job.state, progress: job.progress, error: job.error || '' }];

    const meta = document.createElement('p');
    meta.className = 'cu-job-meta';
    meta.textContent = [jobTargets.map(item => item.providerName || providers[item.provider] || item.provider).join(' + '),
      job.bytes ? formatBytes(job.bytes) : '大小待识别', job.source === 'bilibili' ? 'B站链接' : '本地文件',
      new Date(job.createdAt).toLocaleString('zh-CN')].join(' · ');

    const progress = document.createElement('div');
    progress.className = 'cu-progress';
    progress.setAttribute('role', 'progressbar');
    progress.setAttribute('aria-valuemin', '0');
    progress.setAttribute('aria-valuemax', '100');
    progress.setAttribute('aria-valuenow', String(Math.round(Number(job.progress) || 0)));
    progress.setAttribute('aria-label', '整体上传进度');
    const bar = document.createElement('i');
    bar.style.width = Math.max(0, Math.min(100, Number(job.progress) || 0)) + '%';
    progress.append(bar);
    const progressText = document.createElement('p');
    progressText.className = 'cu-hint';
    progressText.textContent = job.state === 'receiving'
      ? '已接收 ' + formatBytes(job.received) + ' / ' + formatBytes(job.bytes)
      : '整体进度 ' + Math.round(Number(job.progress) || 0) + '%';

    const targetList = document.createElement('div');
    targetList.className = 'cu-job-targets';
    const totalBytes = Number(job.bytes) || 0;
    for (const target of jobTargets) {
      const row = document.createElement('div');
      row.className = 'cu-job-target';
      if (target.remotePath) row.title = target.remotePath;
      const left = document.createElement('span');
      left.textContent = (target.providerName || providers[target.provider] || target.provider) + ' · ' + (target.targetPath || '/');
      const right = document.createElement('span');
      right.className = target.state === 'done' ? 'done' : target.state === 'failed' ? 'failed' : target.state === 'uploading' ? 'active' : '';
      const sent = Math.min(Number(target.bytesSent) || 0, totalBytes);
      if (target.state === 'done') right.textContent = '已完成 · ' + formatBytes(totalBytes);
      else if (target.state === 'failed') right.textContent = '失败 · 已上传 ' + formatBytes(sent) + ' / ' + formatBytes(totalBytes);
      else if (target.state === 'uploading') right.textContent = Math.round(Number(target.progress) || 0) + '% · ' + formatBytes(sent) + ' / ' + formatBytes(totalBytes);
      else right.textContent = '等待';
      row.append(left, right);
      targetList.append(row);
      if (target.error) {
        const error = document.createElement('p');
        error.className = 'cu-error-text cu-target-error';
        error.textContent = target.error;
        targetList.append(error);
      }
    }

    const stage = document.createElement('p');
    stage.className = job.state === 'failed' ? 'cu-error-text' : 'cu-hint';
    stage.textContent = job.error || job.stage || '';

    card.append(head, meta, progress, progressText, targetList, stage);

    if (job.sourceUrl) {
      const link = document.createElement('p');
      link.className = 'cu-hint';
      const anchor = document.createElement('a');
      anchor.href = job.sourceUrl;
      anchor.target = '_blank';
      anchor.rel = 'noopener noreferrer';
      anchor.textContent = '来源视频';
      link.append(anchor);
      card.append(link);
    }

    const actions = document.createElement('div');
    actions.className = 'cu-actions';
    const canRename = ['receiving', 'queued', 'failed'].includes(job.state)
      || (job.source === 'bilibili' && job.state === 'uploading' && !job.downloaded);
    if (canRename) {
      actions.append(jobButton('重命名', async () => {
        const next = await window.portalUI.prompt('新的文件名', job.name);
        if (next === null) return;
        await api('/jobs/' + job.id, { method: 'PUT', json: { name: String(next) } });
        notify('已重命名', 'success');
      }));
    }
    if (job.state === 'failed') actions.append(jobButton('重试', () => api('/jobs/' + job.id + '/retry', { method: 'POST', json: {} })));
    if (['receiving', 'queued'].includes(job.state)) actions.append(jobButton('取消', () => api('/jobs/' + job.id + '/cancel', { method: 'POST', json: {} })));
    if (['done', 'failed', 'cancelled'].includes(job.state)) actions.append(jobButton('删除记录', async () => {
      if (!await window.portalUI.confirm('删除这条任务记录？' + (job.state === 'failed' ? '未完成文件会一并删除。' : ''))) return;
      await api('/jobs/' + job.id, { method: 'DELETE' });
    }));
    if (actions.childElementCount) card.append(actions);
    host.append(card);
  }

  const pages = Math.max(1, Math.ceil(state.total / 50));
  const current = Math.floor(state.offset / 50) + 1;
  $('pagination').hidden = state.total <= 50;
  $('page-info').textContent = '第 ' + current + ' / ' + pages + ' 页 · 共 ' + state.total + ' 个任务';
  $('prev-page').disabled = state.offset <= 0;
  $('next-page').disabled = state.offset + 50 >= state.total;
  $('queue-summary').textContent = state.active ? '正在处理 ' + state.active + ' 个任务（最多并行 2 个）' : '当前没有进行中的任务';
}

function jobButton(label, action) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'btn ghost';
  button.textContent = label;
  button.addEventListener('click', async () => {
    button.disabled = true;
    try { await action(); await loadJobs(); }
    catch (error) { showError(error.message); }
    finally { button.disabled = false; }
  });
  return button;
}

async function loadJobs() {
  if (state.busy) return;
  state.busy = true;
  try {
    const data = await api('/jobs?offset=' + state.offset);
    state.jobs = data.entries || [];
    state.total = data.total || 0;
    state.active = data.active || 0;
    renderJobs();
  } finally { state.busy = false; }
}

function schedulePolling() {
  if (state.polling) clearInterval(state.polling);
  state.polling = setInterval(() => {
    if (!document.hidden) loadJobs().catch(() => {});
  }, 3000);
}

/* ---------- Upload ---------- */

function setMode(mode) {
  state.mode = mode;
  for (const button of $('mode-tabs').querySelectorAll('button')) button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
  $('mode-file').hidden = mode !== 'file';
  $('mode-link').hidden = mode !== 'link';
}

function ensureBound() {
  const missing = state.selected.filter(provider => !accountOf(provider)?.bound);
  if (missing.length) {
    showError('请先绑定' + missing.map(provider => providers[provider]).join('、') + '账号');
    $('accounts').scrollIntoView({ behavior: 'smooth', block: 'center' });
    return false;
  }
  return true;
}

async function uploadChunk(path, blob) {
  const response = await fetch('/api/cloud-upload' + path, { method: 'PUT', body: blob, headers: { 'Content-Type': 'application/octet-stream' } });
  if (response.status === 401) { location.href = '/login/'; throw new Error('请先登录'); }
  let data = null;
  try { data = await response.json(); } catch { throw new Error('分片上传响应异常'); }
  if (!response.ok || data.ok === false) throw new Error(data.error || '分片上传失败');
  return data;
}

let nameResolve = null;

function openNameDialog(title, hint, rows) {
  $('name-dialog-title').textContent = title;
  $('name-dialog-hint').textContent = hint || '';
  $('name-status').textContent = '';
  const host = $('name-list');
  host.textContent = '';
  for (const row of rows) {
    const wrap = document.createElement('div');
    wrap.className = 'cu-name-row';
    const source = document.createElement('span');
    source.className = 'cu-name-source';
    source.textContent = row.label + (row.extra ? ' · ' + row.extra : '');
    const input = document.createElement('input');
    input.dataset.key = row.key;
    input.value = row.value;
    input.maxLength = 180;
    input.setAttribute('aria-label', '文件名');
    wrap.append(source, input);
    host.append(wrap);
  }
  $('name-dialog').showModal();
  return new Promise(resolve => { nameResolve = resolve; });
}

function closeNameDialog(result) {
  const resolve = nameResolve;
  nameResolve = null;
  $('name-dialog').close();
  resolve?.(result);
}

function confirmNameDialog() {
  const names = {};
  for (const input of $('name-list').querySelectorAll('input[data-key]')) {
    const value = input.value.trim();
    if (!value) { $('name-status').textContent = '文件名不能为空'; input.focus(); return; }
    if (/[\\/\u0000-\u001f\u007f]/.test(value) || value === '.' || value === '..') {
      $('name-status').textContent = '文件名不能包含 / \\ 或控制字符';
      input.focus();
      return;
    }
    names[input.dataset.key] = value;
  }
  closeNameDialog(names);
}

async function uploadOne(file, selectedTargets) {  const uploadName = String(file.uploadName || file.name).trim() || file.name;
  const key = JSON.stringify(selectedTargets);
  let job = null, chunkBytes = CHUNK_BYTES;
  if (file.cloudJobId && file.cloudJobKey === key) {
    try {
      const resumed = await api('/jobs/' + file.cloudJobId);
      if (resumed.job?.state === 'receiving') { job = resumed.job; chunkBytes = resumed.chunkBytes || CHUNK_BYTES; }
    } catch { /* The old job expired; create a new one below. */ }
  }
  if (!job) {
    const created = await api('/jobs', { method: 'POST', json: { targets: selectedTargets, name: uploadName, bytes: file.size, mimeType: file.type } });
    job = created.job;
    chunkBytes = created.chunkBytes || CHUNK_BYTES;
    file.cloudJobId = job.id;
    file.cloudJobKey = key;
  }
  const count = Math.ceil(file.size / chunkBytes);
  let uploaded = new Set();
  try {
    const resumed = await api('/jobs/' + job.id + '/parts');
    uploaded = new Set(resumed.parts || []);
  } catch { /* Start from the first part when the list is unavailable. */ }
  for (let number = 1; number <= count; number++) {
    if (uploaded.has(number)) continue;
    const start = (number - 1) * chunkBytes;
    const blob = file.slice(start, Math.min(file.size, start + chunkBytes));
    await uploadChunk('/jobs/' + job.id + '/parts/' + number, blob);
    if (number % 8 === 0 || number === count) {
      setStatus('已传 ' + number + '/' + count + ' 片 · ' + uploadName, 'upload-status');
      loadJobs().catch(() => {});
    }
  }
  await api('/jobs/' + job.id + '/complete', { method: 'POST', json: {} });
  file.cloudJobId = null;
  file.cloudJobKey = null;
}

async function uploadFiles() {
  if (state.uploading) return;
  if (!ensureBound()) return;
  if (!state.files.length) return;
  const rows = state.files.map((file, index) => ({
    key: String(index), label: file.name, extra: formatBytes(file.size), value: file.uploadName || file.name
  }));
  const names = await openNameDialog('确认上传文件名', '可统一修改，确认后开始上传。', rows);
  if (!names) return;
  state.files.forEach((file, index) => { file.uploadName = names[String(index)]; });
  renderFiles();
  const selectedTargets = targets();
  state.uploading = true;
  renderFiles();
  const files = state.files.slice();
  try {
    for (let index = 0; index < files.length; index++) {
      const file = files[index];
      setStatus('正在上传 ' + (index + 1) + '/' + files.length + '：' + (file.uploadName || file.name), 'upload-status');
      await uploadOne(file, selectedTargets);
      state.files = state.files.filter(item => item !== file);
      renderFiles();
    }
    setStatus('已全部提交到上传队列', 'upload-status');
    notify('文件已提交上传', 'success');
    showError('');
  } catch (error) {
    showError(error.message);
    setStatus('已停止，已提交的任务仍在服务器队列中', 'upload-status');
  } finally {
    state.uploading = false;
    renderFiles();
    await loadJobs().catch(() => {});
  }
}

async function uploadLinks() {
  if (!ensureBound()) return;
  const selectedTargets = targets();
  const urls = $('links').value.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (!urls.length) { showError('请粘贴至少一条B站链接'); return; }
  if (urls.length > 20) { showError('每批最多 20 条链接'); return; }
  setStatus('正在解析B站视频标题…', 'link-status');
  try {
    const preview = await api('/links/preview', { method: 'POST', json: { urls } });
    const results = preview.results || [];
    const valid = results.filter(item => !item.error);
    const invalid = results.filter(item => item.error);
    if (!valid.length) {
      showError(invalid.map(item => item.error).slice(0, 3).join('；') || '没有可用的B站链接');
      setStatus('', 'link-status');
      return;
    }
    const rows = valid.map((item, index) => ({
      key: String(index),
      label: item.url,
      extra: item.duration ? '时长 ' + formatDuration(item.duration) : '',
      value: String(item.title || 'B站视频').slice(0, 160) + '.mp4'
    }));
    const names = await openNameDialog('确认B站视频文件名', '已解析默认标题，可修改；确认后加入上传队列。', rows);
    if (!names) { setStatus('', 'link-status'); return; }
    setStatus('正在加入上传队列…', 'link-status');
    const data = await api('/links', { method: 'POST', json: {
      targets: selectedTargets,
      items: valid.map((item, index) => ({ url: item.url, name: names[String(index)] }))
    } });
    const invalidResult = data.results.filter(item => item.status === 'invalid');
    const duplicate = data.results.filter(item => item.status === 'duplicate');
    const partial = Number(data.partial) || 0;
    setStatus('已加入 ' + data.accepted + ' 条' + (partial ? '（' + partial + ' 条仅补充缺失网盘）' : '')
      + '，重复 ' + duplicate.length + ' 条，无效 ' + (invalid.length + invalidResult.length) + ' 条', 'link-status');
    const errors = invalid.map(item => item.error).concat(invalidResult.map(item => item.error));
    if (errors.length) showError(errors.slice(0, 3).join('；'));
    else showError('');
    if (data.accepted) $('links').value = '';
    await loadJobs();
  } catch (error) { showError(error.message); setStatus('', 'link-status'); }
}

/* ---------- Folder picker ---------- */

async function openFolderDialog(provider) {
  if (!accountOf(provider)?.bound) { showError('请先绑定' + providers[provider] + '账号'); return; }
  state.browseProvider = provider;
  state.folderPath = '/';
  $('folder-dialog').showModal();
  await loadFolder('/');
}

async function loadFolder(path) {
  state.folderPath = normalizePath(path);
  $('folder-path').textContent = providers[state.browseProvider] + ' · '
    + (state.folderPath === '/' ? '/（网盘根目录）' : state.folderPath);
  $('folder-list').textContent = '';
  $('folder-status').textContent = '正在读取目录…';
  $('folder-up').disabled = state.folderPath === '/';
  try {
    const data = await api('/accounts/' + state.browseProvider + '/dirs?path=' + encodeURIComponent(state.folderPath));
    $('folder-status').textContent = data.folders?.length ? '' : '当前文件夹没有子文件夹';
    for (const folder of data.folders || []) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = '📁 ' + folder.name;
      button.addEventListener('click', () => loadFolder(folder.path));
      $('folder-list').append(button);
    }
  } catch (error) {
    $('folder-status').textContent = error.message;
  }
}

async function createFolder() {
  const name = $('folder-name').value.trim();
  if (!name) { $('folder-status').textContent = '请输入文件夹名称'; return; }
  const target = state.folderPath === '/' ? '/' + name : state.folderPath + '/' + name;
  $('folder-status').textContent = '正在创建…';
  try {
    await api('/accounts/' + state.browseProvider + '/dirs', { method: 'POST', json: { path: target } });
    $('folder-name').value = '';
    await loadFolder(target);
  } catch (error) { $('folder-status').textContent = error.message; }
}

/* ---------- Binding ---------- */

let bindPoll = null;
let bindBusy = false;

function stopBindPoll() {
  if (bindPoll) clearInterval(bindPoll);
  bindPoll = null;
  bindBusy = false;
}

async function openBindDialog(provider) {
  stopBindPoll();
  const dialog = $(provider === '115' ? 'bind-115' : 'bind-baidu');
  if (provider === '115') {
    $('bind-115-qr').hidden = true;
    $('bind-115-qr').removeAttribute('src');
    $('bind-115-status').textContent = '';
    $('bind-115-token').value = '';
  } else {
    $('bind-baidu-status').textContent = '';
    $('bind-baidu-code').value = '';
    $('bind-baidu-token').value = '';
    $('bind-baidu-link').hidden = true;
  }
  dialog.showModal();
  if (provider === 'baidu') {
    try {
      const data = await api('/accounts/baidu/login', { method: 'POST', json: {} });
      if (data.authUrl) {
        $('bind-baidu-link').href = data.authUrl;
        $('bind-baidu-link').hidden = false;
      }
    } catch (error) { $('bind-baidu-status').textContent = error.message; }
  }
}

async function start115Login() {
  $('bind-115-status').textContent = '正在生成二维码…';
  try {
    const data = await api('/accounts/115/login', { method: 'POST', json: {} });
    $('bind-115-qr').src = data.qrImage;
    $('bind-115-qr').hidden = false;
    $('bind-115-status').textContent = '请用 115 手机客户端扫码并确认';
    stopBindPoll();
    bindPoll = setInterval(async () => {
      if (bindBusy) return;
      bindBusy = true;
      try {
        const result = await api('/accounts/115/poll', { method: 'POST', json: {} });
        if (result.status === 'scanned') $('bind-115-status').textContent = '已扫码，请在手机上确认';
        if (result.status === 'waiting') $('bind-115-status').textContent = '等待扫码…';
        if (result.status === 'expired') { stopBindPoll(); $('bind-115-status').textContent = '二维码已过期，请重新生成'; }
        if (result.status === 'connected') {
          stopBindPoll();
          $('bind-115').close();
          await loadAccounts();
          notify('115 网盘已绑定', 'success');
        }
      } catch (error) {
        stopBindPoll();
        $('bind-115-status').textContent = error.message;
      } finally { bindBusy = false; }
    }, 3000);
  } catch (error) { $('bind-115-status').textContent = error.message; }
}

async function saveBindToken(provider) {
  const input = $(provider === '115' ? 'bind-115-token' : 'bind-baidu-token');
  const status = $(provider === '115' ? 'bind-115-status' : 'bind-baidu-status');
  const token = input.value.trim();
  if (!token) { status.textContent = '请填写刷新令牌'; return; }
  status.textContent = '正在验证令牌…';
  try {
    await api('/accounts/' + provider + '/tokens', { method: 'PUT', json: { refreshToken: token } });
    input.value = '';
    status.textContent = '绑定成功';
    $(provider === '115' ? 'bind-115' : 'bind-baidu').close();
    await loadAccounts();
    notify(providers[provider] + '已绑定', 'success');
  } catch (error) { status.textContent = error.message; }
}

async function exchangeBaiduCode() {
  const code = $('bind-baidu-code').value.trim();
  if (!code) { $('bind-baidu-status').textContent = '请填写授权码'; return; }
  $('bind-baidu-status').textContent = '正在验证授权码…';
  try {
    await api('/accounts/baidu/code', { method: 'POST', json: { code } });
    $('bind-baidu').close();
    await loadAccounts();
    notify('百度网盘已绑定', 'success');
  } catch (error) { $('bind-baidu-status').textContent = error.message; }
}

/* ---------- Wiring ---------- */

function bindEvents() {
  for (const form of document.querySelectorAll('dialog.cu-dialog form')) {
    form.addEventListener('submit', event => event.preventDefault());
  }
  $('folder-name').addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); createFolder(); } });

  $('provider-tabs').addEventListener('click', event => {
    const button = event.target.closest('button[data-provider]');
    if (button) toggleProvider(button.dataset.provider);
  });
  $('mode-tabs').addEventListener('click', event => {
    const button = event.target.closest('button[data-mode]');
    if (button) setMode(button.dataset.mode);
  });

  $('target-rows').addEventListener('input', event => {
    const input = event.target.closest('input[data-provider]');
    if (!input) return;
    state.paths[input.dataset.provider] = input.value.trim() || '/';
    state.pathTouched[input.dataset.provider] = true;
  });
  $('target-rows').addEventListener('change', event => {
    const input = event.target.closest('input[data-provider]');
    if (!input) return;
    input.value = normalizePath(input.value);
    state.paths[input.dataset.provider] = input.value;
  });
  $('target-rows').addEventListener('click', event => {
    const browse = event.target.closest('button[data-browse]');
    if (browse) { openFolderDialog(browse.dataset.browse); return; }
    const favorite = event.target.closest('button[data-fav]');
    if (favorite) saveFavorite(favorite.dataset.fav);
  });

  $('accounts-refresh').addEventListener('click', () => loadAccounts().catch(error => showError(error.message)));

  $('files').addEventListener('change', event => { addFiles(event.target.files); event.target.value = ''; });
  const drop = $('drop-zone');
  drop.addEventListener('dragover', event => { event.preventDefault(); drop.classList.add('dragover'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('dragover'));
  drop.addEventListener('drop', event => {
    event.preventDefault();
    drop.classList.remove('dragover');
    addFiles(event.dataTransfer?.files || []);
  });
  $('clear-files').addEventListener('click', () => { state.files = []; renderFiles(); });
  $('upload-files').addEventListener('click', uploadFiles);
  $('upload-links').addEventListener('click', uploadLinks);
  $('prev-page').addEventListener('click', () => { state.offset = Math.max(0, state.offset - 50); loadJobs().catch(error => showError(error.message)); });
  $('next-page').addEventListener('click', () => { state.offset += 50; loadJobs().catch(error => showError(error.message)); });

  $('folder-root').addEventListener('click', () => loadFolder('/'));
  $('folder-up').addEventListener('click', () => loadFolder(parentPath(state.folderPath)));
  $('folder-create').addEventListener('click', createFolder);
  $('folder-choose').addEventListener('click', () => {
    setTargetPath(state.browseProvider, state.folderPath);
    $('folder-dialog').close();
  });
  $('folder-close').addEventListener('click', () => $('folder-dialog').close());

  $('bind-115-start').addEventListener('click', start115Login);
  $('bind-115-save').addEventListener('click', () => saveBindToken('115'));
  $('bind-115-close').addEventListener('click', () => { stopBindPoll(); $('bind-115').close(); });
  $('bind-baidu-exchange').addEventListener('click', exchangeBaiduCode);
  $('bind-baidu-save').addEventListener('click', () => saveBindToken('baidu'));
  $('bind-baidu-close').addEventListener('click', () => $('bind-baidu').close());
  $('bind-115').addEventListener('close', stopBindPoll);
  $('name-confirm').addEventListener('click', confirmNameDialog);
  $('name-cancel').addEventListener('click', () => closeNameDialog(null));
  $('name-dialog').addEventListener('close', () => {
    if (!nameResolve) return;
    const resolve = nameResolve;
    nameResolve = null;
    resolve(null);
  });

  document.addEventListener('visibilitychange', () => { if (!document.hidden) loadJobs().catch(() => {}); });
  window.addEventListener('online', () => loadJobs().catch(() => {}));
}

async function boot() {
  bindEvents();
  renderFiles();
  renderProviderTabs();
  renderTargets();
  setMode('file');
  try {
    await Promise.all([loadAccounts(), loadFavorites(), loadJobs()]);
  } catch (error) { showError(error.message); }
  schedulePolling();
}

boot();
