import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { rbacRevision } from '../../shared/db/rbac-store.js';
import { updateUserPrefs } from './rbac.js';

export const CHUNK_BYTES = 4 * 1024 * 1024;
export const MAX_FILE_BYTES = 4 * 1024 ** 3;
export const MAX_JOBS = 500;
export const MAX_FAVORITES = 40;

export const PROVIDERS = Object.freeze({
  '115': { id: '115', name: '115 网盘' },
  baidu: { id: 'baidu', name: '百度网盘' }
});

export function cloudUploadRoot() {
  return path.resolve(process.env.CLOUD_UPLOAD_DATA_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), '../data/cloud-upload'));
}

export function providerName(value) {
  if (!PROVIDERS[value]) throw new Error('请选择 115 网盘或百度网盘');
  return value;
}

// Baidu PCS rejects < > : " | ? * in file/folder names with errno -7
// ("文件或目录名不合法"). Names are shared across providers, so normalize these
// reserved characters at the boundary instead of letting one provider fail late.
// Control characters and path separators are still rejected as invalid input.
const CLOUD_RESERVED_NAME_CHARS = /[<>:"|?*]/g;

export function sanitizeCloudName(value) {
  return String(value || '').replace(CLOUD_RESERVED_NAME_CHARS, '-');
}

// Cloud folders are always absolute POSIX style; the provider layer maps them to
// its own ids. Never accept traversal, control characters or empty segments.
export function normalizeFolderPath(value, { allowRoot = true } = {}) {
  if (typeof value !== 'string') throw new Error('目标文件夹路径无效');
  const text = value.trim().replace(/\\/g, '/');
  if (!text || text.length > 500 || /[\u0000-\u001f\u007f]/.test(text)) throw new Error('目标文件夹路径无效');
  if (!text.startsWith('/')) throw new Error('目标文件夹需以 / 开头');
  const segments = text.split('/').filter(Boolean).map(sanitizeCloudName);
  if (segments.length > 20 || segments.some(segment => segment === '.' || segment === '..' || segment.length > 200)) throw new Error('目标文件夹路径无效');
  if (!segments.length) {
    if (!allowRoot) throw new Error('请选择具体的目标文件夹');
    return '/';
  }
  return '/' + segments.join('/');
}

export function normalizeFileName(value) {
  const text = typeof value === 'string' ? sanitizeCloudName(value.trim()) : '';
  if (!text || text.length > 180 || /[\\/\u0000-\u001f\u007f]/.test(text) || text === '.' || text === '..') throw new Error('文件名无效');
  return text;
}

export function normalizeFavoriteLabel(value, fallback) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) return fallback;
  if (text.length > 40 || /[\u0000-\u001f\u007f]/.test(text)) throw new Error('快捷名称无效');
  return text;
}

