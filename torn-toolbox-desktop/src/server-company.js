import { serveUiAsset } from '../../shared/ui-assets.js';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadServiceConfig, saveServiceConfig } from './config.js';
import { CompanyMonitor } from './company-monitor.js';
import { postgresUrlFor } from '../../shared/db/postgres/config.js';
import { verifyConfiguredPostgres } from '../../shared/db/postgres/readiness.js';
import { loadPostgresCompanyMonitorSnapshot, savePostgresCompanyMonitorSnapshot } from './company-monitor-store.js';
import { maskWatcherForClient, mergeWatcherConfig, normalizeCompanyWatchers } from './watchers.js';
import { loadCompanyDetails } from './company-details.js';
import { createCompanyDetailsHistoryStore, recordCompanyHistory } from './company-details-history.js';
import {
    readJson, json, createStaticHandler, openBrowser, createAuthGuard,
    denyAccess, createSseBroadcaster, maskNotifyForClient
} from './server-common.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '../public/company');
const SHARED_DIR = path.resolve(__dirname, '../public');

var config = loadServiceConfig('company');

function getConfig() { return config; }

var sse = createSseBroadcaster();
const companyUrl = process.env.NAVIGATION_PROCESS_ROLE === 'torn-monitor-worker' && postgresUrlFor('torn');
const companyDb = companyUrl ? (await import('../../portal/src/postgres.js')).portalPostgresDatabase(companyUrl) : null;
if (companyDb) await verifyConfiguredPostgres(companyDb);
const companyMonitorOptions = companyDb ? {
    persistedWatchers: await loadPostgresCompanyMonitorSnapshot(companyDb),
    saveSnapshot: snapshot => savePostgresCompanyMonitorSnapshot(companyDb, snapshot).catch(error => {
        console.error('[company-monitor-state]', error.code || error.name);
    })
} : {};
var companyMonitor = new CompanyMonitor(getConfig, companyMonitorOptions);
const companyHistoryStore = createCompanyDetailsHistoryStore(companyDb);
var companyHistoryCache;
async function getCompanyHistory() {
    if (!companyHistoryCache) companyHistoryCache = await companyHistoryStore.load();
    return companyHistoryCache;
}

var historyQueue = Promise.resolve();
function withHistoryLock(task) {
    var result = historyQueue.then(task, task);
    historyQueue = result.catch(function() {});
    return result;
}

async function recordWatcherHistory(watcher, details) {
    var loaded = details || await loadCompanyDetails(watcher.apiKey, {
        watcherId: watcher.id,
        watcherLabel: watcher.label,
        fetchedAt: Math.floor(Date.now() / 1000)
    });
    var recorded = recordCompanyHistory(await getCompanyHistory(), watcher.id, loaded);
    if (recorded.added) {
        try {
            await companyHistoryStore.save(recorded.history);
            companyHistoryCache = recorded.history;
        } catch (error) {
            console.error('[company-details-history]', error.code || error.name);
        }
    }
    loaded.history = recorded.records;
    return loaded;
}

var historyInitialTimer, historyTimer, historyRunning = false;
async function recordAllWatcherHistory() {
    if (historyRunning) return;
    historyRunning = true;
    try {
        for (var watcher of normalizeCompanyWatchers(config)) {
            await withHistoryLock(function() { return recordWatcherHistory(watcher); });
        }
    } catch (error) {
        console.error('[company-details-history]', error.code || error.name || error.message);
    } finally {
        historyRunning = false;
    }
}
function startHistoryScheduler() {
    historyInitialTimer = setTimeout(recordAllWatcherHistory, 30000);
    historyTimer = setInterval(recordAllWatcherHistory, 6 * 60 * 60 * 1000);
}
function stopHistoryScheduler() {
    clearTimeout(historyInitialTimer);
    clearInterval(historyTimer);
}

var authorize = createAuthGuard(getConfig);
var serveStatic = createStaticHandler(PUBLIC_DIR, SHARED_DIR);

['state', 'applications', 'error'].forEach(function(eventName) {
    companyMonitor.on(eventName, function(data) {
        if (eventName === 'state') sse.broadcast('company', data);
        else if (eventName === 'applications') sse.broadcast('companyApps', data);
        else if (eventName === 'error') sse.broadcast('error', { source: 'company', message: data });
    });
});

