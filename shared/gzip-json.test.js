import test from 'node:test';
import assert from 'node:assert/strict';
import { gzipJsonPayload } from './http.js';

test('large JSON payloads compress for gzip-capable clients only', () => {
  const text = JSON.stringify({ entries: Array.from({ length: 200 }, (_, i) => ({ id: 'entry-' + i, note: '备注内容-' + i })) });
  const compressed = gzipJsonPayload(text, 'gzip, deflate, br, zstd');
  assert.ok(Buffer.isBuffer(compressed), 'gzip 客户端应拿到压缩体');
  assert.ok(compressed.length < Buffer.byteLength(text, 'utf8'), '压缩后更小');
  assert.equal(compressed[0], 0x1f, 'gzip magic 字节');
  assert.equal(gzipJsonPayload(text, 'identity'), null, '不支持 gzip 的客户端拿明文');
  assert.equal(gzipJsonPayload(text, ''), null);
});

test('small payloads are never compressed', () => {
  assert.equal(gzipJsonPayload(JSON.stringify({ ok: true }), 'gzip'), null);
});
