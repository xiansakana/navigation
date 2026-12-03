import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import { once } from 'node:events';
import { createApiRateLimiter } from './api-rate-limit.js';

test('stock API rate limit is per client, keeps health checks available, and returns 429 when exceeded', async () => {
  const app = express();
  app.use('/api', createApiRateLimiter({ windowMs: 60_000, limit: 2 }));
  app.get('/api/health', (_req, res) => res.json({ ok: true }));
  app.get('/api/data', (_req, res) => res.json({ ok: true }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    for (let i = 0; i < 3; i++) assert.equal((await fetch(base + '/api/health')).status, 200);
    assert.equal((await fetch(base + '/api/data')).status, 200);
    assert.equal((await fetch(base + '/api/data')).status, 200);
    const limited = await fetch(base + '/api/data');
    assert.equal(limited.status, 429);
    assert.deepEqual(await limited.json(), { error: '请求过于频繁，请稍后再试' });
    assert.ok(limited.headers.has('ratelimit'));
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
