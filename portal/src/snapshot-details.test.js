import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { decodeSnapshotDetails, encodeSnapshotDetails } from './snapshot-details.js';

const repetitiveDetails = Array.from({ length: 64 }, (_, i) => ({
  id: 'acct-' + i, currency: 'USD', balance: i, source: 'portfolio',
  cashBaseline: { baseline_at: '2026-12-16T09:15:41.000Z', baseline_trade_ids: JSON.stringify(Array.from({ length: 300 }, (_, j) => `backup-${j}-1786168892958`)) }
}));

test('snapshot details round-trip through the compressed marker', () => {
  const packed = encodeSnapshotDetails(repetitiveDetails);
  assert.match(packed, /^cmp:v1:/, '重复交易 ID 的明细应压缩存储');
  assert.equal(Buffer.byteLength(packed, 'utf8') < Buffer.byteLength(JSON.stringify(repetitiveDetails), 'utf8'), true, '压缩后体积更小');
  assert.equal(JSON.stringify(decodeSnapshotDetails(packed)), JSON.stringify(repetitiveDetails), '解码结果与原文一致');
});

test('plain JSON stays readable and small payloads are not marked', () => {
  const small = [{ id: 'a' }];
  assert.equal(encodeSnapshotDetails(small), JSON.stringify(small));
  assert.equal(JSON.stringify(decodeSnapshotDetails(JSON.stringify(small))), JSON.stringify(small));
  const plain = JSON.stringify({ blob: randomBytes(1024).toString('hex'), list: [1, 2, 3] });
  assert.equal(JSON.stringify(decodeSnapshotDetails(plain)), plain, '无标记明文按 JSON 解析');
});
