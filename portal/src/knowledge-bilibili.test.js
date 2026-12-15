import test from 'node:test';
import assert from 'node:assert/strict';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { bilibiliUrl, inspectBilibili, inspectBilibiliQuality, selectBilibiliMedia, selectStreams, mediaUrl, mediaRedirectUrl, downloadBilibili, cdnFamily, resolveMediaRedirect, resetBilibiliMediaAllowlist, IMPORT_LIMIT } from './knowledge-bilibili.js';

// Never let tests write audit rows into the real portal data directory.
const auditRoot = fsSync.mkdtempSync(path.join(os.tmpdir(), 'bili-audit-'));
const auditLog = path.join(auditRoot, 'bilibili-media-allowlist.log');
process.env.BILIBILI_MEDIA_ALLOWLIST_LOG = auditLog;
test.after(() => {
  resetBilibiliMediaAllowlist();
  delete process.env.BILIBILI_MEDIA_ALLOWLIST_LOG;
  fsSync.rmSync(auditRoot, { recursive: true, force: true });
});
async function resetAudit() {
  resetBilibiliMediaAllowlist();
  await fs.rm(auditLog, { force: true });
}
async function auditRecords() {
  const text = await fs.readFile(auditLog, 'utf8').catch(() => '');
  return text.split('\n').filter(line => line.trim()).map(line => JSON.parse(line));
}

