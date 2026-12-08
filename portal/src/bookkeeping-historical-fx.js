import { fetchQuoteResource } from '../../shared/quote-network.js';
import { FED_H10_SERIES as series, parseFedWeeklyFx } from '../../shared/fed-h10-weekly.js';
export { parseFedWeeklyFx };
const dayMs = 86400000;
const valid=n=>Number.isFinite(n)&&n>0&&n<1e6;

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