async function handleApi(req, res) {
    var url = new URL(req.url, 'http://127.0.0.1');

    if (req.method === 'GET' && url.pathname === '/api/state') {
        return json(res, 200, {
            ok: true,
            config: {
                company: {
                    intervalSeconds: config.company?.intervalSeconds,
                    watchers: (config.company?.watchers || []).map(maskWatcherForClient)
                },
                notify: maskNotifyForClient(config.notify)
            },
            company: companyMonitor.getState()
        });
    }

    if (req.method === 'GET' && url.pathname === '/api/company/details') {
        var watchers = normalizeCompanyWatchers(config);
        var watcherId = url.searchParams.get('watcherId');
        var watcher = watcherId
            ? watchers.find(function(item) { return item.id === watcherId; })
            : watchers[0];
        if (!watcher) {
            return json(res, 400, {
                ok: false,
                error: watchers.length ? '监听账号不存在或未启用' : '请先在申请 Tab 配置并启用公司账号'
            });
        }
        try {
            var details = await loadCompanyDetails(watcher.apiKey, {
                watcherId: watcher.id,
                watcherLabel: watcher.label,
                fetchedAt: Math.floor(Date.now() / 1000)
            });
            details = await withHistoryLock(function() { return recordWatcherHistory(watcher, details); });
            return json(res, 200, { ok: true, details: details });
        } catch (err) {
            return json(res, 400, { ok: false, error: err.message });
        }
    }

    if (req.method === 'GET' && url.pathname === '/api/events') {
        return sse.attach(req, res, [
            { event: 'company', data: companyMonitor.getState() },
            { event: 'companyApps', data: companyMonitor.applications }
        ]);
    }

    if (req.method === 'POST' && url.pathname === '/api/config') {
        try {
            var body = await readJson(req);
            if (body.company) {
                var prevCompanyWatchers = config.company?.watchers || [];
                config.company = { ...config.company, ...body.company };
                if (Array.isArray(body.company.watchers)) {
                    config.company.watchers = body.company.watchers.map(function(watcher, index) {
                        var prev = prevCompanyWatchers.find(function(item) { return item.id === watcher.id; })
                            || prevCompanyWatchers[index]
                            || {};
                        return mergeWatcherConfig({ ...watcher, notify: prev.notify || watcher.notify }, prev, config.tornApiKey);
                    });
                }
            }
            saveServiceConfig('company', config);
            return json(res, 200, { ok: true });
        } catch (err) {
            return json(res, 500, { ok: false, error: err.message });
        }
    }

    if (req.method === 'PUT' && url.pathname === '/api/notification-settings') {
        return json(res, 410, { ok: false, error: '提醒配置已迁移至通知管理页面' });
    }

    if (req.method === 'POST' && url.pathname === '/api/company/start') {
        try {
            config.company = { ...config.company, autoStart: true };
            saveServiceConfig('company', config);
            companyMonitor.start();
            return json(res, 200, { ok: true });
        } catch (err) { return json(res, 400, { ok: false, error: err.message }); }
    }

    if (req.method === 'POST' && url.pathname === '/api/company/stop') {
        config.company = { ...config.company, autoStart: false };
        saveServiceConfig('company', config);
        companyMonitor.stop();
        return json(res, 200, { ok: true });
    }

    if (req.method === 'POST' && url.pathname === '/api/company/test-notify') {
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
var port = config.server?.port || 8791;

server.listen(port, host, function() {
    var url = 'http://' + (host === '0.0.0.0' ? '127.0.0.1' : host) + ':' + port;
    console.log('Torn 公司监听已启动: ' + url);
    if (config.server?.openBrowser) openBrowser(url);
    if (config.company?.autoStart !== false && companyMonitor.getWatchers().length) {
        try { companyMonitor.start(); }
        catch (err) { console.error('公司监听自动启动失败:', err.message); }
    }
    startHistoryScheduler();
});

export { server, companyMonitor as monitor, stopHistoryScheduler };
if (process.env.NAVIGATION_PROCESS_ROLE !== 'torn-monitor-worker') process.on('SIGINT', function() {
    stopHistoryScheduler();
    companyMonitor.stop();
    process.exit(0);
});
