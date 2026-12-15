import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { hasPermission } from './rbac.js';
import { body, bytes, lock } from './knowledge-http.js';
import { cloudUploadAccounts } from './cloud-upload-accounts.js';
import { assembleParts, partCount, runCloudUploadJob } from './cloud-upload-engine.js';
import {
  CHUNK_BYTES, MAX_FAVORITES, MAX_FILE_BYTES, PROVIDERS, cloudUploadPrefs, createJobStore,
  mutateCloudUploadPrefs, newJobId, normalizeFavoriteLabel, normalizeFileName, normalizeFolderPath,
  providerName, publicJob
} from './cloud-upload-store.js';

const store = createJobStore();

export function canCloudUpload(session, action = 'view') {
  return !!session?.userId && !session.isGuest && hasPermission(session.permissions || [], 'cloud-upload:' + action);
}

function failure(res, json, error) {
  if (/^SQLITE_(BUSY|LOCKED)/.test(error.code || '')) {
    res.setHeader('Retry-After', '1');
    return json(res, 503, { ok: false, error: '云盘上传正在写入，请稍后重试' });
  }
  return json(res, error.status || 400, { ok: false, error: error.message || '云盘上传操作失败' });
}

async function repository(identity) {
  return identity || (await import('./postgres-rbac.js')).portalIdentity;
}

async function writePart(directory, number, data) {
  const temporary = path.join(directory, 'part-' + number + '.' + crypto.randomBytes(4).toString('hex'));
  await fsp.writeFile(temporary, data, { mode: 0o600 });
  try { await fsp.rename(temporary, path.join(directory, 'part-' + number)); }
  finally { await fsp.rm(temporary, { force: true }); }
}

