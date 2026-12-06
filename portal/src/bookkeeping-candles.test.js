import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';

const candlesSource = fs.readFileSync(new URL('../public/bookkeeping/candles.js', import.meta.url), 'utf8');
const analysisSource = fs.readFileSync(new URL('../public/bookkeeping/analysis.js', import.meta.url), 'utf8');

function api() {
  const dom = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only' });
  dom.window.eval(candlesSource);
  return { dom, candles: dom.window.bkCandles };
}

test('candle period widens as the series gets longer', () => {
  const { dom, candles } = api();
  try {
    const days = (n, start = '2025-01-01') => Array.from({ length: n }, (_, i) => {
      const d = new Date(Date.parse(start + 'T12:00:00Z') + i * 86400000);
      return d.toISOString().slice(0, 10);
    });
    assert.equal(candles.chooseBucket(days(10)).unit, 'week');
    assert.equal(candles.chooseBucket(days(365)).unit, 'month');
    assert.equal(candles.chooseBucket(days(1095)).unit, 'quarter');
    // Monthly points are far apart, so even a short list needs a wider period.
    assert.equal(candles.chooseBucket(['2025-01-01', '2025-02-01', '2025-03-01']).unit, 'quarter');
    // A single point has no spacing to measure; keep the narrowest period.
    assert.equal(candles.chooseBucket(['2025-01-01']).unit, 'week');
  } finally { dom.window.close(); }
});

test('candle zoom rescales the vertical axis to visible highs and lows', async () => {
  const { dom } = api();
  const { window } = dom;
  const load = name => fs.readFileSync(new URL(name, import.meta.url), 'utf8');
  let chart, trend;
  try {
    window.eval(load('../public/vendor/echarts.min.js'));
    const echarts = window.echarts;
    echarts.setPlatformAPI({ measureText: text => ({ width: String(text).length * 7 }) });
    chart = echarts.init(null, null, { renderer: 'svg', ssr: true, width: 1000, height: 360 });
    window.echarts = { init: () => chart };
    window.requestAnimationFrame = () => 0;
    window.eval(load('../public/bookkeeping/trend-chart.js'));
    const host = window.document.createElement('div');
    window.document.body.appendChild(host);
    trend = window.createBookkeepingTrendChart(host);
    trend.render({
      points: [1000000, 110, 108, 114, 109, 111].map((balance, index) => ({
        date: new Date(Date.UTC(2026, 0, 5 + index * 7)).toISOString().slice(0, 10), balance
      })),
      series: [{ key: 'balance', label: '资产', stock: true }],
      unit: 'week', mode: 'candle'
    });
    await new Promise(resolve => setImmediate(resolve));
    const extent = () => chart.getModel().getComponent('yAxis').axis.scale.getExtent();
    assert.ok(extent()[1] >= 1000000);
    chart.dispatchAction({ type: 'dataZoom', dataZoomIndex: 1, startValue: 2, endValue: 4 });
    const [min, max] = extent();
    assert.ok(min > 90 && min <= 108);
    assert.ok(max >= 114 && max < 150);
    assert.equal(chart.getModel().getSeriesByIndex(0).getData().getRawIndex(0), 2);
    chart.dispatchAction({ type: 'dataZoom', start: 0, end: 100 });
    assert.ok(extent()[1] >= 1000000);
    trend.render({ mode: 'line' });
    assert.ok(chart.getOption().dataZoom.every(zoom => zoom.filterMode === 'none'));
  } finally {
    if (trend) trend.dispose();
    else chart?.dispose();
    window.close();
  }
});

test('each candle carries open, high, low and close from the points it groups', () => {
  const { dom, candles } = api();
  try {
    const points = [
      { date: '2026-10-05', balance: 10 },
      { date: '2026-10-07', balance: 30 },
      { date: '2026-10-09', balance: 5 },
      { date: '2026-10-12', balance: 20 },
      { date: '2026-10-13', balance: 25 }
    ];
    const rows = candles.buildCandles(points, 'balance', { unit: 'week' });
    assert.equal(rows.length, 2);
    assert.equal(rows.length, 2);
    // 开 = 上一个观测值（K 线惯例），所以第二根从上一根的收盘 5 起跳。
    assert.deepEqual([...rows].map(r => [r.start, r.open, r.high, r.low, r.close, r.count].join('|')), [
      '2026-10-05|10|30|5|5|3',
      '2026-10-12|5|25|5|25|2'
    ]);
  } finally { dom.window.close(); }
});

test('missing values leave gaps instead of inventing a flat candle', () => {
  const { dom, candles } = api();
  try {
    const points = [
      { date: '2026-10-05', total: 10 },
      { date: '2026-10-06', total: null },
      { date: '2026-10-07', total: undefined },
      { date: '2026-10-08', total: 40 }
    ];
    const rows = candles.buildCandles(points, 'total', { unit: 'week' });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].open, 10);
    assert.equal(rows[0].close, 40);
    assert.equal(rows[0].count, 2);
    assert.equal(candles.buildCandles([], 'total', { unit: 'week' }).length, 0);
  } finally { dom.window.close(); }
});

test('buckets align to calendar boundaries, not to the first data point', () => {
  const { dom, candles } = api();
  try {
    assert.equal(candles.bucketKey('2026-10-01', 'week'), '2026-09-28'); // Thursday → Monday
    assert.equal(candles.bucketKey('2026-10-05', 'week'), '2026-10-05');
    assert.equal(candles.bucketKey('2026-11-30', 'month'), '2026-11-01');
    assert.equal(candles.bucketKey('2026-11-30', 'quarter'), '2026-10-01');
    assert.equal(candles.bucketKey('2026-08-15', 'half'), '2026-07-01');
    assert.equal(candles.bucketKey('2026-08-15', 'year'), '2026-01-01');
    assert.equal(candles.bucketLabel('2026-10-01', 'quarter'), '2026 Q4');
  } finally { dom.window.close(); }
});
