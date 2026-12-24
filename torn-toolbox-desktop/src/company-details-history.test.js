import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildHistoryRecord, loadCompanyHistoryFile, recordCompanyHistory, saveCompanyHistoryFile } from './company-details-history.js';
import { fingerprint } from './company-monitor-store.js';

const details = {
  dailyIncome: 10000,
  advertisingBudget: 500,
  summary: {
    wages: 1000, estimatedProfit: 8000, totalEffectiveness: 3700,
    inStock: 1000, soldAmount: 500, averagePrice: 18, stockCost: 1500
  }
};

test('buildHistoryRecord maps daily summary and derives production from previous stock', () => {
  const record = buildHistoryRecord(details, { Stock: 800 }, '2026-12-09', '23:00:00');
  assert.deepEqual(record, {
    Date: '2026-12-09', Income: 10000, Wages: 1000, Ad: 500, Profit: 8000,
    Effectiveness: 3700, Produced: 700, Sold: 500, Stock: 1000, Price: 18,
    Cost: 1500, RecordTime: '23:00:00'
  });
});

test('recordCompanyHistory records once per day per watcher', () => {
  const now = new Date('2026-12-10T02:00:00Z');
  const first = recordCompanyHistory({}, 'w1', details, now);
  assert.equal(first.added, true);
  assert.equal(first.records.length, 1);
  const key = fingerprint('w1');
  assert.equal(first.history[key]['2026-12-10'].Stock, 1000);
  const second = recordCompanyHistory(first.history, 'w1', details, now);
  assert.equal(second.added, false);
  assert.equal(second.records.length, 1);
  const other = recordCompanyHistory(first.history, 'w2', details, now);
  assert.equal(other.added, true);
  assert.equal(other.records.length, 1);
});

test('recordCompanyHistory waits for the day report and refreshes a pre-report record', () => {
  const now = new Date('2026-12-24T02:02:37+08:00');
  const preReport = { ...details, dailyIncome: 48555196, reportTimes: { '2026-12-23': '02:03:55' } };
  const skipped = recordCompanyHistory({}, 'w1', preReport, now);
  assert.equal(skipped.added, false);
  assert.equal(skipped.records.length, 0);

  const settled = { ...details, dailyIncome: 37021512, reportTimes: { '2026-12-23': '02:03:55', '2026-12-24': '02:31:38' } };
  const before = recordCompanyHistory({}, 'w1', settled, now);
  assert.equal(before.added, true);
  const key = fingerprint('w1');
  assert.equal(before.history[key]['2026-12-24'].RecordTime, '02:02:37');

  const refreshed = recordCompanyHistory(before.history, 'w1', settled, new Date('2026-12-24T02:40:00+08:00'));
  assert.equal(refreshed.added, true);
  assert.equal(refreshed.history[key]['2026-12-24'].Income, 37021512);
  assert.equal(refreshed.history[key]['2026-12-24'].RecordTime, '02:40:00');

  const later = recordCompanyHistory(refreshed.history, 'w1', settled, new Date('2026-12-24T21:00:00+08:00'));
  assert.equal(later.added, false);
  assert.equal(later.history[key]['2026-12-24'].RecordTime, '02:40:00');
});

test('history file store round-trips records', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'company-history-'));
  const file = path.join(dir, 'history.json');
  t.after(async () => { await fs.rm(dir, { recursive: true, force: true }); });
  const recorded = recordCompanyHistory({}, 'w1', details, new Date('2026-12-10T02:00:00Z'));
  await saveCompanyHistoryFile(recorded.history, file);
  assert.deepEqual(await loadCompanyHistoryFile(file), recorded.history);
  assert.deepEqual(await loadCompanyHistoryFile(path.join(dir, 'missing.json')), {});
});
