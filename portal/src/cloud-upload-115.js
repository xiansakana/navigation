import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';

const API = 'https://proapi.115.com';
const PASSPORT = 'https://passportapi.115.com';
const QRCODE = 'https://qrcodeapi.115.com';
const agent = 'NavigationCloudUpload/1.0';

function failure(code, message) {
  return Object.assign(new Error(message || '115 网盘请求失败'), { provider: '115', code });
}

async function json(response) {
  const chunks = []; let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 2 * 1024 ** 2) throw failure('TOO_LARGE', '115 返回的数据超过限制');
    chunks.push(Buffer.from(chunk));
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw failure('BAD_JSON', '115 返回的数据无效'); }
}

async function request(fetcher, url, { method = 'GET', form, token, signal } = {}) {
  let body, contentType;
  if (form) {
    if (method === 'POST') {
      // 115 开放平台的表单接口（含 upload/init、folder/add）按 multipart 处理。
      const data = new FormData();
      for (const [key, value] of Object.entries(form)) data.append(key, String(value ?? ''));
      body = data;
    } else {
      body = new URLSearchParams(form).toString();
      contentType = 'application/x-www-form-urlencoded';
    }
  }
  let response;
  try {
    response = await fetcher(url, {
      method, redirect: 'error', signal,
      headers: {
        'User-Agent': agent,
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(contentType ? { 'Content-Type': contentType } : {})
      },
      ...(body ? { body } : {})
    });
  } catch (error) {
    if (error?.name === 'AbortError' || error?.name === 'TimeoutError') throw failure('TIMEOUT', '115 网盘响应超时');
    throw Object.assign(failure('NETWORK', '无法连接 115 网盘，请稍后重试'), { cause: error });
  }
  const payload = await json(response);
  if (!response.ok) throw failure('HTTP_' + response.status, '115 网盘暂时不可用（HTTP ' + response.status + '）');
  return payload;
}

function unwrap(payload) {
  if (payload?.state === false || payload?.state === 0) {
    const code = Number(payload.code || payload.errno || 0);
    throw failure(code, payload.message || payload.error || '115 网盘请求失败');
  }
  return payload?.data !== undefined ? payload.data : payload;
}

function randomVerifier() {
  return crypto.randomBytes(48).toString('base64').replace(/[+/=]/g, '').slice(0, 64);
}

export function codeChallenge(verifier) {
  return crypto.createHash('sha256').update(verifier).digest('base64');
}

export function ossSignature({ method, object, bucket, contentType, date, accessKeySecret, ossHeaders }) {
  const canonical = Object.keys(ossHeaders).filter(name => name.startsWith('x-oss-'))
    .sort().map(name => name + ':' + String(ossHeaders[name]).trim() + '\n').join('');
  const toSign = [method, '', contentType || '', date, canonical + '/' + bucket + '/' + object].join('\n');
  return crypto.createHmac('sha1', accessKeySecret).update(toSign).digest('base64');
}

const encodeObject = object => object.split('/').map(encodeURIComponent).join('/');

