import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { proxyHttpRequest } from './proxy.js';

async function createPair(serviceId, upstreamHandler) {
  const upstream = http.createServer(upstreamHandler);
  upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening');
  const service = { id: serviceId, path: serviceId === 'notes' ? '/notes' : '/publish', internalUrl: `http://127.0.0.1:${upstream.address().port}` };
  const portal = http.createServer((req, res) => void proxyHttpRequest(service, req, res));
  portal.listen(0, '127.0.0.1'); await once(portal, 'listening');
  const close = async () => {
    portal.closeAllConnections(); upstream.closeAllConnections();
    await Promise.all([new Promise(resolve => portal.close(resolve)), new Promise(resolve => upstream.close(resolve))]);
  };
  return { portal, close };
}

function postPetals(port, encoding, body, headers = {}) {
  const payload = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: '127.0.0.1', port, path: '/api/petal/loadPetals', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload), ...(encoding ? { 'Accept-Encoding': encoding } : {}), ...headers }
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end(payload);
  });
}

function getText(port, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path, method: 'GET', headers }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
}

function parseInlineScripts(html) {
  const scripts = [];
  const re = /<script([^>]*)>([\s\S]*?)<\/script>/g;
  let match;
  while ((match = re.exec(html))) {
    const nameMatch = match[1].match(/data-portal-inline="([^"]+)"/);
    if (!nameMatch) continue;
    const frontendMatch = match[1].match(/data-frontend="([^"]*)"/);
    scripts.push({ name: nameMatch[1], frontend: frontendMatch ? frontendMatch[1] : '', textContent: match[2] });
  }
  return scripts;
}

function createInlineEnvironment(html) {
  const scripts = parseInlineScripts(html);
  const shimMatch = html.match(/<script id="portal-siyuan-petals-shim">([\s\S]*?)<\/script>/);
  assert.ok(shimMatch, 'inline startup shim');
  let nativeCalls = 0;
  const fakeWindow = { fetch: () => { nativeCalls += 1; return Promise.resolve('native'); } };
  const fakeDocument = {
    querySelectorAll: selector => selector === 'script[data-portal-inline]' ? scripts.map(s => ({
      textContent: s.textContent,
      getAttribute: name => name === 'data-portal-inline' ? s.name : (name === 'data-frontend' ? s.frontend : null)
    })) : []
  };
  const fakeLocation = { href: 'https://saoyu.fun/notes/stage/build/desktop/', origin: 'https://saoyu.fun' };
  new Function('window', 'document', 'location', 'Response', 'URL', shimMatch[1])(fakeWindow, fakeDocument, fakeLocation, Response, URL);
  return { scripts, fetch: (...args) => fakeWindow.fetch(...args), nativeCalls: () => nativeCalls };
}

test('siyuan loadPetals is buffered with content-length, compressed by Accept-Encoding and short-cached', { timeout: 15000 }, async () => {
  const plugins = { code: 0, msg: '', data: [{ name: 'siyuan-plugin-picgo', js: 'x'.repeat(200 * 1024) }] };
  const received = [];
  const { portal, close } = await createPair('notes', (req, res) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      received.push({ headers: req.headers, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      const text = JSON.stringify(plugins);
      res.write(text.slice(0, 1024));
      res.end(text.slice(1024));
    });
  });
  try {
    const port = portal.address().port;
    const first = await postPetals(port, 'gzip, deflate, br', { frontend: 'test-br-1' });
    assert.equal(first.status, 200);
    assert.equal(first.headers['content-encoding'], 'br');
    assert.equal(first.headers['transfer-encoding'], undefined);
    assert.equal(first.headers['content-length'], String(first.body.length));
    assert.deepEqual(JSON.parse(brotliDecompressSync(first.body).toString('utf8')), plugins);
    assert.equal(received.length, 1);
    assert.equal(received[0].body.frontend, 'test-br-1');
    assert.equal(received[0].headers['accept-encoding'], undefined);

    const second = await postPetals(port, 'gzip', { frontend: 'test-br-1' });
    assert.equal(second.headers['content-encoding'], 'gzip');
    assert.equal(second.headers['content-length'], String(second.body.length));
    assert.deepEqual(JSON.parse(gunzipSync(second.body).toString('utf8')), plugins);
    assert.equal(received.length, 1, 'second request should hit the short cache');

    const identity = await postPetals(port, 'identity', { frontend: 'test-br-1' });
    assert.equal(identity.headers['content-encoding'], undefined);
    assert.equal(identity.headers['vary'], 'Accept-Encoding');
    assert.deepEqual(JSON.parse(identity.body.toString('utf8')), plugins);

    const fresh = await postPetals(port, 'br', { frontend: 'test-br-2' });
    assert.deepEqual(JSON.parse(brotliDecompressSync(fresh.body).toString('utf8')), plugins);
    assert.equal(received.length, 2, 'a different frontend should query upstream again');
  } finally {
    await close();
  }
});

