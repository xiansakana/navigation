import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { sanitizeUploadError } from './cloud-upload-store.js';

const PAN = 'https://pan.baidu.com';
const PCS = 'https://d.pcs.baidu.com';
const OAUTH = 'https://openapi.baidu.com/oauth/2.0';
const agent = 'pan.baidu.com';
export const BAIDU_BLOCK_BYTES = 4 * 1024 * 1024;
// A slow uplink can make PCS answer 408 {"error_code":31233,
// "error_msg":"read request body timeout"} for one 4 MiB part. Retrying only
// that part (same uploadid/partseq) preserves the already accepted parts.
export const BAIDU_PART_MAX_ATTEMPTS = 3;
const BAIDU_PART_RETRYABLE = new Set([
  'HTTP_408', 'HTTP_500', 'HTTP_502', 'HTTP_503', 'HTTP_504',
  '31233', '31064', '31364', 'UPLOAD_NETWORK'
]);

function waitBeforeRetry(attempt, signal) {
  const ms = 1000 * attempt * attempt;
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(Object.assign(new Error('已取消'), { name: 'AbortError' }));
    const onAbort = () => { clearTimeout(timer); reject(Object.assign(new Error('已取消'), { name: 'AbortError' })); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

const ERRORS = {
  '-6': '百度网盘授权验证失败，请重新绑定账号',
  '-7': '文件或目录名不合法',
  '2': '百度网盘请求参数无效',
  '12': '百度网盘批量操作数量超限',
  '111': '百度网盘授权已过期，请重新绑定账号',
  '31023': '百度网盘请求参数错误',
  '31034': '百度网盘权限不足，请检查授权范围',
  '31038': '百度网盘文件不存在',
  '31061': '目标文件夹中已存在同名文件，请改名后再传',
  '31064': '百度网盘上传失败，请重试',
  '31066': '百度网盘文件不存在',
  '31363': '百度网盘空间不足',
  '31364': '百度网盘请求过于频繁，请稍后重试'
};

function failure(errno, message) {
  const fallback = typeof errno === 'number' || /^\d+$/.test(String(errno))
    ? '百度网盘请求失败（errno ' + errno + '）'
    : '百度网盘请求失败';
  return Object.assign(new Error(message || ERRORS[String(errno)] || fallback), { provider: 'baidu', code: errno });
}

async function readResponse(response) {
  let raw = '';
  try { raw = await response.text(); }
  catch { throw failure('BAD_BODY', '百度网盘返回的数据无法读取'); }
  if (raw.length > 4 * 1024 ** 2) throw failure('TOO_LARGE', '百度网盘返回的数据超过限制');
  let payload = {};
  if (raw) {
    try { payload = JSON.parse(raw); }
    catch { if (response.ok) throw failure('BAD_JSON', '百度网盘返回的数据无效'); }
  }
  if (payload?.errno !== undefined && Number(payload.errno) !== 0) throw failure(payload.errno, payload.errmsg || payload.error_description);
  if (!response.ok) {
    throw failure('HTTP_' + response.status, '百度网盘暂时不可用（HTTP ' + response.status + '）：'
      + sanitizeUploadError(raw.slice(0, 300)));
  }
  return payload;
}

async function request(fetcher, url, { method = 'GET', form, signal } = {}) {
  const body = form ? new URLSearchParams(form).toString() : undefined;
  let response;
  try {
    response = await fetcher(url, {
      method, redirect: 'error', signal,
      headers: { 'User-Agent': agent, ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) },
      ...(body ? { body } : {})
    });
  } catch (error) {
    if (error?.name === 'AbortError' || error?.name === 'TimeoutError') throw failure('TIMEOUT', '百度网盘响应超时');
    throw Object.assign(failure('NETWORK', '无法连接百度网盘，请稍后重试'), { cause: error });
  }
  const payload = await readResponse(response);
  return payload;
}

export function baiduAuthorizeUrl({ appKey, redirectUri = 'oob' } = {}) {
  if (!appKey) throw failure('APP_NOT_CONFIGURED', '管理员尚未配置百度网盘 AppKey，可改用刷新令牌绑定');
  const query = new URLSearchParams({ response_type: 'code', client_id: appKey, redirect_uri: redirectUri, scope: 'basic,netdisk', display: 'page' });
  return OAUTH + '/authorize?' + query;
}

export async function exchangeBaiduCode(code, { appKey, secretKey, redirectUri = 'oob', fetcher = fetch, clock = Date.now } = {}) {
  if (!/^[A-Za-z0-9._~-]{6,512}$/.test(String(code || ''))) throw failure('CODE', '请输入百度授权的授权码');
  const query = new URLSearchParams({ grant_type: 'authorization_code', code: String(code).trim(),
    client_id: appKey || '', client_secret: secretKey || '', redirect_uri: redirectUri });
  const payload = await request(fetcher, OAUTH + '/token?' + query, { signal: AbortSignal.timeout(15000) });
  if (!payload?.access_token) throw failure(payload?.error || 'TOKEN', payload?.error_description || '百度网盘授权失败');
  return { accessToken: String(payload.access_token), refreshToken: String(payload.refresh_token || ''), expiresAt: clock() + Math.max(0, Number(payload.expires_in) || 0) * 1000 };
}

export async function refreshBaiduToken(refreshToken, { appKey, secretKey, fetcher = fetch, clock = Date.now } = {}) {
  if (!refreshToken) throw failure('TOKEN', '缺少百度网盘刷新令牌');
  if (!appKey || !secretKey) throw failure('APP_NOT_CONFIGURED', '缺少百度网盘 AppKey/SecretKey，无法刷新授权');
  const query = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: appKey, client_secret: secretKey });
  const payload = await request(fetcher, OAUTH + '/token?' + query, { signal: AbortSignal.timeout(15000) });
  if (!payload?.access_token) throw failure(payload?.error || 'TOKEN', payload?.error_description || '百度网盘授权刷新失败，请重新绑定');
  return { accessToken: String(payload.access_token), refreshToken: String(payload.refresh_token || refreshToken), expiresAt: clock() + Math.max(0, Number(payload.expires_in) || 0) * 1000 };
}