function uploadStream(file, bytes, onProgress, signal) {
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

async function ossPut({ token, init, file, bytes, signal, onProgress, fetcher }) {
  const endpoint = String(token.endpoint || token.Endpoint || '').replace(/^https?:\/\//, '').replace(/\/$/, '');
  const accessKeyId = token.AccessKeyId || token.accessKeyId || '';
  const accessKeySecret = token.AccessKeySecret || token.accessKeySecret || '';
  const securityToken = token.SecurityToken || token.securityToken || '';
  if (!/^[a-z0-9.-]+$/i.test(endpoint) || !accessKeyId || !accessKeySecret) throw failure('OSS_CONFIG', '115 上传通道配置无效');
  const object = String(init.object || '').replace(/^\/+/, '');
  if (!object || object.split('/').some(segment => segment === '..' || segment === '.')) throw failure('OSS_OBJECT', '115 上传对象无效');
  const date = new Date().toUTCString();
  const callback = init.callback ? (Array.isArray(init.callback) ? init.callback[0] : init.callback) : null;
  const headers = {
    Date: date,
    'Content-Type': 'application/octet-stream',
    'Content-Length': String(bytes),
    'x-oss-security-token': String(securityToken)
  };
  if (callback?.callback) headers['x-oss-callback'] = Buffer.from(String(callback.callback), 'utf8').toString('base64');
  if (callback?.callback_var) headers['x-oss-callback-var'] = Buffer.from(String(callback.callback_var), 'utf8').toString('base64');
  const signature = ossSignature({ method: 'PUT', object, bucket: init.bucket, contentType: headers['Content-Type'], date,
    accessKeySecret, ossHeaders: headers });
  const host = endpoint.startsWith(init.bucket + '.') ? endpoint : init.bucket + '.' + endpoint;
  const url = 'https://' + host + '/' + encodeObject(object);
  let response;
  try {
    response = await fetcher(url, {
      method: 'PUT', headers: { ...headers, Authorization: 'OSS ' + accessKeyId + ':' + signature },
      body: uploadStream(file, bytes, onProgress, signal), duplex: 'half', redirect: 'error', signal
    });
  } catch (error) {
    if (error?.name === 'AbortError') throw failure('TIMEOUT', '115 上传超时');
    throw failure('UPLOAD_NETWORK', '115 上传通道连接失败，请重试');
  }
  const text = await response.text().catch(() => '');
  if (response.status === 203) throw failure('CALLBACK', '115 未能确认文件上传结果，请重试');
  if (!response.ok) throw failure('UPLOAD_HTTP_' + response.status, '115 上传失败（HTTP ' + response.status + '）');
  let result = {};
  try { result = JSON.parse(text); } catch { /* 115 回调成功时可能返回空响应体。 */ }
  if (result?.state === false || result?.state === 0) throw failure(result.code || 'CALLBACK', result.message || '115 未确认文件写入，请重试');
  return result;
}

async function sha1Range(file, start, end, signal) {
  const hash = crypto.createHash('sha1');
  await new Promise((resolve, reject) => {
    const input = fs.createReadStream(file, { start, end });
    input.on('data', chunk => hash.update(chunk));
    input.on('error', reject);
    input.on('end', resolve);
    signal?.addEventListener('abort', () => { input.destroy(); reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); }, { once: true });
  });
  return hash.digest('hex');
}

export function create115Login({ clientId, fetcher = fetch, clock = Date.now } = {}) {
  const configured = () => {
    if (!clientId) throw failure('APP_NOT_CONFIGURED', '管理员尚未配置 115 开放平台 AppID，可改用刷新令牌绑定');
    return clientId;
  };
  return {
    async start() {
      const verifier = randomVerifier();
      const payload = await request(fetcher, PASSPORT + '/open/authDeviceCode', {
        method: 'POST',
        form: { client_id: configured(), code_challenge: codeChallenge(verifier), code_challenge_method: 'sha256' },
        signal: AbortSignal.timeout(15000)
      });
      const data = unwrap(payload);
      if (!data?.uid || !data?.qrcode) throw failure('DEVICE_CODE', '115 未返回有效的扫码信息');
      return { uid: String(data.uid), sign: String(data.sign || ''), time: String(data.time || ''), qrcode: String(data.qrcode), verifier, expiresAt: clock() + 180000 };
    },
    async poll(session, verifier) {
      const query = new URLSearchParams({ uid: session.uid, time: session.time, sign: session.sign, _: String(clock()) });
      let payload;
      try { payload = await request(fetcher, QRCODE + '/get/status/?' + query, { signal: AbortSignal.timeout(8000) }); }
      catch (error) { if (error.code === 'TIMEOUT') return { status: 'waiting' }; throw error; }
      const status = Number(unwrap(payload)?.status ?? payload?.data?.status);
      // 0 waiting, 1 scanned, 2 confirmed, -1 expired, -2 cancelled. A long poll
      // without a status field means the code is still waiting to be scanned.
      if (status === 1) return { status: 'scanned' };
      if (status !== 2) return { status: Number.isFinite(status) && status < 0 ? 'expired' : 'waiting' };
      const tokens = await request(fetcher, PASSPORT + '/open/deviceCodeToToken', {
        method: 'POST', form: { uid: session.uid, code_verifier: verifier }, signal: AbortSignal.timeout(15000)
      });
      const data = unwrap(tokens);
      if (!data?.access_token || !data?.refresh_token) throw failure('TOKEN', '115 授权未返回有效令牌');
      return { status: 'connected', tokens: { accessToken: String(data.access_token), refreshToken: String(data.refresh_token), expiresAt: clock() + Math.max(0, Number(data.expires_in) || 0) * 1000 } };
    }
  };
}

export async function refresh115Token(refreshToken, { fetcher = fetch, clock = Date.now } = {}) {
  if (!refreshToken) throw failure('TOKEN', '缺少 115 刷新令牌');
  const payload = await request(fetcher, PASSPORT + '/open/refreshToken', {
    method: 'POST', form: { refresh_token: refreshToken }, signal: AbortSignal.timeout(15000)
  });
  const data = unwrap(payload);
  if (!data?.access_token || !data?.refresh_token) throw failure('TOKEN', '115 刷新令牌失败，请重新绑定');
  // 115 refresh tokens are single use: the caller must persist this pair immediately.
  return { accessToken: String(data.access_token), refreshToken: String(data.refresh_token), expiresAt: clock() + Math.max(0, Number(data.expires_in) || 0) * 1000 };
}

export function create115Client({ tokens, saveTokens = async () => {}, fetcher = fetch, clock = Date.now, timeout = 20000 } = {}) {
  let current = { ...tokens };
  let refreshing = null;

  async function ensureToken() {
    if (current.accessToken && Number(current.expiresAt || 0) > clock() + 60000) return current.accessToken;
    if (!current.refreshToken) throw failure('TOKEN', '115 授权已过期，请重新绑定账号');
    refreshing ||= (async () => {
      const next = await refresh115Token(current.refreshToken, { fetcher, clock });
      current = { ...current, ...next };
      await saveTokens(current);
      return current.accessToken;
    })().finally(() => { refreshing = null; });
    return refreshing;
  }

  async function api(route, options = {}, retried = false) {
    const token = await ensureToken();
    const payload = await request(fetcher, API + route, { ...options, token, signal: options.signal || AbortSignal.timeout(timeout) });
    if (payload?.state === false || payload?.state === 0) {
      const code = Number(payload.code || 0);
      if (!retried && (code === 99 || String(code).startsWith('401'))) {
        current = { ...current, accessToken: '', expiresAt: 0 };
        return api(route, options, true);
      }
      throw failure(code, payload.message || '115 网盘请求失败');
    }
    return payload?.data !== undefined ? payload.data : payload;
  }

  async function folderCid(folderPath) {
    if (folderPath === '/') return '0';
    const data = await api('/open/folder/get_info', { method: 'POST', form: { path: folderPath } });
    const info = Array.isArray(data) ? data[0] : data;
    if (!info?.file_id) throw failure('FOLDER_NOT_FOUND', '目标文件夹不存在：' + folderPath);
    return String(info.file_id);
  }

  return {
    id: '115',
    tokens: () => ({ ...current }),
    async profile() {
      const data = await api('/open/user/info');
      const size = value => Number(value?.size || 0);
      return { name: String(data?.user_name || '115 账号').slice(0, 100), vip: String(data?.vip_info?.level_name || ''),
        total: size(data?.rt_space_info?.all_total), used: size(data?.rt_space_info?.all_use) };
    },
    async list(folderPath) {
      const cid = await folderCid(folderPath);
      const items = [];
      for (let offset = 0, page = 0; page < 3; page++) {
        const query = new URLSearchParams({ cid, limit: '1000', offset: String(offset), show_dir: '1', asc: '1', o: 'file_name', cur: '0' });
        const data = await api('/open/ufile/files?' + query);
        const batch = Array.isArray(data) ? data : [];
        items.push(...batch);
        if (batch.length < 1000) break;
        offset += 1000;
      }
      return {
        path: folderPath,
        folders: items.filter(item => String(item.fc) === '0').map(item => ({
          name: String(item.fn || '').slice(0, 200),
          path: folderPath === '/' ? '/' + item.fn : folderPath + '/' + item.fn
        })).filter(item => item.name)
      };
    },
    async mkdir(folderPath) {
      if (folderPath === '/') return;
      const parent = path.posix.dirname(folderPath), name = path.posix.basename(folderPath);
      const cid = await folderCid(parent);
      try {
        await api('/open/folder/add', { method: 'POST', form: { pid: cid, file_name: name } });
      } catch (error) {
        // Creating an existing folder is not an error for an upload target.
        if (!/已存在|exist/i.test(error.message || '')) throw error;
      }
    },
    async upload(file, targetPath, { bytes, sha1, sha1128k, onProgress = () => {}, signal } = {}) {
      const cid = await folderCid(targetPath);
      const info = { file_name: path.posix.basename(targetPath), file_size: String(bytes), target: 'U_1_' + cid,
        fileid: String(sha1).toUpperCase(), preid: String(sha1128k).toUpperCase() };
      let init = await api('/open/upload/init', { method: 'POST', form: info });
      if (Number(init?.status) === 2) { onProgress(1, bytes); return { instant: true }; }
      if ([6, 7, 8].includes(Number(init?.status))) {
        const [start, end] = String(init.sign_check || '').split('-').map(Number);
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start) throw failure('SIGN_CHECK', '115 校验范围无效');
        const signVal = (await sha1Range(file, start, end, signal)).toUpperCase();
        init = await api('/open/upload/init', { method: 'POST', form: { ...info, sign_key: init.sign_key, sign_val: signVal } });
        if (Number(init?.status) === 2) { onProgress(1, bytes); return { instant: true }; }
      }
      if (!init?.bucket || !init?.object) throw failure('UPLOAD_INIT', '115 上传初始化失败');
      const token = await api('/open/upload/get_token');
      await ossPut({ token, init, file, bytes, signal, onProgress, fetcher });
      return { instant: false };
    }
  };
}