test('siyuan publish loadPetals still forces frontend=publish through the fast path', { timeout: 10000 }, async () => {
  let forwardedBody;
  const { portal, close } = await createPair('siyuan-publish', (req, res) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      forwardedBody = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ code: 0, data: [] }));
    });
  });
  try {
    const response = await postPetals(portal.address().port, 'br', { frontend: 'browser-desktop' });
    assert.equal(response.status, 200);
    assert.deepEqual(forwardedBody, { frontend: 'publish' });
    assert.deepEqual(JSON.parse(brotliDecompressSync(response.body).toString('utf8')), { code: 0, data: [] });
  } finally {
    await close();
  }
});

test('siyuan HTML inlines loadPetals and the shim serves it without a network fetch', { timeout: 15000 }, async () => {
  const plugins = { code: 0, data: [{ name: 'siyuan-plugin-share', js: 'var x = "</script>";' }] };
  let petalsRequests = 0;
  const upstream = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/api/petal/loadPetals') {
      petalsRequests += 1;
      req.resume();
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(plugins));
      });
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html><head><title>SiYuan</title></head><body><div id="app"></div></body></html>');
  });
  upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening');
  const service = { id: 'notes', path: '/notes', internalUrl: `http://127.0.0.1:${upstream.address().port}`, injectBar: false, injectBase: false };
  const portal = http.createServer((req, res) => void proxyHttpRequest(service, req, res));
  portal.listen(0, '127.0.0.1'); await once(portal, 'listening');
  try {
    const response = await getText(portal.address().port, '/notes/stage/build/desktop/', { 'Accept-Encoding': 'gzip, deflate, br' });
    assert.equal(response.headers['content-encoding'], 'br');
    assert.equal(response.headers['content-length'], String(response.body.length));
    assert.equal(response.headers['cache-control'], 'private, no-cache');
    assert.equal(response.headers['last-modified'], undefined);
    const html = brotliDecompressSync(response.body).toString('utf8');
    assert.ok(html.includes('portal-siyuan-petals-data'));
    assert.ok(html.includes('portal-siyuan-petals-shim'));
    const dataMatch = html.match(/<script id="portal-siyuan-petals-data"[^>]*>([\s\S]*?)<\/script>/);
    assert.ok(dataMatch, 'inline petals payload');
    assert.ok(!dataMatch[1].includes('</script>'), 'closing script tags in petals must be escaped');
    assert.deepEqual(JSON.parse(dataMatch[1]), plugins);

    const env = createInlineEnvironment(html);
    const intercepted = await env.fetch('/api/petal/loadPetals', { method: 'POST', body: JSON.stringify({ frontend: 'browser-desktop' }) });
    assert.equal(intercepted.status, 200);
    assert.deepEqual(await intercepted.json(), plugins);
    assert.equal(env.nativeCalls(), 0, 'loadPetals must be served from the inline payload');
    assert.equal(await env.fetch('/api/other'), 'native');
    assert.equal(env.nativeCalls(), 1);
    assert.equal(petalsRequests, 1);
  } finally {
    portal.closeAllConnections(); upstream.closeAllConnections();
    await Promise.all([new Promise(resolve => portal.close(resolve)), new Promise(resolve => upstream.close(resolve))]);
  }
});

const STARTUP_ROUTES = {
  '/api/petal/loadPetals': { code: 0, data: [{ name: 'siyuan-plugin-share' }] },
  '/api/system/getConf': { code: 0, data: { conf: { api: { token: 'secret-token' }, appearance: { lang: 'zh_CN' } } } },
  '/api/system/getEmojiConf': { code: 0, data: [{ id: 'custom' }] },
  '/api/storage/getLocalStorage': { code: 0, data: { 'local-closed-tabs': [] } },
  '/api/setting/getCloudUser': { code: 0, data: null },
  '/appearance/langs/zh-CN.json': { siyuanNote: 'zh-CN' },
  '/appearance/langs/en.json': { siyuanNote: 'en' }
};

function startupUpstream(seen) {
  return (req, res) => {
    const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      seen.push({ method: req.method, pathname, body: Buffer.concat(chunks).toString('utf8') });
      if (req.method === 'POST' && STARTUP_ROUTES[pathname]) {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(STARTUP_ROUTES[pathname]));
        return;
      }
      if (req.method === 'GET' && STARTUP_ROUTES[pathname]) {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(STARTUP_ROUTES[pathname]));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><head><title>SiYuan</title></head><body><div id="app"></div></body></html>');
    });
  };
}