const url = 'https://www.bilibili.com/video/BV1LTpi69Efh/';
const view = { bvid: 'BV1LTpi69Efh', title: '八字课程', duration: 90, owner: { name: '作者' }, pages: [{ page: 1, cid: 12, duration: 90 }, { page: 2, cid: 13, duration: 30, part: '第二节' }] };
const streams = { dash: { video: [{ height: 1080, codecid: 7, bandwidth: 9, baseUrl: 'https://test.bilivideo.com/video' }], audio: [{ bandwidth: 4, baseUrl: 'https://test.bilivideo.com/audio' }] } };
const json = data => new Response(JSON.stringify({ code: 0, data }));
function fetcher(target) {
  if (target.includes('/view?')) return json(view);
  if (target.includes('/tags?')) return json([{ tag_name: '四柱' }, { tag_name: '学习' }]);
  if (target.includes('/playurl?')) return json(streams);
  if (target.includes('test.bilivideo.com')) return new Response('mock media');
  throw new Error('unexpected URL ' + target);
}
test('canonical Bilibili links accept share text, AV/BV and selected part; reject arbitrary targets', () => {
  assert.equal(bilibiliUrl('分享标题 ' + url + '?spm_id_from=123'), url);
  assert.equal(bilibiliUrl('https://m.bilibili.com/video/av123?p=02'), 'https://www.bilibili.com/video/av123/?p=2');
  for (const value of ['http://127.0.0.1/video/BV1LTpi69Efh/', 'https://www.bilibili.com.evil/video/BV1LTpi69Efh/', 'https://user@www.bilibili.com/video/BV1LTpi69Efh/', url + '?p=0', url + '?p=abc', 'file:///etc/passwd']) assert.throws(() => bilibiliUrl(value));
  assert.throws(() => mediaUrl('http://test.bilivideo.com/a'));
  assert.throws(() => mediaUrl('https://127.0.0.1/a'));
  assert.equal(mediaUrl('https://txl5.nexitech.cn/upgcxcode/a'), 'https://txl5.nexitech.cn/upgcxcode/a');
  for (const value of ['https://nexitech.cn/a', 'https://txl.nexitech.cn/a', 'https://txl5.nexitech.cn.evil.example/a',
    'https://evil-txl5.nexitech.cn/a', 'https://txl5.nexitech.cn:8082/a', 'http://txl5.nexitech.cn/a']) assert.throws(() => mediaUrl(value));
});
test('B站 PCDN 节点 zzN.yirujs.com 按最小主机族直接放行', () => {
  assert.equal(mediaUrl('https://zz13.yirujs.com/upgcxcode/a?x=1'), 'https://zz13.yirujs.com/upgcxcode/a?x=1');
  assert.equal(mediaRedirectUrl('https://zz13.yirujs.com/upgcxcode/a?x=1', 'https://upos-sz-mirrorcos.bilivideo.com/x'),
    'https://zz13.yirujs.com/upgcxcode/a?x=1');
  for (const value of ['https://yirujs.com/a', 'https://evil.yirujs.com/a', 'https://zz13.yirujs.com.evil.example/a',
    'https://zz13.yirujs.com:8443/a', 'http://zz13.yirujs.com/a']) assert.throws(() => mediaUrl(value), /允许范围/);
});
test('metadata preserves UTF8, derives topic/tags, and binds the selected part rather than whole playlist', async () => {
  const m = await inspectBilibili(url + '?p=2', { fetcher });
  assert.equal(m.title, '八字课程 · P2 第二节'); assert.equal(m.cid, 13); assert.equal(m.duration, 30);
  assert.equal(m.topic, '命理'); assert.deepEqual(m.tags, ['四柱', '学习']); assert.equal(m.sourceUrl, url + '?p=2');
  const missingTags = await inspectBilibili(url, { fetcher: u => u.includes('/tags?') ? Promise.reject(new Error('offline')) : fetcher(u) });
  assert.deepEqual(missingTags.tags, []); assert.equal(missingTags.warnings.length, 1);
});
test('shortlink redirects are checked before fetching their destination, and errors cannot become metadata', async () => {
  const seen = [];
  await assert.rejects(inspectBilibili('https://b23.tv/abcd', { fetcher: u => { seen.push(u); return new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/' } }); } }));
  assert.deepEqual(seen, ['https://b23.tv/abcd']);
  await assert.rejects(inspectBilibili(url, { fetcher: () => new Response(JSON.stringify({ code: -403 })) }), /访问权限/);
  assert.throws(() => selectStreams({ ...streams, is_preview: 1 }), /试看/);
  assert.throws(() => selectStreams({ dash: {} }), /没有可用/);
});
test('stream downloads enforce aggregate size and CDN redirects, mux audio/video without passing remote URLs to ffmpeg', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'bili-import-'));
  try {
    let args;
    const result = await downloadBilibili(url, directory, { fetcher, async run(binary, input) {
      if (binary.includes('ffprobe')) return JSON.stringify({ streams: [{ codec_type: 'video', width: 1920, height: 1080 }, { codec_type: 'audio' }] });
      args = input; await fs.writeFile(input.at(-1), Buffer.alloc(32));
    } });
    assert.equal(result.bytes, 32); assert.ok(args.includes('1:a:0')); assert.ok(!args.some(a => a.startsWith('https://')));
    assert.deepEqual(result.media, { requestedQuality: 80, quality: 80, strict: true, width: 1920, height: 1080, downgraded: false });
    await result.cleanup();
    await assert.rejects(downloadBilibili(url, directory, { fetcher: u => u.includes('test.bilivideo.com') ? new Response('small', { headers: { 'content-length': String(IMPORT_LIMIT + 1) } }) : fetcher(u) }), /1GB/);
    await assert.rejects(downloadBilibili(url, directory, { fetcher: u => u.includes('test.bilivideo.com') ? new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/' } }) : fetcher(u) }), /域名/);
    assert.deepEqual(await fs.readdir(directory), []);
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});

test('downloads follow Bilibili UPOS txl CDN redirects without relaxing host or port checks', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'bili-upos-'));
  try {
    const seen = [];
    const fetcherWithRedirect = (target, options) => {
      seen.push(target);
      if (target.includes('test.bilivideo.com')) return new Response(null, { status: 302, headers: { location: 'https://txl5.nexitech.cn/upgcxcode/media' } });
      if (target === 'https://txl5.nexitech.cn/upgcxcode/media') return new Response('mock media');
      return fetcher(target, options);
    };
    const result = await downloadBilibili(url, directory, { fetcher: fetcherWithRedirect, async run(binary, input) {
      if (binary.includes('ffprobe')) return JSON.stringify({ streams: [{ codec_type: 'video', width: 1920, height: 1080 }, { codec_type: 'audio' }] });
      await fs.writeFile(input.at(-1), Buffer.alloc(32));
    } });
    assert.equal(result.bytes, 32);
    assert.equal(seen.filter(u => u === 'https://txl5.nexitech.cn/upgcxcode/media').length, 2);
    await result.cleanup();
    await assert.rejects(downloadBilibili(url, directory, { fetcher: (target, options) => target.includes('test.bilivideo.com')
      ? new Response(null, { status: 302, headers: { location: 'https://txl5.nexitech.cn:8082/media' } }) : fetcher(target, options) }), /域名/);
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});

test('PCDN node redirects are rewritten to an official mirror without widening the allowlist', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'bili-pcdn-'));
  try {
    const seen = [];
    const fetcherWithPcdn = (target, options) => {
      seen.push(target);
      if (target.includes('test.bilivideo.com')) return new Response(null, { status: 302, headers: { location: 'https://xy42x101x58x168xy.szbdyd.com/upgcxcode/media?sign=abc' } });
      if (target.startsWith('https://upos-sz-mirrorcosov.bilivideo.com/upgcxcode/media')) return new Response('mock media');
      return fetcher(target, options);
    };
    const result = await downloadBilibili(url, directory, { fetcher: fetcherWithPcdn, async run(binary, input) {
      if (binary.includes('ffprobe')) return JSON.stringify({ streams: [{ codec_type: 'video', width: 1920, height: 1080 }, { codec_type: 'audio' }] });
      await fs.writeFile(input.at(-1), Buffer.alloc(32));
    } });
    assert.equal(result.bytes, 32);
    assert.ok(seen.some(u => u.startsWith('https://upos-sz-mirrorcosov.bilivideo.com/upgcxcode/media?sign=abc')));
    assert.ok(!seen.some(u => u.includes('szbdyd.com')));
    await result.cleanup();
    // Non-PCDN unlisted hosts stay rejected; the rewrite must not become a general escape hatch.
    for (const loc of ['https://evil.example/a', 'https://xy.szbdyd.com.evil.example/a', 'https://xy.szbdyd.com:8082/a']) {
      await assert.rejects(downloadBilibili(url, directory, { fetcher: (t, o) => t.includes('test.bilivideo.com')
        ? new Response(null, { status: 302, headers: { location: loc } }) : fetcher(t, o) }), /域名/);
    }
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});

test('strict quality refuses 480p before downloading; explicit downgrade selects only permitted actual streams', async () => {
  const data = { ...streams, accept_quality: [80, 64, 32], dash: { ...streams.dash, video: [{ id: 32, height: 480, codecid: 7, baseUrl: 'https://test.bilivideo.com/v' }] } };
  assert.throws(() => selectBilibiliMedia(data), /没有可用的1080p/);
  assert.equal(selectBilibiliMedia(data, { quality: 80, strict: false }).quality, 32);
  const seen = [];
  const f = (u, o) => { seen.push([u, o.headers]); return u.includes('playurl') ? json(data) : fetcher(u); };
  const preview = await inspectBilibiliQuality({ bvid: 'BV1LTpi69Efh', cid: 12 }, {}, { fetcher: f, cookie: 'SESSDATA=test' });
  assert.deepEqual(preview.availableQualities, [32]); assert.equal(preview.canImport, false);
  assert.equal(seen[0][1].Cookie, 'SESSDATA=test');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'bili-strict-'));
  try {
    await assert.rejects(downloadBilibili(url, directory, { fetcher: f }), /没有可用的1080p/);
    assert.ok(seen.every(([u]) => !u.includes('test.bilivideo.com')));
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});


