import test from 'node:test';
import assert from 'node:assert/strict';
import { applyReconstructedAssets } from './bookkeeping-reconstructed-assets.js';

test('daily reconstruction replaces historical components and honors excluded accounts and live values', () => {
  const observed = [
    { date: '2019-08-29', balance: 100, source: 'ledger' },
    { date: '2019-08-31', balance: 300, source: 'valuation' },
    { date: '2019-09-01', balance: 500, source: 'current' }
  ];
  const reconstruction = {
    start: '2019-08-28',
    accounts: {
      included: {
        name: '证券', start: '2019-08-29', initialCny: 200,
        points: { '2019-08-29': { delta: 200 }, '2019-08-30': { delta: -50, estimatedPrice: true } }
      },
      excluded: { points: { '2019-08-29': { delta: 60 }, '2019-09-01': { delta: -99 } } }
    }
  };
  const points = applyReconstructedAssets(observed, reconstruction, new Set(['excluded']), '2019-09-01');
  assert.deepEqual(points.map(point => point.balance), [100, 300, 50, 300, 500]);
  assert.deepEqual(points[1].startingBalances, [{ name: '证券', value: 200 }]);
  assert.equal(points[2].estimatedPrice, true);
  assert.strictEqual(points.at(-2), observed[1]);
  assert.strictEqual(points.at(-1), observed[2]);
});
