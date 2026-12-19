import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { gzipSync } from 'node:zlib';
import { buildTargetUrl, proxyHttpRequest, rewriteSiyuanPublishBody } from './proxy.js';

test('proxy request paths cannot replace the configured upstream authority', () => {
  const service = { id: 'notes', path: '/notes', internalUrl: 'http://127.0.0.1:1234' };
  const target = buildTargetUrl(service, '/notes//169.254.169.254/latest/meta-data?x=1');
  assert.equal(target.origin, 'http://127.0.0.1:1234');
  assert.equal(target.pathname, '//169.254.169.254/latest/meta-data');
  assert.equal(target.search, '?x=1');
});

test('publish body rewriting treats configured path prefixes as literal text', () => {
  const rewritten = rewriteSiyuanPublishBody('"/stage/"', '/p[1]+');
  assert.equal(rewritten, '"/p[1]+/stage/"');
  assert.equal(rewriteSiyuanPublishBody(rewritten, '/p[1]+'), rewritten);
});

test('uploads reach upstream before completion and preserve chunked bytes', { timeout: 10000 }, async () => {
  let signal;
  const receivedFirstChunk = new Promise(resolve => { signal = resolve; });
  let total = 0;
  const upstream = http.createServer((req, res) => {
    req.on('data', chunk => { total += chunk.length; signal(); });
    req.on('end', () => { res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Security-Policy': "default-src 'none'" }); res.end(String(total)); });
  });
  upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening');
  const portal = http.createServer((req, res) => void proxyHttpRequest({ id: 'proxy-test', path: '/test', internalUrl: `http://127.0.0.1:${upstream.address().port}` }, req, res));
  portal.listen(0, '127.0.0.1'); await once(portal, 'listening');
  let client;
  try {
    const response = new Promise((resolve, reject) => {
      client = http.request({ hostname: '127.0.0.1', port: portal.address().port, path: '/test/upload', method: 'PUT' }, res => {
        const chunks = []; res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => resolve({ body: Buffer.concat(chunks).toString(), csp: res.headers['content-security-policy'] }));
      });
      client.on('error', reject);
    });
    client.write(Buffer.alloc(1024 * 1024, 7));
    await receivedFirstChunk;
    client.end(Buffer.alloc(1024, 8));
    const result = await response;
    assert.equal(result.body, String(1024 * 1024 + 1024));
    assert.equal(result.csp, "default-src 'none'");
  } finally {
    client?.destroy();
    portal.closeAllConnections(); upstream.closeAllConnections();
    await Promise.all([new Promise(resolve => portal.close(resolve)), new Promise(resolve => upstream.close(resolve))]);
  }
});

test('the stock portfolio API forwards gzip while preserving the JSON representation', { timeout: 10000 }, async () => {
  const portfolio = { trades: [{ note: '/webui is literal text in these notes' }] };
  const forwardedCookies = [];
  const upstream = http.createServer((req, res) => {
    // Collect instead of asserting here: an exception inside the server callback
    // surfaces as an uncaughtException attributed to an unrelated test.
    forwardedCookies.push(req.headers.cookie);
    const gzip = req.headers['accept-encoding'] === 'gzip';
    const body = JSON.stringify(portfolio);
    res.writeHead(200, { 'Content-Type': 'application/json', 'Vary': 'Accept-Encoding',
      'Set-Cookie': ['portal_session=ignored; Path=/', 'portal_scope_stock-manage=ignored; Path=/', 'portal_mfa=ignored; Path=/', 'siyuan=fresh; Path=/'],
      ...(gzip ? { 'Content-Encoding': 'gzip' } : {}) });
    res.end(gzip ? gzipSync(body) : body);
  });
  upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening');
  const service = { id: 'stock-manage', path: '/stock-manage', internalUrl: `http://127.0.0.1:${upstream.address().port}` };
  const portal = http.createServer((req, res) => void proxyHttpRequest(service, req, res));
  portal.listen(0, '127.0.0.1'); await once(portal, 'listening');
  try {
    const url = `http://127.0.0.1:${portal.address().port}/stock-manage/api/portfolio`;
    const [compressed, identity] = await Promise.all(['gzip', 'identity'].map(encoding =>
      fetch(url, { headers: { 'accept-encoding': encoding, Cookie: 'portal_session=private; siyuan=service-session; portal_oauth_state=private; portal_scope_stock-manage=self; portal_mfa=private' } })));
    assert.deepEqual(forwardedCookies, ['siyuan=service-session', 'siyuan=service-session']);
    assert.equal(compressed.headers.get('content-encoding'), 'gzip');
    assert.equal(compressed.headers.get('vary'), 'Accept-Encoding');
    assert.equal(identity.headers.get('content-encoding'), null);
    assert.deepEqual(identity.headers.getSetCookie(), ['siyuan=fresh; Path=/']);
    assert.deepEqual(await compressed.json(), portfolio);
    assert.deepEqual(await identity.json(), portfolio);
  } finally {
    portal.closeAllConnections(); upstream.closeAllConnections();
    await Promise.all([new Promise(resolve => portal.close(resolve)), new Promise(resolve => upstream.close(resolve))]);
  }
});

test('stock quant proxy keeps relative assets and APIs rooted at their nested page', { timeout: 10000 }, async () => {
  const upstream = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<html><head></head><body><main data-layout-container></main><script src="./app-vue.js"></script></body></html>');
  });
  upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening');
  const service = { id: 'stock-manage', path: '/stock-manage', internalUrl: `http://127.0.0.1:${upstream.address().port}` };
  const portal = http.createServer((req, res) => void proxyHttpRequest(service, req, res));
  portal.listen(0, '127.0.0.1'); await once(portal, 'listening');
  try {
    const origin = `http://127.0.0.1:${portal.address().port}`;
    const quant = await (await fetch(origin + '/stock-manage/quant/')).text();
    const holdings = await (await fetch(origin + '/stock-manage/')).text();
    assert.match(quant, /<base href="\/stock-manage\/quant\/">/);
    assert.match(quant, /data-layout-container/);
    assert.match(holdings, /<base href="\/stock-manage\/">/);
  } finally {
    portal.closeAllConnections(); upstream.closeAllConnections();
    await Promise.all([new Promise(resolve => portal.close(resolve)), new Promise(resolve => upstream.close(resolve))]);
  }
});

test('proxy ignores a client-supplied X-Forwarded-Host', { timeout: 10000 }, async () => {
  let received;
  const upstream = http.createServer((req, res) => {
    received = { host: req.headers.host, forwardedHost: req.headers['x-forwarded-host'] };
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(received));
  });
  upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening');
  const portal = http.createServer((req, res) => void proxyHttpRequest({ id: 'proxy-test', path: '/test', internalUrl: `http://127.0.0.1:${upstream.address().port}` }, req, res));
  portal.listen(0, '127.0.0.1'); await once(portal, 'listening');
  try {
    const response = await new Promise((resolve, reject) => {
      const client = http.get({ hostname: '127.0.0.1', port: portal.address().port, path: '/test/path',
        headers: { Host: 'saoyu.fun', 'X-Forwarded-Host': 'attacker.example' } }, res => {
        const chunks = []; res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))));
      });
      client.on('error', reject);
    });
    assert.deepEqual(response, { host: `127.0.0.1:${upstream.address().port}`, forwardedHost: 'saoyu.fun' });
    assert.deepEqual(received, response);
  } finally {
    portal.closeAllConnections(); upstream.closeAllConnections();
    await Promise.all([new Promise(resolve => portal.close(resolve)), new Promise(resolve => upstream.close(resolve))]);
  }
});