test('siyuan HTML inlines every 3s-timeout startup endpoint and shim routes them locally', { timeout: 15000 }, async () => {
  const seen = [];
  const { portal, close } = await createPair('notes', startupUpstream(seen));
  try {
    const response = await getText(portal.address().port, '/notes/stage/build/desktop/', { 'Accept-Encoding': 'identity' });
    assert.equal(response.status, 200);
    const html = response.body.toString('utf8');
    const inlineNames = parseInlineScripts(html).map(s => s.name).sort();
    assert.deepEqual(inlineNames, ['cloudUser', 'conf', 'emoji', 'lang:en', 'lang:zh-CN', 'petal', 'storage']);
    for (const pathname of Object.keys(STARTUP_ROUTES)) {
      assert.ok(seen.some(r => r.pathname === pathname), 'portal should prefetch ' + pathname);
    }

    const env = createInlineEnvironment(html);
    const expectInline = async (url, init, expected) => {
      const before = env.nativeCalls();
      const res = await env.fetch(url, init);
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), expected);
      assert.equal(env.nativeCalls(), before, url + ' should be served inline');
    };
    const expectNative = async (url, init) => {
      const before = env.nativeCalls();
      assert.equal(await env.fetch(url, init), 'native');
      assert.equal(env.nativeCalls(), before + 1, url + ' should reach the network');
    };

    await expectInline('/api/system/getConf', { method: 'POST', body: '{}' }, STARTUP_ROUTES['/api/system/getConf']);
    await expectInline('/notes/api/system/getEmojiConf', { method: 'POST', body: '{}' }, STARTUP_ROUTES['/api/system/getEmojiConf']);
    await expectInline('/api/storage/getLocalStorage', { method: 'POST' }, STARTUP_ROUTES['/api/storage/getLocalStorage']);
    await expectInline('/api/setting/getCloudUser', { method: 'POST', body: '{"token":""}' }, STARTUP_ROUTES['/api/setting/getCloudUser']);
    await expectInline('/api/petal/loadPetals', { method: 'POST', body: '{"frontend":"browser-desktop"}' }, STARTUP_ROUTES['/api/petal/loadPetals']);
    await expectInline('/appearance/langs/zh-CN.json?v=1', undefined, STARTUP_ROUTES['/appearance/langs/zh-CN.json']);
    await expectInline('/appearance/langs/en.json?v=3.8.12', undefined, STARTUP_ROUTES['/appearance/langs/en.json']);

    await expectNative('/api/system/getConf', { method: 'POST', body: '{"namespace":"appearance"}' });
    await expectNative('/api/setting/getCloudUser', { method: 'POST', body: '{"token":"real-user-token"}' });
    await expectNative('/api/petal/loadPetals', { method: 'POST', body: '{"frontend":"browser-mobile"}' });
    await expectNative('/appearance/langs/fr.json?v=1');
    await expectNative('/api/other');
  } finally {
    await close();
  }
});

test('publish pages only inline petals and never expose getConf secrets', { timeout: 15000 }, async () => {
  const seen = [];
  const { portal, close } = await createPair('siyuan-publish', startupUpstream(seen));
  try {
    const response = await getText(portal.address().port, '/publish/stage/build/desktop/', { 'Accept-Encoding': 'identity' });
    assert.equal(response.status, 200);
    const html = response.body.toString('utf8');
    const inlineNames = parseInlineScripts(html).map(s => s.name);
    assert.deepEqual(inlineNames, ['petal']);
    assert.ok(!html.includes('secret-token'), 'publish page must not contain admin config');
    assert.ok(!seen.some(r => r.pathname === '/api/system/getConf'), 'publish page must not prefetch getConf');
    const petalsCall = seen.find(r => r.pathname === '/api/petal/loadPetals');
    assert.deepEqual(JSON.parse(petalsCall.body), { frontend: 'publish' });
    const env = createInlineEnvironment(html);
    const before = env.nativeCalls();
    const res = await env.fetch('/api/petal/loadPetals', { method: 'POST', body: '{"frontend":"publish"}' });
    assert.deepEqual(await res.json(), STARTUP_ROUTES['/api/petal/loadPetals']);
    assert.equal(env.nativeCalls(), before);
    await env.fetch('/api/system/getConf', { method: 'POST', body: '{}' });
    assert.equal(env.nativeCalls(), before + 1, 'publish shim leaves other endpoints to the network');
  } finally {
    await close();
  }
});
