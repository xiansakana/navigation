import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { createBookkeepingStore } from './bookkeeping-store.js';
import { effectiveBookkeepingFx, refreshBookkeepingFx, resolveBookkeepingFinnhubKey } from './bookkeeping-fx.js';
import { handleBookkeepingApi } from './bookkeeping.js';

test('automatic reference rates persist per user and manual edits preserve the automatic snapshot',async()=>{
  const db=new Database(':memory:'),store=createBookkeepingStore(db);
  try{
    store.saveSettings('a',{rates:{USD:6.8,HKD:0.8},budgets:{'2026-10':100}});
    const quote={rate:7,source:'fred',asOf:'2026-10-09',fetchedAt:new Date().toISOString(),stale:false};
    const fx=await refreshBookkeepingFx(store,'a',{getRates:async()=>({quotes:{USD:quote},errors:['HKD 汇率暂时无法更新']})});
    assert.equal(fx.rates.USD,7);assert.equal(fx.quotes.HKD.source,'manual');assert.equal(store.settings('b').autoRates,undefined);
    store.saveSettings('a',{rates:{USD:6.9},budgets:{'2026-10':200}});assert.equal(store.settings('a').autoRates.USD.rate,7);
    const failed=await refreshBookkeepingFx(store,'a',{getRates:async()=>({quotes:{},errors:['USD 汇率暂时无法更新']})});
    assert.equal(failed.rates.USD,6.9);assert.equal(failed.quotes.USD.mode,'fallback');
    store.saveSettings('a',{rates:{CNY:1}});const cached=effectiveBookkeepingFx(store.settings('a'));assert.equal(cached.rates.USD,7);assert.equal(cached.quotes.USD.stale,true);
  }finally{db.close();}
});
test('outdated persisted quotes expose their status; missing quotes are not replaced with guessed values',()=>{
  const now=Date.parse('2026-10-11T12:00:00Z');const result=effectiveBookkeepingFx({rates:{CNY:1},autoRates:{USD:{rate:7,source:'fred',asOf:'2026-10-01',fetchedAt:'2026-10-10T12:00:00Z'}}},now);
  assert.equal(result.quotes.USD.stale,true);assert.equal(result.quotes.HKD,undefined);assert.equal(result.rates.HKD,undefined);
});
test('refresh action has a dedicated API permission and excludes guests',async()=>{
  let status;const json=(_res,s)=>{status=s;},res={setHeader(){}};
  await handleBookkeepingApi({method:'POST',headers:{}},res,new URL('http://localhost/api/bookkeeping/fx/refresh'),{userId:'a',permissions:['bookkeeping:view','bookkeeping:entries:edit']},json);assert.equal(status,403);
  await handleBookkeepingApi({method:'GET',headers:{}},res,new URL('http://localhost/api/bookkeeping/fx'),{userId:'guest',isGuest:true,permissions:['*']},json);assert.equal(status,403);
});
test('Finnhub key falls back to the private stock-manage config', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-fx-'));
  const integrations = path.join(dir, 'integrations.json'), stock = path.join(dir, 'stock.json');
  const previous = {
    env: process.env.FINNHUB_API_KEY,
    shared: process.env.NAVIGATION_INTEGRATIONS_CONFIG,
    market: process.env.NAVIGATION_BOOKKEEPING_MARKET_CONFIG
  };
  fs.writeFileSync(integrations, '{}');
  fs.writeFileSync(stock, JSON.stringify({ finnhubApiKey: 'stock-secret' }));
  process.env.NAVIGATION_INTEGRATIONS_CONFIG = integrations;
  process.env.NAVIGATION_BOOKKEEPING_MARKET_CONFIG = stock;
  delete process.env.FINNHUB_API_KEY;
  try {
    assert.equal(resolveBookkeepingFinnhubKey(), 'stock-secret');
    fs.writeFileSync(integrations, JSON.stringify({ finnhubApiKey: 'shared-secret' }));
    assert.equal(resolveBookkeepingFinnhubKey(), 'shared-secret');
    process.env.FINNHUB_API_KEY = 'env-secret';
    assert.equal(resolveBookkeepingFinnhubKey(), 'env-secret');
  } finally {
    if (previous.env === undefined) delete process.env.FINNHUB_API_KEY; else process.env.FINNHUB_API_KEY = previous.env;
    if (previous.shared === undefined) delete process.env.NAVIGATION_INTEGRATIONS_CONFIG; else process.env.NAVIGATION_INTEGRATIONS_CONFIG = previous.shared;
    if (previous.market === undefined) delete process.env.NAVIGATION_BOOKKEEPING_MARKET_CONFIG; else process.env.NAVIGATION_BOOKKEEPING_MARKET_CONFIG = previous.market;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
