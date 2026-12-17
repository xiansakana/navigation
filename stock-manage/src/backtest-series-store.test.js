import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mergeByDate, tailSince, createBacktestSeriesStore } from './backtest-series-store.js';

test('mergeByDate 升序合并，incoming 覆盖同日', () => {
  const base = { dates: ['2026-01-05', '2026-01-06'], cyb: [100, 101], hl: [200, 202] };
  const incoming = { dates: ['2026-01-06', '2026-01-07'], cyb: [101.5, 102], hl: [202.5, 203] };
  const m = mergeByDate(base, incoming);
  assert.deepEqual(m.dates, ['2026-01-05', '2026-01-06', '2026-01-07']);
  assert.deepEqual(m.cyb, [100, 101.5, 102], '2026-01-06 被 incoming 覆盖');
  assert.deepEqual(m.hl, [200, 202.5, 203]);
});

test('mergeByDate 处理空输入', () => {
  const base = { dates: ['2026-01-05'], cyb: [100], hl: [200] };
  assert.deepEqual(mergeByDate(base, null), base);
  assert.deepEqual(mergeByDate(null, base), base);
});

test('tailSince 只返回指定日期之后的行', () => {
  const s = { dates: ['2026-01-05', '2026-01-06', '2026-01-07'], cyb: [1, 2, 3], hl: [4, 5, 6] };
  const t = tailSince(s, '2026-01-05');
  assert.deepEqual(t.dates, ['2026-01-06', '2026-01-07']);
  assert.deepEqual(t.cyb, [2, 3]);
  assert.deepEqual(tailSince(s, '2026-01-07').dates, [], '无新日期返回空');
});

test('store 持久化、读取、seed 与增量合并', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-store-'));
  const file = path.join(dir, 'backtest-series.json');
  try {
    const store = createBacktestSeriesStore(file);
    assert.equal(store.load(), null, '初始为空');
    assert.equal(store.stat(), null);

    // seed
    const seed = { dates: ['2026-01-05', '2026-01-06'], cyb: [100, 101], hl: [200, 202] };
    store.seedIfEmpty(seed, { source: 'embedded-seed' });
    assert.ok(fs.existsSync(file));
    const loaded = store.load();
    assert.deepEqual(loaded.dates, ['2026-01-05', '2026-01-06']);
    assert.equal(loaded.source, 'embedded-seed');
    assert.ok(loaded.updatedAt);

    // seedIfEmpty 不覆盖已有
    store.seedIfEmpty({ dates: ['1999-01-01'], cyb: [1], hl: [2] });
    assert.deepEqual(store.load().dates, ['2026-01-05', '2026-01-06']);

    // mergeIn 增量追加
    store.mergeIn({ dates: ['2026-01-06', '2026-01-07'], cyb: [101.5, 102], hl: [202.5, 203] }, { source: 'incremental' });
    const merged = store.load();
    assert.deepEqual(merged.dates, ['2026-01-05', '2026-01-06', '2026-01-07']);
    assert.equal(merged.cyb[1], 101.5);
    assert.equal(merged.source, 'incremental');

    const s = store.stat();
    assert.equal(s.rows, 3);
    assert.equal(s.first, '2026-01-05');
    assert.equal(s.last, '2026-01-07');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('store 对损坏文件返回 null 而不抛错', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-store-bad-'));
  const file = path.join(dir, 'bad.json');
  try {
    fs.writeFileSync(file, '{not valid json', 'utf8');
    const store = createBacktestSeriesStore(file);
    assert.equal(store.load(), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('目录不可写时降级为内存缓存，不抛错', () => {
  // Use a regular file as the parent directory: mkdirSync fails with ENOTDIR
  // on every platform, unlike /proc paths that behave differently on CI Linux.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-store-blocked-'));
  const blocker = path.join(dir, 'blocker');
  fs.writeFileSync(blocker, 'not a directory');
  try {
    const store = createBacktestSeriesStore(path.join(blocker, 'bs.json'));
    const seed = { dates: ['2026-01-05'], cyb: [100], hl: [200] };
    // 不应抛错
    const saved = store.seedIfEmpty(seed, { source: 'test' });
    assert.deepEqual(saved.dates, ['2026-01-05']);
    // 内存里能读回
    const loaded = store.load();
    assert.deepEqual(loaded.dates, ['2026-01-05']);
    assert.equal(store.stat().rows, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('markChecked 只推进检查时间，不改动数据与 source', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-store-'));
  const file = path.join(dir, 's.json');
  const store = createBacktestSeriesStore(file);
  store.seedIfEmpty({ dates: ['2026-01-05'], cyb: [100], hl: [200] }, { source: 'embedded-seed' });

  const before = store.load();
  const after = store.markChecked('2026-12-13T00:00:00.000Z');
  assert.deepEqual(after.dates, ['2026-01-05'], '数据不能变');
  assert.deepEqual(after.cyb, [100]);
  assert.equal(after.source, 'embedded-seed', 'source 不能被改成 incremental');
  assert.equal(after.lastCheckedAt, '2026-12-13T00:00:00.000Z');
  assert.equal(after.updatedAt, before.updatedAt, 'updatedAt 应保持数据实际写入时间，不能被检查动作覆盖');

  assert.equal(store.load().lastCheckedAt, '2026-12-13T00:00:00.000Z', '应落盘');
  fs.rmSync(dir, { recursive: true, force: true });
});
