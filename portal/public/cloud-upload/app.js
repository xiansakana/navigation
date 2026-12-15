const state = {
  provider: '115',
  mode: 'file',
  path: '/',
  folderPath: '/',
  files: [],
  accounts: [],
  favorites: [],
  jobs: [],
  total: 0,
  offset: 0,
  active: 0,
  uploading: false,
  polling: null,
  busy: false,
  pathTouched: false
};

const $ = id => document.getElementById(id);
const CHUNK_BYTES = 4 * 1024 * 1024;
const MAX_BYTES = 4 * 1024 * 1024 * 1024;
const providers = { '115': '115 网盘', baidu: '百度网盘' };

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

function normalizePath(value) {
  let text = String(value || '').trim().replace(/\\/g, '/');
  if (!text.startsWith('/')) text = '/' + text;
  const segments = text.split('/').filter(Boolean);
  return segments.length ? '/' + segments.join('/') : '/';
}

function joinPath(base, name) {
  const parent = normalizePath(base);
  return parent === '/' ? '/' + name : parent + '/' + name;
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
  applyDefaultPath();
}

function applyDefaultPath() {
  if (state.pathTouched) return;
  const account = accountOf(state.provider);
  const next = account?.bound ? (account.defaultPath || '/') : '/';
  state.path = next;
  $('target-path').value = next;
}

function renderFavorites() {
  const host = $('favorites');
  host.textContent = '';
  const items = state.favorites.filter(item => item.provider === state.provider);
  if (!items.length) {
    const hint = document.createElement('p');
    hint.className = 'cu-hint';
    hint.textContent = '还没有快捷路径。填写目标文件夹后点「收藏此路径」，批量上传时可一键切换。';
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
    pick.append(document.createTextNode(item.label));
    const pathLabel = document.createElement('span');
    pathLabel.textContent = item.path;
    pick.append(pathLabel);
    pick.addEventListener('click', () => { state.pathTouched = true; $('target-path').value = item.path; state.path = item.path; });
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'remove';
    remove.title = '删除快捷路径';
    remove.setAttribute('aria-label', '删除快捷路径 ' + item.label);
    remove.textContent = '×';
    remove.addEventListener('click', async () => {
      try { const data = await api('/favorites/' + item.id, { method: 'DELETE' }); state.favorites = data.favorites; renderFavorites(); }
      catch (error) { showError(error.message); }
    });
    chip.append(pick, remove);
    host.append(chip);
  }
}

async function loadFavorites() {
  const data = await api('/favorites?provider=' + encodeURIComponent(state.provider));
  state.favorites = data.favorites || [];
  renderFavorites();
}

async function saveFavorite() {
  const targetPath = normalizePath($('target-path').value);
  if (targetPath === '/') { showError('请先填写具体的目标文件夹再收藏'); return; }
  const label = await window.portalUI.prompt('快捷名称（留空使用文件夹名）', targetPath.split('/').filter(Boolean).pop() || targetPath);
  if (label === null) return;
  try {
    const data = await api('/favorites', { method: 'POST', json: { provider: state.provider, path: targetPath, label: String(label || '').trim() } });
    state.favorites = data.favorites;
    renderFavorites();
    notify('已收藏目标文件夹', 'success');
    showError('');
  } catch (error) { showError(error.message); }
}