async function receivedParts(directory) {
  let entries = [];
  try { entries = await fsp.readdir(directory); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  return entries.filter(name => /^part-\d+$/.test(name)).map(name => Number(name.slice(5))).sort((a, b) => a - b);
}

function allowed(session, action, json, res, message) {
  if (canCloudUpload(session, action)) return true;
  json(res, 403, { ok: false, error: message || '无权执行此云盘上传操作' });
  return false;
}

async function handleAccounts(req, res, url, session, json, accounts) {
  const route = url.pathname.slice('/api/cloud-upload'.length);
  if (route === '/accounts' && req.method === 'GET') {
    if (!allowed(session, 'account:view', json, res, '无权查看网盘绑定状态')) return true;
    json(res, 200, { ok: true, accounts: await accounts.list(session.userId) });
    return true;
  }
  const match = /^\/accounts\/(115|baidu)(?:\/(login|poll|tokens|code|dirs))?$/.exec(route);
  if (!match) return false;
  const [, provider, action] = match;
  if (!action && req.method === 'DELETE') {
    if (!allowed(session, 'account:edit', json, res, '无权解绑网盘账号')) return true;
    json(res, 200, { ok: true, account: await accounts.unlink(session.userId, provider) });
    return true;
  }
  if (action === 'login' && req.method === 'POST') {
    if (!allowed(session, 'account:edit', json, res, '无权绑定网盘账号')) return true;
    await body(req, 1024);
    json(res, 200, { ok: true, ...await accounts.loginStart(session.userId, provider) });
    return true;
  }
  if (action === 'poll' && req.method === 'POST') {
    if (!allowed(session, 'account:edit', json, res, '无权绑定网盘账号')) return true;
    await body(req, 1024);
    json(res, 200, { ok: true, ...await accounts.loginPoll(session.userId, provider) });
    return true;
  }
  if (action === 'tokens' && req.method === 'PUT') {
    if (!allowed(session, 'account:edit', json, res, '无权绑定网盘账号')) return true;
    const input = await body(req, 8192);
    json(res, 200, { ok: true, account: await accounts.saveToken(session.userId, provider, input) });
    return true;
  }
  if (action === 'code' && req.method === 'POST') {
    if (!allowed(session, 'account:edit', json, res, '无权绑定网盘账号')) return true;
    const input = await body(req, 8192);
    json(res, 200, { ok: true, account: await accounts.exchangeCode(session.userId, provider, input.code) });
    return true;
  }
  if (action === 'dirs' && req.method === 'GET') {
    if (!allowed(session, 'folder:view', json, res, '无权浏览网盘目录')) return true;
    const client = await accounts.client(session.userId, provider);
    json(res, 200, { ok: true, ...await client.list(normalizeFolderPath(url.searchParams.get('path') || '/')) });
    return true;
  }
  if (action === 'dirs' && req.method === 'POST') {
    if (!allowed(session, 'upload:edit', json, res, '无新建文件夹权限')) return true;
    const input = await body(req, 4096);
    const target = normalizeFolderPath(input.path, { allowRoot: false });
    const client = await accounts.client(session.userId, provider);
    await client.mkdir(target);
    json(res, 200, { ok: true, path: target });
    return true;
  }
  return false;
}

async function handleFavorites(req, res, url, session, json, identity, config) {
  const route = url.pathname.slice('/api/cloud-upload'.length);
  if (route === '/favorites' && req.method === 'GET') {
    if (!allowed(session, 'view', json, res)) return true;
    const prefs = cloudUploadPrefs(await identity.load(config), session.userId);
    const provider = url.searchParams.get('provider');
    json(res, 200, { ok: true, favorites: prefs.favorites.filter(item => !provider || item.provider === provider) });
    return true;
  }
  if (route === '/favorites' && req.method === 'POST') {
    if (!allowed(session, 'favorites:edit', json, res, '无权维护快捷路径')) return true;
    const input = await body(req, 4096);
    const provider = providerName(input.provider);
    const target = normalizeFolderPath(input.path, { allowRoot: false });
    const label = normalizeFavoriteLabel(input.label, path.posix.basename(target));
    const prefs = await mutateCloudUploadPrefs(identity, config, session.userId, current => {
      const existing = current.favorites.find(item => item.provider === provider && item.path === target);
      if (existing) { existing.label = label; return current; }
      if (current.favorites.length >= MAX_FAVORITES) throw Object.assign(new Error('最多保存 ' + MAX_FAVORITES + ' 个快捷路径'), { status: 409 });
      current.favorites.push({ id: crypto.randomBytes(8).toString('hex'), provider, path: target, label, createdAt: Date.now() });
      return current;
    });
    json(res, 200, { ok: true, favorites: prefs.favorites.filter(item => item.provider === provider) });
    return true;
  }
  const remove = /^\/favorites\/([a-f0-9]{16})$/.exec(route);
  if (remove && req.method === 'DELETE') {
    if (!allowed(session, 'favorites:edit', json, res, '无权维护快捷路径')) return true;
    const prefs = await mutateCloudUploadPrefs(identity, config, session.userId, current => {
      current.favorites = current.favorites.filter(item => item.id !== remove[1]);
      return current;
    });
    json(res, 200, { ok: true, favorites: prefs.favorites });
    return true;
  }
  return false;
}

async function validateTarget(accounts, uid, provider, targetPath) {
  const status = await accounts.status(uid, provider);
  if (!status.bound) throw Object.assign(new Error(status.gatewayError || '请先绑定' + PROVIDERS[provider].name), { status: 409 });
  const client = await accounts.client(uid, provider);
  client.checkTarget?.(targetPath);
  try { await client.list(targetPath); }
  catch (error) {
    // The last path segment is created before upload; only the parent must exist.
    const parent = path.posix.dirname(targetPath);
    if (parent === targetPath) throw error;
    try { await client.list(parent); }
    catch { throw error; }
  }
  return client;
}

function bilibiliLabel(url) {
  return String(url).match(/\/video\/(BV[A-Za-z0-9]{10})/i)?.[1] || 'video';
}

function requestedTargets(input) {
  const raw = Array.isArray(input.targets) && input.targets.length ? input.targets
    : input.provider ? [{ provider: input.provider, targetPath: input.targetPath }] : [];
  if (!raw.length || raw.length > 2) throw new Error('请至少选择一个网盘');
  const seen = new Set();
  return raw.map(item => {
    const provider = providerName(item.provider);
    if (seen.has(provider)) throw new Error('同一网盘不能重复选择');
    seen.add(provider);
    return { provider, targetPath: normalizeFolderPath(item.targetPath) };
  });
}

function queuedTargets(targets) {
  return targets.map(target => ({ ...target, state: 'queued', progress: 0, bytesSent: 0, error: '', remotePath: '' }));
}

const previewRequests = new Map();

async function previewLinkTitles(uid, urls) {
  const now = Date.now();
  for (const [key, value] of previewRequests) if (now - value.since > 60000 && !value.busy) previewRequests.delete(key);
  const rate = previewRequests.get(uid) || { since: now, count: 0, busy: false };
  if (rate.busy || rate.count + urls.length > 40) throw Object.assign(new Error('标题解析过于频繁，请稍后重试'), { status: 429 });
  rate.busy = true; rate.count += urls.length; previewRequests.set(uid, rate);
  try {
    const { bilibiliUrl, inspectBilibili } = await import('./knowledge-bilibili.js');
    let cookie = '';
    try {
      const { getKnowledgeDatabase } = await import('./knowledge-runtime.js');
      const { bilibiliAccount } = await import('./knowledge-bilibili-account.js');
      cookie = await bilibiliAccount(getKnowledgeDatabase()).credentials(uid);
    } catch { /* Preview also works without a bound B站 account. */ }
    const results = [];
    let cursor = 0;
    const worker = async () => {
      while (cursor < urls.length) {
        const index = cursor++;
        const raw = String(urls[index] || '').trim();
        try {
          const url = bilibiliUrl(raw);
          const info = await inspectBilibili(url, { cookie });
          results[index] = { index, url: info.sourceUrl, title: info.title, duration: info.duration };
        } catch (error) {
          results[index] = { index, url: raw.slice(0, 1500), error: error.message };
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(3, urls.length) }, worker));
    return results;
  } finally { rate.busy = false; }
}

const DEDUPE_STATES = ['queued', 'uploading', 'done', 'failed'];

export function coveredProviders(jobs, url) {
  const covered = new Set();
  for (const job of jobs) {
    if (job.sourceUrl !== url) continue;
    if (['queued', 'uploading', 'done'].includes(job.state)) {
      for (const target of job.targets || []) covered.add(target.provider);
    } else if (job.state === 'failed') {
      // Only providers that already completed count; failed ones may be re-added.
      for (const target of job.targets || []) if (target.state === 'done') covered.add(target.provider);
    }
  }
  return covered;
}

async function handleJobs(req, res, url, session, json, accounts) {
  const route = url.pathname.slice('/api/cloud-upload'.length);
  if (route === '/jobs' && req.method === 'GET') {
    if (!allowed(session, 'view', json, res)) return true;
    const offset = Math.max(0, Math.floor(Number(url.searchParams.get('offset')) || 0));
    const result = await store.list(session.userId, offset);
    json(res, 200, { ok: true, ...result, active: await store.active(session.userId), capacity: 2, chunkBytes: CHUNK_BYTES, maxBytes: MAX_FILE_BYTES });
    return true;
  }
  if (route === '/jobs' && req.method === 'POST') {
    if (!allowed(session, 'upload:edit', json, res, '无上传权限')) return true;
    const input = await body(req, 8192);
    const targets = requestedTargets(input);
    const name = normalizeFileName(input.name);
    const size = Number(input.bytes);
    if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_FILE_BYTES) throw new Error('单个文件需在 1 字节到 4GB 之间');
    for (const target of targets) await validateTarget(accounts, session.userId, target.provider, target.targetPath);
    const job = await store.create({ id: newJobId(), userId: session.userId, targets: queuedTargets(targets),
      provider: targets[0].provider, targetPath: targets[0].targetPath, name, bytes: size,
      mimeType: String(input.mimeType || '').slice(0, 100), source: 'local', state: 'receiving', stage: '等待上传' });
    json(res, 201, { ok: true, job: publicJob(job), chunkBytes: CHUNK_BYTES });
    return true;
  }
  if (route === '/links/preview' && req.method === 'POST') {
    if (!allowed(session, 'upload:edit', json, res, '无上传权限')) return true;
    const input = await body(req, 262144);
    const urls = Array.isArray(input.urls) ? input.urls.map(item => String(item || '').trim()).filter(Boolean) : [];
    if (!urls.length || urls.length > 20) throw new Error('每批支持 1 到 20 条B站链接');
    json(res, 200, { ok: true, results: await previewLinkTitles(session.userId, urls) });
    return true;
  }
  if (route === '/links' && req.method === 'POST') {
    if (!allowed(session, 'upload:edit', json, res, '无上传权限')) return true;
    const input = await body(req, 262144);
    const targets = requestedTargets(input);
    const urls = Array.isArray(input.urls) ? input.urls : [];
    const entries = Array.isArray(input.items) && input.items.length
      ? input.items.map(item => ({ url: item?.url, name: item?.name }))
      : urls.map(url => ({ url }));
    if (!entries.length || entries.length > 20) throw new Error('每批支持 1 到 20 条B站链接');
    const { bilibiliUrl } = await import('./knowledge-bilibili.js');
    for (const target of targets) await validateTarget(accounts, session.userId, target.provider, target.targetPath);
    const jobs = store.all().filter(job => job.userId === session.userId && job.sourceUrl && DEDUPE_STATES.includes(job.state));
    const results = [];
    for (const entry of entries) {
      let url;
      try { url = bilibiliUrl(String(entry.url || '').trim()); }
      catch (error) { results.push({ status: 'invalid', error: error.message, url: String(entry.url || '').slice(0, 1500) }); continue; }
      const customName = entry.name ? normalizeFileName(String(entry.name)) : '';
      const covered = coveredProviders(jobs, url);
      const missing = targets.filter(target => !covered.has(target.provider));
      if (!missing.length) { results.push({ status: 'duplicate', url }); continue; }
      const job = await store.create({ id: newJobId(), userId: session.userId, targets: queuedTargets(missing),
        provider: missing[0].provider, targetPath: missing[0].targetPath,
        name: customName || 'B站视频-' + bilibiliLabel(url) + '.mp4', customName,
        bytes: 0, source: 'bilibili', sourceUrl: url,
        state: 'queued', stage: '等待下载B站视频' });
      jobs.push(job);
      results.push({ status: 'accepted', id: job.id, url, name: job.name, providers: missing.map(target => target.provider),
        partial: missing.length < targets.length });
    }
    resumeWorker();
    json(res, 202, { ok: true, accepted: results.filter(item => item.status === 'accepted').length,
      partial: results.filter(item => item.partial).length, results });
    return true;
  }
  const match = /^\/jobs\/([a-f0-9]{32})(?:\/(parts(?:\/([1-9]\d{0,3}))?|complete|retry|cancel))?$/.exec(route);
  if (!match) return false;
  const id = match[1], operation = match[2], part = match[3];
  if (operation === 'parts' && !part && req.method === 'GET') {
    if (!allowed(session, 'view', json, res)) return true;
    const job = await store.get(session.userId, id);
    if (!job) { json(res, 404, { ok: false, error: '上传任务不存在' }); return true; }
    json(res, 200, { ok: true, parts: job.state === 'receiving' ? await receivedParts(store.directory(id)) : [], chunkBytes: CHUNK_BYTES, job: publicJob(job) });
    return true;
  }
  if (operation === 'parts' && part && req.method === 'PUT') {
    if (!allowed(session, 'upload:edit', json, res, '无上传权限')) return true;
    const data = await bytes(req, CHUNK_BYTES);
    return await lock('cloud-upload:' + id, async () => {
      const job = await store.get(session.userId, id);
      if (!job) { json(res, 404, { ok: false, error: '上传任务不存在' }); return true; }
      if (job.state !== 'receiving') { json(res, 409, { ok: false, error: '该任务已提交处理' }); return true; }
      const number = Number(part), count = partCount(job.bytes);
      if (number > count) throw new Error('分片编号无效');
      const expected = number === count ? job.bytes - (number - 1) * CHUNK_BYTES : CHUNK_BYTES;
      if (data.length !== expected) throw new Error('分片大小不符，请重新上传此分片');
      await writePart(store.directory(id), number, data);
      job.received = Math.min(job.bytes, Math.max(Number(job.received) || 0, number * CHUNK_BYTES));
      if (number % 10 === 0 || number === count) await store.save(job);
      json(res, 200, { ok: true, part: number });
      return true;
    });
  }
  if (operation === 'complete' && req.method === 'POST') {
    if (!allowed(session, 'upload:edit', json, res, '无上传权限')) return true;
    await body(req, 4096);
    return await lock('cloud-upload:' + id, async () => {
      const job = await store.get(session.userId, id);
      if (!job) { json(res, 404, { ok: false, error: '上传任务不存在' }); return true; }
      if (job.state !== 'receiving') { json(res, 409, { ok: false, error: '任务已提交处理' }); return true; }
      const directory = store.directory(id), parts = await receivedParts(directory), count = partCount(job.bytes);
      if (parts.length !== count || parts.some((value, index) => value !== index + 1)) throw new Error('文件尚未上传完整，请继续上传剩余分片');
      const hashes = await assembleParts(directory, count, job.bytes);
      for (const target of job.targets) Object.assign(target, { state: 'queued', progress: 0, error: '', remotePath: '' });
      Object.assign(job, { hashes, received: job.bytes, state: 'queued', stage: '等待上传到网盘', progress: 0 });
      await store.save(job);
      for (const number of parts) await fsp.rm(path.join(directory, 'part-' + number), { force: true });
      resumeWorker();
      json(res, 202, { ok: true, job: publicJob(job) });
      return true;
    });
  }
  if (operation === 'retry' && req.method === 'POST') {
    if (!allowed(session, 'jobs:manage', json, res, '无管理上传任务权限')) return true;
    await body(req, 4096);
    const job = await store.get(session.userId, id);
    if (!job) { json(res, 404, { ok: false, error: '上传任务不存在' }); return true; }
    if (job.state !== 'failed') { json(res, 409, { ok: false, error: '仅失败任务可以重试' }); return true; }
    for (const target of job.targets) {
      if (target.state !== 'done') Object.assign(target, { state: 'queued', progress: 0, bytesSent: 0, error: '' });
    }
    const pending = job.targets.some(target => target.state !== 'done');
    const average = Math.round(job.targets.reduce((sum, target) => sum + (Number(target.progress) || 0), 0) / Math.max(1, job.targets.length));
    Object.assign(job, { state: pending ? 'queued' : 'done', error: '', progress: pending ? average : 100,
      stage: pending ? (job.source === 'bilibili' && !job.downloaded ? '等待下载B站视频' : '等待上传到网盘') : '已上传',
      finishedAt: pending ? 0 : Date.now() });
    await store.save(job);
    resumeWorker();
    json(res, 202, { ok: true, job: publicJob(job) });
    return true;
  }
  if (operation === 'cancel' && req.method === 'POST') {
    if (!allowed(session, 'jobs:manage', json, res, '无管理上传任务权限')) return true;
    await body(req, 4096);
    const job = await store.get(session.userId, id);
    if (!job) { json(res, 404, { ok: false, error: '上传任务不存在' }); return true; }
    if (!['receiving', 'queued'].includes(job.state)) { json(res, 409, { ok: false, error: '任务已开始上传，无法取消' }); return true; }
    Object.assign(job, { state: 'cancelled', stage: '已取消', error: '', progress: 0 });
    await store.save(job);
    const directory = store.directory(id);
    for (const name of await fsp.readdir(directory).catch(() => [])) {
      if (/^part-\d+$/.test(name) || name === 'source') await fsp.rm(path.join(directory, name), { force: true });
    }
    json(res, 200, { ok: true });
    return true;
  }
  if (!operation && req.method === 'GET') {
    if (!allowed(session, 'view', json, res)) return true;
    const job = await store.get(session.userId, id);
    if (!job) { json(res, 404, { ok: false, error: '上传任务不存在' }); return true; }
    json(res, 200, { ok: true, job: publicJob(job), chunkBytes: CHUNK_BYTES });
    return true;
  }
  if (!operation && req.method === 'PUT') {
    if (!allowed(session, 'upload:edit', json, res, '无重命名权限')) return true;
    const input = await body(req, 4096);
    const job = await store.get(session.userId, id);
    if (!job) { json(res, 404, { ok: false, error: '上传任务不存在' }); return true; }
    const renaming = ['receiving', 'queued', 'failed'].includes(job.state)
      || (job.source === 'bilibili' && job.state === 'uploading' && !job.downloaded);
    if (!renaming) {
      json(res, 409, { ok: false, error: '任务已开始上传，无法重命名' });
      return true;
    }
    const name = normalizeFileName(input.name);
    job.name = name;
    if (job.source === 'bilibili') job.customName = name;
    await store.save(job);
    json(res, 200, { ok: true, job: publicJob(job) });
    return true;
  }
  if (!operation && req.method === 'DELETE') {
    if (!allowed(session, 'jobs:manage', json, res, '无管理上传任务权限')) return true;
    const job = await store.get(session.userId, id);
    if (!job) { json(res, 404, { ok: false, error: '上传任务不存在' }); return true; }
    if (!['done', 'failed', 'cancelled'].includes(job.state)) { json(res, 409, { ok: false, error: '请先取消或等待任务结束' }); return true; }
    await store.remove(session.userId, id);
    json(res, 200, { ok: true });
    return true;
  }
  return false;
}

