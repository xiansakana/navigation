import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAllocation } from '../public/js/asset-allocation.js';
import { defaultAllocationPlan, normalizeAllocationPlan } from './asset-allocation.js';

test('allocation combines cash and tagged bonds, includes unmapped holdings, and counts each merged row once', () => {
  const state = {
    summary: { totalAssets: 1000, cashUsdEq: 200 },
    holdings: [
      { tag: 'btc', price: 100, marketValue: 100, groupMarketValue: 300 },
      { tag: 'BTC', price: 100, marketValue: 200, groupMarketValue: 300 },
      { tag: '临时策略', price: 100, marketValue: 100 },
      { price: 100, marketValue: 50 }
    ],
    fundHoldings: [{ tag: '现金债券', price: 1, marketValueUsd: 350, marketValue: 2450 }]
  };
  const result = buildAllocation(defaultAllocationPlan, state);
  assert.equal(result.currentTotal, 100);
  assert.equal(result.targetTotal, 100);
  assert.deepEqual(result.targets, [['大宗另类', 8], ['美股其他', 12], ['科技', 40], ['亚太其他', 10], ['红利及现金债券', 30]]);
  assert.deepEqual(result.categories.map(group => [group.name, group.current, group.target]), [
    ['大宗另类', 30, 8], ['美股', 0, 42], ['A股/港股/亚太', 0, 30],
    ['现金/债券', 55, 20], ['未纳入方案', 15, 0]
  ]);
  assert.deepEqual(result.categories.at(-1).rows.map(row => [row.name, row.current]), [['临时策略', 10], ['未打标签', 5]]);
  const incomplete = buildAllocation(defaultAllocationPlan, { ...state, missingQuotes: ['GLD'] });
  assert.equal(incomplete.currentTotal, null);
  assert.equal(incomplete.categories[0].rows[0].current, null);
  assert.equal(incomplete.targetTotal, 100);
});

test('allocation validation rejects duplicate tags and invalid amounts but supports draft target totals', () => {
  assert.deepEqual(normalizeAllocationPlan(defaultAllocationPlan), defaultAllocationPlan);
  const [first, cash] = [defaultAllocationPlan[0], defaultAllocationPlan.at(-1)];
  assert.equal(normalizeAllocationPlan([{ ...first, target: 9.35 }, cash])[0].target, 9.35);
  assert.throws(() => normalizeAllocationPlan([first, { ...cash, name: ' 黄金 ' }]), /只能使用一次/);
  assert.throws(() => normalizeAllocationPlan([{ ...first, target: -1 }, cash]), /目标比例/);
  assert.throws(() => normalizeAllocationPlan([first]), /现金配置/);
});
