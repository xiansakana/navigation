import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { createBookkeepingStore, summarize } from './bookkeeping-store.js';
import { normalizeDepreciation, depreciationSummary } from './bookkeeping-depreciation.js';
import { analyzeBookkeeping } from './bookkeeping-analysis.js';

const setup = () => { const db = new Database(':memory:'); return { db, store: createBookkeepingStore(db) }; };

test('normalizeDepreciation validates flags only for expense entries', () => {
  assert.deepEqual(normalizeDepreciation({ depreciable: '1', depreciationDays: '1095', depreciationEndDate: '2026-03-22' }, '2023-08-11T20:57:00', '支出'),
    { depreciable: true, depreciationDays: 1095, depreciationEndDate: '2026-03-22', depreciationResidual: 0 });
  assert.deepEqual(normalizeDepreciation({ depreciable: true }, '2026-01-01T00:00:00', '已报销'),
    { depreciable: true, depreciationDays: null, depreciationEndDate: null, depreciationResidual: 0 });
  assert.deepEqual(normalizeDepreciation({ depreciable: true, depreciationDays: '30' }, '2026-01-01T00:00:00', '收入'),
    { depreciable: false, depreciationDays: null, depreciationEndDate: null, depreciationResidual: null });
  assert.equal(normalizeDepreciation({ depreciable: true, depreciationResidual: '351.01' }, '2025-09-09T00:00:00', '支出', 53144).depreciationResidual, 351.01);
  assert.throws(() => normalizeDepreciation({ depreciable: true, depreciationResidual: '-1' }, '2025-09-09T00:00:00', '支出'), /残值/);
  assert.throws(() => normalizeDepreciation({ depreciable: true, depreciationResidual: '600' }, '2025-09-09T00:00:00', '支出', 53144), /残值/);
  assert.throws(() => normalizeDepreciation({ depreciable: true, depreciationDays: '0' }, '2026-01-01T00:00:00', '支出'), /使用天数/);
  assert.throws(() => normalizeDepreciation({ depreciable: true, depreciationEndDate: '2025-12-31' }, '2026-01-01T00:00:00', '支出'), /截止日/);
  assert.throws(() => normalizeDepreciation({ depreciable: true, depreciationEndDate: '2099-01-01' }, '2026-01-01T00:00:00', '支出'), /截止日/);
});

test('historical imported entries can opt into depreciation without touching balances', () => {
  const { db, store } = setup();
  try {
    const accountId = store.saveAccount('a', { name: '微信', balance: 1000, currency: 'CNY', snapshotAt: '2026-10-11' });
    const id = store.saveEntry('a', { date: '2026-01-01T10:00:00', type: '支出', amount: 100, currency: 'CNY', category: '购物', accountId });
    db.prepare('UPDATE bookkeeping_entries SET affects_balance=0 WHERE id=?').run(id);
    const entry = store.entries('a').find(e => e.id === id);
    assert.equal(entry.historical, true);
    assert.equal(store.accounts('a').find(a => a.id === accountId).balance, 1000);
    store.saveEntry('a', { ...entry, depreciable: true, depreciationDays: 365, depreciationEndDate: '2026-03-22', depreciationResidual: 20 }, id);
    const updated = store.entries('a').find(e => e.id === id);
    assert.equal(updated.depreciable, true);
    assert.equal(updated.depreciationDays, 365);
    assert.equal(updated.depreciationEndDate, '2026-03-22');
    assert.equal(updated.depreciationResidual, 20);
    assert.equal(store.accounts('a').find(a => a.id === accountId).balance, 1000);
    assert.equal(summarize(store.entries('a')).totals.CNY.expense, 100);
    store.saveEntry('a', { ...updated, depreciable: false }, id);
    assert.equal(store.entries('a').find(e => e.id === id).depreciable, false);
    assert.equal(store.accounts('a').find(a => a.id === accountId).balance, 1000);
  } finally { db.close(); }
});

