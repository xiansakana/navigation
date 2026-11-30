import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPostgresPoolRegistry } from './pool.js';

test('database scopes share a pool only when their connection strings match', () => {
  const connections = [];
  class TestPool {
    constructor({ connectionString }) {
      connections.push(connectionString);
    }
    on() {}
  }

  const postgres = createPostgresPoolRegistry(TestPool, 'navigation-test');
  const primary = 'postgres://test@localhost/primary';
  const separate = 'postgres://test@localhost/separate';
  assert.equal(postgres(undefined), null);
  assert.deepEqual(connections, []);
  assert.equal(postgres(primary), postgres(primary));
  assert.notEqual(postgres(primary), postgres(separate));
  assert.deepEqual(connections, [primary, separate]);
});
