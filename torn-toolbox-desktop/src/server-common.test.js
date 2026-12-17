import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { once } from 'node:events';
import { createStaticHandler, createSseBroadcaster } from './server-common.js';

test('static handler rejects sibling-prefix traversal paths', async t => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'static-root-boundary-'));
  const publicDir = path.join(parent, 'public', 'company');
  const siblingDir = path.join(parent, 'public', 'company-private');
  await fs.mkdir(publicDir, { recursive: true });
  await fs.mkdir(siblingDir, { recursive: true });
  await fs.writeFile(path.join(publicDir, 'index.html'), 'public');
  await fs.writeFile(path.join(siblingDir, 'secret.txt'), 'secret');
  const handler = createStaticHandler(publicDir);
  const server = http.createServer((req, res) => handler(req, res)).listen(0, '127.0.0.1');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await fs.rm(parent, { recursive: true, force: true });
  });
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  const regular = await fetch(origin + '/index.html');
  assert.equal(regular.status, 200);
  assert.equal(regular.headers.get('cache-control'), 'no-store');
  assert.equal(await regular.text(), 'public');
  const traversal = await new Promise((resolve, reject) => {
    http.get({ hostname: '127.0.0.1', port: server.address().port, path: '/../company-private/secret.txt' }, resolve).on('error', reject);
  });
  assert.equal(traversal.statusCode, 403);
  traversal.resume();
});

test('SSE owner rooms only receive their owner payload', () => {
  const sse = createSseBroadcaster();
  const chunks = [];
  const makeClient = owner => ({ __portalOwner: owner, write: data => chunks.push({ owner, data }) });
  const a = makeClient('u1'), b = makeClient('u2'), local = makeClient('');
  sse.clients.add(a); sse.clients.add(b); sse.clients.add(local);
  sse.broadcastOwned('state', owner => ({ owner, secret: owner === 'u1' ? 'A' : 'B' }), { owner: 'local' });
  assert.equal(chunks.length, 3);
  assert.match(chunks.find(c => c.owner === 'u1').data, /"owner":"u1","secret":"A"/);
  assert.match(chunks.find(c => c.owner === 'u2').data, /"owner":"u2","secret":"B"/);
  assert.match(chunks.find(c => c.owner === '').data, /"owner":"local"/);
});