test('depreciationSummary spreads cost over holding period and intersects filter with purchase date', () => {
  const today = '2026-01-11';
  const entries = [
    { id: 'a', date: '2026-01-01T10:00:00', type: '支出', amount: 100, refund: 0, currency: 'CNY', depreciable: true, depreciationDays: null, depreciationEndDate: null },
    { id: 'b', date: '2026-01-01T10:00:00', type: '支出', amount: 200, refund: 0, currency: 'CNY', depreciable: true, depreciationDays: 30, depreciationEndDate: '2026-01-05' }
  ];
  const all = depreciationSummary(entries, {}, today);
  assert.equal(all.count, 2);
  assert.equal(all.activeCount, 1);
  assert.equal(all.disposedCount, 1);
  assert.equal(all.assetTotal, 300);
  assert.equal(all.calendarDays, 11);
  assert.equal(all.activeDays, 11);
  assert.equal(all.total, 300);
  assert.equal(all.dailyAverage, 27.27);
  assert.equal(all.items.find(i => i.id === 'a').daily, 9.09);
  assert.equal(all.items.find(i => i.id === 'b').days, 5);
  assert.equal(all.items.find(i => i.id === 'b').daily, 40);
  assert.equal(all.activeDailyAverage, 9.09);

  const afterDisposal = depreciationSummary(entries, { start: '2026-01-06', end: '2026-01-10' }, today);
  assert.equal(afterDisposal.count, 2);
  assert.equal(afterDisposal.activeDays, 5);
  assert.equal(afterDisposal.total, 45.45);
  assert.equal(afterDisposal.dailyAverage, 9.09);

  const laterPurchase = depreciationSummary([{ ...entries[0], date: '2026-01-05T10:00:00' }], { start: '2026-01-01', end: '2026-01-10' }, today);
  assert.equal(laterPurchase.activeDays, 6);
  assert.equal(laterPurchase.total, 85.71);
  assert.equal(laterPurchase.dailyAverage, 14.29);

  const withResidual = depreciationSummary([{ id: 'm', date: '2025-09-09T10:00:00', type: '支出', amount: 531.44, refund: 0, currency: 'CNY', depreciable: true,
    depreciationEndDate: '2026-03-02', depreciationResidual: 351.01 }], { start: '2025-09-09', end: '2026-03-02' }, '2026-03-02');
  assert.equal(withResidual.assetTotal, 180.43);
  assert.equal(withResidual.residualTotal, 351.01);
  assert.equal(withResidual.items[0].residual, 351.01);
  assert.equal(withResidual.items[0].days, 175);
  assert.equal(withResidual.items[0].daily, 1.03);
  assert.equal(withResidual.total, 180.43);
  assert.equal(withResidual.dailyAverage, 1.03);
});

test('depreciationSummary converts foreign currency with historical rates and reports missing ones', () => {
  const today = '2026-01-11';
  const entries = [
    { id: 'hkd', date: '2026-01-01T10:00:00', type: '支出', amount: 100, refund: 0, currency: 'HKD', depreciable: true, historicalRate: 0.9, depreciationDays: null, depreciationEndDate: null },
    { id: 'usd', date: '2026-01-01T10:00:00', type: '支出', amount: 50, refund: 0, currency: 'USD', depreciable: true, depreciationDays: null, depreciationEndDate: null }
  ];
  const result = depreciationSummary(entries, {}, today);
  assert.deepEqual(result.missingCurrencies, ['USD']);
  assert.equal(result.count, 1);
  assert.equal(result.assetTotal, 90);
  assert.equal(result.dailyAverage, 8.18);
  const converted = depreciationSummary(entries.map(e => ({ ...e, historicalRate: e.historicalRate || 7 })), {}, today);
  assert.equal(converted.count, 2);
  assert.equal(converted.assetTotal, 440);
  assert.equal(converted.dailyAverage, 40);
});

test('analyzeBookkeeping exposes depreciation without changing existing summaries', () => {
  const entries = [{ id: 'a', date: '2026-01-01T10:00:00', type: '支出', amount: 100, refund: 0, currency: 'CNY', category: '购物', depreciable: true }];
  const analysis = analyzeBookkeeping(entries, entries, null, { rates: { CNY: 1 } }, { start: '2026-01-01', end: '2026-01-10' }, '2026-01-10');
  assert.equal(analysis.equivalentSummary.totals.CNY.expense, 100);
  assert.equal(analysis.depreciation.count, 1);
  assert.equal(analysis.depreciation.total, 100);
  assert.equal(analysis.depreciation.dailyAverage, 10);
});
