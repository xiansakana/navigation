import fs from 'node:fs';
import path from 'node:path';
import { storageConfig } from './knowledge-storage.js';

const agent = 'NavigationCloudUpload/1.0';
export const DEFAULT_OPENLIST_UPLOAD_ROOT = '/115/Navigation-Uploads';

function failure(message) {
  return Object.assign(new Error(message), { provider: '115' });
}

/**
 * The knowledge module already authorizes a 115 account through the loopback
 * OpenList gateway. That is the only safe thing to reuse: 115 rotates refresh
 * tokens on every refresh, so copying OpenList's token into a second client
 * would invalidate one of the two. Upload through the same gateway with a
 * separate root instead, and never touch the knowledge tree.
 */
export function openList115Config(uid, config = {}) {
  const settings = config.cloudUpload?.['115']?.openlist || {};
  if (settings.enabled === false) return null;
  let storage;
  try { storage = storageConfig(uid); } catch { return null; }
  if (!storage) return null;
  const configured = process.env.CLOUD_UPLOAD_115_OPENLIST_ROOT || settings.rootPath || DEFAULT_OPENLIST_UPLOAD_ROOT;
  const rootPath = typeof configured === 'string' ? configured.trim().replace(/\/+$/, '') : '';
  if (!/^\/115(?:\/[\w-]+)+$/.test(rootPath)) return null;
  // The knowledge original-video tree must never become an upload target.
  if (rootPath === storage.rootPath || rootPath.startsWith(storage.rootPath + '/')) return null;
  return { baseUrl: storage.baseUrl, token: storage.token, rootPath, source: 'gateway' };
}

export function createOpenList115Client({ config, fetchImpl = fetch } = {}) {
  if (!config?.baseUrl || !config?.token || !config?.rootPath) throw failure('115 网盘网关尚未配置');

  async function api(route, data, options = {}) {
    let response;
    try {
      response = await fetchImpl(new URL('/api' + route, config.baseUrl), {
        method: options.method || 'POST', redirect: 'error',
        headers: { Authorization: config.token, 'User-Agent': agent, ...(options.headers || { 'Content-Type': 'application/json' }) },
        body: options.body || JSON.stringify(data),
        duplex: options.body ? 'half' : undefined,
        signal: AbortSignal.timeout(options.timeoutMs || (options.body ? 3600000 : 60000))
      });
    } catch (error) {
      if (error?.name === 'AbortError' || error?.name === 'TimeoutError') throw failure('115 网盘网关响应超时');
      throw failure('115 网盘网关连接失败，请稍后重试');
    }
    let result;
    try { result = await response.json(); }
    catch { throw failure('115 网盘网关返回的数据无效'); }
    if (!response.ok || result.code !== 200) throw failure(result.message || '115 网盘网关请求失败');
    return result.data;
  }

  function objectPath(logicalPath) {
    const clean = logicalPath === '/' ? '' : logicalPath;
    if (clean && (!clean.startsWith('/') || clean.split('/').some(segment => segment === '..' || segment === '.'))) {
      throw failure('目标路径无效');
    }
    return config.rootPath + clean;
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
    id: '115',
    source: 'gateway',
    rootPath: config.rootPath,
    async profile() {
      return { name: '115 网盘（知识库网关）', vip: '', total: 0, used: 0 };
    },
    async list(logicalPath) {
      const target = objectPath(logicalPath);
      let listing;
      try { listing = await api('/fs/list', { path: target, password: '', page: 1, per_page: 0, refresh: false }); }
      catch (error) {
        if (logicalPath === '/') return { path: '/', folders: [] };
        throw failure('目标文件夹不存在或不可访问：' + logicalPath + '（' + error.message + '）');
      }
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
      await ensureObjectDir(objectDir);
    },
    async upload(file, logicalFilePath, { bytes, sha1 } = {}) {
      const target = objectPath(logicalFilePath);
      const directory = path.posix.dirname(target), name = path.posix.basename(target);
      await ensureObjectDir(directory);
      const listing = await api('/fs/list', { path: directory, password: '', page: 1, per_page: 0, refresh: true });
      if ((listing?.content || []).some(item => item.name === name)) throw failure('目标文件夹中已存在同名文件，请改名后再传');
      await api('/fs/put', null, {
        method: 'PUT', body: fs.createReadStream(file), timeoutMs: 3600000,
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
