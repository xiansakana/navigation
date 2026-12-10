import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { withTestDatabase } from './postgres-test-harness.mjs';
import { verifyConfiguredPostgres } from '../shared/db/postgres/readiness.js';
import { createPostgresKnowledgeStore } from '../portal/src/knowledge-postgres-store.js';

test('archive role can process queue work and can only finish approved deletions', async () => {
  await withTestDatabase(async ({ url, client }) => {
    const sql = file => readFileSync(new URL('../shared/db/postgres/' + file, import.meta.url), 'utf8');
    const database = new URL(url).pathname.slice(1);
    assert.match(database, /^navigation_test_[a-z0-9]+$/);
    assert.equal((await client.query("SELECT 1 FROM pg_roles WHERE rolname='navigation_knowledge_storage'")).rowCount, 0);
    const settings = { NAVIGATION_DATABASE_ENGINE: 'postgres', NAVIGATION_POSTGRES_URL: url,
      NAVIGATION_POSTGRES_DATABASE: database, NAVIGATION_KNOWLEDGE_STORAGE_POSTGRES_ROLE: '1' };
    const previous = Object.fromEntries(Object.keys(settings).map(key => [key, process.env[key]]));
    try {
      await client.query(sql('003-runtime-state.sql'));
      await client.query(sql('004-drop-legacy-tables.sql'));
      await client.query(`REVOKE CONNECT ON DATABASE "${database}" FROM PUBLIC`);
      await client.query(sql('knowledge-storage-permissions.sql'));
      await client.query(sql('knowledge-storage-permissions.sql'));
      await client.query(`INSERT INTO navigation.knowledge_documents
        (id,user_id,title,original_name,byte_size,mime_type,backend,status,notes,created_at,updated_at)
        VALUES ('fixture','owner','fixture','video.mp4',42,'video/mp4','codex','ready','private note','now','now')`);
      await client.query(`INSERT INTO navigation.knowledge_sources(document_id,user_id,object_path,state)
        VALUES ('fixture','owner','/115/fixture/source.mp4','pending')`);
      await client.query('SET ROLE navigation_knowledge_storage');
      Object.assign(process.env, settings);
      await verifyConfiguredPostgres(client);
      for (const query of [
        'SELECT notes FROM navigation.knowledge_documents',
        'SELECT * FROM navigation.rbac_snapshot',
        'DELETE FROM navigation.knowledge_documents',
        "UPDATE navigation.knowledge_sources SET state='deleting'",
        "UPDATE navigation.knowledge_sources SET object_path='/wrong'",
      ]) await assert.rejects(client.query(query), { code: '42501' });

      const store = createPostgresKnowledgeStore(client);
      const source = await store.sources.claim();
      assert.equal(source.byte_size, 42);
      assert.equal(await store.remove('owner', 'fixture', source.lease), false);
      for (const state of ['uploading', 'verifying', 'verified', 'ready']) {
        assert.equal(await store.sources.update(source, { state }), true);
      }
      await store.sources.release(source);
      await client.query('RESET ROLE');
      await client.query("UPDATE navigation.knowledge_documents SET status='deleting' WHERE id='fixture'");
      await client.query("UPDATE navigation.knowledge_sources SET state='deleting' WHERE document_id='fixture'");
      await client.query('SET ROLE navigation_knowledge_storage');
      const deletion = await store.sources.claim();
      assert.equal(deletion.state, 'deleting');
      assert.equal(await store.remove('different-owner', 'fixture', deletion.lease), false);
      assert.equal(await store.remove('owner', 'fixture', source.lease), false);
      assert.equal(await store.remove('owner', 'fixture', deletion.lease), true);
      await client.query('RESET ROLE');
      assert.equal((await client.query('SELECT 1 FROM navigation.knowledge_documents')).rowCount, 0);
      await client.query('GRANT SELECT (notes) ON navigation.knowledge_documents TO navigation_knowledge_storage');
      await client.query('SET ROLE navigation_knowledge_storage');
      await assert.rejects(verifyConfiguredPostgres(client), { code: 'POSTGRES_KNOWLEDGE_STORAGE_PERMISSIONS' });
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await client.query('RESET ROLE');
      if ((await client.query("SELECT 1 FROM pg_roles WHERE rolname='navigation_knowledge_storage'")).rowCount) {
        await client.query('DROP OWNED BY navigation_knowledge_storage');
        await client.query('DROP ROLE navigation_knowledge_storage');
      }
    }
  });
});