test('bound credentials cover metadata and playback but never shortlink redirects or media CDNs', async () => {
  const cookie = 'SESSDATA=test-account', seen = [];
  const authFetch = (u, options) => {
    seen.push([u, options.headers.Cookie]);
    if (u.startsWith('https://b23.tv/')) return new Response(null, { status: 302, headers: { location: url } });
    if (u.startsWith('https://api.bilibili.com/') && options.headers.Cookie !== cookie) return new Response('', { status: 412 });
    return fetcher(u, options);
  };
  const info = await inspectBilibili('https://b23.tv/test', { fetcher: authFetch, cookie });
  assert.equal(info.bvid, view.bvid); assert.equal(info.tags.length, 2);
  assert.equal(seen[0][1], undefined);
  assert.ok(seen.filter(([u]) => u.startsWith('https://api.bilibili.com/')).every(([, c]) => c === cookie));
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'bili-account-'));
  try {
    const result = await downloadBilibili(url, directory, { fetcher: authFetch, cookie, async run(binary, input) {
      if (binary.includes('ffprobe')) return JSON.stringify({ streams: [{ codec_type: 'video', width: 1920, height: 1080 }, { codec_type: 'audio' }] });
      await fs.writeFile(input.at(-1), Buffer.alloc(32));
    } });
    assert.ok(seen.filter(([u]) => u.startsWith('https://api.bilibili.com/')).every(([, c]) => c === cookie));
    assert.ok(seen.some(([u]) => u.includes('bilivideo.com')));
    assert.ok(seen.filter(([u]) => u.includes('bilivideo.com')).every(([, c]) => c === undefined));
    await result.cleanup();
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
  let attempts = 0;
  await assert.rejects(inspectBilibili(url, { fetcher: () => { attempts++; return new Response('', { status: 412 }); } }), e => e.code === 'BILIBILI_RISK_CONTROL' && /请勿连续重试/.test(e.message));
  assert.equal(attempts, 1);
});

