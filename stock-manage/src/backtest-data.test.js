import test from 'node:test';
import assert from 'node:assert/strict';
import { parseKlines, alignSeries, createBacktestDataLoader, BACKTEST_SERIES } from './backtest-data.js';

test('parseKlines 只保留合法日期与正收盘价，并按日期升序', () => {
  const rows = parseKlines([
    '2026-01-06,1,120.5,121,119,0,0',
    'bad,1,2,3,4',
    '2026-01-05,1,120.0,121,119,0,0',
    '2026-01-07,1,0,121,119,0,0',
    '2026-01-08,1,abc,121,119,0,0'
  ]);
  assert.deepEqual(rows, [
    { date: '2026-01-05', close: 120 },
    { date: '2026-01-06', close: 120.5 }
  ]);
});

test('parseKlines 对非数组返回空', () => {
  assert.deepEqual(parseKlines(undefined), []);
  assert.deepEqual(parseKlines('x'), []);
});

test('alignSeries 按日期取交集并保留两位小数', () => {
  const cyb = [{ date: '2026-01-05', close: 100.123 }, { date: '2026-01-06', close: 101.999 }, { date: '2026-01-07', close: 102 }];
  const hl = [{ date: '2026-01-05', close: 50.555 }, { date: '2026-01-07', close: 51 }];
  const out = alignSeries(cyb, hl);
  assert.deepEqual(out.dates, ['2026-01-05', '2026-01-07']);
  assert.deepEqual(out.cyb, [100.12, 102]);
  assert.deepEqual(out.hl, [50.56, 51]);
});

test('BACKTEST_SERIES secid 正确（深市 0.，中证 2.）', () => {
  assert.equal(BACKTEST_SERIES.find((s) => s.key === 'cyb').secid, '0.399006');
  assert.equal(BACKTEST_SERIES.find((s) => s.key === 'hl').secid, '2.930955');
});

function fakeFetchJson(klinesBySecid) {
  return async (url) => {
    const secid = new URL(url).searchParams.get('secid');
    return { data: { klines: klinesBySecid[secid] || [] } };
  };
}

test('loader 首次拉取并对齐两条序列', async () => {
  let clock = 1000;
  const loader = createBacktestDataLoader(fakeFetchJson({
    '0.399006': ['2026-01-05,1,100,100,100', '2026-01-06,1,101,101,101'],
    '2.930955': ['2026-01-05,1,200,200,200', '2026-01-06,1,202,202,202']
  }), () => clock);
  const data = await loader.getData();
  assert.deepEqual(data.dates, ['2026-01-05', '2026-01-06']);
  assert.deepEqual(data.cyb, [100, 101]);
  assert.deepEqual(data.hl, [200, 202]);
  assert.equal(data.cached, false);
});

test('loader 在 TTL 内复用缓存，不重复请求', async () => {
  let clock = 1000;
  let calls = 0;
  const loader = createBacktestDataLoader(async (url) => {
    calls++;
    const secid = new URL(url).searchParams.get('secid');
    return { data: { klines: secid === '0.399006' ? ['2026-01-05,1,100,100,100'] : ['2026-01-05,1,200,200,200'] } };
  }, () => clock);
  await loader.getData();
  const firstCalls = calls;
  clock += 60 * 1000;
  const again = await loader.getData();
  assert.equal(calls, firstCalls, 'TTL 内不应新增请求');
  assert.equal(again.cached, true);
});

test('loader 刷新失败时回退旧缓存并标记 stale', async () => {
  let clock = 1000;
  let fail = false;
  const loader = createBacktestDataLoader(async (url) => {
    if (fail) throw new Error('network down');
    const secid = new URL(url).searchParams.get('secid');
    return { data: { klines: secid === '0.399006' ? ['2026-01-05,1,100,100,100'] : ['2026-01-05,1,200,200,200'] } };
  }, () => clock);
  await loader.getData();
  clock += 7 * 60 * 60 * 1000; // 超过 TTL
  fail = true;
  const stale = await loader.getData();
  assert.equal(stale.stale, true);
  assert.deepEqual(stale.cyb, [100]);
});

test('loader 无缓存且失败时抛出', async () => {
  const loader = createBacktestDataLoader(async () => { throw new Error('boom'); }, () => 1000);
  await assert.rejects(() => loader.getData(), /boom/);
});

test('stats 返回缓存区间信息', async () => {
  const loader = createBacktestDataLoader(fakeFetchJson({
    '0.399006': ['2026-01-05,1,100,100,100', '2026-01-06,1,101,101,101'],
    '2.930955': ['2026-01-05,1,200,200,200', '2026-01-06,1,202,202,202']
  }), () => 1000);
  assert.equal(loader.stats(), null);
  await loader.getData();
  const s = loader.stats();
  assert.equal(s.rows, 2);
  assert.equal(s.first, '2026-01-05');
  assert.equal(s.last, '2026-01-06');
});
