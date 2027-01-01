import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { Readable } from 'node:stream';
import { companyRules, companySignals, createCompanyAlertsStore, CompanyAlertsMonitor } from './torn-company-alerts-monitor.js';
import { createCompanyAlertsService } from './torn-company-alerts.js';
const profile = { id: 1, name: 'Company', rating: 9, trains: 12, upgrades: { storage_capacity: 1000 } }, key = '1234567890abcdef';
const now = Date.parse('2026-11-05T17:00:00Z') / 1000;
test('rules independently validate thresholds and preserve other tabs',()=>{
 const r=companyRules({salary:{enabled:true,days:5}});assert.equal(r.salary.days,5);assert.equal(r.training.hours,2);
 for(const x of [{salary:{days:-1}},{training:{hours:25}},{stock:{low:95,high:5}},{stock:{low:''}},{leaving:{enabled:'yes'}}])assert.throws(()=>companyRules(x));
 assert.equal(companyRules({leaving:{enabled:true}}).leaving.enabled,true);
 assert.deepEqual(companyRules({leaving:{enabled:true}}).stock,{enabled:false,low:5,high:95});
});
test('salary uses exact last action timestamp, ignores missing/future time, and links the employee',()=>{
 const data={profile,employees:[{id:5,name:'Offline',last_action:{timestamp:now-4*86400}},{id:6,last_action:{timestamp:now-3*86400}},{id:7,last_action:{timestamp:now+1}},{id:8}]};
 const rows=companySignals('salary',{days:3},data,now);assert.equal(rows.length,1);assert.equal(rows[0].employeeId,5);assert.match(rows[0].message,/XID=5/);
});
test('training warns only within lead window and only when projected total exceeds 20',()=>{
 const r=companySignals('training',{hours:2},{profile},now);assert.equal(r.length,1);assert.equal(r[0].overflow,1);assert.equal(r[0].settlement,now+3600);
 assert.equal(r[0].link,'https://www.torn.com/joblist.php#/p=corpinfo&ID=1');
 assert.equal(companySignals('training',{hours:.5},{profile},now).length,0);
 assert.equal(companySignals('training',{hours:2},{profile:{...profile,trains:11}},now).length,0);
 assert.equal(companySignals('training',{hours:2},{profile},now+3600).length,0,'18:00 starts next settlement day');
 assert.equal(companySignals('training',{hours:24},{profile},now+3600)[0].settlement,now+3600+86400);
 assert.throws(()=>companySignals('training',{hours:2},{profile:{...profile,trains:null}},now));
});
test('stock uses sum of current stock divided by capacity, strict boundaries, and no on-order stock',()=>{
 const run=n=>companySignals('stock',{low:5,high:95},{profile,stock:[{in_stock:n,on_order:10000}]},now);
 assert.equal(run(950).length,0);assert.equal(run(50).length,0);assert.equal(run(951)[0].side,'high');assert.equal(run(49)[0].side,'low');
 assert.equal(companySignals('stock',{low:5,high:95},{profile,stock:[]},now).length,0);
 assert.throws(()=>companySignals('stock',{low:5,high:95},{profile:{...profile,upgrades:{}},stock:[{in_stock:2}]},now));
});
test('per-user durable dedup suppresses replay; stock alerts repeat once per Beijing day',()=>{
 const db=new Database(':memory:'),s=createCompanyAlertsStore(db),w={id:'w',label:'Director'};
 const at=Date.UTC(2026,10,5,1,0,0)/1000; // 2026-11-05 09:00 Beijing
 try{
  const row={key:'salary:1:5:123',message:'offline'};
  assert.equal(s.commit('a','w:salary',[row],'salary',w,at).length,1);
  s.commit('a','w:salary',[],'salary',w,at);
  assert.equal(createCompanyAlertsStore(db).commit('a','w:salary',[row],'salary',w,at).length,0);
  assert.equal(s.get('b').history.length,0);
  const stockAt = t => companySignals('stock',{low:5,high:95},{profile,stock:[{in_stock:990}]},t)[0];
  const day1 = stockAt(at);
  assert.equal(day1.key,'stock:1:high:2026-11-05');
  assert.equal(s.commit('a','w:stock',[day1],'stock',w,at).length,1);
  assert.equal(s.commit('a','w:stock',[day1],'stock',w,at).length,0);
  s.commit('a','w:stock',[],'stock',w,at);
  assert.equal(s.commit('a','w:stock',[day1],'stock',w,at).length,0);
  const boundary = Date.UTC(2026,10,5,15,59,59)/1000; // 23:59:59 Beijing
  assert.equal(stockAt(boundary).key,'stock:1:high:2026-11-05');
  assert.equal(stockAt(boundary+1).key,'stock:1:high:2026-11-06');
  const day2 = stockAt(boundary+1);
  assert.equal(s.commit('a','w:stock',[day2],'stock',w,boundary+1).length,1);
  assert.equal(s.commit('a','w:stock',[day2],'stock',w,boundary+1).length,0);
  const low = companySignals('stock',{low:5,high:95},{profile,stock:[{in_stock:10}]},at)[0];
  assert.equal(low.key,'stock:1:low:2026-11-05');
  assert.equal(s.commit('a','w:stock',[low],'stock',w,at).length,1);
 }finally{db.close();}
});
test('monitor reuses one profile, uses shared request scope, persists before notify and never replays failures',async()=>{
 const db=new Database(':memory:'),store=createCompanyAlertsStore(db),sent=[],calls=[];
 store.save('a',{rules:companyRules({salary:{enabled:true},training:{enabled:true},stock:{enabled:true}}),watchers:[{id:'w',label:'Director',apiKey:key}],intervalSeconds:60});
 const m=new CompanyAlertsMonitor({uid:'a',store,now:()=>now,request:async(p,k,signal,policy)=>{calls.push(p);assert.equal(policy.scope,'company-alerts:a');assert.equal(k,key);return p.endsWith('profile')?{profile}:p.endsWith('employees')?{employees:[{id:5,name:'Worker',last_action:{timestamp:now-4*86400}}]}:{stock:[{in_stock:990}]};},notify:async r=>{assert.ok(store.get('a').history.find(h=>h.key===r.key));sent.push(r);throw Error('failure');},schedule:()=>1,cancel() {}});
 try{m.start();await m.promise;assert.equal(sent.length,3);assert.equal(calls.filter(p=>p.endsWith('profile')).length,1);await m.scan();assert.equal(sent.length,3);assert.match(m.state.notificationError,/投递失败/);}finally{m.stop();db.close();}
});
test('API hides keys, checks each tab and rejects guest, unauthorized writes and cross-origin',async()=>{
 const db=new Database(':memory:'),store=createCompanyAlertsStore(db),svc=createCompanyAlertsService({store,roster:()=>[{id:'w',label:'Director',apiKey:key}],authorize:()=>true,notify:async()=>({sent:1})});
 const call=async(path,method='GET',body,permissions=['*'],isGuest=false,origin)=>{const req=Readable.from(body?[Buffer.from(JSON.stringify(body))]:[]);req.method=method;req.headers={host:'test',...(origin?{origin}:{})};let result;await svc.handle(req,{setHeader(){}},new URL('http://test/api/torn-company-alerts/'+path),{userId:'a',permissions,isGuest},(_,status,data)=>result={status,data});return result;};
 try{assert.equal((await call('config','POST',{watcherIds:['w'],rules:{training:{enabled:true}}})).status,200);const d=await call('state');assert.equal(d.status,200);assert.ok(!JSON.stringify(d).includes(key));assert.equal(d.data.config.rules.training.enabled,true);
 assert.equal((await call('salary/notifications','PUT',{watcherId:'unknown',settings:{qq:{enabled:false},slack:{enabled:false},targets:[]}})).status,400);
 assert.equal((await call('config','POST',{},['*'],true)).status,403);
 assert.equal((await call('training/notifications','PUT',{},['torn-company-alerts:view','torn-company-alerts:training:view'])).status,403);
 assert.equal((await call('config','POST',{rules:{stock:{enabled:true}}},['torn-company-alerts:view','torn-company-alerts:config:edit'])).status,403);
 assert.equal((await call('config','POST',{},['*'],false,'https://evil.test')).status,403);
 }finally{db.close();}
});