test('MCDN nonstandard ports use validated backups without weakening URL or redirect checks', () => {
  const blocked = 'https://xy42x101x58x168xy.mcdn.bilivideo.cn:8082/video';
  assert.throws(() => mediaUrl(blocked));
  const data = { dash: {
    video: [{ id: 80, codecid: 7, baseUrl: blocked, backupUrl: ['https://evil.example/a', 'https://upos-sz-mirrorcos.bilivideo.com/video'] }],
    audio: [{ base_url: blocked, backup_url: ['http://test.bilivideo.com/a', 'https://test.bilivideo.com/audio'] }]
  } };
  assert.deepEqual(selectStreams(data), ['https://upos-sz-mirrorcos.bilivideo.com/video', 'https://test.bilivideo.com/audio']);
  assert.deepEqual(selectStreams({ quality: 80, durl: [{ url: blocked, backup_url: ['https://test.bilivideo.com/muxed'] }] }), ['https://test.bilivideo.com/muxed']);
  data.dash.video[0].backupUrl = ['https://127.0.0.1/a', 'https://bilivideo.com.evil.example/a', 'https://user@test.bilivideo.com/a'];
  assert.throws(() => selectStreams(data), /没有符合安全要求/);
});

test('自动放行只认可B站已知CDN家族，根域名与伪装域名一律不认', () => {
  assert.equal(cdnFamily('zz12.yirujs.com'), 'yirujs');
  assert.equal(cdnFamily('xy12.yirujs.com'), 'yirujs');
  assert.equal(cdnFamily('upos-sz-mirrorhw.bilivideo.com'), 'bilivideo');
  assert.equal(cdnFamily('txl5.nexitech.cn'), 'nexitech');
  assert.equal(cdnFamily('xy12x1x2x3.szbdyd.com'), 'szbdyd');
  for (const host of ['yirujs.com', 'evil.yirujs.com', 'yirujs.com.evil.example', 'bilivideo.com.evil.example',
    'evil.example', '127.0.0.1', '']) assert.equal(cdnFamily(host), '');
});

