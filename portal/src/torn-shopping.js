import { readJson, sameOriginWrite } from '../../shared/http.js';
import { getDatabase } from '../../shared/db/connection.js';
import { hasPermission } from './rbac.js';
import { resolveSessionUser } from './auth.js';
import { integrationConfig } from '../../shared/runtime-config.js';
import { createChainNotifier } from './torn-chain-notifications.js';
import { ShoppingMonitor, createShoppingStore, shoppingConfig, marketPercentOf } from './torn-shopping-monitor.js';
import { portalTornRequest } from './torn-chain-monitor.js';
import { createPostgresShoppingStore } from './torn-shopping-postgres.js';
import { verifyConfiguredPostgres } from '../../shared/db/postgres/readiness.js';
import { postgresUrlFor } from '../../shared/db/postgres/config.js';
import { portalPostgresDatabase } from './postgres.js';
import { portalIdentity } from './postgres-rbac.js';

export function canTornShopping(session, action = 'view') {
  const permissions = session?.dataAccess?.permissions || session?.permissions || [];
  return !!session?.userId && (!session.isGuest || action === 'view') && hasPermission(permissions, 'torn-shopping:view')
    && hasPermission(permissions, 'torn-shopping:' + action);
}

export const SHOPPING_CATALOG_TTL_MS = 60 * 60 * 1000;
const CATALOG_RETRY_MS = 5 * 60 * 1000;

