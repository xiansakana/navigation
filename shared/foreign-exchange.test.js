import test from 'node:test';
import assert from 'node:assert/strict';
import { createForeignExchangeService, parseFredRates } from './foreign-exchange.js';

const csv = 'observation_date,DEXCHUS,DEXHKUS,DEXJPUS,DEXMAUS,DEXUSEU,DEXUSUK,DEXSIUS\n2026-10-01,7,7.8,140,4,1.1,1.3,1.4\n2026-10-02,7.1,.,142,4.1,1.2,1.4,1.5\n2026-10-03,.,7.9,145,4.2,1.2,1.4,1.5\n';
test('FRED cross rates use correct units and observations from the same date', () => {
  const r = parseFredRates(csv);
  assert.equal(r.USD.rate, 7.1); assert.equal(r.USD.asOf, '2026-10-02');
  assert.equal(r.HKD.rate, 7 / 7.8); assert.equal(r.HKD.asOf, '2026-10-01');
  assert.equal(r.JPY.rate, 7.1 / 142); assert.equal(r.MYR.rate, 7.1 / 4.1);
  assert.equal(r.EUR.rate, 7.1 * 1.2); assert.equal(r.GBP.rate, 7.1 * 1.4); assert.equal(r.SGD.rate, 7.1 / 1.5);
});
test('Finnhub batches all currencies, coalesces concurrent readers and preserves metadata in cache', async () => {
  let calls = 0;
  const service = createForeignExchangeService({ finnhubApiKey: 'secret', clock: () => Date.parse('2026-10-11'),
    request: async (url, options) => {
      calls++;
      assert.equal(url, 'https://finnhub.io/api/v1/forex/rates?base=USD');
      assert.equal(options.headers['X-Finnhub-Token'], 'secret');
      assert.equal(options.redirect, 'error');
      return { date:'2026-10-09', quote:{ CNY:7,HKD:7.8,JPY:140,MYR:4,EUR:0.9,GBP:0.8,SGD:1.3 } };
    } });
  const results = await Promise.all([service.getRates(),service.getRates(),service.getRates()]);
  assert.equal(calls,1);assert.equal(results[0].quotes.HKD.rate,7/7.8);
  const usd = await service.getRate('USD'); assert.equal(usd.source,'finnhub');assert.equal(usd.asOf,'2026-10-09');assert.equal(calls,1);
  assert.doesNotMatch(JSON.stringify(results), /secret/);
});
test('invalid Finnhub prices fall back to FRED; single USD readers request no other currencies', async () => {
  const requests = [];
  const service = createForeignExchangeService({ finnhubApiKey:'x', clock:()=>Date.parse('2026-10-03T12:00:00Z'),
    request:async (url,opts)=>{
      requests.push(url); if(url.includes('finnhub'))return {quote:{CNY:-7}};
      assert.equal(opts.json,false);assert.match(url,/id=DEXCHUS&/);return csv;
    } });
  const r = await service.getRate('USD'); assert.equal(r.rate,7.1);assert.equal(r.source,'fred');assert.equal(requests.length,2);
});
test('provider failure returns stale cache and partial Yahoo results without inventing rates', async () => {
  let time=Date.parse('2026-10-11'),fail=false,calls=0;
  const service=createForeignExchangeService({clock:()=>time,cacheMs:1000,request:async url=>{
    calls++;if(fail)throw new Error('secret transport error');if(url.includes('fred'))return 'observation_date,DEXCHUS\n2026-10-09,7\n';
    if(url.includes('HKDCNY'))return {chart:{result:[{meta:{regularMarketPrice:0.9,currency:'CNY',regularMarketTime:1791504000}}]}};
    return {chart:{result:[]}};
  }});
  const first=await service.getRates(['USD','HKD','JPY']);assert.equal(first.quotes.HKD.source,'yahoo');assert.equal(first.quotes.JPY,undefined);
  fail=true;time+=1001;const second=await service.getRates(['USD','HKD']);assert.equal(second.quotes.USD.stale,true);assert.equal(second.quotes.HKD.rate,0.9);
  assert.doesNotMatch(JSON.stringify(second),/secret/);const n=calls;await service.getRates(['USD','HKD']);assert.equal(calls,n);
  await assert.rejects(()=>service.getRate('USD'),/不可用/);
});

const weeklyHtml = (release, labels, rows) => `<p>Release Date: ${release}</p>
<table class="statistics">
<tr><th>COUNTRY</th><th>CURRENCY</th>${labels.map(label => '<th>' + label + '</th>').join('')}</tr>
${rows.map(([country, ...values]) => '<tr><th>' + country + '</th><td>currency</td>' +
  values.map(value => '<td>' + value + '</td>').join('') + '</tr>').join('')}
</table>`;

test('stale FRED observations are refreshed from the official Fed weekly release', async () => {
  const urls = [];
  const weekly = weeklyHtml('December 7, 2026', ['Nov. 30', 'Dec. 1', 'Dec. 2', 'Dec. 3', 'Dec. 4'], [
    ['CHINA, P.R.', 6.6522, 6.6633, 6.6606, 6.6600, 6.6701],
    ['HONG KONG', 7.8, 7.8, 'ND', 7.8, 7.8]
  ]);
  const service = createForeignExchangeService({ clock: () => Date.parse('2026-12-08T03:00:00Z'),
    request: async url => {
      urls.push(url);
      if (url.includes('fred.stlouisfed.org')) return 'observation_date,DEXCHUS,DEXHKUS\n2026-11-23,6.6643,7.8422';
      if (url.includes('federalreserve.gov')) return weekly;
      throw new Error('unexpected provider');
    } });
  const result = await service.getRates(['USD', 'HKD']);
  assert.equal(urls.filter(url => url.includes('federalreserve.gov')).length, 1);
  assert.equal(result.quotes.USD.source, 'fed-h10-weekly');
  assert.equal(result.quotes.USD.asOf, '2026-12-04');
  assert.equal(result.quotes.USD.rate, 6.6701);
  assert.equal(result.quotes.HKD.asOf, '2026-12-04');
  assert.equal(result.quotes.HKD.rate, 6.6701 / 7.8);
  assert.doesNotMatch(JSON.stringify(result), /unexpected provider/);
});

test('fresh FRED observations do not trigger an extra weekly release request', async () => {
  let weeklyCalls = 0;
  const service = createForeignExchangeService({ clock: () => Date.parse('2026-11-24T02:00:00Z'),
    request: async url => {
      if (url.includes('fred.stlouisfed.org')) return 'observation_date,DEXCHUS\n2026-11-23,6.6643';
      if (url.includes('federalreserve.gov')) { weeklyCalls++; throw new Error('unexpected weekly request'); }
      throw new Error('unexpected provider');
    } });
  const quote = await service.getRate('USD');
  assert.equal(quote.source, 'fred');
  assert.equal(quote.asOf, '2026-11-23');
  assert.equal(weeklyCalls, 0);
});
