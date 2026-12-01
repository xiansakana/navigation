import assert from 'node:assert/strict';
import test from 'node:test';
import { createAlpacaRegularQuote } from './alpaca-regular-quote.js';

test('Alpaca fallback uses a fresh regular-session trade and the previous daily close', async (t) => {
  const now = new Date('2026-12-01T15:00:00Z');
  const data = {
    latestTrade: { t: '2026-12-01T14:59:30Z', p: 102 },
    dailyBar: { t: '2026-12-01T05:00:00Z', o: 100, h: 103, l: 99 },
    prevDailyBar: { c: 100 },
  };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.match(url, /\/stocks\/QQQ\/snapshot\?feed=iex$/);
    assert.equal(options.redirect, 'error');
    return Response.json(data);
  });
  const quote = createAlpacaRegularQuote({ alpacaApiKeyId: 'fixture-id', alpacaApiSecretKey: 'fixture-secret' });
  assert.deepEqual(await quote('QQQ', now), {
    symbol: 'QQQ', name: 'QQQ', currency: 'USD', source: 'alpaca-iex', asOf: '2026-12-01T14:59:30.000Z',
    regularSessionDate: '2026-12-01', price: 102, close: 102, open: 100, high: 103, low: 99, prevClose: 100,
    change: 2, changePercent: (1.02 - 1) * 100,
  });
  data.latestTrade.t = '2026-12-01T14:57:59Z';
  await assert.rejects(quote('QQQ', now), /过旧/);
  data.latestTrade.t = '2026-12-01T14:29:59Z';
  await assert.rejects(quote('QQQ', new Date('2026-12-01T14:30:10Z')), /交易时段/);
  await assert.rejects(quote('QQQ', new Date('2026-12-01T21:00:05Z')), /常规时段/);
});
