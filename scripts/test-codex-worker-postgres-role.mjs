import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createPostgresCodexStore } from '../shared/codex/codex-postgres-store.js';
import { createPostgresRbacStore } from '../shared/db/postgres/rbac-store.js';
import { verifyConfiguredPostgres } from '../shared/db/postgres/readiness.js';
import { withTestDatabase } from './postgres-test-harness.mjs';

test('the Codex worker claims and completes tasks without access to other services', async () => {
  await withTestDatabase(async ({ url, client }) => {
    const sql = name => readFileSync(new URL('../shared/db/postgres/' + name, import.meta.url), 'utf8');
    const env = { NAVIGATION_DATABASE_ENGINE: 'postgres', NAVIGATION_POSTGRES_URL: url,
      NAVIGATION_POSTGRES_DATABASE: new URL(url).pathname.slice(1), NAVIGATION_CODEX_WORKER_POSTGRES_ROLE: '1' };
    const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
    const db = {
      query: client.query.bind(client),
      async transaction(run) {
        await client.query('BEGIN');
        try { const result = await run(client); await client.query('COMMIT'); return result; }
        catch (error) { await client.query('ROLLBACK'); throw error; }
      }
    };
    try {
      await client.query(sql('003-runtime-state.sql'));
      await client.query(sql('004-drop-legacy-tables.sql'));
      await client.query(sql('torn-worker-permissions.sql'));
      await client.query(sql('codex-worker-permissions.sql'));
      await client.query(sql('codex-worker-permissions.sql'));
      await client.query(`INSERT INTO navigation.rbac_snapshot(id,payload)
        VALUES (1,'{"users":[{"id":"owner","username":"Owner","enabled":true,"passwordHash":"private"}]}');
        INSERT INTO navigation.meta(key,value) VALUES('other_service_state','private');`);
      const owner = createPostgresCodexStore(db);
      const incoming = await owner.enqueue('owner', '42', 'incoming', 'test', 'fixture task');
      const due = await owner.todos.create('owner', '42', { project:'test', title:'Next', prompt:'fixture', runtime:{}, autoRun:true, requestId:'test-todo-1' });
      Object.assign(process.env, env);
      await client.query('SET ROLE navigation_codex_worker');
      await verifyConfiguredPostgres(db);
      const identity = await createPostgresRbacStore(db, { readOnly:true }).load();
      assert.deepEqual(identity.users[0], { id:'owner', username:'Owner', enabled:true });
      const worker = createPostgresCodexStore(db);
      const job = await worker.claim();
      assert.equal(job.id, incoming);
      assert.equal(await worker.touch(job.id), true);
      assert.equal(await worker.recordRuntime(job, {model:'fixture',effort:'high'}), true);
      await worker.captureSession(job, 'qq-fixture-thread');
      await worker.finish(job, {state:'succeeded',result:'fixture completed',sessionId:'qq-fixture-thread'});
      assert.equal(await worker.session('owner','test'), 'qq-fixture-thread');
      const [ready] = await worker.todos.due(Date.now());
      assert.equal(ready.id, due.id);
      const promoted = await worker.todos.promote(ready, {}, Date.now());
      const web = await worker.claim();
      assert.equal(web.id, promoted);
      await worker.captureSession(web, 'web-fixture-thread');
      assert.equal((await worker.conversations.get('owner', web.conversation_id)).session_id, 'web-fixture-thread');
      assert.equal(await worker.conversations.progress(web, {type:'turn.started'}), true);
      await worker.finish(web, {state:'succeeded',result:'web complete',sessionId:'web-fixture-thread'});
      await worker.todos.reconcile(Date.now());
      assert.equal((await worker.todos.get('owner',due.id)).state,'succeeded');
      for (const key of ['codex_worker_heartbeat','codex_auth_email_monitor']) {
        await db.query('INSERT INTO navigation.meta(key,value) VALUES($1,$2) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value', [key,'first']);
        await db.query('INSERT INTO navigation.meta(key,value) VALUES($1,$2) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value', [key,'second']);
      }
      assert.deepEqual((await db.query('SELECT value FROM navigation.meta WHERE key = $1', ['other_service_state'])).rows, []);
      for (const statement of [
        'SELECT * FROM navigation.rbac_snapshot', 'SELECT * FROM navigation.knowledge_documents',
        'SELECT * FROM navigation.bookkeeping_entries', 'SELECT * FROM navigation.portfolio_users',
        "INSERT INTO navigation.meta(key,value) VALUES('other_service_state','replace') ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value",
        "UPDATE navigation.qq_codex_jobs SET origin='web'", 'DELETE FROM navigation.qq_codex_jobs',
        'SELECT * FROM navigation.qq_codex_outbox', 'DELETE FROM navigation.qq_codex_outbox'
      ]) await assert.rejects(db.query(statement), { code:'42501' });
      await client.query('RESET ROLE');
      assert.equal((await db.query("SELECT value FROM navigation.meta WHERE key='other_service_state'")).rows[0].value, 'private');
      assert.ok((await db.query('SELECT count(*)::int AS count FROM navigation.qq_codex_outbox')).rows[0].count);
    } finally {
      await client.query('RESET ROLE');
      for (const [name, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      await client.query('DROP OWNED BY navigation_codex_worker');
      await client.query('DROP ROLE navigation_codex_worker');
      await client.query('DROP OWNED BY navigation_torn_worker');
      await client.query('DROP ROLE navigation_torn_worker');
    }
  });
});
