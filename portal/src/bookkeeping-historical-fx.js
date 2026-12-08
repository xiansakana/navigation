import { fetchQuoteResource } from '../../shared/quote-network.js';
const series={USD:['DEXCHUS',false],HKD:['DEXHKUS',false],JPY:['DEXJPUS',false],MYR:['DEXMAUS',false],EUR:['DEXUSEU',true],GBP:['DEXUSUK',true],SGD:['DEXSIUS',false]};
const valid=n=>Number.isFinite(n)&&n>0&&n<1e6;
const fedMarkets = {
  USD: 'CHINA, P.R.', HKD: 'HONG KONG', JPY: 'JAPAN', MYR: 'MALAYSIA',
  EUR: '*EMU MEMBERS', GBP: '*UNITED KINGDOM', SGD: 'SINGAPORE'
};
const dayMs = 86400000;
export function parseFedWeeklyFx(html) {
  const release = /Release Date:\s*([A-Z][a-z]+ \d{1,2}, \d{4})/.exec(html)?.[1];
  const published = Date.parse(release + ' UTC');
  const table = /<table\b[^>]*class="statistics"[^>]*>([\s\S]*?)<\/table>/i.exec(html)?.[1];
  if (!Number.isFinite(published) || !table) return [];
  const cells = row => [...row.matchAll(/<(?:th|td)\b[^>]*>([^<]*)<\/(?:th|td)>/gi)]
    .map(match => match[1].trim());
  const [header, ...rows] = [...table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map(match => cells(match[1]));
  if (header?.[0] !== 'COUNTRY' || header[1] !== 'CURRENCY' || header.length !== 7) return [];
  const year = new Date(published).getUTCFullYear();
  const dates = header.slice(2).map(label => {
    if (!/^[A-Za-z]+\.? \d{1,2}$/.test(label)) return NaN;
    const observation = Date.parse(label + ' ' + year + ' UTC');
    return observation > published ? Date.parse(label + ' ' + (year - 1) + ' UTC') : observation;
  });
  if (dates.some((date, index) => !Number.isFinite(date) || date >= published || date < published - 14 * dayMs ||
      (index && date - dates[index - 1] !== dayMs))) return [];
  const markets = new Map(rows.map(row => [row[0], row.slice(2)]));
  const yuan = markets.get(fedMarkets.USD);
  if (!yuan) return [];
  return dates.flatMap((date, index) => {
    const cny = Number(yuan[index]);
    if (!valid(cny)) return [];
    return Object.entries(fedMarkets).flatMap(([currency, country]) => {
      const value = Number(markets.get(country)?.[index]);
      const rate = currency === 'USD' ? cny : series[currency][1] ? cny * value : cny / value;
      return valid(value) && valid(rate) ? [{ currency, date: new Date(date).toISOString().slice(0, 10), rate, source: 'fed-h10-weekly' }] : [];
    });
  });
}

export async function fetchHistoricalFxRows(request, needed, quote, now) {
  const ids = Object.values(series).map(([id]) => id).join(',');
  const dates = needed.map(entry => entry.date.slice(0, 10)).sort();
  const today = Date.parse(new Date(now + 8 * 3600000).toISOString().slice(0, 10));
  const latest = Math.min(today, Date.parse(dates.at(-1)));
  const from = Number.isFinite(latest) ? new Date(latest - 28 * dayMs).toISOString().slice(0, 10) : '';
  const hasEarlierGap = needed.some(entry => {
    const date = entry.date.slice(0, 10);
    return date < from && !quote(entry.currency, date);
  });
  const since = from && !hasEarlierGap ? from : '';
  const url = 'https://fred.stlouisfed.org/graph/fredgraph.csv?id=' + ids + (since ? '&cosd=' + since : '');
  let rows = [];
  try {
    rows = parseHistoricalFx(await request(url, { json: false, timeoutMs: 12000, retries: 0 }));
    if (since) rows = rows.filter(row => row.date >= since);
  } catch { /* The official weekly release can still supply recent quotes. */ }
  const latestByCurrency = new Map();
  for (const row of rows) if (row.date > (latestByCurrency.get(row.currency) || '')) latestByCurrency.set(row.currency, row.date);
  const needsWeekly = needed.some(entry => {
    const date = entry.date.slice(0, 10), stamp = Date.parse(date);
    const observed = [quote(entry.currency, date)?.date, latestByCurrency.get(entry.currency)]
      .filter(value => value && value <= date).sort().at(-1);
    return stamp >= today - 28 * dayMs && stamp <= today && (!observed || stamp - Date.parse(observed) > 7 * dayMs);
  });
  if (needsWeekly) {
    try {
      const weekly = parseFedWeeklyFx(await request('https://www.federalreserve.gov/releases/h10/current/',
        { json: false, timeoutMs: 5000, retries: 0 }));
      rows.push(...weekly.filter(row => row.date > (latestByCurrency.get(row.currency) || '')));
    } catch { /* Existing historical observations remain usable. */ }
  }
  return rows;
}
export function parseHistoricalFx(csv) {
  const lines=String(csv).trim().split(/\r?\n/),header=lines.shift().split(','),rows=[];
  for(const line of lines) {
    const cells=line.split(','),date=cells[0],cny=Number(cells[header.indexOf('DEXCHUS')]);if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!valid(cny))continue;
    for(const [currency,[id,inverse]] of Object.entries(series)) {
      const n=Number(cells[header.indexOf(id)]);if(!valid(n))continue;const rate=currency==='USD'?cny:inverse?cny*n:cny/n;
      if(valid(rate))rows.push({currency,date,rate,source:'fred-h10'});
    }
  }
  return rows;
}
export function createHistoricalFx(db,{request=fetchQuoteResource,clock=Date.now}={}) {
  db.exec(`CREATE TABLE IF NOT EXISTS bookkeeping_fx_history(currency TEXT NOT NULL,date TEXT NOT NULL,rate REAL NOT NULL,source TEXT NOT NULL,PRIMARY KEY(currency,date));CREATE TABLE IF NOT EXISTS bookkeeping_fx_history_meta(key TEXT PRIMARY KEY,updated_at INTEGER NOT NULL);`);
  let pending=null,lastAttempt=0;
  const lookup=db.prepare('SELECT * FROM bookkeeping_fx_history WHERE currency=? AND date<=? AND date>=? ORDER BY date DESC LIMIT 1');
  function quote(currency,date) {
    if(currency==='CNY')return {rate:1,date,source:'fixed'};
    const before=new Date(date+'T12:00:00Z');if(!Number.isFinite(before.getTime()))return null;before.setUTCDate(before.getUTCDate()-14);
    return lookup.get(currency,date,before.toISOString().slice(0,10))||null;
  }
  async function ensure(entries) {
    const needed=entries.filter(e=>e.currency!=='CNY');if(!needed.length)return;
    const meta=db.prepare("SELECT updated_at FROM bookkeeping_fx_history_meta WHERE key='h10'").get();
    if(needed.every(e=>quote(e.currency,e.date.slice(0,10))) && meta && clock()-meta.updated_at<21600000)return;
    if(pending)return pending;if(clock()-lastAttempt<60000)return;lastAttempt=clock();
    pending=(async()=>{
      try {
        const rows=await fetchHistoricalFxRows(request,needed,quote,clock());if(!rows.length)throw new Error('没有历史汇率数据');
        db.transaction(()=>{const save=db.prepare('INSERT INTO bookkeeping_fx_history VALUES(?,?,?,?) ON CONFLICT(currency,date) DO UPDATE SET rate=excluded.rate,source=excluded.source');for(const r of rows)save.run(r.currency,r.date,r.rate,r.source);db.prepare("INSERT INTO bookkeeping_fx_history_meta VALUES('h10',?) ON CONFLICT(key) DO UPDATE SET updated_at=excluded.updated_at").run(clock());})();
      }catch { /* Missing history remains explicit; current quotes are never used as historical rates. */ }
    })();try{await pending;}finally{pending=null;}
  }
  function enrich(e) {
    const q=quote(e.currency,e.date.slice(0,10));
    return {...e,cnyAmount:q?Math.round(e.amount*q.rate*100)/100:null,cnyFee:q?Math.round((e.fee||0)*q.rate*100)/100:null,historicalRate:q?.rate||null,rateDate:q?.date||null,rateSource:q?.source||null,fxMissing:!q};
  }
  return {ensure,quote,enrich};
}
let instance,instanceDb;
export function historicalFx(db) {if(instanceDb!==db){instance=createHistoricalFx(db);instanceDb=db;}return instance;}
