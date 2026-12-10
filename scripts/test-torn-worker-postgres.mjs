import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { withTestDatabase } from './postgres-test-harness.mjs';
import { verifyConfiguredPostgres } from '../shared/db/postgres/readiness.js';
import { createPortalPostgresRbac } from '../portal/src/postgres-rbac.js';
import { createTornRunStore } from '../portal/src/torn-worker-runs.js';
import { tickTornWorker } from '../portal/src/torn-worker-runtime.js';
import { loadPostgresCompanyMonitorSnapshot, savePostgresCompanyMonitorSnapshot } from '../torn-toolbox-desktop/src/company-monitor-store.js';

test('Torn PostgreSQL role permits worker state and keeps other business and login data private', async () => {
  await withTestDatabase(async ({ url, client }) => {
    const sql = (file) => readFileSync(new URL('../shared/db/postgres/' + file, import.meta.url), 'utf8');
    const existing = await client.query("SELECT 1 FROM pg_roles WHERE rolname = 'navigation_torn_worker'");
    assert.equal(existing.rowCount, 0, 'Use a dedicated PostgreSQL test instance');
    const envKeys = ['NAVIGATION_DATABASE_ENGINE', 'NAVIGATION_POSTGRES_URL', 'NAVIGATION_POSTGRES_DATABASE', 'NAVIGATION_TORN_POSTGRES_RESTRICTED'];
    const previous = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));
    try {
      await client.query(sql('003-runtime-state.sql'));
      await client.query(sql('004-drop-legacy-tables.sql'));
      const database = new URL(url).pathname.slice(1);
      assert.match(database, /^navigation_test_[a-z0-9]+$/);
      await client.query(`REVOKE CONNECT ON DATABASE "${database}" FROM PUBLIC`);
      await client.query(sql('torn-worker-permissions.sql'));
      const grant = await client.query("SELECT has_database_privilege('navigation_torn_worker', current_database(), 'CONNECT') AS allowed");
      assert.equal(grant.rows[0].allowed, true);
      const payload = { users: [{ id: 'worker-fixture', username: 'fixture', roleIds: ['monitor'], passwordHash: 'private-hash', salt: 'private-salt' }],
        roles: [{ id: 'monitor', permissions: ['torn-users:view'] }], revokedPortalSessions: { private: 123 } };
      await client.query('INSERT INTO navigation.rbac_snapshot(id,payload) VALUES(1,$1)', [JSON.stringify(payload)]);
      await client.query('SET ROLE navigation_torn_worker');
      Object.assign(process.env, { NAVIGATION_DATABASE_ENGINE: 'postgres', NAVIGATION_POSTGRES_URL: url,
        NAVIGATION_POSTGRES_DATABASE: database, NAVIGATION_TORN_POSTGRES_RESTRICTED: '1' });
      assert.equal((await verifyConfiguredPostgres(client)).version, '003-runtime-state');
      for (const query of [
        'SELECT * FROM navigation.rbac_snapshot',
        'SELECT * FROM navigation.trades',
        'SELECT * FROM navigation.meta',
        'DELETE FROM navigation.torn_monitor_runs',
        "UPDATE navigation.meta SET value='changed'",
        'UPDATE navigation.torn_worker_rbac SET revision=revision+1',
      ]) {
        await assert.rejects(client.query(query), { code: '42501' });
      }
      const identity = createPortalPostgresRbac(client, { tornWorker: true });
      const data = await identity.load({ services: [] });
      const person = data.users.find(u => u.id === 'worker-fixture');
      assert.deepEqual(person, { id: 'worker-fixture', username: 'fixture', roleIds: ['monitor'] });
      assert.equal(data.revokedPortalSessions, undefined);
      await assert.rejects(identity.save(data), /read-only/);

      const runs = createTornRunStore(client);
      await runs.set('torn-company-alerts', 'worker-fixture', true);
      assert.equal((await runs.list())[0].desired, 1);
      await savePostgresCompanyMonitorSnapshot(client, { fixture: { ready: true } });
      assert.deepEqual(await loadPostgresCompanyMonitorSnapshot(client), { fixture: { ready: true } });
      assert.equal(await tickTornWorker({ reconcile() {} }, client), true);
      await client.query('RESET ROLE');
      assert.equal((await client.query("SELECT value FROM navigation.meta WHERE key='torn_monitor_worker_heartbeat'")).rowCount, 1);

      await client.query('GRANT SELECT ON navigation.trades TO navigation_torn_worker');
      await client.query('SET ROLE navigation_torn_worker');
      await assert.rejects(verifyConfiguredPostgres(client), { code: 'POSTGRES_TORN_PERMISSIONS' });
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await client.query('RESET ROLE');
      await client.query('DROP OWNED BY navigation_torn_worker');
      await client.query('DROP ROLE navigation_torn_worker');
    }
  });
});
