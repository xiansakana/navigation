import test from 'node:test';
import assert from 'node:assert/strict';
import { runWithPortfolioUser } from '../../shared/portfolio-user.js';
import { createPostgresStore } from './postgres-store.js';

// Minimal in-memory stand-in for the Postgres pool. Only the state table and
// transaction wrapper used by createPostgresStore are needed.
function fakeDb() {
  const rows = new Map();
  const client = {
    async query(sql, params = []) {
      if (sql.includes('SELECT data FROM navigation.qqq_dip_state WHERE id=$1')) {
        const row = rows.get(params[0]);
        return { rows: row ? [{ data: row }] : [] };
      }
      if (sql.includes('INSERT INTO navigation.qqq_dip_state')) {
        const [id, data] = params;
        if (!rows.has(id)) rows.set(id, data);
        return { rows: rows.has(id) ? [{ data: rows.get(id) }] : [] };
      }
      if (sql.includes('UPDATE navigation.qqq_dip_state')) {
        const [data, , id] = params;
        rows.set(id, data);
        return { rows: [], rowCount: 1 };
      }
      throw new Error('unexpected query: ' + sql);
    }
  };
  return {
    rows,
    async query(sql, params) { return client.query(sql, params); },
    async transaction(fn) { return fn(client); }
  };
}

function storeFor(db) {
  return runWithPortfolioUser('usr_admin', () =>
    createPostgresStore({ notify: {} }, db, { defaultUserId: () => Promise.resolve('usr_admin') }));
}

test('postgres dip store keeps per-owner state isolated', async () => {
  const db = fakeDb(), store = await storeFor(db);
  // Seed distinct data for admin and another owner.
  await runWithPortfolioUser('usr_admin', () => store.setSettings({ variant: 'vBoost' }));
  await runWithPortfolioUser('other', () => store.setSettings({ variant: 'default', soxlEnabled: true }));

  let adminSettings, otherSettings;
  await runWithPortfolioUser('usr_admin', () => { adminSettings = store.getSettings(); });
  await runWithPortfolioUser('other', () => { otherSettings = store.getSettings(); });
  assert.equal(adminSettings.variant, 'vBoost');
  assert.equal(otherSettings.soxlEnabled, true);
  assert.notEqual(adminSettings.soxlEnabled, true);

  // The two state documents are separate rows in the DB.
  assert.equal(db.rows.size, 2);
  assert.ok(db.rows.has('usr_admin') && db.rows.has('other'));
});

test('a brand-new owner gets an empty state document', async () => {
  const db = fakeDb(), store = await storeFor(db);
  await runWithPortfolioUser('newcomer', () => store.ensureUser('newcomer'));
  assert.ok(db.rows.has('newcomer'));
  let settings;
  await runWithPortfolioUser('newcomer', () => { settings = store.getSettings(); });
  assert.equal(settings.variant, 'default');
  assert.equal(settings.autoStart, false);
});
