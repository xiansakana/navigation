import fs from 'node:fs';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { Agent } from 'undici';
import { storageConfig } from './knowledge-storage.js';
import { sanitizeUploadError } from './cloud-upload-store.js';

const agent = 'NavigationCloudUpload/1.0';
// undici defaults headersTimeout/bodyTimeout to 300s. OpenList's /api/fs/put
// only returns response headers after the upstream provider (115/Baidu) has
// finished writing the file; on a throttled ECS uplink that regularly exceeds
// 5 minutes, aborting the client and leaving OpenList with "context canceled"
// or "unexpected EOF". Keep the dispatcher timeout above the 1h PUT budget.
export const OPENLIST_DISPATCHER_TIMEOUT_MS = 2 * 60 * 60 * 1000;
const gatewayDispatcher = new Agent({
  headersTimeout: OPENLIST_DISPATCHER_TIMEOUT_MS,
  bodyTimeout: OPENLIST_DISPATCHER_TIMEOUT_MS,
  connectTimeout: 30000
});
export const DEFAULT_OPENLIST_UPLOAD_ROOTS = Object.freeze({
  '115': '/115/Navigation-Uploads',
  baidu: '/baidu/Navigation-Uploads'
});
const mountCache = new Map();

function failure(message) {
  return Object.assign(new Error(sanitizeUploadError(message || 'OpenList 网关请求失败')), { provider: 'openlist' });
}

function progressStream(file, bytes, onProgress) {
  let sent = 0;
  const counter = new Transform({
    transform(chunk, _, callback) {
      sent += chunk.length;
      onProgress?.(Math.min(1, sent / Math.max(1, bytes)), sent);
      callback(null, chunk);
    }
  });
  return Readable.toWeb(fs.createReadStream(file).pipe(counter));
}

function validMountPath(value) {
  return typeof value === 'string' && /^\/[\w-]+(?:\/[\w-]+)*$/.test(value);
}

function validRootPath(value, mountPath) {
  return validMountPath(value) && value.startsWith(mountPath + '/') && value !== mountPath;
}

/**
 * Both providers can reuse the same loopback OpenList gateway that knowledge
 * already authorized. Only the gateway admin token is reused — never a provider
 * refresh token, which rotates and would break the other consumer.
 *
 * 115 keeps its mount derived from the knowledge root (`/115`). Baidu expects a
 * separately mounted BaiduNetdisk storage (default `/baidu`); it becomes usable
 * as soon as that storage is enabled in OpenList.
 */
export function openListGatewayConfig(uid, provider = '115', config = {}) {
  if (!['115', 'baidu'].includes(provider)) return null;
  const settings = config.cloudUpload?.[provider]?.openlist || {};
  if (settings.enabled === false) return null;
  let storage;
  try { storage = storageConfig(uid); } catch { return null; }
  if (!storage) return null;

  let mountPath, rootPath, protectedPaths = [];
  if (provider === '115') {
    mountPath = '/' + storage.rootPath.split('/').filter(Boolean)[0];
    rootPath = process.env.CLOUD_UPLOAD_115_OPENLIST_ROOT || settings.rootPath || DEFAULT_OPENLIST_UPLOAD_ROOTS['115'];
    if (!validRootPath(rootPath, mountPath)) return null;
    // The knowledge original-video tree stays browse-only and is never a default
    // upload target. Other existing folders remain selectable.
    protectedPaths = [storage.rootPath];
    if (rootPath === storage.rootPath || rootPath.startsWith(storage.rootPath + '/')) return null;
  } else {
    mountPath = String(process.env.CLOUD_UPLOAD_BAIDU_OPENLIST_MOUNT || settings.mountPath || '/baidu').trim().replace(/\/+$/, '');
    rootPath = String(process.env.CLOUD_UPLOAD_BAIDU_OPENLIST_ROOT || settings.rootPath || (mountPath + '/Navigation-Uploads')).trim().replace(/\/+$/, '');
    if (!validMountPath(mountPath) || !validRootPath(rootPath, mountPath)) return null;
    if (mountPath === '/' || mountPath.startsWith('/115')) return null;
  }
  return { provider, baseUrl: storage.baseUrl, token: storage.token, mountPath, rootPath,
    defaultPath: rootPath.slice(mountPath.length) || '/', protectedPaths, source: 'gateway' };
}

export function openList115Config(uid, config = {}) {
  return openListGatewayConfig(uid, '115', config);
}

