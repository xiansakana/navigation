import test from 'node:test';
import assert from 'node:assert/strict';
import { qqEventSent } from './bookkeeping-qq-postgres.js';

test('PostgreSQL QQ duplicate results treat text 0 as not sent', () => {
  for (const value of [0, '0', false, null, undefined]) assert.equal(qqEventSent(value), false);
  for (const value of [1, '1', true]) assert.equal(qqEventSent(value), true);
});
