import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createSessionCookie, getSession, resolveSessionUser, verifyLogin } from '../portal/src/auth.js';
import { createPostgresBookkeepingStore } from '../portal/src/bookkeeping-postgres.js';
import { moduleInventoryPostgres } from '../portal/src/modules.js';
import { createPasswordRecord, upsertUser } from '../portal/src/rbac.js';
import { createPostgresCodexStore } from '../shared/codex/codex-postgres-store.js';
import { createPortfolioBackend } from '../shared/db/portfolio-runtime.js';
import { createPostgresRbacStore } from '../shared/db/postgres/rbac-store.js';
import { verifyConfiguredPostgres } from '../shared/db/postgres/readiness.js';
import { withTestDatabase } from './postgres-test-harness.mjs';

test('Portal retains business operations using a dedicated database role', async () => {
  await withTestDatabase(async ({ url, client }) => {
    const sql = name => readFileSync(new URL('../shared/db/postgres/' + name, import.meta.url), 'utf8');
    const env = { NAVIGATION_DATABASE_ENGINE: 'postgres', NAVIGATION_POSTGRES_URL: url,
      NAVIGATION_POSTGRES_DATABASE: new URL(url).pathname.slice(1), NAVIGATION_PORTAL_POSTGRES_ROLE: '1' };
    const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
    const db = {
      query: client.query.bind(client),
      async transaction(run, { readOnly = false } = {}) {
        await client.query(readOnly ? 'BEGIN READ ONLY' : 'BEGIN');
        try { const value = await run(client); await client.query('COMMIT'); return value; }
        catch (error) { await client.query('ROLLBACK'); throw error; }
      }
    };
    let provisioned = false;
    try {
      await client.query(sql('003-runtime-state.sql'));
      await client.query(sql('004-drop-legacy-tables.sql'));
      await client.query(sql('knowledge-gemini-cooldowns.sql'));
      await client.query(sql('portal-permissions.sql'));
      provisioned = true;
      await client.query(sql('portal-permissions.sql'));
      await client.query(`INSERT INTO navigation.meta(key,value) VALUES ('portfolio_legacy_owner','owner'),
        ('portal_background_heartbeat','1'),('torn_monitor_worker_heartbeat','1'),('codex_worker_heartbeat','1'),('private_worker_key','fixture')`);
      const portfolio = await createPortfolioBackend({ database: db, bookkeepingDatabase: db });
      const ledger = createPostgresBookkeepingStore(db, { portfolio });
      const linkedId = await ledger.saveAccount('owner', { name: 'Linked ledger', currency: 'USD', balance: 200 });
      await portfolio.saveInvestmentAccount('owner', { name: 'Broker', currency: 'USD', baselineCash: 200, bookkeepingId: linkedId });
      const store = createPostgresCodexStore(db);
      await store.enqueue('legacy', '12345678', 'legacy-event', 'navigation', 'historic QQ task');
      Object.assign(process.env, env);
      await client.query('SET ROLE navigation_portal');
      await verifyConfiguredPostgres(db);
      assert.equal(await portfolio.defaultUserId(), 'owner');
      assert.deepEqual((await db.query('SELECT key FROM navigation.meta ORDER BY key')).rows.map(row => row.key),
        ['codex_worker_heartbeat', 'portal_background_heartbeat', 'portfolio_legacy_owner', 'torn_monitor_worker_heartbeat']);
      const identity = createPostgresRbacStore(db);
      await identity.save({ users: [] });
      const snapshot = await identity.load();
      snapshot.users.push({ id: 'owner' });
      await identity.save(snapshot);
      assert.deepEqual((await identity.load()).users, [{ id: 'owner' }]);
      const rotation = await identity.load();
      rotation.roles = [{ id: 'role_admin', permissions: ['*'] }];
      const admin = { id: 'fixture-admin', username: 'fixture-admin', enabled: true, roleIds: ['role_admin'],
        ...createPasswordRecord('fixture-old-password') };
      rotation.users.push(admin);
      await identity.save(rotation);

      const secret = 'fixture-session-key-used-only-for-this-test';
      const cookie = createSessionCookie(admin.id, secret);
      const oldSession = getSession({ headers: { cookie } }, secret);
      const before = await identity.load();
      assert.ok(verifyLogin(admin.username, 'fixture-old-password', {}, before));
      assert.ok(resolveSessionUser(oldSession, {}, before));
      upsertUser(before, { ...admin, password: 'fixture-new-password' });
      await identity.save(before);
      const after = await identity.load();
      assert.equal(verifyLogin(admin.username, 'fixture-old-password', {}, after), null);
      assert.ok(verifyLogin(admin.username, 'fixture-new-password', {}, after));
      assert.equal(resolveSessionUser(oldSession, {}, after), null);
      assert.deepEqual(after.users.find(user => user.id === admin.id)?.roleIds, ['role_admin']);
      assert.deepEqual(after.users.find(user => user.id === 'owner'), { id: 'owner' });
      const audit = await db.query(`INSERT INTO navigation.data_access_audit
        (actor_id,owner_id,module_id,scope,method,path,status,created_at)
        VALUES ('owner','owner','bookkeeping','read','GET','/api/bookkeeping/accounts',200,'2026-01-01')`);
      assert.equal(audit.rowCount, 1);

      const accountId = await ledger.saveAccount('owner', { name: 'Fixture', currency: 'USD', balance: 100 });
      const accounts = await ledger.accounts('owner');
      assert.equal(accounts.find(account => account.id === accountId)?.balance, 100);
      assert.equal(accounts.find(account => account.id === linkedId)?.balance, 200);
      assert.deepEqual(await ledger.accounts('other'), []);

      await store.saveSettings('owner', { groups: ['33333333'], groupReply: 'group' });
      assert.equal((await store.settings('owner')).groupReply, 'group');
      await store.saveRuntime('owner', '', { model: 'fixture-model', effort: 'high' });
      assert.equal((await store.runtime('owner')).model, 'fixture-model');
      const conversation = await store.conversations.create('owner', 'navigation');
      const input = { prompt: 'fixture task', runtime: {}, requestId: 'portal-request-1' };
      const job = await store.conversations.enqueue('owner', '12345678', conversation.id, input);
      assert.equal(await store.conversations.enqueue('owner', '12345678', conversation.id, input), job);
      assert.equal(await store.conversations.stop('other', conversation.id), 0);
      assert.equal(await store.conversations.stop('owner', conversation.id), 1);
      assert.equal((await store.conversations.jobs('owner', conversation.id))[0].state, 'cancelled');
      assert.equal((await store.conversations.list('owner'))[0].id, conversation.id);
      const [legacy] = await store.conversations.list('legacy');
      assert.equal((await store.conversations.jobs('legacy', legacy.id))[0].prompt, 'historic QQ task');
      const todo = await store.todos.create('owner', '12345678', { title: 'Fixture', project: 'navigation',
        prompt: 'fixture task', runtime: {}, autoRun: true, requestId: 'portal-todo-1' });
      assert.equal((await store.todos.list('owner'))[0].id, todo.id);
      assert.ok((await moduleInventoryPostgres(db)).some(module => module.id === 'codex-cli'));

      for (const statement of [
        'SELECT * FROM navigation.data_access_audit', 'DELETE FROM navigation.data_access_audit',
        "UPDATE navigation.meta SET value='fixture'", 'DELETE FROM navigation.portfolio_users',
        'UPDATE navigation.qq_codex_jobs SET heartbeat=0', 'SELECT * FROM navigation.qq_codex_outbox',
        'SELECT * FROM navigation.qq_bot_state', 'SELECT * FROM navigation.qqq_dip_state',
        'SELECT * FROM navigation.quant_user_state', 'SELECT * FROM navigation.torn_company_monitor_state'
      ]) await assert.rejects(db.query(statement), { code: '42501' });
    } finally {
      await client.query('RESET ROLE');
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      if (provisioned) {
        await client.query('DROP OWNED BY navigation_portal');
        await client.query('DROP ROLE navigation_portal');
      }
    }
  });
});
