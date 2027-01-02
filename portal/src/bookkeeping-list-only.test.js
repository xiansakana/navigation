import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { handleBookkeepingApi } from './bookkeeping.js';
import { createBookkeepingStore } from './bookkeeping-store.js';
import { getDatabase, closeDatabase } from '../../shared/db/index.js';

const permissions = ['bookkeeping:view', 'bookkeeping:accounts:view', 'bookkeeping:analysis:view', 'bookkeeping:accounts:returns:view'];

test('listOnly state keeps the entries payload but skips asset and return analysis', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bookkeeping-list-only-')), previous = process.env.NAVIGATION_DB_PATH;
  process.env.NAVIGATION_DB_PATH = path.join(dir, 'test.db');
  try {
    const store = createBookkeepingStore(getDatabase());
    const account = store.saveAccount('u', { name: '现金', balance: 100 });
    store.saveEntry('u', { date: '2026-10-01T12:00:00', type: '支出', amount: 10, currency: 'CNY', category: '餐饮', accountId: account });
    store.saveEntry('u', { date: '2026-10-02T12:00:00', type: '收入', amount: 20, currency: 'CNY', category: '工资', accountId: account });
    const get = async (query = '') => {
      let data, code;
      await handleBookkeepingApi({ method: 'GET', headers: {} }, { setHeader() {} },
        new URL('http://localhost/api/bookkeeping/state?' + query), { userId: 'u', permissions }, (_, status, body) => { code = status; data = body; });
      assert.equal(code, 200);
      return data;
    };
    const full = await get('limit=100');
    const slim = await get('limit=100&listOnly=1');
    assert.deepEqual(slim.entries, full.entries, '两种模式的账单列表一致');
    assert.deepEqual([slim.count, slim.summary], [full.count, full.summary], '计数与汇总一致');
    assert.deepEqual(slim.equivalentSummary, full.equivalentSummary, '折算汇总一致');
    assert.deepEqual(slim.analysis.billing, full.analysis.billing, '收支走势计算保留');
    assert.deepEqual(slim.analysis.equivalentSummary, full.analysis.equivalentSummary, '统计口径汇总保留');
    assert.equal(slim.analysis.asset ?? null, null, 'listOnly 不携带资产历史');
    assert.notEqual(full.analysis.asset ?? null, null, '完整模式仍携带资产历史');
    assert.equal(slim.analysis.investmentReturns ?? null, null, 'listOnly 不携带投资回报');
    assert.equal(slim.budgetExpense, full.budgetExpense, '预算消耗口径一致');
    assert.ok(slim.accounts.length && slim.months.length && slim.currencyCounts.CNY, '筛选选项数据保留');
    const searched = await get('limit=100&listOnly=1&q=' + encodeURIComponent('工资'));
    assert.deepEqual(searched.entries.map(e => e.type), ['收入'], 'listOnly 下的搜索过滤生效');
  } finally {
    closeDatabase();
    if (previous == null) delete process.env.NAVIGATION_DB_PATH; else process.env.NAVIGATION_DB_PATH = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
