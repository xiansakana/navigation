import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { verifyPostgresApplicationTarget } from '../shared/db/postgres/readiness.js';
import { withTestDatabase } from './postgres-test-harness.mjs';

test('the application role can use business data but cannot perform database administration', async () => {
  await withTestDatabase(async ({ url, client }) => {
    const sql = (file) => readFileSync(new URL('../shared/db/postgres/' + file, import.meta.url), 'utf8');
    const database = new URL(url).pathname.slice(1);
    assert.match(database, /^navigation_test_[a-z0-9]+$/);
    const { rowCount } = await client.query("SELECT 1 FROM pg_roles WHERE rolname='navigation_app'");
    assert.equal(rowCount, 0, 'Use a dedicated test PostgreSQL server');
    const previous = process.env.NAVIGATION_POSTGRES_APP_ROLE;
    try {
      await client.query(sql('003-runtime-state.sql'));
      await client.query(sql('004-drop-legacy-tables.sql'));
      await client.query(`REVOKE CONNECT ON DATABASE "${database}" FROM PUBLIC`);
      await client.query(sql('application-permissions.sql'));
      await client.query(sql('application-permissions.sql'));
      process.env.NAVIGATION_POSTGRES_APP_ROLE = 'navigation_app';
      await assert.rejects(verifyPostgresApplicationTarget(client, database), { code: 'POSTGRES_NOT_WRITABLE' });
      const grant = await client.query("SELECT has_database_privilege('navigation_app', current_database(), 'CONNECT') AS allowed");
      assert.equal(grant.rows[0].allowed, true);
      await client.query('SET ROLE navigation_app');
      assert.equal((await verifyPostgresApplicationTarget(client, database)).version, '003-runtime-state');
      const meta = "WHERE key='fixture-app-role'";
      await client.query("INSERT INTO navigation.meta VALUES('fixture-app-role','yes')");
      await client.query(`UPDATE navigation.meta SET value='works' ${meta}`);
      assert.equal((await client.query(`SELECT value FROM navigation.meta ${meta}`)).rows[0].value, 'works');
      await client.query(`DELETE FROM navigation.meta ${meta}`);
      for (const query of [
        'CREATE TABLE navigation.fixture_rejected (id integer)',
        'ALTER TABLE navigation.meta ADD COLUMN fixture_rejected integer',
        'TRUNCATE navigation.meta',
        "UPDATE navigation.navigation_schema_migrations SET version='changed'",
        'CREATE ROLE fixture_app_rejected',
      ]) await assert.rejects(client.query(query), { code: '42501' });
    } finally {
      if (previous === undefined) delete process.env.NAVIGATION_POSTGRES_APP_ROLE;
      else process.env.NAVIGATION_POSTGRES_APP_ROLE = previous;
      await client.query('RESET ROLE');
      const role = await client.query("SELECT 1 FROM pg_roles WHERE rolname='navigation_app'");
      if (role.rowCount) {
        await client.query('DROP OWNED BY navigation_app');
        await client.query('DROP ROLE navigation_app');
      }
    }
  });
});
