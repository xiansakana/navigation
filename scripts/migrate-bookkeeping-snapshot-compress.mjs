#!/usr/bin/env node
// 幂等迁移：压缩 navigation.bookkeeping_asset_snapshots.details。
// 新代码写入时已带 gz:v1: 前缀（portal/src/snapshot-details.js），旧行为明文 JSON；
// 本脚本把存量明文行改写为 gzip+base64，并在改写前做一次解码回读校验。
// 用法：NAVIGATION_POSTGRES_URL=postgres://... node scripts/migrate-bookkeeping-snapshot-compress.mjs [--dry-run]
import { loadPg } from './postgres-test-harness.mjs';
import { decodeSnapshotDetails, encodeSnapshotDetails } from '../portal/src/snapshot-details.js';

const url = process.env.NAVIGATION_POSTGRES_URL;
if (!url) throw new Error('需要 NAVIGATION_POSTGRES_URL');
const dryRun = process.argv.includes('--dry-run');
const pg = loadPg();
const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  const { rows } = await client.query('SELECT user_id, date, details FROM navigation.bookkeeping_asset_snapshots ORDER BY date');
  let rewritten = 0, alreadyCompressed = 0, unchanged = 0, bytesBefore = 0, bytesAfter = 0;
  for (const row of rows) {
    bytesBefore += Buffer.byteLength(row.details, 'utf8');
    if (row.details.startsWith('cmp:v1:')) { alreadyCompressed++; bytesAfter += Buffer.byteLength(row.details, 'utf8'); continue; }
    const value = decodeSnapshotDetails(row.details);
    const encoded = encodeSnapshotDetails(value);
    const roundTrip = JSON.stringify(decodeSnapshotDetails(encoded));
    if (roundTrip !== JSON.stringify(value)) throw new Error(`回读校验失败：${row.user_id} ${row.date}`);
    bytesAfter += Buffer.byteLength(encoded, 'utf8');
    if (encoded === row.details) { unchanged++; continue; }
    rewritten++;
    if (!dryRun) {
      await client.query('UPDATE navigation.bookkeeping_asset_snapshots SET details=$3 WHERE user_id=$1 AND date=$2',
        [row.user_id, row.date, encoded]);
    }
  }
  const summary = { rows: rows.length, rewritten, alreadyCompressed, unchanged, bytesBefore, bytesAfter, dryRun };
  console.log(JSON.stringify(summary));
} finally {
  await client.end();
}
