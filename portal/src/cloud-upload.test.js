import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { create115Client, create115Login, ossSignature } from './cloud-upload-115.js';
import { baiduAuthorizeUrl, createBaiduClient } from './cloud-upload-baidu.js';
import { createOpenList115Client, createOpenListGatewayClient, OPENLIST_DISPATCHER_TIMEOUT_MS, openList115Config, openListGatewayConfig, probeOpenListMount } from './cloud-upload-openlist.js';
import { assembleParts, hashUploadFile, runCloudUploadJob } from './cloud-upload-engine.js';
import {
  createJobStore, normalizeFileName, normalizeFolderPath, sanitizeUploadError, sealAccount, unsealAccount
} from './cloud-upload-store.js';
import { canCloudUpload, coveredProviders } from './cloud-upload.js';
import { cloudUploadAccounts } from './cloud-upload-accounts.js';

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

async function temporary(prefix) {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

test('云盘路径和文件名只接受绝对、无穿越且长度受限的值', () => {
  assert.equal(normalizeFolderPath('/'), '/');
  assert.equal(normalizeFolderPath(' /电影/2026 '), '/电影/2026');
  assert.equal(normalizeFolderPath('/a//b/'), '/a/b');
  assert.throws(() => normalizeFolderPath('relative/path'));
  assert.throws(() => normalizeFolderPath('/a/../b'));
  assert.throws(() => normalizeFolderPath('/a/' + 'x'.repeat(201)));
  assert.throws(() => normalizeFolderPath('/a\nb'));
  assert.equal(normalizeFileName('视频 01.mp4'), '视频 01.mp4');
  assert.equal(normalizeFileName('2026-12-27 27年运势详解 | 针对每个普通人的27年年运详解！.mp4'),
    '2026-12-27 27年运势详解 - 针对每个普通人的27年年运详解！.mp4');
  assert.equal(normalizeFolderPath('/bilibili/终悟师兄|盲派'), '/bilibili/终悟师兄-盲派');
  assert.throws(() => normalizeFileName('a/b.mp4'));
  assert.throws(() => normalizeFileName('a\u0000b'));
  assert.throws(() => normalizeFileName('..'));
});

test('历史任务中的百度非法字符在重试前自动清洗并持久化', async () => {
  const root = await temporary('cu-sanitize-');
  const store = createJobStore({ root });
  const directory = path.join(root, '9'.repeat(32));
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(path.join(directory, 'source'), 'payload');
  const job = await store.create({ id: '9'.repeat(32), userId: 'usr_a',
    targets: [{ provider: 'baidu', targetPath: '/bilibili/终悟师兄|盲派' }],
    name: '2026-12-27 27年运势详解 | 27年年运详解！.mp4', bytes: 7, source: 'local', state: 'queued' });
  let uploaded = null;
  const accounts = { client: async () => ({
    mkdir: async () => {},
    upload: async (file, target) => { uploaded = target; }
  }) };
  await runCloudUploadJob({ store, accounts, job, authorize: async () => true });
  const expected = '/bilibili/终悟师兄-盲派/2026-12-27 27年运势详解 - 27年年运详解！.mp4';
  assert.equal(uploaded, expected);
  assert.equal(job.name, '2026-12-27 27年运势详解 - 27年年运详解！.mp4');
  assert.equal(job.targets[0].remotePath, expected);
  assert.equal(job.state, 'done');
  const reloaded = await store.get('usr_a', job.id);
  assert.equal(reloaded.name, job.name);
  assert.equal(reloaded.targets[0].targetPath, '/bilibili/终悟师兄-盲派');
  await fs.rm(root, { recursive: true, force: true });
});

test('网盘令牌使用按账号和网盘隔离的 AES-GCM 密文保存', () => {
  const key = () => Buffer.alloc(32, 7);
  const sealed = sealAccount('usr_a', '115', { accessToken: 'a', refreshToken: 'r' }, key);
  assert.deepEqual(unsealAccount('usr_a', '115', sealed, key), { accessToken: 'a', refreshToken: 'r' });
  assert.throws(() => unsealAccount('usr_b', '115', sealed, key));
  assert.throws(() => unsealAccount('usr_a', 'baidu', sealed, key));
  assert.ok(!Buffer.from(sealed, 'base64').toString('utf8').includes('refreshToken'));
});

test('权限判断仅允许登录用户且区分查看与上传', () => {
  assert.equal(canCloudUpload({ userId: 'usr_a', permissions: ['cloud-upload:view'] }), true);
  assert.equal(canCloudUpload({ userId: 'usr_a', permissions: ['cloud-upload:view'] }, 'upload:edit'), false);
  assert.equal(canCloudUpload({ userId: 'usr_a', isGuest: true, permissions: ['cloud-upload:view'] }), false);
  assert.equal(canCloudUpload({ permissions: ['cloud-upload:view'] }), false);
  assert.equal(canCloudUpload({ userId: 'usr_a', permissions: ['*'] }, 'account:edit'), true);
});

test('115 设备码使用标准 base64 的 SHA256 challenge', async () => {
  let form = null;
  const fetcher = async (url, init) => {
    form = init.body;
    return jsonResponse({ state: 1, data: { uid: 'u1', time: 1, sign: 's', qrcode: 'https://115.com/scan/dg/u1' } });
  };
  const login = create115Login({ clientId: 'app', fetcher });
  const started = await login.start();
  assert.equal(started.uid, 'u1');
  assert.ok(form instanceof FormData);
  assert.equal(form.get('client_id'), 'app');
  assert.equal(form.get('code_challenge_method'), 'sha256');
  assert.match(form.get('code_challenge'), /^[A-Za-z0-9+/]+=*$/);
  const digest = crypto.createHash('sha256').update(started.verifier).digest('base64');
  assert.equal(form.get('code_challenge'), digest);
});

test('115 轮询把超时和未扫码都当作继续等待', async () => {
  const login = create115Login({ clientId: 'app', fetcher: async () => jsonResponse({ state: 1, code: 0, message: '', data: {} }) });
  assert.deepEqual(await login.poll({ uid: 'u', time: '1', sign: 's' }, 'v'), { status: 'waiting' });
  const timeout = Object.assign(new Error('timeout'), { name: 'TimeoutError', code: 'TIMEOUT' });
  const timed = create115Login({ clientId: 'app', fetcher: async () => { throw timeout; } });
  assert.deepEqual(await timed.poll({ uid: 'u', time: '1', sign: 's' }, 'v'), { status: 'waiting' });
});

test('115 上传走 init + OSS 回调，签名覆盖 x-oss 头', async () => {
  const directory = await temporary('cu-115-');
  const file = path.join(directory, 'source');
  await fs.writeFile(file, 'hello-115');
  const seen = { init: null, oss: null };
  const fetcher = async (url, init) => {
    const target = String(url);
    if (target.includes('/open/folder/get_info')) return jsonResponse({ state: true, data: { file_id: '456' } });
    if (target.includes('/open/upload/init')) {
      seen.init = { headers: init.headers, body: init.body, method: init.method };
      return jsonResponse({ state: true, data: { status: 1, bucket: 'bucket-a', object: 'dir/source.bin',
        callback: { callback: '{"callbackUrl":"x"}', callback_var: '{"k":"v"}' } } });
    }
    if (target.includes('/open/upload/get_token')) return jsonResponse({ state: true,
      data: { endpoint: 'oss-cn-test.aliyuncs.com', AccessKeyId: 'AK', AccessKeySecret: 'SK', SecurityToken: 'ST' } });
    if (target.startsWith('https://bucket-a.oss-cn-test.aliyuncs.com/dir/source.bin')) {
      seen.oss = { headers: init.headers, url: target };
      return new Response('{"state":true}', { status: 200 });
    }
    throw new Error('unexpected request ' + target);
  };
  const client = create115Client({ tokens: { accessToken: 'token', refreshToken: 'refresh', expiresAt: Date.now() + 3600000 }, fetcher });
  await client.upload(file, '/电影/source.bin', { bytes: 9, sha1: 'abc', sha1128k: 'def' });
  assert.ok(seen.init.body instanceof FormData);
  assert.equal(seen.init.body.get('target'), 'U_1_456');
  assert.equal(seen.init.body.get('fileid'), 'ABC');
  assert.equal(seen.init.body.get('file_name'), 'source.bin');
  assert.equal(seen.oss.headers['x-oss-security-token'], 'ST');
  assert.equal(seen.oss.headers['x-oss-callback'], Buffer.from('{"callbackUrl":"x"}').toString('base64'));
  assert.equal(seen.oss.headers['x-oss-callback-var'], Buffer.from('{"k":"v"}').toString('base64'));
  assert.match(seen.oss.headers.Authorization, /^OSS AK:/);
  const expected = ossSignature({ method: 'PUT', object: 'dir/source.bin', bucket: 'bucket-a', contentType: 'application/octet-stream',
    date: seen.oss.headers.Date, accessKeySecret: 'SK', ossHeaders: seen.oss.headers });
  assert.equal(seen.oss.headers.Authorization, 'OSS AK:' + expected);
  await fs.rm(directory, { recursive: true, force: true });
});

test('115 秒传状态直接完成，不再申请上传通道', async () => {
  let tokenCalls = 0;
  const fetcher = async url => {
    const target = String(url);
    if (target.includes('/open/folder/get_info')) return jsonResponse({ state: true, data: { file_id: '1' } });
    if (target.includes('/open/upload/init')) return jsonResponse({ state: true, data: { status: 2 } });
    if (target.includes('/open/upload/get_token')) { tokenCalls++; return jsonResponse({ state: true, data: {} }); }
    throw new Error('unexpected ' + target);
  };
  const client = create115Client({ tokens: { accessToken: 't', refreshToken: 'r', expiresAt: Date.now() + 3600000 }, fetcher });
  const result = await client.upload('/tmp/does-not-matter', '/a/b.bin', { bytes: 1, sha1: 'A', sha1128k: 'B' });
  assert.deepEqual(result, { instant: true });
  assert.equal(tokenCalls, 0);
});

test('百度授权地址包含 basic,netdisk scope，上传按 precreate → 分片 → create', async () => {
  const url = baiduAuthorizeUrl({ appKey: 'key' });
  assert.match(url, /client_id=key/);
  assert.match(url, /scope=basic%2Cnetdisk/);
  assert.match(url, /redirect_uri=oob/);
  assert.throws(() => baiduAuthorizeUrl({}));

  const directory = await temporary('cu-baidu-');
  const file = path.join(directory, 'source');
  const content = Buffer.alloc(4 * 1024 * 1024 + 10, 1);
  await fs.writeFile(file, content);
  const calls = [];
  const fetcher = async (requestUrl, init) => {
    const target = String(requestUrl);
    const body = typeof init?.body === 'string' ? init.body : '';
    if (target.includes('superfile2')) {
      // 流式分片：必须消费 body 才会真正从文件流读取；校验 multipart 边界与内容长度。
      const chunks = [];
      for await (const chunk of init.body) chunks.push(chunk);
      const sent = Buffer.concat(chunks);
      const partseq = Number(new URL(target).searchParams.get('partseq'));
      assert.equal(init.headers['Content-Length'], String(sent.length));
      assert.match(init.headers['Content-Type'], /^multipart\/form-data; boundary=/);
      assert.ok(sent.includes(Buffer.from(`filename="source.${partseq}"`)));
      const payload = sent.subarray(sent.indexOf('\r\n\r\n') + 4, sent.lastIndexOf('\r\n--'));
      assert.deepEqual(payload, content.subarray(partseq * 4 * 1024 * 1024, (partseq + 1) * 4 * 1024 * 1024));
      calls.push({ type: 'part', url: target });
      return jsonResponse({ md5: 'm', request_id: 1 });
    }
    if (target.includes('method=precreate')) {
      calls.push({ type: 'precreate', url: target, form: body });
      return jsonResponse({ errno: 0, uploadid: 'up-1', return_type: 1, block_list: [0, 1] });
    }
    if (target.includes('method=create')) {
      calls.push({ type: 'create', url: target, form: body });
      return jsonResponse({ errno: 0, fs_id: 9, path: '/target/source' });
    }
    throw new Error('unexpected ' + target);
  };
  const client = createBaiduClient({ tokens: { accessToken: 't', refreshToken: 'r', expiresAt: Date.now() + 3600000 }, fetcher });
  await client.upload(file, '/target/source', { bytes: content.length, blockMd5s: ['a', 'b'] });
  assert.equal(calls.filter(item => item.type === 'part').length, 2);
  assert.match(calls[0].url, /method=precreate/);
  assert.match(decodeURIComponent(calls[0].form), /"a","b"/);
  assert.match(calls[1].url, /partseq=0/);
  assert.match(calls[2].url, /partseq=1/);
  assert.match(decodeURIComponent(calls[3].form), /uploadid=up-1/);
  await fs.rm(directory, { recursive: true, force: true });
});

test('百度秒传 return_type=2 时不再上传分片', async () => {
  let parts = 0;
  const fetcher = async (requestUrl, init) => {
    const body = typeof init?.body === 'string' ? init.body : '';
    if (String(requestUrl).includes('method=precreate')) return jsonResponse({ errno: 0, return_type: 2 });
    if (String(requestUrl).includes('superfile2')) { parts++; return jsonResponse({ md5: 'm' }); }
    throw new Error('unexpected ' + requestUrl);
  };
  const client = createBaiduClient({ tokens: { accessToken: 't', refreshToken: 'r', expiresAt: Date.now() + 3600000 }, fetcher });
  const result = await client.upload('/tmp/missing', '/a/b.bin', { bytes: 10, blockMd5s: ['x'] });
  assert.deepEqual(result, { instant: true });
  assert.equal(parts, 0);
});

test('分片合并一次读取同时算出 SHA1、首 128KiB 与 4MiB 块 MD5', async () => {
  const directory = await temporary('cu-assemble-');
  const first = Buffer.alloc(1024 * 1024, 3), second = Buffer.alloc(1024 * 1024, 5);
  await fs.writeFile(path.join(directory, 'part-1'), first);
  await fs.writeFile(path.join(directory, 'part-2'), second);
  const result = await assembleParts(directory, 2, first.length + second.length);
  const whole = Buffer.concat([first, second]);
  assert.equal(result.bytes, whole.length);
  assert.equal(result.sha1, crypto.createHash('sha1').update(whole).digest('hex'));
  assert.equal(result.sha1128k, crypto.createHash('sha1').update(whole.subarray(0, 128 * 1024)).digest('hex'));
  assert.deepEqual(result.blockMd5s, [crypto.createHash('md5').update(whole).digest('hex')]);
  assert.equal((await fs.readFile(path.join(directory, 'source'))).length, whole.length);
  await assert.rejects(() => assembleParts(directory, 2, whole.length + 1), /分片总大小/);
  await fs.rm(directory, { recursive: true, force: true });
});

test('上传任务成功后清理本地原文件，失败保留以便重试', async () => {
  const root = await temporary('cu-jobs-');
  const store = createJobStore({ root });
  const directory = path.join(root, 'a'.repeat(32));
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(path.join(directory, 'source'), 'payload');
  const hashes = await hashUploadFile(path.join(directory, 'source'));
  const job = await store.create({ id: 'a'.repeat(32), userId: 'usr_a', provider: '115', targetPath: '/a', name: 'a.bin',
    bytes: 7, source: 'local', state: 'queued', hashes });
  let uploaded = null;
  const accounts = { client: async () => ({ mkdir: async () => {}, upload: async (file, target, options) => { uploaded = { file, target, options }; } }) };
  await runCloudUploadJob({ store, accounts, job, authorize: async () => true });
  assert.equal(uploaded.target, '/a/a.bin');
  assert.equal(uploaded.options.sha1, hashes.sha1);
  assert.equal(job.state, 'done');
  assert.equal(job.targets[0].remotePath, '/a/a.bin');
  await assert.rejects(() => fs.stat(path.join(directory, 'source')), /ENOENT/);
  assert.ok(await store.get('usr_a', job.id));

  const failing = createJobStore({ root });
  await failing.ready();
  const failedJob = await failing.create({ id: 'b'.repeat(32), userId: 'usr_a', provider: '115', targetPath: '/a', name: 'b.bin',
    bytes: 7, source: 'local', state: 'queued', hashes });
  await fs.writeFile(path.join(root, 'b'.repeat(32), 'source'), 'payload');
  await runCloudUploadJob({ store: failing, job: failedJob, authorize: async () => true,
    accounts: { client: async () => ({ mkdir: async () => {}, upload: async () => { throw new Error('网盘拒绝'); } }) } });
  assert.equal(failedJob.state, 'failed');
  assert.equal(failedJob.targets[0].state, 'failed');
  assert.match(failedJob.targets[0].error, /网盘拒绝/);
  assert.equal((await fs.readFile(path.join(root, 'b'.repeat(32), 'source'), 'utf8')), 'payload');
  await fs.rm(root, { recursive: true, force: true });
});

test('同一个任务可同时上传到 115 和百度，并分别记录进度', async () => {
  const root = await temporary('cu-multi-');
  const store = createJobStore({ root });
  const directory = path.join(root, 'e'.repeat(32));
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(path.join(directory, 'source'), 'payload');
  const job = await store.create({ id: 'e'.repeat(32), userId: 'usr_a', targets: [
    { provider: '115', targetPath: '/A' }, { provider: 'baidu', targetPath: '/B' }
  ], name: 'shared.bin', bytes: 7, source: 'local', state: 'queued' });
  const seen = [];
  const accounts = { client: async (uid, provider) => ({
    mkdir: async () => {},
    upload: async (file, target, options) => {
      seen.push({ provider, target });
      options.onProgress?.(0.5, 3);
      options.onProgress?.(1, 7);
    }
  }) };
  await runCloudUploadJob({ store, accounts, job, authorize: async () => true });
  assert.deepEqual(seen.map(item => item.provider), ['115', 'baidu']);
  assert.deepEqual(seen.map(item => item.target), ['/A/shared.bin', '/B/shared.bin']);
  assert.equal(job.state, 'done');
  assert.equal(job.progress, 100);
  assert.ok(job.targets.every(target => target.state === 'done' && target.progress === 100));
  await assert.rejects(() => fs.stat(path.join(directory, 'source')), /ENOENT/);
  await fs.rm(root, { recursive: true, force: true });
});

test('B站链接去重按网盘独立计算，失败任务只保留已完成网盘', () => {
  const url = 'https://www.bilibili.com/video/BV1xx411c7mD/';
  const failed = { state: 'failed', sourceUrl: url, targets: [
    { provider: '115', state: 'done' }, { provider: 'baidu', state: 'failed' }
  ] };
  assert.deepEqual([...coveredProviders([failed], url)], ['115']);
  const queued = { state: 'queued', sourceUrl: url, targets: [
    { provider: '115', state: 'queued' }, { provider: 'baidu', state: 'queued' }
  ] };
  assert.deepEqual([...coveredProviders([queued], url)].sort(), ['115', 'baidu']);
  assert.deepEqual([...coveredProviders([], url)], []);
});

test('上传失败保留完整原因并隐藏地址里的访问令牌', async () => {
  const root = await temporary('cu-error-');
  const store = createJobStore({ root });
  const directory = path.join(root, 'f'.repeat(32));
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(path.join(directory, 'source'), 'payload');
  const job = await store.create({ id: 'f'.repeat(32), userId: 'usr_a',
    targets: [{ provider: 'baidu', targetPath: '/bilibili/x' }], name: 'x.bin', bytes: 7, source: 'local', state: 'queued' });
  const message = 'Post "https://c2.pcs.baidu.com/rest/2.0/pcs/superfile2?access_token=SECRET-TOKEN&method=upload&partseq=2": '
    + 'context deadline exceeded (Client.Timeout exceeded while awaiting headers) ' + 'x'.repeat(800);
  await runCloudUploadJob({ store, job, authorize: async () => true,
    accounts: { client: async () => ({ mkdir: async () => {}, upload: async () => { throw new Error(message); } }) } });
  assert.equal(job.state, 'failed');
  const targetError = job.targets[0].error;
  assert.ok(targetError.length > 400);
  assert.match(targetError, /context deadline exceeded/);
  assert.ok(!targetError.includes('SECRET-TOKEN'));
  assert.match(targetError, /access_token=\*\*\*/);
  const sanitized = sanitizeUploadError(message);
  assert.ok(!sanitized.includes('SECRET-TOKEN'));
  assert.match(sanitized, /context deadline exceeded/);
  await fs.rm(root, { recursive: true, force: true });
});

test('任务存储只返回当前账号的任务', async () => {
  const root = await temporary('cu-scope-');
  const store = createJobStore({ root });
  await store.ready();
  await store.create({ id: 'c'.repeat(32), userId: 'usr_a', provider: '115', targetPath: '/a', name: 'a', bytes: 1, source: 'local', state: 'receiving' });
  await store.create({ id: 'd'.repeat(32), userId: 'usr_b', provider: 'baidu', targetPath: '/b', name: 'b', bytes: 1, source: 'local', state: 'receiving' });
  const list = await store.list('usr_a', 0);
  assert.equal(list.total, 1);
  assert.equal(list.entries[0].id, 'c'.repeat(32));
  assert.equal(await store.get('usr_a', 'd'.repeat(32)), null);
  await fs.rm(root, { recursive: true, force: true });
});

test('百度网盘可复用同一 OpenList 网关，未挂载时明确不可用', async () => {
  const directory = await temporary('cu-openlist-baidu-');
  const configFile = path.join(directory, 'knowledge-storage.json');
  await fs.writeFile(configFile, JSON.stringify({ users: { usr_admin: {
    baseUrl: 'http://127.0.0.1:15300', token: 'gateway-token', rootPath: '/115/Navigation-Knowledge'
  } } }));
  const previous = process.env.KNOWLEDGE_STORAGE_CONFIG;
  process.env.KNOWLEDGE_STORAGE_CONFIG = configFile;
  try {
    const reused = openListGatewayConfig('usr_admin', 'baidu', {});
    assert.equal(reused.mountPath, '/baidu');
    assert.equal(reused.rootPath, '/baidu/Navigation-Uploads');
    assert.equal(reused.defaultPath, '/Navigation-Uploads');
    assert.equal(reused.token, 'gateway-token');
    assert.equal(openListGatewayConfig('usr_admin', 'baidu', { cloudUpload: { baidu: { openlist: { enabled: false } } } }), null);
    assert.equal(openListGatewayConfig('usr_admin', 'baidu', { cloudUpload: { baidu: { openlist: { mountPath: '/115/other' } } } }), null);
    assert.equal(openListGatewayConfig('usr_admin', 'baidu', { cloudUpload: { baidu: { openlist: { rootPath: '/other' } } } }), null);

    const mounted = async (requestUrl, init) => {
      const payload = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
      if (String(requestUrl).endsWith('/api/fs/list')) return jsonResponse({ code: 200, data: { content: payload.path === '/baidu' ? [{ name: 'apps', is_dir: true }] : [] } });
      throw new Error('unexpected ' + requestUrl);
    };
    assert.deepEqual(await probeOpenListMount(reused, { fetchImpl: mounted, ttl: 0 }), { ok: true, error: '' });
    const missing = async () => jsonResponse({ code: 500, message: 'object not found' });
    const probe = await probeOpenListMount(reused, { fetchImpl: missing, ttl: 0 });
    assert.equal(probe.ok, false);
    assert.match(probe.error, /object not found/);

    const dirs = new Set(['/', '/baidu', '/baidu/Navigation-Uploads']);
    const puts = [];
    const fetcher = async (requestUrl, init) => {
      const target = String(requestUrl), payload = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
      if (target.endsWith('/api/fs/list')) {
        const children = [...dirs].filter(item => item !== '/' && path.posix.dirname(item) === payload.path)
          .map(item => ({ name: path.posix.basename(item), is_dir: true }));
        return jsonResponse({ code: 200, data: { content: children } });
      }
      if (target.endsWith('/api/fs/mkdir')) { dirs.add(payload.path); return jsonResponse({ code: 200, data: {} }); }
      if (target.endsWith('/api/fs/put')) { puts.push(init.headers); init.body?.destroy?.(); return jsonResponse({ code: 200, data: {} }); }
      throw new Error('unexpected ' + target);
    };
    const client = createOpenListGatewayClient({ config: reused, fetchImpl: fetcher });
    const file = path.join(directory, 'a.mp4');
    await fs.writeFile(file, 'x');
    await client.upload(file, '/视频/a.mp4', { bytes: 1, sha1: 'abc' });
    assert.equal(puts[0]['File-Path'], encodeURIComponent('/baidu/视频/a.mp4'));
  } finally {
    if (previous === undefined) delete process.env.KNOWLEDGE_STORAGE_CONFIG;
    else process.env.KNOWLEDGE_STORAGE_CONFIG = previous;
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('百度未挂载时账号列表显示网关提示，挂载后自动变为已绑定', async () => {
  const directory = await temporary('cu-account-gateway-');
  const previous = process.env.KNOWLEDGE_STORAGE_CONFIG;
  const identity = { load: async () => ({ userPrefs: {} }), save: async () => {} };
  const writeConfig = async (baseUrl) => {
    const file = path.join(directory, 'storage-' + Date.now() + '-' + Math.random().toString(16).slice(2) + '.json');
    await fs.writeFile(file, JSON.stringify({ users: { usr_admin: { baseUrl, token: 'gateway-token', rootPath: '/115/Navigation-Knowledge' } } }));
    process.env.KNOWLEDGE_STORAGE_CONFIG = file;
  };
  try {
    await writeConfig('http://127.0.0.1:15301');
    const missing = async () => jsonResponse({ code: 500, message: 'object not found' });
    const offline = cloudUploadAccounts(identity, {}, { fetcher: missing });
    const offlineList = await offline.list('usr_admin');
    const offline115 = offlineList.find(item => item.provider === '115');
    const offlineBaidu = offlineList.find(item => item.provider === 'baidu');
    assert.equal(offline115.bound, true);
    assert.equal(offline115.source, 'gateway');
    assert.equal(offlineBaidu.bound, false);
    assert.equal(offlineBaidu.gatewayConfigured, true);
    assert.match(offlineBaidu.gatewayError, /尚未挂载百度网盘/);
    await assert.rejects(() => offline.client('usr_admin', 'baidu'), /尚未挂载百度网盘/);

    await writeConfig('http://127.0.0.1:15302');
    const mounted = async (requestUrl) => {
      if (String(requestUrl).endsWith('/api/fs/list')) return jsonResponse({ code: 200, data: { content: [] } });
      throw new Error('unexpected ' + requestUrl);
    };
    const online = cloudUploadAccounts(identity, {}, { fetcher: mounted });
    const onlineBaidu = (await online.list('usr_admin')).find(item => item.provider === 'baidu');
    assert.equal(onlineBaidu.bound, true);
    assert.equal(onlineBaidu.source, 'gateway');
    assert.equal(onlineBaidu.rootPath, '/baidu/Navigation-Uploads');
    assert.equal(onlineBaidu.defaultPath, '/Navigation-Uploads');
    assert.equal(onlineBaidu.canUnbind, false);
    const client = await online.client('usr_admin', 'baidu');
    assert.equal(client.id, 'baidu');
    assert.equal(client.source, 'gateway');
  } finally {
    if (previous === undefined) delete process.env.KNOWLEDGE_STORAGE_CONFIG;
    else process.env.KNOWLEDGE_STORAGE_CONFIG = previous;
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('115 复用知识库网关时使用独立上传根目录并拒绝落在知识库目录', async () => {
  const directory = await temporary('cu-openlist-');
  const configFile = path.join(directory, 'knowledge-storage.json');
  await fs.writeFile(configFile, JSON.stringify({ users: { usr_admin: {
    baseUrl: 'http://127.0.0.1:15244', token: 'private-token', rootPath: '/115/Navigation-Knowledge'
  } } }));
  const previous = process.env.KNOWLEDGE_STORAGE_CONFIG;
  process.env.KNOWLEDGE_STORAGE_CONFIG = configFile;
  try {
    const reused = openList115Config('usr_admin', {});
    assert.equal(reused.rootPath, '/115/Navigation-Uploads');
    assert.equal(reused.mountPath, '/115');
    assert.equal(reused.defaultPath, '/Navigation-Uploads');
    assert.equal(reused.token, 'private-token');
    assert.equal(openList115Config('usr_other', {}), null);
    assert.equal(openList115Config('usr_admin', { cloudUpload: { '115': { openlist: { enabled: false } } } }), null);
    assert.equal(openList115Config('usr_admin', { cloudUpload: { '115': { openlist: { rootPath: '/115/Navigation-Knowledge/sub' } } } }), null);
    assert.equal(openList115Config('usr_admin', { cloudUpload: { '115': { openlist: { rootPath: '/other/uploads' } } } }), null);

    const dirs = new Set(['/', '/115', '/115/Navigation-Uploads']);
    const mkdirs = [], puts = [];
    const fetcher = async (requestUrl, init) => {
      const target = String(requestUrl);
      const payload = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
      if (target.endsWith('/api/fs/list')) {
        const children = [...dirs].filter(item => item !== '/' && path.posix.dirname(item) === payload.path)
          .map(item => ({ name: path.posix.basename(item), is_dir: true }));
        if (payload.path === '/115/电影/2026') children.push({ name: '已有.mp4', is_dir: false });
        return jsonResponse({ code: 200, data: { content: children } });
      }
      if (target.endsWith('/api/fs/mkdir')) { dirs.add(payload.path); mkdirs.push(payload.path); return jsonResponse({ code: 200, data: {} }); }
      if (target.endsWith('/api/fs/put')) {
        puts.push({ headers: init.headers });
        init.body?.destroy?.();
        return jsonResponse({ code: 200, data: {} });
      }
      throw new Error('unexpected ' + target);
    };
    const client = createOpenList115Client({ config: reused, fetchImpl: fetcher });
    const file = path.join(directory, 'source.mp4');
    await fs.writeFile(file, 'video-bytes');
    await client.upload(file, '/电影/2026/新片.mp4', { bytes: 11, sha1: 'sha1-value' });
    assert.ok(mkdirs.includes('/115/电影'));
    assert.ok(mkdirs.includes('/115/电影/2026'));
    assert.equal(puts.length, 1);
    assert.equal(puts[0].headers['File-Path'], encodeURIComponent('/115/电影/2026/新片.mp4'));
    assert.equal(puts[0].headers['X-File-Sha1'], 'sha1-value');
    assert.equal(puts[0].headers.Overwrite, 'false');
    assert.equal(puts[0].headers.Authorization, 'private-token');
    await assert.rejects(() => client.upload(file, '/电影/2026/已有.mp4', { bytes: 11, sha1: 'x' }), /同名文件/);
    await assert.rejects(() => client.upload(file, '/Navigation-Knowledge/x.mp4', { bytes: 11, sha1: 'x' }), /知识库专用/);
    await assert.rejects(() => client.mkdir('/Navigation-Knowledge/new'), /知识库专用/);
    assert.throws(() => client.checkTarget('/Navigation-Knowledge'), /知识库专用/);
    assert.doesNotThrow(() => client.checkTarget('/电影'));
    const listing = await client.list('/');
    assert.deepEqual(listing.folders.map(item => item.name).sort(), ['Navigation-Uploads', '电影']);
  } finally {
    if (previous === undefined) delete process.env.KNOWLEDGE_STORAGE_CONFIG;
    else process.env.KNOWLEDGE_STORAGE_CONFIG = previous;
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('OpenList 网关长传输使用超长 dispatcher 超时，并区分响应超时与连接失败', async () => {
  assert.ok(OPENLIST_DISPATCHER_TIMEOUT_MS > 300000);
  let seen = null;
  const client = createOpenListGatewayClient({
    config: { provider: '115', baseUrl: 'http://127.0.0.1:15244', token: 't', mountPath: '/115', rootPath: '/115/Navigation-Uploads' },
    fetchImpl: async (url, init) => {
      seen = init;
      throw Object.assign(new Error('fetch failed'), { code: 'UND_ERR_HEADERS_TIMEOUT', cause: { code: 'UND_ERR_HEADERS_TIMEOUT' } });
    }
  });
  await assert.rejects(() => client.probe(), /OpenList 网关响应超时/);
  const optionsKey = Object.getOwnPropertySymbols(seen.dispatcher).find(item => String(item).includes('options'));
  const dispatcherOptions = seen.dispatcher[optionsKey];
  assert.equal(dispatcherOptions.headersTimeout, OPENLIST_DISPATCHER_TIMEOUT_MS);
  assert.equal(dispatcherOptions.bodyTimeout, OPENLIST_DISPATCHER_TIMEOUT_MS);
});

test('百度分片遇 408 read request body timeout 时自动重试该分片', async () => {
  const directory = await temporary('cu-baidu-retry-');
  const file = path.join(directory, 'source');
  const content = Buffer.alloc(4 * 1024 * 1024 + 10, 7);
  await fs.writeFile(file, content);
  const parts = [];
  const fetcher = async (requestUrl, init) => {
    const target = String(requestUrl);
    if (target.includes('superfile2')) {
      const chunks = [];
      for await (const chunk of init.body) chunks.push(chunk);
      const partseq = Number(new URL(target).searchParams.get('partseq'));
      parts.push(partseq);
      if (partseq === 1 && parts.filter(item => item === 1).length === 1) {
        return new Response(JSON.stringify({ error_code: 31233, error_msg: 'read request body timeout' }),
          { status: 408, headers: { 'Content-Type': 'application/json' } });
      }
      return jsonResponse({ md5: 'm', request_id: 1 });
    }
    if (target.includes('method=precreate')) return jsonResponse({ errno: 0, uploadid: 'up-1', return_type: 1, block_list: [0, 1] });
    if (target.includes('method=create')) return jsonResponse({ errno: 0, fs_id: 9 });
    throw new Error('unexpected ' + target);
  };
  const client = createBaiduClient({ tokens: { accessToken: 't', refreshToken: 'r', expiresAt: Date.now() + 3600000 }, fetcher });
  await client.upload(file, '/target/source', { bytes: content.length, blockMd5s: ['a', 'b'] });
  assert.deepEqual(parts, [0, 1, 1]);
  await fs.rm(directory, { recursive: true, force: true });
});
