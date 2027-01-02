import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { shoppingConfig, createShoppingStore, lowListings, sourceLimit, ShoppingMonitor } from './torn-shopping-monitor.js';
import { Readable } from 'node:stream';
import { canTornShopping, createTornShoppingService } from './torn-shopping.js';

test('shopping round intervals accept 1–9 seconds and retain validation', () => {
  for (const intervalSeconds of [1, 2, 9, 10, 3600]) assert.equal(shoppingConfig({ intervalSeconds }).intervalSeconds, intervalSeconds);
  for (const intervalSeconds of [0, -1, 1.5, 3601]) assert.throws(() => shoppingConfig({ intervalSeconds }), /1–3600/);
});
test('shopping thresholds are independent, validated and saved per user', () => {
  const db = new Database(':memory:'); const store = createShoppingStore(db);
  try {
    store.save('a', { apiKey: '1234567890abcdef', items: [{ id: 1, market: 100, bazaar: 80 }] });
    assert.equal(store.get('a').config.items[0].bazaar, 80); assert.equal(store.get('b').config.items.length, 0);
    assert.equal(shoppingConfig({ items: [{ id: 1, market: '', bazaar: 10 }] }).items[0].market, null);
    const bare = shoppingConfig({ items: [{ id: 1 }] }).items[0];
    assert.equal(bare.marketEnabled, false); assert.equal(bare.bazaarEnabled, false);
    for (const input of [{ items: [{ id: 1, market: -1 }] }, { items: [{ id: 1, market: 1 }, { id: 1, bazaar: 2 }] }]) assert.throws(() => shoppingConfig(input));
    assert.equal(canTornShopping({ userId: 'a', isGuest: true, permissions: ['*'] }, 'control:edit'), false);
    const rows = [{ price: 80, amount: 2 }, { price: 100, amount: 3 }, { price: 101, amount: 1 }];
    assert.equal(lowListings(rows, 'market', 100, { id: 1, name: 'Test' }).length, 2);
    assert.equal(lowListings([{ price: 80, quantity: 1, player_id: 123, last_checked: 1798114457 }], 'bazaar', 80, { id: 553 })[0].link, 'https://www.torn.com/bazaar.php?userId=123&itemId=553&v=1798114457&price=80&highlight=1#/');
    assert.equal(lowListings([{ price: 80, quantity: 1, player_id: 123, content_updated: 1798114456 }], 'bazaar', 80, { id: 1 })[0].link, 'https://www.torn.com/bazaar.php?userId=123&itemId=1&v=1798114456&price=80&highlight=1#/');
    assert.match(lowListings([{ price: 80, quantity: 1, player_id: 123 }], 'bazaar', 80, { id: 1 })[0].link, /\?userId=123&itemId=1&v=0&price=80&highlight=1#\/$/);
  } finally { db.close(); }
});
test('shopping market percent, minimum quantity and source toggles are validated and applied', () => {
  const config = shoppingConfig({ items: [{ id: 1, name: 'Deal', market: '', bazaar: '', marketEnabled: true, bazaarEnabled: false, marketPercent: 80, minQuantity: 3, marketPrice: 200 }] });
  assert.deepEqual({ marketEnabled: config.items[0].marketEnabled, bazaarEnabled: config.items[0].bazaarEnabled, marketPercent: config.items[0].marketPercent, minQuantity: config.items[0].minQuantity, marketPrice: config.items[0].marketPrice }, { marketEnabled: true, bazaarEnabled: false, marketPercent: 80, minQuantity: 3, marketPrice: 200 });
  assert.equal(shoppingConfig({ items: [{ id: 1, marketEnabled: true, bazaarEnabled: false, marketPercent: 120, marketPrice: 200 }] }).items[0].marketPercent, 120);
  const migrated = shoppingConfig({ items: [{ id: 1, marketEnabled: true, bazaarEnabled: false, belowPercent: 10, marketPrice: 200 }] }).items[0];
  assert.equal(migrated.marketPercent, 90);
  const legacy = shoppingConfig({ items: [{ id: 2, bazaar: 50 }] }).items[0];
  assert.equal(legacy.marketEnabled, false); assert.equal(legacy.bazaarEnabled, true); assert.equal(legacy.minQuantity, 1); assert.equal(legacy.marketPercent, null);
  for (const input of [
    { items: [{ id: 1, marketEnabled: true, bazaarEnabled: false }] },
    { items: [{ id: 1, marketEnabled: true, marketPercent: 90 }] },
    { items: [{ id: 1, marketEnabled: true, market: 100, marketPercent: 0, marketPrice: 100 }] },
    { items: [{ id: 1, marketEnabled: true, market: 100, marketPercent: 10001, marketPrice: 100 }] },
    { items: [{ id: 1, marketEnabled: true, market: 100, marketPercent: 1.5, marketPrice: 100 }] },
    { items: [{ id: 1, marketEnabled: true, market: 100, minQuantity: 0 }] },
  ]) assert.throws(() => shoppingConfig(input));
  const disabled = shoppingConfig({ items: [{ id: 1, marketEnabled: false, bazaarEnabled: false, market: 100 }] }).items[0];
  assert.equal(disabled.marketEnabled, false); assert.equal(disabled.bazaarEnabled, false); assert.equal(disabled.market, 100);
  assert.equal(sourceLimit({ marketPercent: 80 }, 'bazaar', 200), 160);
  assert.equal(sourceLimit({ marketPercent: 120 }, 'bazaar', 200), 240);
  assert.equal(sourceLimit({ belowPercent: 10 }, 'bazaar', 200), 180);
  assert.equal(sourceLimit({ market: 150, marketPercent: 90 }, 'market', 200), 150);
  assert.equal(sourceLimit({ market: 250, marketPercent: 90 }, 'market', 200), 180);
  const rows = [{ price: 180, amount: 2 }, { price: 170, amount: 1 }, { price: 181, amount: 5 }];
  assert.deepEqual(lowListings(rows, 'market', 180, { id: 1, name: 'Deal', minQuantity: 2 }).map(row => row.price), [180]);
});
test('shopping monitor applies live market price, percent threshold and minimum quantity per source', async () => {
  const db = new Database(':memory:'), store = createShoppingStore(db), sent = [];
  store.save('p', { apiKey: '1234567890abcdef', items: [
    { id: 2, name: 'Bat', marketEnabled: false, bazaarEnabled: true, marketPercent: 90, minQuantity: 2, marketPrice: 100 },
    { id: 3, name: 'Crowbar', marketEnabled: true, bazaarEnabled: false, marketPercent: 125, minQuantity: 2, marketPrice: 100 },
  ] });
  const bazaar = Object.assign([
    { price: 89, quantity: 2, player_id: 11 },
    { price: 70, quantity: 1, player_id: 12 },
    { price: 95, quantity: 5, player_id: 13 },
  ], { marketPrice: 100 });
  let requested = 0, passedMinQty = 0;
  const monitor = new ShoppingMonitor({ uid: 'p', store,
    request: async () => { requested++; return { itemmarket: { listings: [{ price: 125, amount: 2 }, { price: 126, amount: 2 }, { price: 80, amount: 1 }] } }; },
    bazaar: async (id, signal, minQty) => { passedMinQty = minQty; return bazaar; },
    notify: async row => sent.push(row), schedule: () => 1, cancel: () => {} });
  try {
    monitor.start(); await monitor.promise;
    assert.equal(passedMinQty, 2);
    assert.deepEqual(sent.map(row => [row.itemId, row.source, row.price]), [[2, 'bazaar', 89], [3, 'market', 125]]);
    bazaar.marketPrice = 200;
    await monitor.scan();
    assert.deepEqual(sent.map(row => [row.itemId, row.source, row.price, row.quantity]), [[2, 'bazaar', 89, 2], [3, 'market', 125, 2], [2, 'bazaar', 95, 5]]);
    assert.equal(requested, 2);
  } finally { monitor.stop(); db.close(); }
});
test('shopping alerts link both sources and persist dedup across restart without real delivery', async () => {
  const db = new Database(':memory:'), store = createShoppingStore(db), sent = [];
  store.save('a', { apiKey: '1234567890abcdef', items: [{ id: 1, name: 'Test', market: 100, bazaar: 80 }] });
  let price = 100;
  const monitor = new ShoppingMonitor({ uid: 'a', store, request: async () => ({ itemmarket: { listings: [{ price, amount: 3 }] } }), bazaar: async () => [{ price: 80, quantity: 2, player_id: 123 }], notify: async row => sent.push(row), schedule: () => 1, cancel: () => {} });
  try {
    monitor.start(); await monitor.promise; assert.equal(sent.length, 2);
    assert.ok(sent.every(row => row.link.startsWith('https://www.torn.com/')));
    await monitor.scan(); assert.equal(sent.length, 2);
    monitor.stop(); monitor.start(); await monitor.promise; assert.equal(sent.length, 2);
    price = 99; await monitor.scan(); assert.equal(sent.length, 3);
    store.clear('a'); await monitor.scan(); assert.equal(sent.length, 3);
  } finally { monitor.stop(); db.close(); }
});

test('shopping API strips keys and rejects guest writes and foreign origins', async () => {
  const db = new Database(':memory:'), store = createShoppingStore(db); store.save('a', { apiKey: '1234567890abcdef' });
  const service = createTornShoppingService({ store });
  const call = async (route, method='GET', guest=false, origin) => {
    const req=Readable.from([Buffer.from('{}')]);req.method=method;req.headers={host:'test',...(origin?{origin}:{})};let result;
    await service.handle(req,{setHeader(){}},new URL('http://test/api/torn-shopping/'+route),{userId:'a',isGuest:guest,permissions:['*']},(_,status,data)=>{result={status,data};});return result;
  };
  try { const state=await call('state');assert.equal(state.status,200);assert.ok(!JSON.stringify(state).includes('1234567890abcdef'));assert.ok(!('apiKeys' in state.data.config));assert.equal((await call('config','POST',true)).status,403);assert.equal((await call('config','POST',false,'https://evil.test')).status,403); } finally {db.close();}
});

test('item catalog requires its own permission, normalizes data and isolates cache by user and keys', async () => {
  const db=new Database(':memory:'),store=createShoppingStore(db);store.save('a',{apiKey:'1234567890abcdef'});store.save('b',{apiKey:'abcdef1234567890'});let calls=0;
  const service=createTornShoppingService({store,request:async(path,key)=>{assert.equal(path,'torn/items');calls++;return {items:{1:{name:key==='1234567890abcdef'?'First':'Second',value:{market_price:321}}}};}});
  const call=async(uid='a',permissions=['*'])=>{const req=Readable.from([]);req.method='GET';req.headers={host:'test'};let result;await service.handle(req,{setHeader(){}},new URL('http://test/api/torn-shopping/items'),{userId:uid,permissions},(_,status,data)=>{result={status,data};});return result;};
  try{
    assert.equal((await call('a',['torn-shopping:view','torn-shopping:config:edit'])).status,403);assert.equal(calls,0);
    const first=await call();assert.equal(first.data.items[0].id,1);assert.equal(first.data.items[0].name,'First');assert.equal(first.data.items[0].marketPrice,321);assert.equal(calls,1);
    await call();assert.equal(calls,1);assert.equal((await call('b')).data.items[0].name,'Second');assert.equal(calls,2);
    store.save('a',{apiKey:'abcdef1234567890'});assert.equal((await call()).data.items[0].name,'Second');assert.equal(calls,3);
    assert.equal((await call('c')).status,400);
  }finally{db.close();}
});

test('shopping config save fills missing market price from catalog for percent rules', async () => {
  const db=new Database(':memory:'),store=createShoppingStore(db);store.save('a',{apiKey:'1234567890abcdef',items:[{id:5,name:'Thing',market:300}]});
  let calls=0;
  const service=createTornShoppingService({store,request:async(path,key)=>{calls++;assert.equal(path,'torn/items');return {items:{5:{name:'Thing',value:{market_price:250}}}};}});
  const call=async(body)=>{const req=Readable.from([Buffer.from(JSON.stringify(body))]);req.method='POST';req.headers={host:'test'};let result;await service.handle(req,{setHeader(){}},new URL('http://test/api/torn-shopping/config'),{userId:'a',permissions:['*']},(_,status,data)=>{result={status,data};});return result;};
  try{
    const saved=await call({items:[{id:5,name:'Thing',marketEnabled:true,bazaarEnabled:false,market:'',marketPercent:90,minQuantity:1}]});
    assert.equal(saved.status,200);assert.equal(calls,1);
    const item=store.get('a').config.items[0];assert.equal(item.marketPrice,250);assert.equal(item.marketPercent,90);assert.equal(item.market, null);
    const bad=await call({items:[{id:5,name:'Thing',marketEnabled:true,bazaarEnabled:false,market:'',marketPercent:90,marketPrice:''}]});
    assert.equal(calls,1);assert.equal(bad.status,200);
  }finally{db.close();}
});

test('shopping catalog cache expires hourly and monitor refreshes saved market prices', async () => {
  const db = new Database(':memory:'), store = createShoppingStore(db);
  const realNow = Date.now; let now = realNow();
  Date.now = () => now;
  try {
    store.save('a', { apiKey: '1234567890abcdef', intervalSeconds: 3600, items: [{ id: 5, name: 'Thing', marketEnabled: true, bazaarEnabled: false, market: '', marketPercent: 90, minQuantity: 1, marketPrice: 100 }] });
    let catalogCalls = 0, marketPrice = 250, listings = [{ price: 225, amount: 2 }];
    const service = createTornShoppingService({ store,
      request: async path => {
        if (path === 'torn/items') { catalogCalls++; return { items: { 5: { name: 'Thing', value: { market_price: marketPrice } } } }; }
        if (path.startsWith('market/')) return { itemmarket: { listings } };
        throw new Error('unexpected ' + path);
      },
      monitorOptions: { schedule: () => 1, cancel: () => {} } });
    const post = async route => { const req = Readable.from([]); req.method = 'POST'; req.headers = { host: 'test' }; let status; await service.handle(req, { setHeader() {} }, new URL('http://test/api/torn-shopping/' + route), { userId: 'a', permissions: ['*'] }, (_, s) => { status = s; }); return status; };
    assert.equal(await post('start'), 200);
    const monitor = service.monitors.get('a');
    await monitor.promise;
    assert.equal(catalogCalls, 1);
    assert.equal(store.get('a').config.items[0].marketPrice, 250);
    assert.equal(monitor.state.rows[0].matches, 1);
    await monitor.scan();
    assert.equal(catalogCalls, 1);
    now += 3600000 + 1; marketPrice = 300; listings = [{ price: 260, amount: 2 }];
    await monitor.scan();
    assert.equal(catalogCalls, 2);
    assert.equal(store.get('a').config.items[0].marketPrice, 300);
    assert.equal(monitor.state.rows[0].matches, 1);
    const getState = async () => { const req = Readable.from([]); req.method = 'GET'; req.headers = { host: 'test' }; let body; await service.handle(req, { setHeader() {} }, new URL('http://test/api/torn-shopping/state'), { userId: 'a', permissions: ['*'] }, (_, s, d) => { body = d; }); return body; };
    assert.equal((await getState()).config.items[0].marketPrice, 300);
    // Stale catalog is also refreshed in the background while the page polls state, even with monitoring stopped.
    monitor.stop();
    now += 3600000 + 1; marketPrice = 320;
    assert.equal((await getState()).config.items[0].marketPrice, 300);
    for (let i = 0; i < 20 && store.get('a').config.items[0].marketPrice !== 320; i++) await new Promise(r => setImmediate(r));
    assert.equal(catalogCalls, 3);
    assert.equal(store.get('a').config.items[0].marketPrice, 320);
  } finally { Date.now = realNow; db.close(); }
});

test('shopping sends each low listing immediately and flags repeated bazaar sellers', async () => {
  const db = new Database(':memory:'), store = createShoppingStore(db), sent = [];
  store.save('a', { apiKey: '1234567890abcdef', items: [
    { id: 1, name: 'First', marketEnabled: false, bazaarEnabled: true, bazaar: 100, minQuantity: 1 },
    { id: 2, name: 'Second', marketEnabled: false, bazaarEnabled: true, bazaar: 100, minQuantity: 1 },
    { id: 3, name: 'Third', marketEnabled: false, bazaarEnabled: true, bazaar: 100, minQuantity: 1 },
  ] });
  const monitor = new ShoppingMonitor({ uid: 'a', store,
    request: async () => ({}),
    bazaar: async id => id === 1 ? [{ price: 90, quantity: 2, player_id: 777, last_checked: 111 }, { price: 95, quantity: 1, player_id: 888, last_checked: 112 }]
      : id === 2 ? [{ price: 80, quantity: 3, player_id: 777, last_checked: 113 }]
      : [{ price: 70, quantity: 1, player_id: 999, last_checked: 114 }],
    notify: async row => { assert.equal(monitor.state.rounds, 0); sent.push(row); }, schedule: () => 1, cancel: () => {} });
  try {
    monitor.start(); await monitor.promise;
    assert.equal(sent.length, 4);
    assert.ok(sent.every(row => !Array.isArray(row.rows)));
    assert.deepEqual(sent.map(row => [row.itemId, row.seller, row.price]), [[1, 777, 90], [1, 888, 95], [2, 777, 80], [3, 999, 70]]);
    assert.deepEqual(sent.map(row => row.sameSellerCount || null), [null, null, 2, null]);
    assert.ok(store.get('a').history.every(row => !('sameSellerCount' in row)));
    await monitor.scan();
    assert.equal(sent.length, 4);
  } finally { monitor.stop(); db.close(); }
});
