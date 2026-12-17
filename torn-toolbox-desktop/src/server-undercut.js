import { serveUiAsset } from '../../shared/ui-assets.js';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadServiceConfig, saveServiceConfig } from './config.js';
import { UndercutMonitor } from './undercut-monitor.js';
import { createPostgresUndercutStore, createUndercutStore } from './undercut-store.js';
import { getDatabase } from '../../shared/db/connection.js';
import { verifyConfiguredPostgres } from '../../shared/db/postgres/readiness.js';
import { postgresUrlFor } from '../../shared/db/postgres/config.js';
import { fetchItems } from './torn-api.js';
import { maskUndercutWatcherForClient, mergeUndercutWatcherConfig } from './watchers.js';
import { normalizeItems } from './utils.js';
import {
    readJson, json, createStaticHandler, openBrowser, createAuthGuard,
    denyAccess, createSseBroadcaster, maskNotifyForClient
} from './server-common.js';
import { requestOwner, watchersForOwner, mergeOwnedWatchers } from './watchers.js';

// Owner-scoped view of the shared monitor. The monitor itself keeps scanning all
// watchers (each has its own API key); only visibility and controls are isolated.
function ownedState(state, owner) {
    if (!owner) return state;
    const ids = new Set(watchersForOwner(config.undercut?.watchers, owner).map(function(w) { return w.id; }));
    if (!ids.size) return null;
    const watchers = (state.watchers || []).filter(function(w) { return ids.has(w.id); });
    const alertsList = (state.alertsList || []).filter(function(a) { return ids.has(a.watcherId); });
    return {
        ...state,
        checks: watchers.reduce(function(sum, w) { return sum + (w.checks || 0); }, 0),
        alerts: watchers.reduce(function(sum, w) { return sum + (w.alerts || 0); }, 0),
        watchers: watchers,
        alertsList: alertsList
    };
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '../public/undercut');
const SHARED_DIR = path.resolve(__dirname, '../public');

var config = loadServiceConfig('undercut');
var itemsCacheByWatcher = new Map();

function getConfig() { return config; }

var sse = createSseBroadcaster();
const isWorker = process.env.NAVIGATION_PROCESS_ROLE === 'torn-monitor-worker';
const databaseUrl = isWorker && postgresUrlFor('torn');
const db = databaseUrl && (await import('../../portal/src/postgres.js')).portalPostgresDatabase(databaseUrl);
if (db) await verifyConfiguredPostgres(db);
const store = db ? createPostgresUndercutStore(db) : isWorker ? createUndercutStore(getDatabase()) : undefined;
var undercutMonitor = new UndercutMonitor(getConfig, { store });
var authorize = createAuthGuard(getConfig);
var serveStatic = createStaticHandler(PUBLIC_DIR, SHARED_DIR);

['state', 'alerts', 'error'].forEach(function(eventName) {
    undercutMonitor.on(eventName, function(data) {
        if (eventName === 'state') {
            sse.broadcastOwned('undercut', function(owner) { return ownedState(data, owner); }, data);
        } else if (eventName === 'alerts') {
            sse.broadcastOwned('undercutAlerts', function(owner) {
                if (!owner) return data;
                const ids = new Set(watchersForOwner(config.undercut?.watchers, owner).map(function(w) { return w.id; }));
                return data.filter(function(a) { return ids.has(a.watcherId); });
            }, data);
        } else if (eventName === 'error') {
            sse.broadcastOwned('error', function() { return { source: 'undercut', message: data }; }, { source: 'undercut', message: data });
        }
    });
});

