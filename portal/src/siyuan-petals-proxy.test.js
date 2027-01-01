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
