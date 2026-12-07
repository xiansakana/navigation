import test from 'node:test';
import assert from 'node:assert/strict';
import { applySavedHoldingTag, filterHoldingsByTags, renderHoldingTagSummary, summarizeHoldingTags } from '../public/js/holding-tags.js';

test('tag totals sum individual stock and fund valuations across accounts without double-counting merged holdings', () => {
  const portfolio = {
    holdings: [
      { symbol: 'GLD', accountId: 'a', tag: '大宗', price: 50, marketValue: 100, groupMarketValue: 250, weight: 25 },
      { symbol: 'GLD', accountId: 'b', tag: '大宗', price: 50, marketValue: 50, groupMarketValue: 250, weight: 25 },
      { symbol: 'GLD270101C500', accountId: 'b', tag: '期权', price: 1, marketValue: 100, groupMarketValue: 250, weight: 25 }
    ],
    fundHoldings: [{ symbol: '123456', tradeSymbol: '123456.OF', tag: '大宗', price: 1, marketValue: 700, marketValueUsd: 100, groupMarketValue: 100, weight: 10 }]
  };
  const totals = state => summarizeHoldingTags(state).map(({ name, usd, weight }) => [name, usd, weight]);
  assert.deepEqual(totals(portfolio), [['大宗', 250, 25], ['期权', 100, 10]]);
  const changed = applySavedHoldingTag(portfolio, 'GLD', 'b', '贵金属');
  assert.deepEqual(totals(changed), [['大宗', 200, 20], ['贵金属', 50, 5], ['期权', 100, 10]]);
  changed.fundHoldings[0] = { ...changed.fundHoldings[0], price: null, marketValueUsd: null };
  changed.missingQuotes = ['123456.OF'];
  assert.deepEqual(totals(changed), [['大宗', null, null], ['贵金属', 50, null], ['期权', 100, null]]);
});

test('tag buttons filter holdings by the union of selected tags and toggle independently', () => {
  const rows = [
    { symbol: 'A', tag: '大宗', price: 1, marketValue: 10 },
    { symbol: 'B', tag: '美股', price: 1, marketValue: 20 },
    { symbol: 'C', tag: ' 大宗 ', price: 1, marketValue: 30 },
    { symbol: 'D', tag: '' }
  ];
  assert.deepEqual(filterHoldingsByTags(rows, new Set()).map(row => row.symbol), ['A', 'B', 'C', 'D']);
  assert.deepEqual(filterHoldingsByTags(rows, new Set(['大宗'])).map(row => row.symbol), ['A', 'C']);
  assert.deepEqual(filterHoldingsByTags(rows, new Set(['大宗', '美股'])).map(row => row.symbol), ['A', 'B', 'C']);
  const html = renderHoldingTagSummary({ holdings: rows, summary: {}, missingQuotes: [] }, {
    canShowPosition: false, canShowWeight: false, escapeHtml: value => String(value),
    fmtMoneyPair: () => '', fmtPct: () => '', selectedTags: new Set(['大宗'])
  });
  assert.match(html, /data-tag-filter="大宗"\s+aria-pressed="true"/);
  assert.match(html, /data-tag-filter="美股"\s+aria-pressed="false"/);
});