async function handleApi(req, res) {
    var url = new URL(req.url, 'http://127.0.0.1');
    var owner = requestOwner(req);
    var ownWatchers = function() { return watchersForOwner(config.undercut?.watchers, owner); };

    if (req.method === 'GET' && url.pathname === '/api/state') {
        var state = ownedState(undercutMonitor.getState(), owner);
        return json(res, 200, {
            ok: true,
            config: {
                undercut: {
                    intervalSeconds: config.undercut?.intervalSeconds,
                    watchers: ownWatchers().map(maskUndercutWatcherForClient)
                },
                notify: maskNotifyForClient(config.notify)
            },
            undercut: state || { ...undercutMonitor.getState(), watchers: [], alertsList: [], checks: 0, alerts: 0 }
        });
    }

    if (req.method === 'GET' && url.pathname === '/api/events') {
        var fullState = undercutMonitor.getState(), fullAlerts = undercutMonitor.getAllAlerts();
        return sse.attach(req, res, function(roomOwner) {
            if (!roomOwner) return [
                { event: 'undercut', data: fullState },
                { event: 'undercutAlerts', data: fullAlerts }
            ];
            var visible = ownedState(fullState, roomOwner);
            var ids = new Set(watchersForOwner(config.undercut?.watchers, roomOwner).map(function(w) { return w.id; }));
            return [
                { event: 'undercut', data: visible || { ...fullState, watchers: [], alertsList: [], checks: 0, alerts: 0 } },
                { event: 'undercutAlerts', data: fullAlerts.filter(function(a) { return ids.has(a.watcherId); }) }
            ];
        }, owner);
    }

    if (req.method === 'GET' && url.pathname === '/api/items') {
        var watcherId = url.searchParams.get('watcherId') || '';
        var watcher = ownWatchers().find(function(w) { return w.id === watcherId; });
        var apiKey = watcher?.apiKey || '';
        if (!apiKey) return json(res, 400, { ok: false, error: '请先填写该账号的 API Key 并保存' });
        try {
            if (!itemsCacheByWatcher.has(watcherId)) {
                var itemsObj = await fetchItems(apiKey);
                var items = normalizeItems(itemsObj).map(function(item) {
                    return { id: item.id, name: item.name || item.title || ('Item #' + item.id) };
                });
                items.sort(function(a, b) { return String(a.name).localeCompare(String(b.name)); });
                itemsCacheByWatcher.set(watcherId, items);
            }
            var cached = itemsCacheByWatcher.get(watcherId);
            var q = (url.searchParams.get('q') || '').trim().toLowerCase();
            var filtered = cached;
            if (q) {
                filtered = cached.filter(function(item) {
                    return String(item.name).toLowerCase().includes(q) || String(item.id).includes(q);
                });
            }
            return json(res, 200, { ok: true, items: filtered, total: cached.length });
        } catch (err) {
            return json(res, 500, { ok: false, error: err.message });
        }
    }

    if (req.method === 'POST' && url.pathname === '/api/config') {
        try {
            var body = await readJson(req);
            if (body.undercut) {
                var prevWatchers = config.undercut?.watchers || [];
                var prevOwn = watchersForOwner(prevWatchers, owner);
                var nextConfig = { ...body.undercut };
                // intervalSeconds is a global scan setting, not per-owner; keep the server value.
                delete nextConfig.intervalSeconds;
                delete nextConfig.autoStart;
                if (Array.isArray(body.undercut.watchers)) {
                    var mergedOwn = body.undercut.watchers.map(function(watcher, index) {
                        var prev = prevOwn.find(function(item) { return item.id === watcher.id; })
                            || prevOwn[index]
                            || {};
                        // ownerId comes from the authenticated request, never from the payload.
                        return mergeUndercutWatcherConfig({ ...watcher, notify: prev.notify || watcher.notify }, prev, config.tornApiKey, owner);
                    });
                    config.undercut = { ...config.undercut, watchers: mergeOwnedWatchers(prevWatchers, mergedOwn, owner) };
                    itemsCacheByWatcher.clear();
                }
            }
            saveServiceConfig('undercut', config);
            return json(res, 200, { ok: true });
        } catch (err) {
            return json(res, 500, { ok: false, error: err.message });
        }
    }

    if (req.method === 'PUT' && url.pathname === '/api/notification-settings') {
        return json(res, 410, { ok: false, error: '提醒配置已迁移至通知管理页面' });
    }

    if (req.method === 'POST' && url.pathname === '/api/undercut/start') {
        if (owner && !ownWatchers().length) return json(res, 403, { ok: false, error: '请先添加你自己的监听账号' });
        try { undercutMonitor.start(); config.undercut = { ...config.undercut, autoStart: true }; saveServiceConfig('undercut', config); return json(res, 200, { ok: true }); }
        catch (err) { return json(res, 400, { ok: false, error: err.message }); }
    }

    if (req.method === 'POST' && url.pathname === '/api/undercut/stop') {
        config.undercut = { ...config.undercut, autoStart: false };
        saveServiceConfig('undercut', config);
        undercutMonitor.stop();
        return json(res, 200, { ok: true });
    }

    if (req.method === 'POST' && url.pathname === '/api/undercut/test-notify') {
        return json(res, 410, { ok: false, error: '请在通知管理页面测试提醒' });
    }

    return json(res, 404, { ok: false, error: 'Not Found' });
}

var server = http.createServer(async function(req, res) {
    if (serveUiAsset(req, res)) return;
    var url = new URL(req.url, 'http://127.0.0.1');
    if (!authorize(req, res, url)) return denyAccess(res);
    if (url.pathname.startsWith('/api/')) return handleApi(req, res);
    return serveStatic(req, res);
});

var host = config.server?.host || '127.0.0.1';
var port = config.server?.port || 8790;

server.listen(port, host, function() {
    var url = 'http://' + (host === '0.0.0.0' ? '127.0.0.1' : host) + ':' + port;
    console.log('Torn 压价助手已启动: ' + url);
    if (config.server?.openBrowser) openBrowser(url);
    if (config.undercut?.autoStart !== false && undercutMonitor.getWatchers().length) {
        try { undercutMonitor.start(); }
        catch (err) { console.error('压价助手自动启动失败:', err.message); }
    }
});

export { server, undercutMonitor as monitor };
if (process.env.NAVIGATION_PROCESS_ROLE !== 'torn-monitor-worker') process.on('SIGINT', function() {
    undercutMonitor.stop();
    process.exit(0);
});