test('UPOS 重定向到已知家族新节点时按响应特征探测后才自动放行并写审计', async () => {
  await resetAudit();
  const probeCalls = [];
  const fetcher = async (target, options) => {
    probeCalls.push({ target, options });
    return new Response('probe', { status: 206, headers: { 'content-range': 'bytes 0-1023/900000', 'x-upsig-version': '20261118' } });
  };
  const target = 'https://xy12.yirujs.com/upgcxcode/58/36/media.m4s?upsig=abc';
  const resolved = await resolveMediaRedirect(target, 'https://upos-sz-mirrorhw.bilivideo.com/x', {
    fetcher, sourceHost: 'upos-sz-mirrorhw.bilivideo.com', sourcePath: '/x'
  });
  assert.equal(resolved, target);
  assert.equal(probeCalls.length, 1);
  assert.equal(probeCalls[0].target, target);
  assert.equal(probeCalls[0].options.headers.Range, 'bytes=0-1023');
  assert.equal(probeCalls[0].options.redirect, 'manual');
  const records = await auditRecords();
  assert.equal(records.length, 1);
  assert.equal(records[0].action, 'allow');
  assert.equal(records[0].domain, 'xy12.yirujs.com');
  assert.equal(records[0].family, 'yirujs');
  assert.equal(records[0].path, '/upgcxcode/58/36/media.m4s');
  assert.equal(records[0].xUpsigVersion, '20261118');
  assert.equal(records[0].probeStatus, 206);
  assert.equal(records[0].sourceHost, 'upos-sz-mirrorhw.bilivideo.com');
  assert.equal(records[0].sourcePath, '/x');
  assert.match(records[0].at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
  // 自动放行只在显式允许的调用链生效，普通 mediaUrl 仍然拒绝。
  assert.equal(mediaUrl(target, { allowAuto: true }), target);
  assert.throws(() => mediaUrl(target), /允许范围/);
  // 重启后从审计日志恢复；删除日志后恢复默认拒绝。
  resetBilibiliMediaAllowlist();
  assert.equal(mediaUrl(target, { allowAuto: true }), target);
  await fs.rm(auditLog, { force: true });
  resetBilibiliMediaAllowlist();
  assert.throws(() => mediaUrl(target, { allowAuto: true }), /允许范围/);
});

test('自动放行严格校验协议、路径、家族与探测响应，任一不满足继续拒绝并记拒绝审计', async () => {
  await resetAudit();
  const cases = [
    { url: 'https://xy12.yirujs.com/video/a', reason: '/upgcxcode/', probes: 0 },
    { url: 'https://evil.example/upgcxcode/a', reason: 'CDN家族', probes: 0 },
    { url: 'http://xy12.yirujs.com/upgcxcode/a', reason: '协议', probes: 0 },
    { url: 'https://xy12.yirujs.com:8443/upgcxcode/a', reason: '协议', probes: 0 },
    { url: 'https://user@xy12.yirujs.com/upgcxcode/a', reason: '协议', probes: 0 },
    { url: 'https://xy12.yirujs.com/upgcxcode/a', response: new Response('no', { status: 206 }), reason: 'x-upsig-version', probes: 1 },
    { url: 'https://xy13.yirujs.com/upgcxcode/a', response: new Response('denied', { status: 403, headers: { 'x-upsig-version': '20261118' } }), reason: '状态', probes: 1 },
    { url: 'https://xy14.yirujs.com/upgcxcode/a', response: new Response(null, { status: 302, headers: { location: 'https://evil.example/x' } }), reason: '状态', probes: 1 }
  ];
  for (const entry of cases) {
    const probes = [];
    const probeFetcher = async target => {
      probes.push(target);
      return entry.response || new Response('probe', { status: 200, headers: { 'x-upsig-version': '20261118' } });
    };
    await assert.rejects(resolveMediaRedirect(entry.url, 'https://upos-sz-mirrorcos.bilivideo.com/x', {
      fetcher: probeFetcher, sourceHost: 'upos-sz-mirrorcos.bilivideo.com', sourcePath: '/x'
    }), /允许范围/);
    assert.equal(probes.length, entry.probes);
  }
  for (const host of ['xy12.yirujs.com', 'evil.example', 'xy13.yirujs.com', 'xy14.yirujs.com']) {
    assert.throws(() => mediaUrl('https://' + host + '/upgcxcode/a', { allowAuto: true }), /允许范围/);
  }
  const records = await auditRecords();
  assert.equal(records.length, cases.length);
  assert.ok(records.every(record => record.action === 'reject' && record.reason && record.domain && record.sourceHost));
  assert.ok(records.some(record => record.domain === 'xy12.yirujs.com' && record.reason.includes('/upgcxcode/')));
  assert.ok(records.some(record => record.domain === 'evil.example' && record.reason.includes('CDN家族')));
  assert.ok(records.every(record => !('xUpsigVersion' in record)));
});

test('下载链路只在UPOS重定向路径触发自动放行，特征不符的重定向继续报错', async () => {
  await resetAudit();
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'bili-auto-'));
  const run = async (binary, input) => {
    if (binary.includes('ffprobe')) return JSON.stringify({ streams: [{ codec_type: 'video', width: 1920, height: 1080 }, { codec_type: 'audio' }] });
    await fs.writeFile(input.at(-1), Buffer.alloc(32));
  };
  try {
    const calls = [];
    const fetcherWithNode = (target, options) => {
      calls.push({ target, range: options?.headers?.Range });
      if (target.includes('test.bilivideo.com')) return new Response(null, { status: 302, headers: { location: 'https://xy12.yirujs.com/upgcxcode/media' } });
      if (target === 'https://xy12.yirujs.com/upgcxcode/media') {
        return options?.headers?.Range
          ? new Response('probe', { status: 206, headers: { 'x-upsig-version': '20261118' } })
          : new Response('mock media');
      }
      return fetcher(target, options);
    };
    const result = await downloadBilibili(url, directory, { fetcher: fetcherWithNode, run });
    assert.equal(result.bytes, 32);
    const nodeCalls = calls.filter(call => call.target === 'https://xy12.yirujs.com/upgcxcode/media');
    assert.equal(nodeCalls.length, 3);
    assert.equal(nodeCalls.filter(call => call.range).length, 1);
    assert.equal(mediaUrl('https://xy12.yirujs.com/upgcxcode/media', { allowAuto: true }),
      'https://xy12.yirujs.com/upgcxcode/media');
    await result.cleanup();
    // 新节点探测不到签名头时，下载仍然失败并留下拒绝审计。
    await assert.rejects(downloadBilibili(url, directory, {
      fetcher: (target, options) => target.includes('test.bilivideo.com')
        ? new Response(null, { status: 302, headers: { location: 'https://xy13.yirujs.com/upgcxcode/media' } })
        : target.includes('xy13.yirujs.com') ? new Response('probe', { status: 206 }) : fetcher(target, options),
      run
    }), /允许范围/);
    assert.throws(() => mediaUrl('https://xy13.yirujs.com/upgcxcode/media', { allowAuto: true }), /允许范围/);
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});
