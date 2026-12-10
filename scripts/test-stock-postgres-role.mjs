import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createPostgresBookkeepingStore } from '../portal/src/bookkeeping-postgres.js';
import { queueSavedTradeHistoryPg } from '../portal/src/bookkeeping-history-postgres.js';
import { createPortfolioBackend } from '../shared/db/portfolio-runtime.js';
import { verifyConfiguredPostgres } from '../shared/db/postgres/readiness.js';
import { createPostgresQuantStore } from '../stock-manage/src/quant-store.js';
import { createPostgresQuantBacktestStore } from '../stock-manage/src/quant-backtest-store.js';
import { withTestDatabase } from './postgres-test-harness.mjs';

test('stock management retains portfolio, ledger linkage and quant operations using a dedicated role', async () => {
  await withTestDatabase(async ({url,client}) => {
    const sql = name => readFileSync(new URL('../shared/db/postgres/' + name, import.meta.url), 'utf8');
    const env = {NAVIGATION_DATABASE_ENGINE:'postgres',NAVIGATION_POSTGRES_URL:url,
      NAVIGATION_POSTGRES_DATABASE:new URL(url).pathname.slice(1),NAVIGATION_STOCK_POSTGRES_ROLE:'1'};
    const previous = Object.fromEntries(Object.keys(env).map(key => [key,process.env[key]]));
    const db={query:client.query.bind(client),async transaction(run) {
      await client.query('BEGIN');
      try { const value=await run(client); await client.query('COMMIT'); return value; }
      catch (error) { await client.query('ROLLBACK'); throw error; }
    }};
    try {
      await client.query(sql('003-runtime-state.sql'));
      await client.query(sql('004-drop-legacy-tables.sql'));
      await client.query(sql('stock-manage-permissions.sql'));
      await client.query(sql('stock-manage-permissions.sql'));
      await client.query("INSERT INTO navigation.meta(key,value) VALUES('portfolio_legacy_owner','owner'),('other_service','private')");
      const portfolio=await createPortfolioBackend({database:db,bookkeepingDatabase:db});
      const ledger=createPostgresBookkeepingStore(db,{portfolio});
      const linked=await ledger.saveAccount('owner',{name:'Ledger',currency:'USD',balance:500});
      Object.assign(process.env,env);
      await client.query('SET ROLE navigation_stock_manage');
      await verifyConfiguredPostgres(db);
      assert.equal(await portfolio.defaultUserId(),'owner');
      assert.deepEqual((await db.query('SELECT key FROM navigation.meta')).rows,[{key:'portfolio_legacy_owner'}]);
      assert.equal((await ledger.accounts('owner')).some(account=>account.id===linked),true);
      assert.deepEqual(await ledger.accounts('unseeded'),[]);
      const account=await portfolio.saveInvestmentAccount('owner',{name:'Broker',currency:'USD',baselineCash:500,bookkeepingId:linked});
      await portfolio.setDipReserve('owner',account,100);
      assert.equal(await portfolio.saveAccountOrder('owner',[account]),true);
      assert.equal((await portfolio.read('owner')).cashUsd,500);
      await portfolio.unlinkInvestmentAccount('owner',account);
      assert.equal((await portfolio.investmentRows('owner'))[0].bookkeeping_id,null);
      assert.equal((await db.query("SELECT count(*)::int AS n FROM navigation.bookkeeping_entries WHERE type='余额调整'")).rows[0].n,1);
      assert.equal(await portfolio.saveFundHolding('owner',account,'000001',{name:'Fixture',shares:1,cost:2,nav:2,navDate:'2026-01-02'}),true);
      assert.equal(await portfolio.updateFundHolding('owner',account,'000001',{name:'Updated',shares:2,cost:3}),true);
      await portfolio.removeFundHolding('owner',account,'000001');
      const quant=createPostgresQuantStore({dbPath:'/nonexistent/stock.json'},db);
      await quant.update('owner',state=>{state.settings.period='6m';});
      assert.equal((await quant.read('owner')).settings.period,'6m');
      const backtests=createPostgresQuantBacktestStore(db);
      const result=await backtests.save('owner',{initialCapital:1000,results:[]});
      assert.equal((await backtests.list('owner'))[0].id,result.id);
      assert.equal(await backtests.remove('owner',result.id),true);
      await queueSavedTradeHistoryPg(db,'owner',[],'2026-01-03');
      for (const statement of [
        'SELECT * FROM navigation.rbac_snapshot','SELECT * FROM navigation.knowledge_documents','SELECT * FROM navigation.qq_codex_jobs',
        'SELECT details FROM navigation.bookkeeping_asset_snapshots','UPDATE navigation.bookkeeping_entries SET affects_balance=0',
        "INSERT INTO navigation.bookkeeping_entries(id,user_id,date,type,amount,raw) VALUES('x','owner','2026-01-01','收入',1,'{}')",
        'DELETE FROM navigation.portfolio_users'
      ]) await assert.rejects(db.query(statement),{code:'42501'});
    } finally {
      await client.query('RESET ROLE');
      for (const [key,value] of Object.entries(previous)) {
        if (value===undefined) delete process.env[key];
        else process.env[key]=value;
      }
      await client.query('DROP OWNED BY navigation_stock_manage');
      await client.query('DROP ROLE navigation_stock_manage');
    }
  });
});