export function createOpenListGatewayClient({ config, fetchImpl = fetch } = {}) {
  if (!config?.baseUrl || !config?.token || !config?.rootPath || !config?.mountPath) throw failure('OpenList 网关尚未配置');
  const provider = config.provider || '115';

  async function api(route, data, options = {}) {
    let response;
    try {
      response = await fetchImpl(new URL('/api' + route, config.baseUrl), {
        method: options.method || 'POST', redirect: 'error',
        headers: { Authorization: config.token, 'User-Agent': agent, ...(options.headers || { 'Content-Type': 'application/json' }) },
        body: options.body || JSON.stringify(data),
        duplex: options.body ? 'half' : undefined,
        dispatcher: gatewayDispatcher,
        signal: AbortSignal.timeout(options.timeoutMs || (options.body ? 3600000 : 60000))
      });
    } catch (error) {
      const code = error?.code || error?.cause?.code || '';
      if (error?.name === 'AbortError' || error?.name === 'TimeoutError' || /UND_ERR_(HEADERS|BODY)_TIMEOUT/.test(code)) {
        throw failure('OpenList 网关响应超时，请稍后重试');
      }
      throw failure('OpenList 网关连接失败，请稍后重试');
    }
    let result;
    try { result = await response.json(); }
    catch { throw failure('OpenList 网关返回的数据无效'); }
    if (!response.ok || result.code !== 200) throw failure(result.message || 'OpenList 网关请求失败');
    return result.data;
  }

  function objectPath(logicalPath) {
    const clean = logicalPath === '/' ? '' : logicalPath;
    if (clean && (!clean.startsWith('/') || clean.split('/').some(segment => segment === '..' || segment === '.'))) {
      throw failure('目标路径无效');
    }
    return config.mountPath + clean;
  }

  function guardProtected(target) {
    for (const protectedPath of config.protectedPaths || []) {
      if (target === protectedPath || target.startsWith(protectedPath + '/')) {
        throw failure('该目录由知识库专用，请选择其他目录');
      }
    }
  }

  async function ensureObjectDir(directory) {
    const segments = directory.split('/').filter(Boolean);
    let current = '';
    for (const segment of segments) {
      current += '/' + segment;
      const parent = path.posix.dirname(current), name = path.posix.basename(current);
      const listing = await api('/fs/list', { path: parent, password: '', page: 1, per_page: 0, refresh: true });
      if ((listing?.content || []).some(item => item.name === name && item.is_dir)) continue;
      await api('/fs/mkdir', { path: current });
    }
  }

  return {
    id: provider,
    source: 'gateway',
    rootPath: config.rootPath,
    // Confirms the provider mount really exists before we advertise it.
    async probe() {
      await api('/fs/list', { path: config.mountPath, password: '', page: 1, per_page: 1, refresh: false });
      return true;
    },
    async profile() {
      return { name: provider === '115' ? '115 网盘（知识库网关）' : '百度网盘（OpenList 网关）', vip: '', total: 0, used: 0 };
    },
    async list(logicalPath) {
      const target = objectPath(logicalPath);
      const listing = await api('/fs/list', { path: target, password: '', page: 1, per_page: 0, refresh: false });
      return {
        path: logicalPath,
        folders: (listing?.content || []).filter(item => item.is_dir).map(item => ({
          name: String(item.name || '').slice(0, 200),
          path: logicalPath === '/' ? '/' + item.name : logicalPath + '/' + item.name
        })).filter(item => item.name)
      };
    },
    async mkdir(logicalPath) {
      const objectDir = objectPath(logicalPath);
      guardProtected(objectDir);
      await ensureObjectDir(objectDir);
    },
    checkTarget(logicalPath) {
      guardProtected(objectPath(logicalPath));
    },
    async upload(file, logicalFilePath, { bytes, sha1, onProgress } = {}) {
      const target = objectPath(logicalFilePath);
      guardProtected(target);
      const directory = path.posix.dirname(target), name = path.posix.basename(target);
      await ensureObjectDir(directory);
      const listing = await api('/fs/list', { path: directory, password: '', page: 1, per_page: 0, refresh: true });
      if ((listing?.content || []).some(item => item.name === name)) throw failure('目标文件夹中已存在同名文件，请改名后再传');
      await api('/fs/put', null, {
        method: 'PUT', body: progressStream(file, bytes, onProgress), timeoutMs: 3600000,
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(bytes),
          'File-Path': encodeURIComponent(target),
          'X-File-Sha1': String(sha1 || ''),
          Overwrite: 'false'
        }
      });
    }
  };
}

export function createOpenList115Client({ config, fetchImpl = fetch } = {}) {
  return createOpenListGatewayClient({ config: { ...config, provider: '115' }, fetchImpl });
}

export async function probeOpenListMount(config, { fetchImpl = fetch, ttl = 60000 } = {}) {
  if (!config) return { ok: false, error: 'OpenList 网关未配置' };
  const key = config.baseUrl + '|' + config.mountPath;
  const cached = mountCache.get(key);
  if (cached && Date.now() - cached.at < ttl) return { ok: cached.ok, error: cached.error };
  let result;
  try {
    await createOpenListGatewayClient({ config, fetchImpl }).probe();
    result = { ok: true, error: '' };
  } catch (error) {
    result = { ok: false, error: error.message || 'OpenList 挂载不可访问' };
  }
  mountCache.set(key, { at: Date.now(), ...result });
  return result;
}