// 以 multipart/form-data 流式上传单个分片：文件按 start/length 用 fs 流读取，
// 经 body stream 直接送给 fetch，避免为每片分配 4MiB Buffer + Blob + FormData 副本。
function uploadPartStream(file, start, length, filename) {
  const boundary = '----navigation-upload-' + crypto.randomBytes(16).toString('hex');
  const safeName = path.posix.basename(filename).replace(/["\\\r\n]/g, '_');
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${safeName}"\r\n`
    + 'Content-Type: application/octet-stream\r\n\r\n'
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  const fileStream = fs.createReadStream(file, { start, end: start + length - 1 });
  const reader = fileStream[Symbol.asyncIterator]();
  let closed = false;
  const body = new ReadableStream({
    start(controller) { controller.enqueue(head); },
    async pull(controller) {
      try {
        const { value, done } = await reader.next();
        if (done) {
          if (!closed) { controller.enqueue(tail); controller.close(); closed = true; }
          return;
        }
        controller.enqueue(value);
      } catch (error) {
        fileStream.destroy();
        if (!closed) { controller.error(error); closed = true; }
      }
    },
    cancel() { fileStream.destroy(); closed = true; }
  });
  return {
    body,
    headers: {
      'Content-Type': `multipart/form-data; boundary=${boundary}`,
      'Content-Length': String(head.length + length + tail.length)
    }
  };
}

export function createBaiduClient({ tokens, appKey, secretKey, saveTokens = async () => {}, fetcher = fetch, clock = Date.now } = {}) {
  let current = { ...tokens };
  let refreshing = null;

  async function ensureToken() {
    if (current.accessToken && Number(current.expiresAt || 0) > clock() + 60000) return current.accessToken;
    if (!current.refreshToken) throw failure('TOKEN', '百度网盘授权已过期，请重新绑定账号');
    refreshing ||= (async () => {
      const next = await refreshBaiduToken(current.refreshToken, { appKey, secretKey, fetcher, clock });
      current = { ...current, ...next };
      await saveTokens(current);
      return current.accessToken;
    })().finally(() => { refreshing = null; });
    return refreshing;
  }

  async function api(route, { method = 'GET', form, retried = false } = {}) {
    const token = await ensureToken();
    const params = form || {};
    // Baidu xpan expects `method` in the query string even for POST; putting it
    // in the form body makes the gateway answer "Unsupported open api".
    const query = new URLSearchParams(method === 'GET'
      ? { ...params, access_token: token }
      : { ...(params.method ? { method: params.method } : {}), access_token: token });
    const url = PAN + '/rest/2.0/xpan/' + route + '?' + query;
    let body;
    if (method === 'POST') {
      body = { ...params };
      delete body.method;
      delete body.access_token;
    }
    const payload = await request(fetcher, url, {
      method, signal: AbortSignal.timeout(30000),
      form: body
    });
    if (!retried && [-6, 110, 111].includes(Number(payload?.errno))) {
      current = { ...current, accessToken: '', expiresAt: 0 };
      return api(route, { method, form, retried: true });
    }
    return payload;
  }

  return {
    id: 'baidu',
    tokens: () => ({ ...current }),
    async profile() {
      const data = await api('nas', { form: { method: 'uinfo' } });
      return { name: String(data?.netdisk_name || data?.baidu_name || '百度网盘账号').slice(0, 100), vip: Number(data?.vip_type || 0) > 0 ? 'VIP' : '', total: 0, used: 0 };
    },
    async quota() {
      const token = await ensureToken();
      const payload = await request(fetcher, PAN + '/api/quota?' + new URLSearchParams({ access_token: token, checkfree: '1', checkexpire: '1' }),
        { signal: AbortSignal.timeout(15000) });
      return { total: Number(payload?.total || 0), used: Number(payload?.used || 0) };
    },
    async list(folderPath) {
      const data = await api('file', { form: { method: 'list', dir: folderPath, order: 'name', start: '0', limit: '1000', web: '1' } });
      const items = Array.isArray(data?.list) ? data.list : [];
      return {
        path: folderPath,
        folders: items.filter(item => Number(item.isdir) === 1).map(item => ({
          name: String(item.server_filename || '').slice(0, 200),
          path: folderPath === '/' ? '/' + item.server_filename : folderPath + '/' + item.server_filename
        })).filter(item => item.name)
      };
    },
    async mkdir(folderPath) {
      if (folderPath === '/') return;
      try {
        await api('file', { method: 'POST', form: { method: 'create', path: folderPath, isdir: '1', size: '0', rtype: '3', block_list: '[]' } });
      } catch (error) {
        // -7 / 31061: the folder already exists and is a valid upload target.
        if ([-7, 31061].includes(Number(error.code))) return;
        throw error;
      }
    },
    async upload(file, targetPath, { bytes, blockMd5s = [], onProgress = () => {}, signal } = {}) {
      if (!bytes) throw failure('EMPTY', '不能上传空文件');
      const blockList = JSON.stringify(blockMd5s);
      const precreate = await api('file', { method: 'POST', form: {
        method: 'precreate', path: targetPath, size: String(bytes), isdir: '0', autoinit: '1', rtype: '3', block_list: blockList
      } });
      // 秒传: the account already owns the identical content.
      if (Number(precreate?.return_type) === 2) { onProgress(1, bytes); return { instant: true }; }
      const uploadId = String(precreate?.uploadid || '');
      if (!uploadId) throw failure('PRECREATE', '百度网盘预上传失败');
      // 普通用户单分片固定 4 MiB，最多 1024 片；与服务端 4 MiB 分块一一对应。
      const partBytes = BAIDU_BLOCK_BYTES;
      const parts = Math.max(1, Math.ceil(bytes / partBytes));
      const required = Array.isArray(precreate?.block_list) ? new Set(precreate.block_list.map(Number)) : null;
      for (let index = 0; index < parts; index++) {
        if (signal?.aborted) throw Object.assign(new Error('已取消'), { name: 'AbortError' });
        if (required && !required.has(index)) { onProgress?.(Math.min(1, (index + 1) * partBytes / bytes), (index + 1) * partBytes); continue; }
        const start = index * partBytes, length = Math.min(partBytes, bytes - start);
        const filename = path.posix.basename(targetPath) + '.' + index;
        for (let attempt = 1; ; attempt++) {
          const part = uploadPartStream(file, start, length, filename);
          const token = await ensureToken();
          const query = new URLSearchParams({ method: 'upload', access_token: token, type: 'tmpfile',
            path: targetPath, uploadid: uploadId, partseq: String(index) });
          try {
            const response = await fetcher(PCS + '/rest/2.0/pcs/superfile2?' + query, {
              method: 'POST', body: part.body, headers: part.headers, duplex: 'half',
              redirect: 'error', signal: signal || AbortSignal.timeout(600000)
            });
            const payload = await readResponse(response);
            if (payload?.errno !== undefined && Number(payload.errno) !== 0) throw failure(payload.errno, payload.errmsg);
          } catch (error) {
            await part.body.cancel?.().catch(() => {});
            if (error?.name === 'AbortError') throw Object.assign(new Error('已取消'), { name: 'AbortError' });
            const retryable = BAIDU_PART_RETRYABLE.has(String(error?.code)) || error?.name === 'TimeoutError';
            const wrapped = error?.code ? error : failure('UPLOAD_NETWORK', '百度网盘分片上传失败，请重试');
            if (!retryable || attempt >= BAIDU_PART_MAX_ATTEMPTS || signal?.aborted) throw wrapped;
            await waitBeforeRetry(attempt, signal);
            continue;
          }
          break;
        }
        onProgress?.(Math.min(1, (start + length) / bytes), start + length);
      }
      const created = await api('file', { method: 'POST', form: {
        method: 'create', path: targetPath, size: String(bytes), isdir: '0', rtype: '3', uploadid: uploadId, block_list: blockList
      } });
      if (!created) throw failure('CREATE', '百度网盘创建文件失败');
      onProgress?.(1, bytes);
      return { instant: false };
    }
  };
}
