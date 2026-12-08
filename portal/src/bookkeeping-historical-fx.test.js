import test from 'node:test';import assert from 'node:assert/strict';import Database from 'better-sqlite3';import {createHistoricalFx,parseHistoricalFx,parseFedWeeklyFx} from './bookkeeping-historical-fx.js';
import { fetchQuoteResource } from '../../shared/quote-network.js';
const csv='observation_date,DEXCHUS,DEXHKUS,DEXUSEU,DEXJPUS\n2026-10-01,7,7.8,1.1,140\n2026-10-02,7.1,7.9,1.2,142\n2026-10-05,7.2,8,1.1,144';
test('historical FX uses same-day crosses, never future rates, and carries latest prior trading day',async()=>{
 const db=new Database(':memory:');try{let calls=0;const fx=createHistoricalFx(db,{request:async()=>{calls++;return csv;}});await fx.ensure([{currency:'USD',date:'2026-10-04'}]);
 assert.equal(fx.quote('USD','2026-10-01').rate,7);assert.equal(fx.quote('USD','2026-10-04').rate,7.1);assert.equal(fx.quote('USD','2026-10-04').date,'2026-10-02');assert.equal(fx.quote('HKD','2026-10-04').rate,7.1/7.9);assert.equal(fx.quote('EUR','2026-10-04').rate,7.1*1.2);assert.equal(fx.quote('USD','2026-09-30'),null);assert.equal(fx.quote('USD','2026-11-01'),null);
 await fx.ensure([{currency:'USD',date:'2026-10-04'}]);assert.equal(calls,1);const e=fx.enrich({currency:'USD',amount:10,fee:1,date:'2026-10-04T12:00:00'});assert.equal(e.cnyAmount,71);assert.equal(e.cnyFee,7.1);assert.equal(e.fxMissing,false);
 }finally{db.close();}
});
test('history failures remain missing and missing cross quotes are not mixed across dates',async()=>{
 const rows=parseHistoricalFx('observation_date,DEXCHUS,DEXHKUS\n2026-10-01,7,.\n2026-10-02,.,7.8');assert.equal(rows.some(r=>r.currency==='HKD'),false);
 const db=new Database(':memory:');try{const fx=createHistoricalFx(db,{request:async()=>{throw Error('offline');}});await fx.ensure([{currency:'HKD',date:'2026-10-01'}]);assert.equal(fx.enrich({currency:'HKD',amount:1,date:'2026-10-01'}).fxMissing,true);}finally{db.close();}
});

const weekly = (release, labels, rows) => `<p>Release Date: ${release}</p>
<table class="statistics">
<tr><th>COUNTRY</th><th>CURRENCY</th>${labels.map(label => '<th>' + label + '</th>').join('')}</tr>
${rows.map(([country, ...values]) => '<tr><th>' + country + '</th><td>currency</td>' +
  values.map(value => '<td>' + value + '</td>').join('') + '</tr>').join('')}
</table>`;

test('the official weekly release fills stale FRED rates using the observation date', async () => {
  const current = weekly('December 7, 2026', ['Nov. 30', 'Dec. 1', 'Dec. 2', 'Dec. 3', 'Dec. 4'], [
    ['CHINA, P.R.', 6.6522, 6.6633, 6.6606, 6.6600, 6.6701],
    ['HONG KONG', 7.8, 7.8, 'ND', 7.8, 7.8]
  ]);
  const db = new Database(':memory:');
  try {
    const hosts = [];
    const fetchImpl = async url => {
      const host = new URL(url).hostname;
      hosts.push(host);
      return new Response(host === 'fred.stlouisfed.org' ? 'observation_date,DEXCHUS\n2026-11-23,6.6643' : current);
    };
    const request = (url, options) => fetchQuoteResource(url, { ...options, fetchImpl, logger: null });
    const fx = createHistoricalFx(db, { request, clock: () => Date.parse('2026-12-08T02:00:00Z') });
    await fx.ensure([{ currency: 'USD', date: '2026-12-08' }]);
    assert.deepEqual(hosts, ['fred.stlouisfed.org', 'www.federalreserve.gov']);
    assert.equal(fx.quote('USD', '2026-12-08').date, '2026-12-04');
    assert.equal(fx.quote('USD', '2026-12-08').rate, 6.6701);
    assert.equal(fx.quote('USD', '2026-12-08').source, 'fed-h10-weekly');
    assert.equal(fx.quote('HKD', '2026-12-02').date, '2026-12-01');
  } finally { db.close(); }
});

test('the first weekly release in January assigns December observations to the previous year', () => {
  const html = weekly('January 4, 2027', ['Dec. 28', 'Dec. 29', 'Dec. 30', 'Dec. 31', 'Jan. 1'], [
    ['CHINA, P.R.', 7.0, 7.1, 7.2, 7.3, 'ND']
  ]);
  assert.deepEqual(parseFedWeeklyFx(html).map(row => row.date), ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31']);
});
