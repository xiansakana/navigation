import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createPostgresCodexStore } from '../shared/codex/codex-postgres-store.js';
import { createPostgresRbacStore } from '../shared/db/postgres/rbac-store.js';
import { verifyConfiguredPostgres } from '../shared/db/postgres/readiness.js';
import { createWatchdogStore } from '../qq-bot/src/watchdog.js';
import { loadQqBotState, saveQqBotState } from '../qq-bot/src/state-store.js';
import { withTestDatabase } from './postgres-test-harness.mjs';

test('QQ Bot can persist its state and manage QQ jobs with a scoped PostgreSQL role', async () => {
  await withTestDatabase(async ({ url, client }) => {
    const sql = file => readFileSync(new URL('../shared/db/postgres/' + file, import.meta.url), 'utf8');
    const settings = { NAVIGATION_DATABASE_ENGINE: 'postgres', NAVIGATION_POSTGRES_URL: url,
      NAVIGATION_POSTGRES_DATABASE: new URL(url).pathname.slice(1), NAVIGATION_QQ_BOT_POSTGRES_ROLE: '1' };
    const previous = Object.fromEntries(Object.keys(settings).map(key => [key, process.env[key]]));
    try {
      await client.query(sql('003-runtime-state.sql'));
      await client.query(sql('004-drop-legacy-tables.sql'));
      await client.query(sql('torn-worker-permissions.sql'));
      await client.query(sql('qq-bot-permissions.sql'));
      await client.query(sql('qq-bot-permissions.sql'));
      await client.query(`INSERT INTO navigation.rbac_snapshot(id,payload)
        VALUES(1,'{"users":[{"id":"owner","username":"Owner","enabled":true,"passwordHash":"private"}]}');
        INSERT INTO navigation.qq_codex_jobs(id,user_id,qq_id,event_key,project,prompt,created_at,origin)
        VALUES('web-job','owner','42','web:fixture','fixture','web fixture',1,'web');
        INSERT INTO navigation.codex_conversations(id,user_id,project,title,source,created_at,updated_at)
        VALUES('web-thread','owner','fixture','Fixture','web',1,1);`);
      Object.assign(process.env, settings);
      await client.query('SET ROLE navigation_qq_bot');
      const db = {
        query: client.query.bind(client),
        async transaction(run) {
          await client.query('BEGIN');
          try { const result = await run(client); await client.query('COMMIT'); return result; }
          catch (error) { await client.query('ROLLBACK'); throw error; }
        }
      };
      await verifyConfiguredPostgres(db);
      const identity = await createPostgresRbacStore(db, { readOnly: true }).load();
      assert.deepEqual(identity.users[0], { id: 'owner', username: 'Owner', enabled: true });
      await saveQqBotState(db, 'business', { enabled: true });
      assert.deepEqual(await loadQqBotState(db, 'business'), { enabled: true });
      const watchdog = createWatchdogStore(db);
      await watchdog.write({ online: true });
      assert.deepEqual(await watchdog.read(), { online: true });

      const store = createPostgresCodexStore(db);
      await store.saveRuntime('owner', '', { model: 'fixture', effort: 'high' });
      assert.equal(await store.event('qq:fixture'), true);
      assert.equal(await store.event('qq:fixture'), false);
      const id = await store.enqueue('owner', '42', 'qq:fixture', 'fixture', 'synthetic task', '');
      assert.equal((await store.active('owner'))[0].id, id);
      assert.equal(await store.cancel('owner'), 1);
      const reply = await store.pendingReply();
      assert.match(reply.message, /取消排队任务/);
      await store.retryReply(reply.id);
      await store.delivered(reply.id);
      assert.equal(await store.pendingReply(), undefined);

      for (const statement of [
        'SELECT * FROM navigation.rbac_snapshot', 'SELECT * FROM navigation.knowledge_documents',
        'SELECT * FROM navigation.bookkeeping_entries', 'SELECT * FROM navigation.portfolio_users',
        "UPDATE navigation.qq_codex_jobs SET state='cancelled' WHERE id='web-job'",
        "UPDATE navigation.qq_codex_jobs SET origin='web' WHERE id='web-job'",
        "DELETE FROM navigation.codex_conversations WHERE id='web-thread'"
      ]) await assert.rejects(db.query(statement), { code: '42501' });
    } finally {
      await client.query('RESET ROLE');
      for (const [name, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      await client.query('DROP OWNED BY navigation_qq_bot');
      await client.query('DROP ROLE navigation_qq_bot');
      await client.query('DROP OWNED BY navigation_torn_worker');
      await client.query('DROP ROLE navigation_torn_worker');
    }
  });
});