function renderFiles() {
  const host = $('file-list');
  host.textContent = '';
  state.files.forEach((file, index) => {
    const item = document.createElement('li');
    const name = document.createElement('div');
    name.textContent = file.name;
    const size = document.createElement('span');
    size.textContent = formatBytes(file.size);
    name.append(size);
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '移除';
    remove.addEventListener('click', () => { state.files.splice(index, 1); renderFiles(); });
    item.append(name, remove);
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
    state.files.push(file);
  }
  renderFiles();
}

function renderJobs() {
  const host = $('jobs');
  host.textContent = '';
  if (!state.jobs.length) {
    const hint = document.createElement('p');
    hint.className = 'cu-hint';
    hint.textContent = '还没有上传任务。本地文件先传到服务器，再由服务器上传到网盘；关闭页面后任务仍会继续。';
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
      : ['uploading', 'downloading', 'queued'].includes(job.state) ? 'active' : '');
    badge.textContent = job.state === 'done' ? '已完成' : job.state === 'failed' ? '失败'
      : job.state === 'cancelled' ? '已取消' : job.state === 'receiving' ? '等待分片'
      : job.state === 'queued' ? '排队中' : '上传中';
    head.append(name, badge);

    const meta = document.createElement('p');
    meta.className = 'cu-job-meta';
    meta.textContent = [job.providerName, job.targetPath, job.bytes ? formatBytes(job.bytes) : '大小待识别',
      job.source === 'bilibili' ? 'B站链接' : '本地文件', new Date(job.createdAt).toLocaleString('zh-CN')].join(' · ');

    const progress = document.createElement('div');
    progress.className = 'cu-progress';
    const bar = document.createElement('i');
    bar.style.width = Math.max(0, Math.min(100, Number(job.progress) || 0)) + '%';
    progress.append(bar);

    const stage = document.createElement('p');
    stage.className = job.error ? 'cu-error-text' : 'cu-hint';
    stage.textContent = job.error || job.stage || '';

    card.append(head, meta, progress, stage);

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
    if (job.remotePath && job.state === 'done') {
      const remote = document.createElement('p');
      remote.className = 'cu-hint';
      remote.textContent = '已上传到：' + job.remotePath;
      card.append(remote);
    }

    const actions = document.createElement('div');
    actions.className = 'cu-actions';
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

function setMode(mode) {
  state.mode = mode;
  for (const button of $('mode-tabs').querySelectorAll('button')) button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
  $('mode-file').hidden = mode !== 'file';
  $('mode-link').hidden = mode !== 'link';
}

function setProvider(provider) {
  state.provider = provider;
  state.pathTouched = false;
  for (const button of $('provider-tabs').querySelectorAll('button')) button.setAttribute('aria-pressed', String(button.dataset.provider === provider));
  applyDefaultPath();
  loadFavorites().catch(error => showError(error.message));
}

function ensureBound() {
  const account = accountOf(state.provider);
  if (!account?.bound) {
    showError('请先绑定' + providers[state.provider] + '账号');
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

async function uploadOne(file, targetPath) {
  let job = null, chunkBytes = CHUNK_BYTES;
  // Resume the same receiving job after a network failure instead of leaving a
  // second partial copy on the server.
  if (file.cloudJobId) {
    try {
      const resumed = await api('/jobs/' + file.cloudJobId);
      if (resumed.job?.state === 'receiving') { job = resumed.job; chunkBytes = resumed.chunkBytes || CHUNK_BYTES; }
    } catch { /* The old job expired; create a new one below. */ }
  }
  if (!job) {
    const created = await api('/jobs', { method: 'POST', json: { provider: state.provider, targetPath, name: file.name, bytes: file.size, mimeType: file.type } });
    job = created.job;
    chunkBytes = created.chunkBytes || CHUNK_BYTES;
    file.cloudJobId = job.id;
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
      setStatus('已传 ' + number + '/' + count + ' 片 · ' + file.name, 'upload-status');
      loadJobs().catch(() => {});
    }
  }
  await api('/jobs/' + job.id + '/complete', { method: 'POST', json: {} });
  file.cloudJobId = null;
}

async function uploadFiles() {
  if (state.uploading) return;
  if (!ensureBound()) return;
  const targetPath = normalizePath($('target-path').value);
  if (!state.files.length) return;
  state.uploading = true;
  renderFiles();
  const files = state.files.slice();
  try {
    for (let index = 0; index < files.length; index++) {
      const file = files[index];
      setStatus('正在上传 ' + (index + 1) + '/' + files.length + '：' + file.name, 'upload-status');
      await uploadOne(file, targetPath);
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
  const targetPath = normalizePath($('target-path').value);
  const urls = $('links').value.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (!urls.length) { showError('请粘贴至少一条B站链接'); return; }
  if (urls.length > 20) { showError('每批最多 20 条链接'); return; }
  setStatus('正在提交链接…', 'link-status');
  try {
    const data = await api('/links', { method: 'POST', json: { provider: state.provider, targetPath, urls } });
    const invalid = data.results.filter(item => item.status === 'invalid');
    const duplicate = data.results.filter(item => item.status === 'duplicate');
    setStatus('已加入 ' + data.accepted + ' 条，重复 ' + duplicate.length + ' 条，无效 ' + invalid.length + ' 条', 'link-status');
    if (invalid.length) showError(invalid.map(item => item.error).slice(0, 3).join('；'));
    else showError('');
    if (data.accepted) $('links').value = '';
    await loadJobs();
  } catch (error) { showError(error.message); setStatus('', 'link-status'); }
}

/* ---------- Folder picker ---------- */

async function openFolderDialog(path = '/') {
  if (!ensureBound()) return;
  state.folderPath = normalizePath(path);
  $('folder-dialog').showModal();
  await loadFolder(state.folderPath);
}

async function loadFolder(path) {
  state.folderPath = normalizePath(path);
  $('folder-path').textContent = state.folderPath === '/' ? '/（网盘根目录）' : state.folderPath;
  $('folder-list').textContent = '';
  $('folder-status').textContent = '正在读取目录…';
  $('folder-up').disabled = state.folderPath === '/';
  try {
    const data = await api('/accounts/' + state.provider + '/dirs?path=' + encodeURIComponent(state.folderPath));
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
  const target = joinPath(state.folderPath, name);
  $('folder-status').textContent = '正在创建…';
  try {
    await api('/accounts/' + state.provider + '/dirs', { method: 'POST', json: { path: target } });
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
    if (bindPoll) clearInterval(bindPoll);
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
  // Dialogs use method="dialog"; prevent Enter from closing them before the
  // explicit action button is pressed.
  for (const form of document.querySelectorAll('dialog.cu-dialog form')) {
    form.addEventListener('submit', event => event.preventDefault());
  }
  $('folder-name').addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); createFolder(); } });
  $('provider-tabs').addEventListener('click', event => {
    const button = event.target.closest('button[data-provider]');
    if (button) setProvider(button.dataset.provider);
  });
  $('mode-tabs').addEventListener('click', event => {
    const button = event.target.closest('button[data-mode]');
    if (button) setMode(button.dataset.mode);
  });
  $('target-path').addEventListener('change', () => { state.pathTouched = true; state.path = normalizePath($('target-path').value); });
  $('save-favorite').addEventListener('click', saveFavorite);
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

  $('browse').addEventListener('click', () => openFolderDialog());
  $('folder-root').addEventListener('click', () => loadFolder('/'));
  $('folder-up').addEventListener('click', () => loadFolder(parentPath(state.folderPath)));
  $('folder-create').addEventListener('click', createFolder);
  $('folder-choose').addEventListener('click', () => {
    state.pathTouched = true;
    $('target-path').value = state.folderPath;
    state.path = state.folderPath;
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

  document.addEventListener('visibilitychange', () => { if (!document.hidden) loadJobs().catch(() => {}); });
  window.addEventListener('online', () => loadJobs().catch(() => {}));
}

async function boot() {
  bindEvents();
  renderFiles();
  setMode('file');
  try {
    await Promise.all([loadAccounts(), loadFavorites(), loadJobs()]);
  } catch (error) { showError(error.message); }
  schedulePolling();
}

boot();