test('notification destinations are isolated by user, event and watcher while legacy defaults survive',()=>{
 const db=new Database(':memory:'),store=createCompanyAlertsStore(db);
 const setting=id=>({qq:{enabled:true},slack:{enabled:false},targets:[{type:'private',userId:id}]});
 try{store.saveNotify('a','salary',setting('123456'));store.saveNotify('a','salary',setting('222222'),'w1');store.saveNotify('a','salary',setting('333333'),'w2');
 assert.equal(store.getNotify('a','salary','w1').targets[0].userId,'222222');assert.equal(store.getNotify('a','salary','w2').targets[0].userId,'333333');assert.equal(store.getNotify('a','salary','new').targets[0].userId,'123456');assert.equal(store.getNotify('b','salary','w1').qq.enabled,false);assert.equal(store.getNotify('a','stock','w1').qq.enabled,false);
 store.saveNotify('a','salary',setting('444444'));assert.equal(store.getNotify('a','salary','w1').targets[0].userId,'222222');assert.equal(createCompanyAlertsStore(db).getNotify('a','salary','w2').targets[0].userId,'333333');
 }finally{db.close();}
});

test('salary recovery uses the persisted offline wage and only reminds once when activity resumes at a changed wage', () => {
  const db = new Database(':memory:');
  const watcher = { id: 'w', label: 'Director' };
  const oldAction = now - 4 * 86400;
  let store = createCompanyAlertsStore(db);
  const scan = (at, employees, company = profile) => {
    const data = { profile: company, employees };
    return store.commit('a', 'w:salary', companySignals('salary', { days: 3 }, data, at), 'salary', watcher, at, data);
  };
  const employee = (id, wage, timestamp = oldAction, joined_at = oldAction - 1) =>
    ({ id, name: 'Employee ' + id, wage, last_action: { timestamp }, joined_at });
  try {
    assert.equal(scan(now, [employee(1, 100), employee(2, 100), employee(3, undefined), employee(4, 100), employee(5, 100)]).length, 5);
    const reduced = [employee(1, 0), employee(2, 100), employee(3, 0), employee(4, 200), employee(5, 0)];
    assert.deepEqual(scan(now + 60, reduced), []);
    store = createCompanyAlertsStore(db);
    const active = reduced.map(e => employee(e.id, e.wage, now + 90, e.id === 5 ? now + 90 : e.joined_at));
    const rows = scan(now + 120, active);
    assert.deepEqual(rows.map(row => row.employeeId), [1, 4]);
    assert.equal(rows[1].wage, 200);
    assert.equal(rows[0].previousWage, 100);
    assert.equal(rows[0].wage, 0);
    assert.equal(rows[0].watcherId, 'w');
    assert.match(rows[0].message, /恢复原工资/);
    assert.deepEqual(scan(now + 180, active), []);
  } finally {
    db.close();
  }
});