export async function handleCloudUploadApi(req, res, url, session, json, config, identity) {
  try {
    res.setHeader('Cache-Control', 'no-store');
    if (!canCloudUpload(session)) return json(res, 403, { ok: false, error: '请登录并获取云盘上传权限' });
    const repositoryInstance = await repository(identity);
    const accounts = cloudUploadAccounts(repositoryInstance, config);
    await store.ready();
    if (url.pathname.startsWith('/api/cloud-upload/accounts') && await handleAccounts(req, res, url, session, json, accounts)) return;
    if (url.pathname.startsWith('/api/cloud-upload/favorites') && await handleFavorites(req, res, url, session, json, repositoryInstance, config)) return;
    if (await handleJobs(req, res, url, session, json, accounts)) return;
    return json(res, 404, { ok: false, error: '云盘上传接口不存在' });
  } catch (error) { return failure(res, json, error); }
}

let workerTimer = null, workerStopped = false, workerContext = null;
const running = new Map();

async function bilibiliCookie(uid) {
  try {
    const { getKnowledgeDatabase } = await import('./knowledge-runtime.js');
    const { bilibiliAccount } = await import('./knowledge-bilibili-account.js');
    return await bilibiliAccount(getKnowledgeDatabase()).credentials(uid);
  } catch { return ''; }
}

