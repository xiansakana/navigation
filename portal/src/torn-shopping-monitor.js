import { setTimeout as delay } from 'node:timers/promises';
let bazaarQueue = Promise.resolve(), lastBazaarAt = 0;
import { ChainMonitor, chainConfig } from './torn-chain-monitor.js';
import { chainNotifySettings, DEFAULT_CHAIN_NOTIFY } from './torn-chain-notifications.js';
const parseMarketPercent = value => {
  if (value === '' || value === null || value === undefined) return null;
  const percent = Number(value);
  if (!Number.isInteger(percent) || percent < 1 || percent > 10000) throw new Error('按市场价百分比须为1–10000的整数');
  return percent;
};
export function marketPercentOf(row) {
  if (!row) return null;
  if ('marketPercent' in row) return parseMarketPercent(row.marketPercent);
  if ('belowPercent' in row) { const legacy = parseMarketPercent(row.belowPercent); return legacy === null ? null : Math.max(1, 100 - legacy); }
  return null;
}
export function shoppingConfig(input, previous = {}) {
  const keys = chainConfig({ ...input, minHits: 0, maxHits: null, intervalSeconds: 60, bonusHits: [], leaderFilter: 'all' }, { ...previous, bonusHits: [], leaderFilter: 'all' });
  const intervalSeconds = Number(input.intervalSeconds ?? previous.intervalSeconds ?? 30);
  if (!Number.isInteger(intervalSeconds) || intervalSeconds < 1 || intervalSeconds > 3600) throw new Error('扫描间隔须为1–3600秒');
  const items = input.items ?? previous.items ?? [];
  if (!Array.isArray(items) || items.length > 100) throw new Error('最多监控100种物品');
  const previousItems = new Map((Array.isArray(previous.items) ? previous.items : []).map(row => [Number(row.id), row]));
  const ids = new Set();
  const normalized = items.map(row => {
    const id = Number(row.id); if (!Number.isSafeInteger(id) || id <= 0 || ids.has(id)) throw new Error('物品ID须为不重复正整数'); ids.add(id);
    const limit = (v, label) => { if (v === '' || v === null || v === undefined) return null; const n = Number(v); if (!Number.isSafeInteger(n) || n <= 0) throw new Error(label + '须为正整数'); return n; };
    const market = limit(row.market, '最高购买价'), bazaar = limit(row.bazaar, '最高购买价');
    const marketEnabled = typeof row.marketEnabled === 'boolean' ? row.marketEnabled : market !== null;
    const bazaarEnabled = typeof row.bazaarEnabled === 'boolean' ? row.bazaarEnabled : bazaar !== null;
    if (!marketEnabled && !bazaarEnabled) throw new Error('至少勾选市场或巴扎');
    const marketPercent = marketPercentOf(row);
    let minQuantity = 1;
    if (!(row.minQuantity === '' || row.minQuantity === null || row.minQuantity === undefined)) {
      minQuantity = Number(row.minQuantity);
      if (!Number.isSafeInteger(minQuantity) || minQuantity <= 0) throw new Error('最小数量须为正整数');
    }
    const savedPrice = previousItems.get(id)?.marketPrice;
    const marketPrice = limit(row.marketPrice === '' || row.marketPrice === null || row.marketPrice === undefined ? savedPrice : row.marketPrice, '市场价');
    if (marketPercent !== null && marketPrice === null) throw new Error('设置按市场价百分比前，请先刷新物品目录以获取市场价');
    const activeMarket = marketEnabled && (market !== null || marketPercent !== null);
    const activeBazaar = bazaarEnabled && (bazaar !== null || marketPercent !== null);
    if (!activeMarket && !activeBazaar) throw new Error('已勾选的来源至少设置最高价或按市场价百分比');
    return { id, name: String(row.name || 'Item #' + id).slice(0, 100), market, bazaar, marketEnabled, bazaarEnabled, marketPercent, minQuantity, marketPrice };
  });
  return { apiKey: keys.apiKey, apiKeys: keys.apiKeys, apiIntervalSeconds: keys.apiIntervalSeconds, intervalSeconds, items: normalized };
}
export function createShoppingStore(db) {
  db.exec("CREATE TABLE IF NOT EXISTS torn_shopping(user_id TEXT PRIMARY KEY, config TEXT NOT NULL, notify TEXT NOT NULL DEFAULT '{}', history TEXT NOT NULL DEFAULT '[]', seen TEXT NOT NULL DEFAULT '[]')");
  const get = uid => { db.prepare('INSERT OR IGNORE INTO torn_shopping(user_id,config,notify) VALUES(?,?,?)').run(uid, JSON.stringify(shoppingConfig({})), JSON.stringify(DEFAULT_CHAIN_NOTIFY)); const row = db.prepare('SELECT * FROM torn_shopping WHERE user_id=?').get(uid); return { config: JSON.parse(row.config), history: JSON.parse(row.history), seen: JSON.parse(row.seen), notify: JSON.parse(row.notify) }; };
  return { get, save(uid, input) { const config = shoppingConfig(input, get(uid).config); db.prepare('UPDATE torn_shopping SET config=? WHERE user_id=?').run(JSON.stringify(config), uid); },
    updatePrices(uid, prices) { const saved = get(uid); const items = saved.config.items.map(item => { const price = Number(prices instanceof Map ? prices.get(Number(item.id)) : prices?.[item.id]); return Number.isSafeInteger(price) && price > 0 ? { ...item, marketPrice: price } : item; }); db.prepare('UPDATE torn_shopping SET config=? WHERE user_id=?').run(JSON.stringify({ ...saved.config, items }), uid); }, getNotify: uid => get(uid).notify, saveNotify(uid, input) { get(uid); db.prepare('UPDATE torn_shopping SET notify=? WHERE user_id=?').run(JSON.stringify(chainNotifySettings(input)), uid); }, clear(uid) { get(uid); db.prepare("UPDATE torn_shopping SET history='[]' WHERE user_id=?").run(uid); },
    record: db.transaction((uid, row) => { const saved = get(uid); const signature = [row.itemId, row.source, row.seller || '', row.price].join(':'); if (saved.seen.includes(signature)) return false; saved.seen.push(signature); saved.history.push(row); db.prepare('UPDATE torn_shopping SET history=?,seen=? WHERE user_id=?').run(JSON.stringify(saved.history.slice(-200)), JSON.stringify(saved.seen.slice(-10000)), uid); return true; }) };
}
export function bazaarListings(id, signal, minQty = 1) {
  const job = bazaarQueue.catch(()=>{}).then(async()=>{
  await delay(Math.max(0,lastBazaarAt + 2000 - Date.now()),undefined,{signal}); signal.throwIfAborted(); lastBazaarAt=Date.now();
  const query = '?limit=100' + (Number.isSafeInteger(minQty) && minQty > 1 ? '&minQty=' + minQty : '');
  const r = await fetch('https://weav3r.dev/api/marketplace/' + id + query, { signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]), redirect: 'error', headers: { Accept: 'application/json' } });
  if (!r.ok) throw new Error('Weav3r HTTP ' + r.status);
  const d = await r.json(); if (!Array.isArray(d.listings)) throw new Error('巴扎数据无效');
  const marketPrice = Number(d.market_price);
  if (Number.isSafeInteger(marketPrice) && marketPrice > 0) Object.defineProperty(d.listings, 'marketPrice', { value: marketPrice });
  return d.listings;
  }); bazaarQueue=job.catch(()=>{}); return job;
}
export function sourceLimit(item, source, marketPrice) {
  const limits = [];
  const absolute = Number(item?.[source]);
  if (Number.isSafeInteger(absolute) && absolute > 0) limits.push(absolute);
  const percent = marketPercentOf(item);
  const price = Number(marketPrice);
  if (Number.isInteger(percent) && percent >= 1 && percent <= 10000 && Number.isSafeInteger(price) && price > 0) limits.push(Math.floor(price * percent / 100));
  return limits.length ? Math.min(...limits) : null;
}
export function lowListings(rows, source, limit, item) {
  if (!Array.isArray(rows)) throw new Error('挂单数据无效');
  const minQuantity = Number.isSafeInteger(Number(item?.minQuantity)) && Number(item.minQuantity) > 1 ? Number(item.minQuantity) : 1;
  return rows.filter(row => Number.isSafeInteger(Number(row.price)) && Number(row.price) > 0 && Number(row.price) <= limit && Number(row.amount ?? row.quantity) >= minQuantity).map(row => {
    const seller = Number(row.player_id), price = Number(row.price);
    if (source === 'bazaar' && (!Number.isSafeInteger(seller) || seller <= 0)) return null;
    const updated = Number(row.last_checked ?? row.content_updated ?? 0), version = Number.isSafeInteger(updated) && updated >= 0 ? updated : 0;
    const link = source === 'bazaar' ? `https://www.torn.com/bazaar.php?userId=${seller}&itemId=${item.id}&v=${version}&price=${price}&highlight=1#/` : 'https://www.torn.com/page.php?sid=ItemMarket#/market/view=search&itemID=' + item.id;
    return { kind: 'shopping', itemId: item.id, name: item.name, source, price, quantity: Number(row.amount ?? row.quantity), seller: source === 'bazaar' ? seller : null, link };
  }).filter(Boolean).sort((a,b) => a.price - b.price).slice(0, 5);
}
export class ShoppingMonitor extends ChainMonitor {
  constructor(options) {
    const request = (path,key,signal,policy) => options.request(path,key,signal,{ ...policy, scope: 'shopping:' + options.uid });
    request.release = () => options.request.release?.('shopping:' + options.uid);
    super({ ...options, request }); this.bazaar = options.bazaar || bazaarListings; this.catalogPrices = options.catalogPrices; this.state.rows = []; }
  start() {
    if (this.running || this.busy) throw new Error('监控正在运行或停止中');
    const begin = authorized => {
      if (!authorized) throw new Error('无权启动');
      const saved = this.store.get(this.uid);
      return saved?.then ? saved.then(data => this.startConfigured(data.config)) : this.startConfigured(saved.config);
    };
    const authorized = this.authorize();
    return authorized?.then ? authorized.then(begin) : begin(authorized);
  }
  startConfigured(config) {
    if (this.running || this.busy) throw new Error('监控正在运行或停止中');
    this.config = config;
    if (!this.config.apiKeys.length || !this.config.items.length) throw new Error('请先保存Key和监控物品');
    this.resetKeys(); this.running = true; this.controller = new AbortController(); this.promise = this.scan();
  }
  async scan() {
    if (!this.running || this.busy) return; this.busy = true; const signal = this.controller.signal;
    const authorized = async () => {
      try { return await this.authorize(); } catch { return false; }
    };
    const check = async () => {
      signal.throwIfAborted();
      if (!this.running || !await authorized()) throw Object.assign(new Error('监控已停止或权限已变更'), { fatal: true });
      signal.throwIfAborted();
    };
    this.state.rows = []; this.state.error = '';
    const pendingNotifications = [], sellerGroups = new Map();
    const notifyRow = async row => {
      try { await this.notify(row); }
      catch { this.state.notificationError = '记录已保存，通知失败，请检查QQ配置（不自动重发）'; }
    };
    const flushNotifications = async () => {
      const groups = pendingNotifications.splice(0);
      sellerGroups.clear();
      for (const group of groups) {
        await notifyRow(group.rows.length === 1 ? group.rows[0] : { kind: 'shopping', seller: group.seller, rows: group.rows });
      }
    };
    try {
      await this.prepareKeys(signal);
      await check();
      let catalogPrices = null;
      if (typeof this.catalogPrices === 'function') {
        try { catalogPrices = await this.catalogPrices(); } catch { catalogPrices = null; }
        await check();
      }
      if (catalogPrices instanceof Map) for (const item of this.config.items) {
        const price = Number(catalogPrices.get(Number(item.id)));
        if (Number.isSafeInteger(price) && price > 0) item.marketPrice = price;
      }
      for (const item of this.config.items) {
        let marketPrice = Number(item.marketPrice) > 0 ? Number(item.marketPrice) : null;
        for (const source of ['market', 'bazaar']) {
          const flag = item[source + 'Enabled'];
          const enabled = typeof flag === 'boolean' ? flag : item[source] !== null;
          const percent = marketPercentOf(item);
          if (!enabled || (item[source] === null && percent == null)) continue;
          await check();
          try {
            let rows;
            if (source === 'market') { const d = await this.api('market/' + item.id + '/itemmarket?limit=100&sort=ASC', signal); rows = d.itemmarket?.listings; }
            else {
              rows = await this.bazaar(item.id, signal, item.minQuantity > 1 ? item.minQuantity : 1);
              const live = Number(rows?.marketPrice);
              if (Number.isSafeInteger(live) && live > 0) marketPrice = live;
            }
            await check();
            const limit = sourceLimit(item, source, marketPrice);
            if (limit === null) { this.state.rows.push({ itemId: item.id, name: item.name, source, error: '缺少市场价，无法计算按市场价百分比的阈值' }); continue; }
            const lows = lowListings(rows, source, limit, item);
            this.state.rows.push({ itemId: item.id, name: item.name, source, matches: lows.length, checkedAt: this.now() });
            for (const row of lows) {
              await check();
              row.detectedAt = this.now();
              if (!await this.store.record(this.uid, row)) continue;
              if (row.source === 'bazaar' && row.seller != null) {
                const key = String(row.seller);
                let group = sellerGroups.get(key);
                if (!group) { group = { seller: row.seller, rows: [] }; sellerGroups.set(key, group); pendingNotifications.push(group); }
                group.rows.push(row);
              } else pendingNotifications.push({ rows: [row] });
            }
          } catch (error) { if (error.fatal || signal.aborted) throw error; this.state.rows.push({ itemId: item.id, source, error: this.safeError(error) }); }
        }
      }
      this.state.rounds++; this.state.lastScanAt = this.now();
    } catch (error) { if (!signal.aborted) { this.state.error = this.safeError(error); if (error.fatal) this.stop(); } }
    finally { await flushNotifications(); this.busy = false; if (this.running && !signal.aborted && await authorized() && this.running && !signal.aborted) { this.state.nextScanAt = this.now() + this.config.intervalSeconds; this.timer = this.schedule(() => { this.promise = this.scan(); }, this.config.intervalSeconds * 1000); this.timer?.unref?.(); } else this.stop(); }
  }
}