test('leaving detects voluntary departures and firings, extracts profile links and ignores other news', () => {
  const ts = Date.parse('2026-12-29T00:10:36+08:00') / 1000;
  const news = [
    { id: 'n1', timestamp: ts, text: 'Mill Operator <a href = http://www.torn.com/profiles.php?XID=2426609>Ryengiel_</a> has left the company' },
    { id: 'n2', timestamp: ts - 60, text: 'Safety Inspector <a href = http://www.torn.com/profiles.php?XID=2954918>Jigs123</a> has been fired from the company: afk' },
    { id: 'n3', timestamp: ts - 120, text: '<a href = http://www.torn.com/profiles.php?XID=1>Someone</a> has applied to join the company' },
    { id: 'n4', timestamp: ts + 10, text: 'Future <a href = http://www.torn.com/profiles.php?XID=2>Guy</a> has left the company' },
    { id: 'n5', text: 'Missing timestamp has left the company' }
  ];
  const rows = companySignals('leaving', { enabled: true }, { profile, news }, ts);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].key, 'leaving:1:n1');
  assert.equal(rows[0].employeeName, 'Ryengiel_');
  assert.equal(rows[0].position, 'Mill Operator');
  assert.equal(rows[0].fired, false);
  assert.match(rows[0].message, /XID=2426609/);
  assert.match(rows[0].message, /2026-12-29 00:10:36/);
  assert.equal(rows[1].employeeName, 'Jigs123');
  assert.equal(rows[1].fired, true);
  assert.equal(rows[1].reason, 'afk');
  assert.match(rows[1].message, /被解雇.*afk/);
  assert.throws(() => companySignals('leaving', { enabled: true }, { profile }, ts), /公司动态/);
});

