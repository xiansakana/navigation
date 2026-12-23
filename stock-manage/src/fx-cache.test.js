import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createFxCache, FX_CACHE_COOLDOWN_MS } from './fx-cache.js';

const quote = (rate, source = 'sina') => ({ rate, source, asOf: '2026-12-24', fetchedAt: '2026-12-24T00:00:00.000Z', stale: false });

test('fx cache serves one upstream fetch per Beijing day and refreshes on the next day', async () => {
  let now = Date.parse('2026-12-23T15:59:00Z'); // 北京时间 23:59
  let calls = 0;
  const cache = createFxCache({ clock: () => now });
  const fetcher = async () => { calls++; return { quotes: { USD: quote(7 + calls * 0.01) } }; };

  const first = await cache.getRates(['USD'], fetcher);
  assert.equal(first.fresh, true);
  assert.equal(first.quotes.USD.rate, 7.01);
  assert.equal(cache.hasFresh(['USD']), true);

  now += 60_000; // 北京时间次日 00:00:00
  const nextDay = await cache.getRates(['USD'], fetcher);
  assert.equal(calls, 2);
  assert.equal(nextDay.fresh, true);
  assert.equal(nextDay.quotes.USD.rate, 7.02);
  assert.equal(cache.hasFresh(['USD']), true);
});

test('fx cache falls back to last successful value and suppresses retries during cooldown', async () => {
  let now = Date.parse('2026-12-24T04:00:00Z');
  let calls = 0;
  const cache = createFxCache({ clock: () => now, logger: { warn() {} } });
  const fetcher = async () => {
    calls++;
    if (calls === 1) return { quotes: { USD: quote(7.1), HKD: quote(0.86) } };
    throw new Error('all providers 403');
  };

  const first = await cache.getRates(['USD', 'HKD'], fetcher);
  assert.equal(first.fresh, true);
  now += 24 * 3600_000; // 跨日但上游全挂
  const fallback = await cache.getRates(['USD', 'HKD'], fetcher);
  assert.equal(fallback.cached, true);
  assert.equal(fallback.quotes.USD.rate, 7.1);
  assert.equal(fallback.quotes.HKD.rate, 0.86);
  assert.equal(fallback.quotes.USD.stale, false);
  assert.equal(cache.hasFresh(['USD', 'HKD']), false);

  now += FX_CACHE_COOLDOWN_MS; // 冷却结束后重试，仍失败
  await cache.getRates(['USD', 'HKD'], fetcher);
  assert.equal(calls, 3);
});

test('fx cache persists across restarts and degrades gracefully on corrupt or unwritable files', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fx-cache-test-'));
  const file = path.join(dir, 'fx-cache.json');
  try {
    const clock = () => Date.parse('2026-12-24T04:00:00Z');
    const first = createFxCache({ filePath: file, clock });
    const initial = await first.getRates(['USD'], async () => ({ quotes: { USD: quote(7.2) } }));
    assert.equal(initial.fresh, true);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).quotes.USD.rate, 7.2);

    fs.writeFileSync(file, '{broken json', 'utf8');
    const restarted = createFxCache({ filePath: file, clock, logger: { warn() {} } });
    const recovered = await restarted.getRates(['USD'], async () => ({ quotes: { USD: quote(7.3) } }));
    assert.equal(recovered.fresh, true);
    assert.equal(recovered.quotes.USD.rate, 7.3);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).quotes.USD.rate, 7.3);

    // 目标路径是目录时无法写盘，但内存缓存与失败回退仍正常工作。
    fs.mkdirSync(path.join(dir, 'blocked'), { recursive: true });
    let calls = 0;
    const memoryOnly = createFxCache({ filePath: path.join(dir, 'blocked', 'fx-cache.json'), clock, logger: { warn() {} } });
    await memoryOnly.getRates(['USD'], async () => { calls++; return { quotes: { USD: quote(7.4) } }; });
    await memoryOnly.getRates(['USD'], async () => { calls++; return { quotes: { USD: quote(7.5) } }; });
    assert.equal(calls, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('fx cache throws when no live quote and no previous value exist', async () => {
  const cache = createFxCache({ logger: { warn() {} } });
  await assert.rejects(() => cache.getRates(['USD'], async () => ({ quotes: {} })), /汇率不可用/);
  await assert.rejects(() => cache.getRates(['USD'], async () => { throw new Error('network down'); }), /network down/);
});