export function createTornShoppingService({ store, request = portalTornRequest, authorize = () => true, authorizeNotify = () => false, sendNotification = async () => { throw new Error('通知管理连接未配置'); }, monitorOptions = {}, Monitor = ShoppingMonitor, validateConfig = shoppingConfig }) {
  const monitors = new Map(), catalog = new Map(), catalogBackoff = new Map(), catalogRefreshes = new Map();
  const catalogFor = async uid => {
    const { apiKeys, apiIntervalSeconds } = (await store.get(uid)).config;
    if (!apiKeys.length) throw new Error('请先填写并保存 API Key，再选择物品');
    const signature = apiKeys.join(','), cached = catalog.get(uid);
    if (cached && cached.signature === signature && Date.now()-cached.at < SHOPPING_CATALOG_TTL_MS) return cached.items;
    let data;
    try {
      for (const key of apiKeys) {
        try { data = await request('torn/items',key,undefined,{scope:'shopping-catalog:'+uid,spacingMs:apiIntervalSeconds*1000}); break; }
        catch (error) { if (![1,2,10,13,16,18].includes(error.apiCode)) throw error; }
      }
    } catch { throw new Error('物品目录读取失败，请检查 Key 权限或稍后重试'); }
    finally { request.release?.('shopping-catalog:'+uid); }
    if (!data?.items || typeof data.items !== 'object') throw new Error('未取得有效物品目录，请检查 API Key');
    const rows = Array.isArray(data.items) ? data.items : Object.entries(data.items).map(([id,row])=>({...row,id:row.id || Number(id)}));
    const items = rows.filter(row=>Number.isSafeInteger(row.id)&&row.id>0&&typeof row.name==='string').map(row=>{
      const price = Number(row.value?.market_price ?? row.market_price);
      return { id: row.id, name: row.name.slice(0,150), marketPrice: Number.isSafeInteger(price) && price > 0 ? price : null };
    }).sort((a,b)=>a.name.localeCompare(b.name));
    if (!items.length) throw new Error('物品目录为空，请稍后重试');
    catalog.set(uid,{signature,at:Date.now(),items}); return items;
  };
  const refreshCatalogPrices = uid => {
    const active = catalogRefreshes.get(uid);
    if (active) return active;
    const job = (async () => {
      if ((catalogBackoff.get(uid) || 0) > Date.now()) return null;
      try {
        const prices = new Map();
        for (const item of await catalogFor(uid)) if (Number.isSafeInteger(item.marketPrice) && item.marketPrice > 0) prices.set(item.id, item.marketPrice);
        const saved = await store.get(uid);
        const changed = (saved.config?.items || []).some(item => {
          const price = prices.get(Number(item.id));
          return price > 0 && Number(item.marketPrice) !== price;
        });
        if (changed) {
          if (typeof store.updatePrices === 'function') await store.updatePrices(uid, prices);
          else await store.save(uid, { ...saved.config, items: saved.config.items.map(item => {
            const price = prices.get(Number(item.id));
            return Number.isSafeInteger(price) && price > 0 ? { ...item, marketPrice: price } : item;
          }) });
        }
        catalogBackoff.delete(uid);
        return prices;
      } catch {
        catalogBackoff.set(uid, Date.now() + CATALOG_RETRY_MS);
        return null;
      }
    })();
    catalogRefreshes.set(uid, job);
    job.then(() => { if (catalogRefreshes.get(uid) === job) catalogRefreshes.delete(uid); });
    return job;
  };
  const catalogIsStale = (uid, apiKeys) => {
    const cached = catalog.get(uid);
    return !cached || cached.signature !== apiKeys.join(',') || Date.now() - cached.at >= SHOPPING_CATALOG_TTL_MS;
  };
  const monitor = uid => {
    if (!monitors.has(uid)) monitors.set(uid, new Monitor({ uid, store, request, authorize: () => authorize(uid), notify: async row => {
      if (!await authorizeNotify(uid)) return;
      await sendNotification(await store.getNotify(uid), row);
    }, catalogPrices: () => refreshCatalogPrices(uid), ...monitorOptions }));
    return monitors.get(uid);
  };
  const needsMarketPrice = (row, previousItems) => {
    if (!row) return false;
    let percent;
    try { percent = marketPercentOf(row); } catch { return false; }
    if (percent === null) return false;
    if (Number(row.marketPrice) > 0) return false;
    const previous = (previousItems || []).find(item => Number(item.id) === Number(row.id));
    return !(Number(previous?.marketPrice) > 0);
  };
  return {
    monitors,
    async handle(req, res, url, session, json) {
      res.setHeader('Cache-Control', 'no-store');
      if (!canTornShopping(session)) return json(res, 403, { ok: false, error: '请登录并获取扫货助手权限' });
      const route = url.pathname.slice('/api/torn-shopping'.length), uid = session.userId;
      const action = route === '/notifications' ? 'notify:edit' : route === '/notifications/test' ? 'notify:test:edit' : route === '/config' ? 'config:edit' : ['/start', '/stop'].includes(route) ? 'control:edit' : route === '/history' ? 'history:edit' : null;
      if (req.method !== 'GET' && (!action || !canTornShopping(session, action))) return json(res, 403, { ok: false, error: '无权执行此操作' });
      if (!sameOriginWrite(req)) return json(res, 403, { ok: false, error: '不允许跨站操作' });
      try {
        if (route.startsWith('/notifications') && !canTornShopping(session, 'notify:view')) return json(res, 403, { ok: false, error: '无权访问扫货通知配置' });
        if (route === '/notifications' && req.method === 'GET') return json(res, 200, { ok: true, settings: await store.getNotify(uid), permissions: { save: canTornShopping(session, 'notify:edit'), test: canTornShopping(session, 'notify:test:edit') } });
        if (route === '/notifications' && req.method === 'PUT') { await store.saveNotify(uid, await readJson(req, 16384)); return json(res, 200, { ok: true, settings: await store.getNotify(uid) }); }
        if (route === '/notifications/test' && req.method === 'POST') {
          const settings = await store.getNotify(uid);
          if (!settings.qq.enabled && !settings.slack.enabled) throw new Error('请先保存并启用至少一个通知渠道');
          const result = await sendNotification(settings, null);
          return json(res, 200, { ok: true, result });
        }
        if (route === '/items' && req.method === 'GET') {
          if (!canTornShopping(session, 'items:view')) return json(res,403,{ok:false,error:'无权查询物品目录'});
          return json(res,200,{ok:true,items:await catalogFor(uid)});
        }
        if (route === '/state' && req.method === 'GET') {
          const { config: { apiKey, apiKeys, ...config }, history } = await store.get(uid);
          // Even with monitoring stopped, keep saved market prices fresh while the page polls state.
          if (apiKeys.length && (config.items || []).length && catalogIsStale(uid, apiKeys)) void refreshCatalogPrices(uid);
          const state = monitor(uid).status();
          return json(res, 200, { ok: true, config: { ...config, hasKey: !!apiKey, keyCount: apiKeys.length }, state, history: [...history].reverse(), permissions: { items: canTornShopping(session, 'items:view'), configure: canTornShopping(session, 'config:edit'), control: canTornShopping(session, 'control:edit'), clear: canTornShopping(session, 'history:edit') } });
        }
        if (route === '/config' && req.method === 'POST') {
          const input = await readJson(req, 65536), saved = await store.get(uid);
          if (Array.isArray(input.items) && input.items.some(row => needsMarketPrice(row, saved.config.items))) {
            let items;
            try { items = await catalogFor(uid); }
            catch (error) { throw new Error('无法获取物品市场价：' + error.message); }
            const prices = new Map(items.map(item => [item.id, item.marketPrice]));
            input.items = input.items.map(row => {
              const price = prices.get(Number(row?.id));
              return price > 0 && !(Number(row.marketPrice) > 0) ? { ...row, marketPrice: price } : row;
            });
          }
          validateConfig(input, saved.config);
          const current = monitor(uid); current.stop(); await current.promise; await store.save(uid, input);
          catalogBackoff.delete(uid);
          return json(res, 200, { ok: true });
        }
        if (route === '/start' && req.method === 'POST') { await monitor(uid).start(); return json(res, 200, { ok: true }); }
        if (route === '/stop' && req.method === 'POST') { monitor(uid).stop(); return json(res, 200, { ok: true }); }
        if (route === '/history' && req.method === 'DELETE') { await store.clear(uid); return json(res, 200, { ok: true }); }
        return json(res, 404, { ok: false, error: 'Not Found' });
      } catch (error) { return json(res, error.status || 400, { ok: false, error: error.message }); }
    }
  };
}