function masterKey() {
  const file = process.env.CLOUD_UPLOAD_KEY_FILE || fileURLToPath(new URL('../data/cloud-upload.key', import.meta.url));
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    try { fs.writeFileSync(file, crypto.randomBytes(32), { flag: 'wx', mode: 0o600 }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  const key = fs.readFileSync(file);
  if (key.length !== 32) throw new Error('云盘凭据加密密钥无效');
  return key;
}

// Account tokens never leave the server in plaintext. AAD pins each ciphertext to
// the Portal account and provider, so a copied value cannot be replayed.
export function sealAccount(uid, provider, payload, key = masterKey) {
  const iv = crypto.randomBytes(12), cipher = crypto.createCipheriv('aes-256-gcm', key(), iv);
  cipher.setAAD(Buffer.from(JSON.stringify([uid, provider])));
  const data = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
}

export function unsealAccount(uid, provider, value, key = masterKey) {
  try {
    const data = Buffer.from(value, 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key(), data.subarray(0, 12));
    decipher.setAAD(Buffer.from(JSON.stringify([uid, provider])));
    decipher.setAuthTag(data.subarray(12, 28));
    return JSON.parse(Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8'));
  } catch { throw new Error('网盘凭据无法读取，请重新绑定账号'); }
}

const PREF_FIELD = 'cloudUpload';
const emptyPrefs = () => ({ accounts: {}, favorites: [] });

function normalizePrefs(raw) {
  const value = raw && typeof raw === 'object' ? raw : {};
  return {
    accounts: value.accounts && typeof value.accounts === 'object' && !Array.isArray(value.accounts) ? value.accounts : {},
    favorites: Array.isArray(value.favorites) ? value.favorites.filter(item => item && PROVIDERS[item.provider]
      && typeof item.id === 'string' && typeof item.path === 'string' && typeof item.label === 'string').slice(0, MAX_FAVORITES) : []
  };
}

/**
 * Cloud-upload settings live in the RBAC snapshot per Portal user (SQLite blob or
 * PostgreSQL snapshot). Token ciphertext only; no plaintext credentials in storage.
 * A concurrent RBAC write is retried with a fresh snapshot instead of overwriting it.
 */
export function cloudUploadPrefs(rbac, uid) {
  return normalizePrefs((rbac?.userPrefs || {})[uid]?.[PREF_FIELD]);
}

export async function mutateCloudUploadPrefs(identity, config, uid, mutate, attempt = 0) {
  const rbac = await identity.load(config);
  const next = await mutate(structuredClone(cloudUploadPrefs(rbac, uid)));
  updateUserPrefs(rbac, uid, { [PREF_FIELD]: next }, { persist: false });
  try { await identity.save(rbac); }
  catch (error) {
    if (attempt < 2 && (error.code === 'RBAC_CONFLICT' || error.status === 409)) return mutateCloudUploadPrefs(identity, config, uid, mutate, attempt + 1);
    throw error;
  }
  return normalizePrefs(next);
}

export { PREF_FIELD as CLOUD_UPLOAD_PREF_FIELD, rbacRevision };

function writeAtomic(file, text) {
  return (async () => {
    const temporary = file + '.tmp-' + crypto.randomBytes(4).toString('hex');
    await fsp.writeFile(temporary, text, { mode: 0o600 });
    try { await fsp.rename(temporary, file); }
    finally { await fsp.rm(temporary, { force: true }); }
  })();
}

/**
 * Upload jobs are transfer state: metadata beside the temporary parts so an
 * interrupted large upload can resume after a restart. Ownership is always
 * checked by the caller; this store never returns another account's job.
 */
export function createJobStore({ root = cloudUploadRoot(), now = Date.now } = {}) {
  const jobs = new Map();
  const writes = new Map();
  const directoryOf = id => {
    if (!/^[a-f0-9]{32}$/.test(id)) throw new Error('上传任务编号无效');
    return path.join(root, id);
  };
  let loaded = false;

  async function persist(job) {
    job.updatedAt = now();
    await fsp.mkdir(directoryOf(job.id), { recursive: true, mode: 0o700 });
    await writeAtomic(path.join(directoryOf(job.id), 'job.json'), JSON.stringify(job));
    return job;
  }

  // Progress updates and state transitions can overlap. Serialize writes per job
  // so two atomic renames never race on the same job.json (Windows EPERM).
  function saveJob(job) {
    const previous = writes.get(job.id) || Promise.resolve();
    const pending = previous.catch(() => {}).then(() => persist(job));
    writes.set(job.id, pending);
    return pending.finally(() => { if (writes.get(job.id) === pending) writes.delete(job.id); });
  }

  async function readJob(directory) {
    try { return JSON.parse(await fsp.readFile(path.join(directory, 'job.json'), 'utf8')); }
    catch { return null; }
  }

  async function load() {
    if (loaded) return;
    loaded = true;
    let entries = [];
    try { entries = await fsp.readdir(root, { withFileTypes: true }); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    for (const entry of entries) {
      if (!entry.isDirectory() || !/^[a-f0-9]{32}$/.test(entry.name)) continue;
      const job = await readJob(path.join(root, entry.name));
      if (!job || job.id !== entry.name) continue;
      normalizeTargets(job);
      // A process restart cannot keep an in-flight transfer; queue it again so the
      // worker resumes from the received parts or the downloaded source file.
      if (job.state === 'uploading') Object.assign(job, { state: 'queued', stage: '等待上传到网盘', progress: 0 });
      if (job.state === 'downloading') Object.assign(job, { state: 'queued', stage: '等待下载B站视频', progress: 0 });
      jobs.set(job.id, job);
    }
  }

  function mine(uid) {
    return [...jobs.values()].filter(job => job.userId === uid)
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  }

  return {
    root, now,
    directory: directoryOf,
    async ready() { await fsp.mkdir(root, { recursive: true, mode: 0o700 }); await load(); },
    async create(meta) {
      await load();
      if (mine(meta.userId).length >= MAX_JOBS) throw new Error('最多保留 ' + MAX_JOBS + ' 个上传任务，请先清理已完成任务');
      const job = { progress: 0, stage: '', error: '', sha1: '', remotePath: '', sourceUrl: '', finishedAt: 0, received: 0, ...meta,
        createdAt: now(), updatedAt: now() };
      normalizeTargets(job);
      await fsp.mkdir(directoryOf(job.id), { recursive: true, mode: 0o700 });
      await writeAtomic(path.join(directoryOf(job.id), 'job.json'), JSON.stringify(job));
      jobs.set(job.id, job);
      return job;
    },
    async get(uid, id) {
      await load();
      const job = jobs.get(id);
      return job && job.userId === uid ? job : null;
    },
    async getAny(id) {
      await load();
      return jobs.get(id) || null;
    },
    async save(job) {
      jobs.set(job.id, job);
      return saveJob(job);
    },
    async list(uid, offset = 0) {
      await load();
      const all = mine(uid);
      return { total: all.length, entries: all.slice(offset, offset + 50).map(publicJob) };
    },
    async active(uid) {
      await load();
      return mine(uid).filter(job => ['receiving', 'queued', 'downloading', 'uploading'].includes(job.state)).length;
    },
    async remove(uid, id) {
      const job = await this.get(uid, id);
      if (!job) return false;
      jobs.delete(id);
      const pending = writes.get(id);
      if (pending) await pending.catch(() => {});
      await fsp.rm(directoryOf(id), { recursive: true, force: true });
      return true;
    },
    async prune(uid, keep = 40) {
      const done = mine(uid).filter(job => ['done', 'cancelled'].includes(job.state));
      for (const job of done.slice(keep)) await this.remove(uid, job.id);
    },
    claim(uid) {
      const job = [...jobs.values()].filter(item => item.state === 'queued' && (!uid || item.userId === uid))
        .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))[0];
      return job || null;
    },
    all() { return [...jobs.values()]; },
    reset() { jobs.clear(); loaded = false; }
  };
}

export function sanitizeUploadError(message, limit = 2000) {
  return String(message || '')
    .replace(/([?&](?:access_token|refresh_token|client_secret|client_id)=)[^&\s"'<>]+/gi, '$1***')
    .slice(0, limit);
}

/**
 * Jobs may target one or two providers. Older job files only have a single
 * provider/targetPath, so normalize them to the targets array on load.
 */
export function normalizeTargets(job) {
  const safePath = value => { try { return normalizeFolderPath(value || '/'); } catch { return '/'; } };
  const targets = (Array.isArray(job.targets) ? job.targets : [])
    .filter(target => target && PROVIDERS[target.provider])
    .map(target => ({
      provider: target.provider,
      targetPath: safePath(target.targetPath),
      state: ['queued', 'uploading', 'done', 'failed'].includes(target.state) ? target.state : 'queued',
      progress: Math.max(0, Math.min(100, Number(target.progress) || 0)),
      bytesSent: Math.max(0, Number(target.bytesSent) || 0),
      error: String(target.error || '').slice(0, 2000),
      remotePath: String(target.remotePath || '')
    }));
  if (!targets.length && job.provider && PROVIDERS[job.provider]) {
    targets.push({
      provider: job.provider, targetPath: safePath(job.targetPath),
      state: job.state === 'done' ? 'done' : job.state === 'failed' ? 'failed' : 'queued',
      progress: Math.max(0, Math.min(100, Number(job.progress) || 0)),
      bytesSent: 0,
      error: String(job.error || '').slice(0, 2000), remotePath: String(job.remotePath || '')
    });
  }
  job.targets = targets;
  job.provider = targets[0]?.provider || job.provider;
  job.targetPath = targets[0]?.targetPath || job.targetPath || '/';
  return job;
}

export function publicJob(job) {
  const targets = (job.targets || []).map(target => ({
    provider: target.provider, providerName: PROVIDERS[target.provider]?.name || target.provider,
    targetPath: target.targetPath, state: target.state, progress: target.progress,
    bytesSent: Math.max(0, Number(target.bytesSent) || 0),
    error: target.error || '', remotePath: target.remotePath || ''
  }));
  const received = Number(job.received) || 0;
  const progress = job.state === 'receiving'
    ? (job.bytes ? Math.min(100, Math.round(received / job.bytes * 1000) / 10) : 0)
    : Math.max(0, Math.min(100, Math.round(Number(job.progress) || 0)));
  return {
    id: job.id, provider: targets[0]?.provider, providerName: targets[0]?.providerName,
    targetPath: targets[0]?.targetPath || '/', targets,
    name: job.name, bytes: job.bytes || 0, received, source: job.source, sourceUrl: job.sourceUrl || '',
    state: job.state, stage: job.stage || '', error: job.error || '', progress,
    downloaded: !!job.downloaded,
    remotePath: targets[0]?.remotePath || '', createdAt: job.createdAt, updatedAt: job.updatedAt, finishedAt: job.finishedAt || 0
  };
}

export function newJobId() {
  return crypto.randomBytes(16).toString('hex');
}
