import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTencentDays, parseCsindexRows, alignSeries, createBacktestDataLoader, BACKTEST_SERIES } from './backtest-data.js';

test('parseTencentDays 取收盘价(index2)、规范日期并升序去重', () => {
  const rows = parseTencentDays([
    ['2026-01-06', '1', '120.5', '121', '119', '100'],
    ['bad', '1', '2', '3', '4'],
    ['2026-01-05', '1', '120.0', '121', '119', '100'],
    ['2026-01-06', '1', '120.6', '121', '119', '100'] // 同日去重，后值覆盖
  ]);
  assert.deepEqual(rows, [
    { date: '2026-01-05', close: 120 },
    { date: '2026-01-06', close: 120.6 }
  ]);
});

test('parseCsindexRows 解析 tradeDate 与 close，过滤非法行', () => {
  const rows = parseCsindexRows([
    { tradeDate: '20261201', close: 11736.35 },
    { tradeDate: '20261202', close: 0 },
    { tradeDate: '', close: 100 },
    { tradeDate: '20261201', close: 11740 } // 同日覆盖
  ]);
  assert.deepEqual(rows, [{ date: '2026-12-01', close: 11740 }]);
});

test('alignSeries 按日期取交集并保留两位小数', () => {
  const cyb = [{ date: '2026-01-05', close: 100.123 }, { date: '2026-01-06', close: 101.999 }, { date: '2026-01-07', close: 102 }];
  const hl = [{ date: '2026-01-05', close: 50.555 }, { date: '2026-01-07', close: 51 }];
  const out = alignSeries(cyb, hl);
  assert.deepEqual(out.dates, ['2026-01-05', '2026-01-07']);
  assert.deepEqual(out.cyb, [100.12, 102]);
  assert.deepEqual(out.hl, [50.56, 51]);
});

test('两个序列的数据源标记正确', () => {
  assert.equal(BACKTEST_SERIES.find((s) => s.key === 'cyb').source, 'tencent');
  assert.equal(BACKTEST_SERIES.find((s) => s.key === 'hl').source, 'csindex');
});

// 桩：按 URL 判断腾讯/中证，模拟返回
function fakeFetchJson({ cybDays, hlRows }) {
  return async (url) => {
    if (url.includes('gtimg.cn')) return { data: { sz399006: { day: cybDays } } };
    if (url.includes('csindex.com.cn')) return { data: hlRows };
    throw new Error('unexpected url');
  };
}

test('loader 拉取并合并两个来源', async () => {
  const loader = createBacktestDataLoader(fakeFetchJson({
    cybDays: [['2026-01-05', '1', '100', '100', '100'], ['2026-01-06', '1', '101', '101', '101']],
    hlRows: [{ tradeDate: '20260105', close: 200 }, { tradeDate: '20260106', close: 202 }]
  }), () => Date.parse('2026-12-13T00:00:00Z'), { sleep: async () => {} });
  const data = await loader.getData();
  assert.deepEqual(data.dates, ['2026-01-05', '2026-01-06']);
  assert.deepEqual(data.cyb, [100, 101]);
  assert.deepEqual(data.hl, [200, 202]);
  assert.equal(data.cached, false);
});


test('loader 优先读本地持久化文件，命中新鲜缓存不再请求', async () => {
  const now = Date.parse('2026-12-13T00:00:00Z');
  const store = {
    _data: { dates: ['2026-12-10', '2026-12-11'], cyb: [1, 2], hl: [3, 4], source: 'local-cache', updatedAt: new Date(now - 1000).toISOString() },
    load() { return this._data; },
    mergeIn() { throw new Error('不应触发落库'); },
    seedIfEmpty() {}, stat() { return { rows: 2 }; }
  };
  let called = 0;
  const loader = createBacktestDataLoader(async () => { called++; throw new Error('不应请求'); }, () => now, { store, sleep: async () => {} });
  const d = await loader.getData();
  assert.equal(called, 0, '本地新鲜时不请求外部');
  assert.deepEqual(d.dates, ['2026-12-10', '2026-12-11']);
  assert.equal(d.cached, true);
});

