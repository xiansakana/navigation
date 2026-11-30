import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { createRequire } from 'node:module';
import { createPostgresPool } from '../shared/db/postgres/pool.js';
import { portfolioProxyHeader, readPortfolioProxyKey } from '../shared/portfolio-user.js';

const port=Number(process.argv[2]);
assert.ok(Number.isInteger(port) && port>1024 && port<=65535);
const require=createRequire(new URL('../stock-manage/package.json',import.meta.url));
const db=createPostgresPool(require('pg').Pool,process.env.NAVIGATION_POSTGRES_URL,'navigation-stock-verification');
try {
  const {rows:[row]}=await db.query("SELECT value FROM navigation.meta WHERE key='portfolio_legacy_owner'");
  assert.ok(row?.value);
  const url='http://127.0.0.1:'+port;
  const deadline=Date.now()+12000;
  while (true) {
    try { if ((await fetch(url+'/readyz',{signal:AbortSignal.timeout(1000)})).ok) break; }
    catch (error) { if (Date.now()>=deadline) throw error; }
    if (Date.now()>=deadline) throw new Error('Stock scoped instance is not ready');
    await delay(200);
  }
  const headers={ 'x-portal-user-id':row.value, 'x-portal-permissions':Buffer.from('["*"]').toString('base64url'), [portfolioProxyHeader]:readPortfolioProxyKey() };
  for (const route of ['/api/portfolio','/api/accounts/bookkeeping-options','/api/quant/settings','/api/quant/backtests']) {
    const response=await fetch(url+route,{headers,signal:AbortSignal.timeout(8000)});
    assert.equal(response.status,200,route);
    assert.equal(typeof await response.json(),'object',route);
  }
  console.log('Stock scoped account verified portfolio, bookkeeping linkage and quant reads');
} finally { await db.close(); }
