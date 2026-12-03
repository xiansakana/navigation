import test from 'node:test';
import assert from 'node:assert/strict';
import { configureQuoteNetwork, describeQuoteError, fetchQuoteResource } from './quote-network.js';

test('IPv4 preference retains fallback and increases the per-address wait', () => {
  const settings = {};
  configureQuoteNetwork({ dnsApi: { setDefaultResultOrder: (v) => { settings.order = v; } },
    netApi: { setDefaultAutoSelectFamilyAttemptTimeout: (v) => { settings.wait = v; } } });
  assert.deepEqual(settings, { order: 'ipv4first', wait: 2000 });
});

test('aggregate connection errors retain IP and codes without API credentials', () => {
  const error = new TypeError('fetch failed', { cause: new AggregateError([
    Object.assign(new Error('connect'), { code: 'ETIMEDOUT', address: '1.2.3.4' }),
    Object.assign(new Error('connect'), { code: 'ENETUNREACH', address: '::1' })
  ], 'https://name:secret@example.test/quote?token=private') });
  const text = describeQuoteError(error);
  assert.match(text, /ETIMEDOUT\(1.2.3.4\)/);
  assert.match(text, /ENETUNREACH/);
  assert.doesNotMatch(text, /secret|private|token=/);
});

test('hung request and hung response body both release even if abort is ignored', async () => {
  for (const phase of ['headers', 'body']) {
    await assert.rejects(fetchQuoteResource('https://query1.finance.yahoo.com/', {
      retries: 0, timeoutMs: 15, logger: null,
      fetchImpl: async () => phase === 'headers' ? new Promise(() => {}) : ({ ok: true, json: () => new Promise(() => {}) })
    }), /请求硬超时/);
  }
});

test('retries are bounded, HTTP 401 does not retry and 429 keeps configured backoff', async () => {
  let calls = 0;
  const waits = [];
  await assert.rejects(fetchQuoteResource('https://query1.finance.yahoo.com/', { logger: null, rateLimitDelayMs: 2000,
    sleep: async (ms) => waits.push(ms), fetchImpl: async () => { calls += 1; return { ok: false, status: 429 }; } }), /尝试3次/);
  assert.equal(calls, 3);
  assert.deepEqual(waits, [2000, 4000]);
  calls = 0;
  await assert.rejects(fetchQuoteResource('https://query1.finance.yahoo.com/', { logger: null,
    fetchImpl: async () => { calls += 1; return { ok: false, status: 401 }; } }), /HTTP 401/);
  assert.equal(calls, 1);
});

test('JSON and encoded text preserve successful response behavior', async () => {
  assert.deepEqual(await fetchQuoteResource('https://query1.finance.yahoo.com/', {
    fetchImpl: async () => ({ ok: true, json: async () => ({ price: 1 }) })
  }), { price: 1 });
  assert.equal(await fetchQuoteResource('https://query1.finance.yahoo.com/', { json: false,
    fetchImpl: async () => ({ ok: true, arrayBuffer: async () => Buffer.from('hello') })
  }), 'hello');
});

test('quote fetcher refuses non-HTTPS and unapproved hosts before issuing requests', async () => {
  let called = false;
  const fetchImpl = async () => { called = true; throw new Error('unexpected fetch'); };
  await assert.rejects(fetchQuoteResource('http://127.0.0.1:8080/admin', { fetchImpl, logger: null }), /行情请求地址/);
  await assert.rejects(fetchQuoteResource('https://169.254.169.254/latest/meta-data', { fetchImpl, logger: null }), /行情请求地址/);
  await assert.rejects(fetchQuoteResource('https://attacker.example/collect', { fetchImpl, logger: null }), /行情请求地址/);
  assert.equal(called, false);
});

test('quote fetcher follows same-origin redirects and rejects cross-origin redirects', async () => {
  const calls = [];
  const result = await fetchQuoteResource('https://query1.finance.yahoo.com/start', {
    retries: 0,
    fetchImpl: async (url, options) => {
      calls.push({ url, redirect: options.redirect });
      if (calls.length === 1) return { status: 302, headers: new Headers({ location: '/quote' }), body: null };
      return { ok: true, json: async () => ({ price: 1 }) };
    }
  });
  assert.deepEqual(result, { price: 1 });
  assert.deepEqual(calls, [
    { url: 'https://query1.finance.yahoo.com/start', redirect: 'manual' },
    { url: 'https://query1.finance.yahoo.com/quote', redirect: 'manual' }
  ]);

  let requests = 0;
  await assert.rejects(fetchQuoteResource('https://query1.finance.yahoo.com/start', {
    retries: 0, logger: null,
    fetchImpl: async () => {
      requests += 1;
      return { status: 302, headers: new Headers({ location: 'https://attacker.example/collect' }), body: null };
    }
  }), /重定向目标不允许/);
  assert.equal(requests, 1);
});

test('Cboe public data can redirect to the same path on its replacement API host without credentials', async () => {
  const path = '/api/global/delayed_quotes/options/QQQ.json';
  const calls = [];
  const headers = { Accept: 'application/json', Authorization: 'Bearer fixture', Cookie: 'fixture=1',
    'APCA-API-SECRET-KEY': 'fixture' };
  await fetchQuoteResource('https://cdn.cboe.com' + path, { headers, retries: 0,
    fetchImpl: async (url, options) => {
      calls.push({ url, headers: options.headers });
      if (calls.length === 1) return new Response(null, { status: 307, headers: { Location: 'https://cdn-api.cboe.com' + path } });
      return Response.json({ data: { options: [] } });
    } });
  assert.deepEqual(calls[1], { url: 'https://cdn-api.cboe.com' + path,
    headers: { accept: 'application/json', referer: 'https://www.cboe.com/' } });
  await assert.rejects(fetchQuoteResource('https://cdn.cboe.com' + path, { retries: 0, logger: null,
    fetchImpl: async () => new Response(null, { status: 307, headers: { Location: 'https://cdn-api.cboe.com' + path + '?extra=1' } })
  }), /重定向目标不允许/);
});