test('loader 本地无数据时全量拉取并落库', async () => {
  const now = Date.parse('2026-12-13T00:00:00Z');
  let merged = null;
  const store = { load() { return null; }, mergeIn(d) { merged = d; }, seedIfEmpty() {}, stat() { return null; } };
  const loader = createBacktestDataLoader(fakeFetchJson({
    cybDays: [['2026-01-05', '1', '100', '1', '1'], ['2026-01-06', '1', '101', '1', '1']],
    hlRows: [{ tradeDate: '20260105', close: 200 }, { tradeDate: '20260106', close: 202 }]
  }), () => now, { store, sleep: async () => {} });
  const d = await loader.getData();
  assert.deepEqual(d.dates, ['2026-01-05', '2026-01-06']);
  assert.equal(d.source, 'full-fetch');
  assert.deepEqual(merged.dates, ['2026-01-05', '2026-01-06'], '拉取后应落库');
});

test('loader 全量失败时回退内嵌种子并落库', async () => {
  const now = Date.parse('2026-12-13T00:00:00Z');
  let seeded = null;
  const store = { load() { return null; }, mergeIn() {}, seedIfEmpty(s, m) { seeded = { s, m }; }, stat() { return null; } };
  const seed = { dates: ['2013-01-04', '2013-01-07'], cyb: [700, 710], hl: [1, 2] };
  const loader = createBacktestDataLoader(async () => { throw new Error('down'); }, () => now, { store, seedSeries: seed, sleep: async () => {} });
  const d = await loader.getData();
  assert.equal(d.source, 'embedded-seed');
  assert.equal(d.stale, true);
  assert.ok(seeded, '应把内嵌数据 seed 落库');
});

test('增量更新失败时记录日志，且不影响本次返回本地数据', async () => {
  const now = Date.parse('2026-12-13T00:00:00Z');
  const logs = [];
  const store = {
    _data: {
      dates: ['2026-12-10'], cyb: [1], hl: [2],
      updatedAt: new Date(now - 7 * 3600 * 1000).toISOString(), source: 'local'
    },
    load() { return this._data; },
    mergeIn() { throw new Error('不应落库'); },
    seedIfEmpty() {},
    stat() { return { rows: 1 }; }
  };
  const loader = createBacktestDataLoader(
    async () => { throw new Error('network down'); },
    () => now,
    { store, logger: { warn: (m) => logs.push(m), info: (m) => logs.push(m) }, sleep: async () => {} }
  );
  const d = await loader.getData();
  assert.deepEqual(d.dates, ['2026-12-10'], '失败时应照常返回本地数据');
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(logs.some((m) => m.includes('增量更新失败')), '失败必须记录日志，不能静默');
});

test('无新交易日时推进检查时间，避免每轮检查都重复请求数据源', async () => {
  let clock = Date.parse('2026-12-13T00:00:00Z');
  const store = {
    _data: {
      dates: ['2026-12-11'], cyb: [1], hl: [2],
      updatedAt: new Date(clock - 7 * 3600 * 1000).toISOString(), source: 'local'
    },
    load() { return this._data; },
    mergeIn() { throw new Error('无新数据不应落库'); },
    markChecked() { this._data.lastCheckedAt = new Date(clock).toISOString(); },
    seedIfEmpty() {},
    stat() { return { rows: 1 }; }
  };
  // 数据源返回的最后日期与本地相同 -> 无新增
  const loader = createBacktestDataLoader(fakeFetchJson({
    cybDays: [['2026-12-11', '1', '2', '2', '2']],
    hlRows: [{ tradeDate: '20261211', close: 2 }]
  }), () => clock, { store, sleep: async () => {} });

  // 首轮：数据过期，应尝试请求
  await loader.getData();
  await new Promise((r) => setTimeout(r, 120));
  assert.ok(store._data.lastCheckedAt, '无新数据时应推进检查时间');

  // 1 小时后：仍在 TTL 内，不应再触发请求
  const snapshot = JSON.stringify(store._data);
  clock += 60 * 60 * 1000;
  await loader.getData();
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(JSON.stringify(store._data), snapshot, 'TTL 内不应再改动或请求');
});
