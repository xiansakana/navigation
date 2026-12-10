import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createPostgresBlogRepository } from '../portal/src/blog-postgres.js';
import { drainMediaCleanup } from '../portal/src/blog-media-cleanup.js';
import { createPostgresAssetHistory } from '../portal/src/bookkeeping-history-postgres.js';
import { createPostgresBookkeepingStore } from '../portal/src/bookkeeping-postgres.js';
import { createPortalPostgresRbac } from '../portal/src/postgres-rbac.js';
import { createPortfolioBackend } from '../shared/db/portfolio-runtime.js';
import { verifyConfiguredPostgres } from '../shared/db/postgres/readiness.js';
import { withTestDatabase } from './postgres-test-harness.mjs';

test('Portal background finalizes media and creates asset snapshots without general database access', async () => {
  await withTestDatabase(async ({ url, client }) => {
    const sql = file => readFileSync(new URL('../shared/db/postgres/' + file, import.meta.url), 'utf8');
    const settings = { NAVIGATION_DATABASE_ENGINE: 'postgres', NAVIGATION_POSTGRES_URL: url,
      NAVIGATION_POSTGRES_DATABASE: new URL(url).pathname.slice(1), NAVIGATION_PORTAL_BACKGROUND_POSTGRES_ROLE: '1' };
    const previous = Object.fromEntries(Object.keys(settings).map(key => [key, process.env[key]]));
    try {
      await client.query(sql('003-runtime-state.sql'));
      await client.query(sql('004-drop-legacy-tables.sql'));
      await client.query(sql('torn-worker-permissions.sql'));
      await client.query(sql('portal-background-permissions.sql'));
      await client.query(sql('portal-background-permissions.sql'));
      await client.query(`INSERT INTO navigation.blog_posts(id,author_id,author_name,content,created_at,updated_at)
        VALUES ('post','owner','Owner','private text','now','now');
        INSERT INTO navigation.blog_video_uploads(id,post_id,user_id,mime_type,byte_size,storage_key,multipart_id,created_at,state)
        VALUES ('upload','post','owner','video/mp4',42,'fixture/source.mp4','local','now','storing');
        INSERT INTO navigation.bookkeeping_accounts(id,user_id,name,group_name,currency,opening)
        VALUES ('account','owner','Account','Investment','CNY',2500);
        INSERT INTO navigation.investment_accounts(id,user_id,name,currency,bookkeeping_id,baseline_cash,baseline_at,created_at)
        VALUES ('investment','owner','Investment','CNY','account',2500,'2025-01-01','2025-01-01');
        INSERT INTO navigation.rbac_snapshot(id,payload) VALUES (1,'{"users":[{"id":"owner","username":"Owner","enabled":true,"passwordHash":"private"}]}');`);
      const db = {
        query: client.query.bind(client),
        async transaction(run) {
          await client.query('BEGIN');
          try {
            const value = await run(client);
            await client.query('COMMIT');
            return value;
          } catch (error) {
            await client.query('ROLLBACK');
            throw error;
          }
        }
      };
      Object.assign(process.env, settings);
      await client.query('SET ROLE navigation_portal_background');
      await verifyConfiguredPostgres(db);
      await db.query('SELECT navigation.touch_portal_background_heartbeat()');
      const rbac = createPortalPostgresRbac(db, { readOnly: true });
      const { rows: [identity] } = await db.query('SELECT payload FROM navigation.torn_worker_rbac');
      assert.equal(identity.payload.users[0].passwordHash, undefined);
      await assert.rejects(rbac.save({}), /read-only/);
      const blog = createPostgresBlogRepository(db);
      const upload = { id: 'upload', post_id: 'post', position: 0 };
      const item = { kind: 'video', mimeType: 'video/mp4', url: '/fixture/video.mp4', storageKey: 'fixture/video.mp4' };
      assert.equal((await blog.completeVideo(upload, { userId: 'other', permissions: ['blog:post:edit'] }, item)).status, 403);
      const completed = await blog.completeVideo(upload, { userId: 'owner', permissions: ['blog:post:edit'] }, item);
      assert.equal(completed.status, 201);
      await blog.enqueueCleanup([{ storageKey: 'fixture/source.mp4' }], 'owner');
      const removed = [];
      await drainMediaCleanup(db, { remove: async items => { removed.push(...items.map(row => row.storageKey)); } });
      assert.deepEqual(removed, ['fixture/source.mp4']);

      const portfolio = await createPortfolioBackend({ database: db, bookkeepingDatabase: db });
      const store = createPostgresBookkeepingStore(db, { portfolio });
      const history = createPostgresAssetHistory(db, { portfolio });
      const accounts = await store.accounts('owner');
      assert.equal(accounts[0].balanceSource, 'portfolio');
      assert.equal(await history.capture('owner', accounts, await store.entries('owner'), { CNY: 1 },
        Date.parse('2025-06-01T04:30:00+08:00'), { daily: true }), true);
      for (const statement of [
        'SELECT * FROM navigation.rbac_snapshot', 'SELECT content FROM navigation.blog_posts',
        'SELECT * FROM navigation.knowledge_documents', 'DELETE FROM navigation.bookkeeping_asset_snapshots',
        "UPDATE navigation.bookkeeping_entries SET amount=1", "UPDATE navigation.meta SET value='false'",
        'DELETE FROM navigation.blog_media', "UPDATE navigation.portfolio_users SET data='{}'"
      ]) await assert.rejects(db.query(statement), { code: '42501' });
      await client.query('RESET ROLE');
      assert.equal((await db.query("SELECT 1 FROM navigation.meta WHERE key='portal_background_heartbeat'")).rowCount, 1);
      assert.equal((await db.query("SELECT state FROM navigation.blog_video_uploads WHERE id='upload'")).rows[0].state, 'done');
      assert.equal((await db.query("SELECT 1 FROM navigation.bookkeeping_asset_snapshots WHERE user_id='owner'")).rowCount, 1);
    } finally {
      await client.query('RESET ROLE');
      for (const [name, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      await client.query('DROP OWNED BY navigation_portal_background');
      await client.query('DROP ROLE navigation_portal_background');
      await client.query('DROP OWNED BY navigation_torn_worker');
      await client.query('DROP ROLE navigation_torn_worker');
    }
  });
});