let service, initialization;
export const shoppingJobs = () => service?.monitors || new Map();
export async function handleTornShoppingApi(req, res, url, session, json, config) {
  if (!canTornShopping(session)) return json(res, 403, { ok: false, error: '请登录并获取扫货助手权限' });
  const authorized = async (uid, action) => {
    const current = resolveSessionUser({ userId: uid }, config, await portalIdentity.load(config));
    if (current?.rbac?.accessPolicy?.modules?.['torn-shopping']?.enabled === false) return false;
    const ctx = current && { userId: uid, permissions: current.permissions, isGuest: current.user.username === (config.auth?.guestUsername || 'guest') };
    return !!ctx && canTornShopping(ctx, action) && (action !== 'notify:edit' || canTornShopping(ctx, 'notify:view'));
  };
  initialization ||= (async () => {
    const url = postgresUrlFor('torn');
    const db = url && portalPostgresDatabase(url);
    if (db) await verifyConfiguredPostgres(db);
    service = createTornShoppingService({ store: db ? createPostgresShoppingStore(db) : createShoppingStore(getDatabase()),
      authorize: uid => authorized(uid, 'control:edit'), authorizeNotify: uid => authorized(uid, 'notify:edit'), sendNotification: async (settings, row) => {
        const endpoint = config.services?.find(item => item.id === 'notifications')?.internalUrl || 'http://127.0.0.1:8787';
        return createChainNotifier({ endpoint, testMessage: '[Torn 扫货助手] 测试通知 · 配置正常', token: integrationConfig().notifyToken })(settings, row);
      } });
    return service;
  })().catch(error => { initialization = undefined; throw error; });
  return (await initialization).handle(req, res, url, session, json);
}
