import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchJsonWithRetry, installWorkerApi } from './torn-api.js';

test('Torn API requests reject non-official hosts before calling either transport', async () => {
  let calls = 0;
  installWorkerApi(async () => { calls += 1; }, null, null);
  await assert.rejects(fetchJsonWithRetry('https://api.torn.com.attacker.example/v2/user'), /地址无效/);
  assert.equal(calls, 0);
  installWorkerApi(null, null, null);
  await assert.rejects(fetchJsonWithRetry('http://127.0.0.1:3000/v2/user'), /地址无效/);
});

test('Torn API direct requests refuse redirects while keeping the official endpoint', async () => {
  const calls = [];
  await fetchJsonWithRetry('https://api.torn.com/v2/user?key=fixture', undefined, {
    fetchImpl: async (url, options) => {
      calls.push({ url, redirect: options.redirect });
      return { json: async () => ({ player: { name: 'test' } }) };
    }
  });
  assert.deepEqual(calls, [{ url: 'https://api.torn.com/v2/user?key=fixture', redirect: 'error' }]);
});
