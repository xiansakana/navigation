import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { bookkeepingPolygonKey, readBookkeepingMarketConfig } from './bookkeeping-market-config.js';

test('bookkeeping reads only the allowed string credentials from its scoped configuration', t => {
  const previous = process.env.NAVIGATION_BOOKKEEPING_MARKET_CONFIG;
  process.env.NAVIGATION_BOOKKEEPING_MARKET_CONFIG = '/fixture/market.json';
  t.after(() => {
    if (previous === undefined) delete process.env.NAVIGATION_BOOKKEEPING_MARKET_CONFIG;
    else process.env.NAVIGATION_BOOKKEEPING_MARKET_CONFIG = previous;
  });
  const config = {
    finnhubApiKey: 'finnhub-fixture',
    polygonApiKey: 'massive-fixture',
    alpacaApiKeyId: 'alpaca-id',
    alpacaApiSecretKey: 'alpaca-fixture',
  };
  t.mock.method(fs, 'readFileSync', (file, encoding) => {
    assert.equal(file, '/fixture/market.json');
    assert.equal(encoding, 'utf8');
    return JSON.stringify({ ...config, chiefPdfPasswordsByUser: { user: 'private-fixture' }, unrelated: 'private' });
  });
  assert.deepEqual(readBookkeepingMarketConfig(), config);
});

test('missing or invalid projections preserve the existing historical provider fallback', t => {
  const previous = process.env.POLYGON_API_KEY;
  delete process.env.POLYGON_API_KEY;
  t.after(() => {
    if (previous !== undefined) process.env.POLYGON_API_KEY = previous;
  });
  const fixture = t.mock.method(fs, 'readFileSync', () => {
    throw Object.assign(new Error('Not found'), { code: 'ENOENT' });
  });
  assert.deepEqual(readBookkeepingMarketConfig(), {});
  fixture.mock.mockImplementation(() => 'null');
  assert.throws(() => readBookkeepingMarketConfig(), /Invalid stock market configuration/);
  assert.equal(bookkeepingPolygonKey(), '');
});