function schedule(ms) {
  if (workerStopped || workerTimer) return;
  workerTimer = setTimeout(tick, ms);
  workerTimer.unref?.();
}

async function tick() {
  workerTimer = null;
  if (workerStopped || !workerContext) return;
  try {
    await store.ready();
    const queued = store.all().filter(job => job.state === 'queued' && !running.has(job.id))
      .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    for (const job of queued) {
      if (running.size >= 2) break;
      const controller = new AbortController();
      running.set(job.id, controller);
      const accounts = cloudUploadAccounts(workerContext.identity, workerContext.config);
      runCloudUploadJob({ store, accounts, job, authorize: workerContext.authorize, signal: controller.signal, cookieFor: bilibiliCookie })
        .catch(error => { if (error?.name !== 'AbortError') console.error('[cloud-upload] 任务失败', job.id, error.code || error.name); })
        .finally(() => running.delete(job.id));
    }
  } catch (error) { console.error('[cloud-upload] 队列调度失败', error.code || error.name); }
  schedule(3000);
}

export function startCloudUploadWorker(context) {
  workerContext = context;
  workerStopped = false;
  schedule(1500);
}

export function stopCloudUploadWorker() {
  workerStopped = true;
  if (workerTimer) clearTimeout(workerTimer);
  workerTimer = null;
  for (const controller of running.values()) controller.abort();
  running.clear();
  workerContext = null;
}

export function resumeWorker() {
  if (workerStopped) return;
  if (workerTimer) { clearTimeout(workerTimer); workerTimer = null; }
  schedule(150);
}

export { store as cloudUploadJobStore };
