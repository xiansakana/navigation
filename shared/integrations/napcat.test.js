import assert from 'node:assert/strict';
import test from 'node:test';
import { callNapCat, napcatActionUrl } from './napcat.js';

test('NapCat action URLs preserve the configured path and reject unsafe URL forms', () => {
  assert.equal(napcatActionUrl('http://127.0.0.1:3000/onebot/', 'send_private_msg'),
    'http://127.0.0.1:3000/onebot/send_private_msg');
  for (const url of ['file:///etc/passwd', 'http://user:pass@localhost:3000', 'http://localhost:3000/?token=x', 'http://localhost:3000/#x']) {
    assert.throws(() => napcatActionUrl(url, 'get_status'), /地址无效/);
  }
  for (const url of ['https://attacker.example/collect', 'http://169.254.169.254/latest/meta-data', 'http://10.0.0.8:3000']) {
    assert.throws(() => napcatActionUrl(url, 'get_status'), /必须指向本机/);
  }
  assert.throws(() => napcatActionUrl('http://localhost:3000', '../admin'), /操作无效/);
});

test('NapCat API calls reject redirects instead of forwarding an integration token', async () => {
  const calls = [];
  const result = await callNapCat('http://127.0.0.1:3000', 'secret', 'get_status', {}, {
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return { ok: true, status: 200, text: async () => JSON.stringify({ status: 'ok', retcode: 0 }) };
    }
  });
  assert.equal(result.status, 'ok');
  assert.equal(calls[0].url, 'http://127.0.0.1:3000/get_status');
  assert.equal(calls[0].options.redirect, 'error');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer secret');
});
