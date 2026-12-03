import assert from 'node:assert/strict';
import test from 'node:test';
import { completedDailyCandles, historicalAnalogs, quantPrice, watchlistRisk } from './quant-market-insights.js';

const bar = (day, close) => ({ timestamp: Date.parse(`${day}T05:00:00Z`), close });

test('paper prices distinguish fresh and delayed quotes from saved and stale prices during trading', () => {
  const now = new Date('2026-12-03T16:00:00Z');
  const quote = { price: 300, quoteAt: '2026-12-03T15:55:00Z', source: 'finnhub' };
  assert.deepEqual(quantPrice({ live: quote, candles: [], now }), {
    price: 300, source: 'finnhub', asOf: quote.quoteAt, state: 'live', executable: true, changePercent: undefined
  });
  assert.equal(quantPrice({ stored: quote, candles: [], now }).state, 'cached');
  assert.equal(quantPrice({ stored: quote, candles: [], now }).executable, false);
  const delayed = { ...quote, delayed: true, quoteAt: '2026-12-03T15:39:00Z' };
  assert.equal(quantPrice({ live: delayed, candles: [], now }).executable, true);
  assert.equal(quantPrice({ live: { ...quote, quoteAt: delayed.quoteAt }, candles: [], now }).executable, false);
  assert.equal(quantPrice({ live: { ...quote, stale: true }, candles: [], now }).executable, false);
});

test('paper uses only the latest published regular close, including holidays and early closes', () => {
  const candles = [bar('2026-11-25', 300), bar('2026-11-27', 310)];
  const now = new Date('2026-11-28T16:00:00Z');
  const data = { candles, historySource: 'polygon', historyFetchedAt: Date.parse('2026-11-27T18:17:00Z'), now };
  const price = quantPrice(data);
  assert.equal(price.state, 'close');
  assert.equal(price.price, 310);
  assert.equal(price.executable, true);
  assert.equal(quantPrice({ ...data, candles: candles.slice(0, 1) }).executable, false);
  assert.equal(quantPrice({ ...data, historyFetchedAt: Date.parse('2026-11-27T18:02:00Z') }).executable, false);
  assert.deepEqual(completedDailyCandles(candles, new Date('2026-11-27T17:59:00Z')), candles.slice(0, 1));
  assert.equal(completedDailyCandles(candles, new Date('2026-11-27T18:15:00Z')).length, 2);
  assert.equal(quantPrice({ ...data, now: new Date('2026-11-26T18:00:00Z'), candles: candles.slice(0, 1),
    historyFetchedAt: Date.parse('2026-11-25T21:20:00Z') }).asOf, '2026-11-25');
});

function bars(count, price) {
  const start = Date.UTC(2025, 0, 1);
  return Array.from({ length: count }, (_, i) => ({ timestamp: start + i * 86400000, close: price(i) }));
}

test('risk marks only positive correlations as crowding and exposes sample gaps', () => {
  const trend = i => Math.sin(i) / 10 + i / 50;
  const result = watchlistRisk([
    { symbol: 'A', candles: bars(40, i => 100 * Math.exp(trend(i))) },
    { symbol: 'B', candles: bars(40, i => 200 * Math.exp(trend(i))) },
    { symbol: 'C', candles: bars(40, i => 100 * Math.exp(-trend(i))) },
    { symbol: 'GAP', candles: bars(10, i => 100 + i) }
  ]);
  assert.deepEqual(result.pairs.filter(pair => pair.crowded).map(pair => [pair.left, pair.right]), [['A', 'B']]);
  const inverse = result.pairs.find(pair => pair.left === 'A' && pair.right === 'C');
  assert.ok(inverse.correlation < -0.99);
  assert.ok(result.pairs.filter(pair => pair.right === 'GAP').every(pair => pair.samples === 9 && pair.correlation === null));
});

test('historical analogs exclude future outcomes and overlapping sample paths', () => {
  const input = bars(240, i => 100 + Math.sin(i / 5) + 0.25 * i);
  const cutoff = '2025-07-17';
  const result = historicalAnalogs(input, cutoff);
  const truncated = input.filter(row => new Date(row.timestamp).toISOString().slice(0, 10) <= cutoff);
  assert.deepEqual(result, historicalAnalogs(truncated, cutoff));
  assert.ok(result.samples.length >= 2);
  const starts = result.samples.map(sample => Date.parse(sample.start)).sort((a, b) => a - b);
  assert.ok(starts.every((start, i) => i === 0 || (start - starts[i - 1]) / 86400000 >= 50));
  assert.deepEqual(result.outcomes.map(outcome => outcome.days), [5, 14, 30]);
  assert.ok(result.outcomes.every(outcome => outcome.p25 <= outcome.median && outcome.median <= outcome.p75));
});
