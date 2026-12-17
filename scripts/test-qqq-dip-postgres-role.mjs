import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createPortfolioBackend } from '../shared/db/portfolio-runtime.js';
import { appendTradesApplyCash, configurePortfolioBackend } from '../shared/db/portfolio-bridge.js';
import { verifyConfiguredPostgres } from '../shared/db/postgres/readiness.js';
import { createPostgresStore } from '../qqq-dip/src/postgres-store.js';
import { withTestDatabase } from './postgres-test-harness.mjs';

test('QQQ dip role shares portfolio rows across owners while application scope keeps the legacy owner', async () => {
  await withTestDatabase(async ({ url, client }) => {
    const sql = name => readFileSync(new URL('../shared/db/postgres/' + name, import.meta.url), 'utf8');
    const settings = { NAVIGATION_DATABASE_ENGINE:'postgres', NAVIGATION_POSTGRES_URL:url,
      NAVIGATION_POSTGRES_DATABASE:new URL(url).pathname.slice(1), NAVIGATION_QQQ_DIP_POSTGRES_ROLE:'1' };
    const previous = Object.fromEntries(Object.keys(settings).map(key => [key, process.env[key]]));
    const db = { query:client.query.bind(client), async transaction(run) {
      await client.query('BEGIN');
      try { const result=await run(client); await client.query('COMMIT'); return result; }
      catch (error) { await client.query('ROLLBACK'); throw error; }
    } };
    try {
      await client.query(sql('003-runtime-state.sql'));
      await client.query(sql('004-drop-legacy-tables.sql'));
      await client.query(sql('application-permissions.sql'));
      await client.query(sql('qqq-dip-permissions.sql'));
      await client.query(sql('qqq-dip-permissions.sql'));
      await client.query(`INSERT INTO navigation.meta(key,value) VALUES('portfolio_legacy_owner','owner');
        INSERT INTO navigation.portfolio_users(user_id,data,updated_at) VALUES('owner','{}','1'),('other','{}','1');
        INSERT INTO navigation.portfolio_user_meta(user_id,key,value) VALUES('owner','unrelated','private');`);
      const owner = await createPortfolioBackend({ database:db, bookkeepingDatabase:db });
      const accountId=await owner.saveInvestmentAccount('owner',{name:'Fixture',currency:'USD',baselineCash:500});
      await owner.setDipReserve('owner',accountId,100);
      Object.assign(process.env, settings);
      await client.query('SET ROLE navigation_qqq_dip');
      await verifyConfiguredPostgres(db);
      const backend=await createPortfolioBackend({database:db,bookkeepingDatabase:db,scopedDipOwner:true});
      assert.equal(await backend.defaultUserId(),'owner');
      configurePortfolioBackend(backend);
      const store=await createPostgresStore({dbPath:'/nonexistent/fixture.db'},db);
      assert.equal((await store.getCash()).strategyCashUsd,100);
      await store.setSettings({intervalSeconds:45});
      assert.equal(store.getSettings().intervalSeconds,45);
      const result=await appendTradesApplyCash([{type:'buy',symbol:'QQQ',currency:'USD',shares:1,price:20,source:'qqq-dip',
        name:'Fixture',trade_date:new Date().toISOString(),account_id:accountId}],{strategyFundId:accountId});
      assert.equal(result.trades.length,1);
      assert.equal((await store.getCash()).strategyCashUsd,80);
      // Multi-owner model: DB role can read every owner's rows; isolation is
      // enforced by the app's x-portal-user-id filtering, not by RLS.
      assert.deepEqual((await db.query('SELECT user_id FROM navigation.portfolio_users ORDER BY user_id')).rows,
        [{user_id:'other'},{user_id:'owner'}]);
      assert.equal((await db.query("UPDATE navigation.portfolio_users SET data='{}' WHERE user_id='other'")).rowCount,1);
      assert.equal((await db.query("SELECT value FROM navigation.portfolio_user_meta WHERE key='unrelated'")).rows[0].value,'private');
      assert.equal((await db.query("INSERT INTO navigation.portfolio_users(user_id,data,updated_at) VALUES('intruder','{}','1')")).rowCount,1);
      assert.equal((await db.query("INSERT INTO navigation.portfolio_user_meta(user_id,key,value) VALUES('owner','temp','altered')")).rowCount,1);
      for (const statement of [
        'SELECT * FROM navigation.meta', 'SELECT * FROM navigation.rbac_snapshot', 'SELECT * FROM navigation.knowledge_documents',
        "UPDATE navigation.portfolio_user_meta SET key='changed' WHERE key='unrelated'",
        'UPDATE navigation.bookkeeping_entries SET affects_balance=0', 'DELETE FROM navigation.qqq_dip_state'
      ]) await assert.rejects(db.query(statement),{code:'42501'});
      await client.query('RESET ROLE');
      await client.query("DELETE FROM navigation.portfolio_users WHERE user_id='intruder'");
      await client.query("DELETE FROM navigation.portfolio_user_meta WHERE key='temp'");
      await client.query('SET ROLE navigation_app');
      assert.equal((await db.query('SELECT user_id FROM navigation.portfolio_users')).rowCount,2);
      assert.equal((await db.query("SELECT value FROM navigation.portfolio_user_meta WHERE key='unrelated'")).rows[0].value,'private');
    } finally {
      await client.query('RESET ROLE');
      for (const [key,value] of Object.entries(previous)) {
        if (value===undefined) delete process.env[key];
        else process.env[key]=value;
      }
      for (const role of ['navigation_qqq_dip','navigation_app']) {
        await client.query(`DROP OWNED BY ${role}`);
        await client.query(`DROP ROLE ${role}`);
      }
    }
  });
});