test('leaving records a first-run baseline and only notifies new departures', () => {
  const db = new Database(':memory:'), store = createCompanyAlertsStore(db), w = { id: 'w', label: 'Director' };
  const ts = Date.parse('2026-12-29T00:10:36+08:00') / 1000;
  const row = text => ({ key: 'leaving:1:' + text, message: text });
  try {
    assert.deepEqual(store.commit('a', 'w:leaving', [row('old')], 'leaving', w, ts), []);
    assert.equal(store.get('a').history.length, 0);
    assert.equal(store.commit('a', 'w:leaving', [row('old')], 'leaving', w, ts + 60).length, 0);
    assert.equal(store.commit('a', 'w:leaving', [row('old'), row('new')], 'leaving', w, ts + 120).length, 1);
    assert.equal(createCompanyAlertsStore(db).commit('a', 'w:leaving', [row('old'), row('new')], 'leaving', w, ts + 180).length, 0);
    assert.equal(store.get('a').history.length, 1);
  } finally { db.close(); }
});

test('monitor fetches company news for leaving alerts and persists before notify', async () => {
  const db = new Database(':memory:'), store = createCompanyAlertsStore(db), sent = [], calls = [];
  const ts = now - 60;
  store.save('a', { rules: companyRules({ leaving: { enabled: true } }), watchers: [{ id: 'w', label: 'Director', apiKey: key }], intervalSeconds: 60 });
  const news = { n1: { id: 'n1', timestamp: ts, text: 'Mill Operator <a href = http://www.torn.com/profiles.php?XID=2426609>Ryengiel_</a> has left the company' } };
  const request = async (p, k, signal, policy) => { calls.push(p); assert.equal(policy.scope, 'company-alerts:a'); return p.endsWith('profile') ? { profile } : p.endsWith('news') ? { news } : {}; };
  const m = new CompanyAlertsMonitor({ uid: 'a', store, now: () => now, request, notify: async r => { assert.ok(store.get('a').history.find(h => h.key === r.key)); sent.push(r); }, schedule: () => 1, cancel() {} });
  try {
    m.start(); await m.promise;
    assert.equal(calls.filter(p => p.endsWith('news')).length, 1);
    assert.equal(sent.length, 0, 'first scan records baseline only');
    assert.equal(m.state.rows[0].matches, 1);
    news.n2 = { id: 'n2', timestamp: now, text: 'Mill Operator <a href = http://www.torn.com/profiles.php?XID=1>New Guy</a> has left the company' };
    await m.scan();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].employeeName, 'New Guy');
  } finally { m.stop(); db.close(); }
});
