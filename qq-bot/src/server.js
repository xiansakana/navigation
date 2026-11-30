import { createQqCommandReceiver } from './bookkeeping.js';
import { createCodexService } from './codex.js';
import { readCodexCatalogSocket } from './codex-catalog-socket.js';
import { serveUiAsset } from '../../shared/ui-assets.js';
/**
 * 通知管理服务。
 *
 * - Web 管理页：配置、启停并测试 QQ / 邮件 / Slack 渠道
 * - POST /notify：供后续业务统一发送通知
 *
 * 监控进程只上报业务事件；提醒规则和投递由本服务执行。
 */

import http from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, saveConfig, publicConfig, applyPublicConfig } from './config.js';
import { sendMessage } from './napcat.js';
import { sendEmail } from './email.js';
import { sendSlack } from './slack.js';
import { createWatchdogStore, startLoginWatchdog } from './watchdog.js';
import { getPostgresCodexIdentity, getPostgresMonitoring } from './postgres.js';
import { verifyConfiguredPostgres } from '../../shared/db/postgres/readiness.js';
import { usesScopedQqBotPostgres } from '../../shared/db/postgres/config.js';
import { startTiboResetMonitor } from './tibo-reset-monitor.js';
import { createBusinessService } from './business.js';
import { loadQqBotState, saveQqBotState } from './state-store.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '../public');

function readJson(req) {
    return new Promise(function(resolve, reject) {
        var chunks = [];
        var size = 0;
        req.on('data', function(chunk) {
            size += chunk.length;
            if (size > 1024 * 1024) {
                reject(new Error('请求体过大'));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', function() {
            if (!chunks.length) return resolve({});
            try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
            catch (e) { reject(new Error('请求体不是合法 JSON')); }
        });
        req.on('error', reject);
    });
}

function json(res, status, body) {
    var text = JSON.stringify(body);
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(text, 'utf8'),
        'Cache-Control': 'no-store'
    });
    res.end(text);
}

function serve(file, res) {
    var full = path.join(PUBLIC_DIR, file);
    if (!full.startsWith(PUBLIC_DIR) || !fs.existsSync(full)) return false;
    var type = file.endsWith('.css') ? 'text/css; charset=utf-8'
        : file.endsWith('.js') ? 'application/javascript; charset=utf-8'
        : 'text/html; charset=utf-8';
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
    fs.createReadStream(full).pipe(res);
    return true;
}

function checkNotifyAuth(req, notifyToken) {
    if (!notifyToken) return false;
    const expected = Buffer.from('Bearer ' + notifyToken);
    const actual = Buffer.from(req.headers.authorization || '');
    return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function qqTarget(config, body) {
    return {
        type: body.type || config.defaultTarget.type || 'private',
        userId: Object.hasOwn(body, 'userId') ? body.userId : config.defaultTarget.userId,
        groupId: Object.hasOwn(body, 'groupId') ? body.groupId : config.defaultTarget.groupId,
        atUserId: Object.hasOwn(body, 'atUserId') ? body.atUserId : config.defaultTarget.atUserId
    };
}

async function sendThrough(config, channel, body, adapters) {
    if (!body.message) throw new Error('缺少 message 字段');
    if (channel === 'qq') {
        if (!config.channels.qq.enabled) throw new Error('QQ 渠道未启用');
        return (adapters?.sendQq || sendMessage)(config.napcat, qqTarget(config, body), body.message);
    }
    if (channel === 'email') {
        if (!config.channels.email.enabled) throw new Error('邮件渠道未启用');
        return (adapters?.sendEmail || sendEmail)(config.channels.email, body.message, body);
    }
    if (channel === 'slack') {
        if (!config.channels.slack.enabled) throw new Error('Slack 渠道未启用');
        return (adapters?.sendSlack || sendSlack)(config.channels.slack, body.message);
    }
    throw new Error('不支持的通知渠道：' + channel);
}

function channelStatus(config) {
    return [
        {
            id: 'qq', name: 'QQ', enabled: !!config.channels.qq.enabled,
            ready: !!config.napcat.baseUrl && !!(config.defaultTarget.userId || config.defaultTarget.groupId)
        },
        {
            id: 'email', name: '邮件', enabled: !!config.channels.email.enabled,
            ready: !!config.channels.email.smtp.host && !!config.channels.email.to
        },
        {
            id: 'slack', name: 'Slack', enabled: !!config.channels.slack.enabled,
            ready: !!config.channels.slack.webhookUrl
        }
    ];
}

export function createNotificationServer(initialConfig, options) {
    var config = initialConfig || loadConfig();
    var watchdog = options?.startMonitors ? startLoginWatchdog(() => config, {
        store: options.monitoringDb ? createWatchdogStore(options.monitoringDb) : undefined,
        ...options?.watchdog,
        send: (channel, message, meta) => sendThrough(config, channel, { message, ...meta }, options)
    }) : null;
    var business = createBusinessService(config, {
        fetcher: options?.fetch || fetch,
        persist: options?.saveBusiness || saveConfig,
        desktop: options?.sendDesktop,
        send: (channel, body) => sendThrough(config, channel, body, options)
    });
    var monitor = options?.startMonitors ? startTiboResetMonitor(function() { return config; }, {
        send: function(currentConfig, channel, message, target) {
            return sendThrough(currentConfig, channel, { ...target, message: message }, options);
        },
        readState: options?.tiboState ? function() { return structuredClone(options.tiboState); } : undefined,
        writeState: options?.saveTiboState ? function(state) {
            void options.saveTiboState(state).catch(function(error) {
                console.error('[tibo-state]', error.code || error.name);
            });
        } : undefined
    }) : null;
    const catalogSocket = process.env.NAVIGATION_QQ_CODEX_CATALOG_SOCKET;
    var codex = createCodexService({getConfig:()=>config,executeJobs:!config.codex?.externalExecutor,readRbac: options?.readCodexRbac,
        readCatalog: catalogSocket ? () => readCodexCatalogSocket(catalogSocket) : undefined,
        send:(c,target,message)=>(options?.sendQq || sendMessage)(c.napcat,target,message)});
    if(options?.startMonitors)codex.start();
    var receiver = createQqCommandReceiver({getConfig:()=>config,request:options?.bookkeepingFetch || fetch,onEvent:codex.receive,
        send:(c,event,message)=>(options?.sendQq || sendMessage)(c.napcat,{type:event.type,userId:event.qqId,groupId:event.groupId,atUserId:event.type==='group'?event.qqId:undefined},message)});
    if(options?.startMonitors)receiver.start();
    var server = http.createServer(async function(req, res) {
    if (serveUiAsset(req, res)) return;
        var url = new URL(req.url, 'http://127.0.0.1');
        try {
            if (req.method === 'GET' && url.pathname === '/readyz') {
                try {
                    if (options?.monitoringDb) await verifyConfiguredPostgres(options.monitoringDb);
                    if (options?.readCodexRbac) await options.readCodexRbac();
                    return json(res, 200, { ok: true });
                } catch { return json(res, 503, { ok: false }); }
            }
            if (req.method === 'GET' && url.pathname === '/health') {
                return json(res, 200, { ok: true, channels: channelStatus(config), bookkeeping:receiver.status(), codex:codex.status(), qqLogin: watchdog?.status() || null });
            }
            if (req.method === 'GET' && url.pathname === '/api/status') {
                return json(res, 200, { ok: true, channels: channelStatus(config), tiboEnabled: config.monitors?.tiboReset?.enabled === true });
            }
            if (req.method === 'GET' && url.pathname === '/api/config') {
                return json(res, 200, { ok: true, config: publicConfig(config), channels: channelStatus(config) });
            }
            if (req.method === 'GET' && url.pathname === '/api/integrations') {
                return json(res, 200, { ok: true, integrations: await business.list() });
            }
            var integrationMatch = url.pathname.match(/^\/api\/integrations\/(stock|undercut|company)(\/test)?$/);
            if (integrationMatch && req.method === 'PUT' && !integrationMatch[2]) {
                return json(res, 200, { ok: true, integration: await business.save(integrationMatch[1], await readJson(req)) });
            }
            if (integrationMatch && req.method === 'POST' && integrationMatch[2]) {
                var testInput = await readJson(req);
                return json(res, 200, { ok: true, result: await business.test(integrationMatch[1], testInput.watcherId) });
            }
            if (req.method === 'POST' && url.pathname === '/api/business-events') {
                if (!config.server.notifyToken) return json(res, 503, { ok: false, error: '未配置业务事件认证 Token' });
                if (!checkNotifyAuth(req, config.server.notifyToken)) return json(res, 401, { ok: false, error: 'Unauthorized' });
                var event = await readJson(req);
                return json(res, 200, { ok: true, result: await business.dispatch(event.source, event.watcherId, event.eventKey, event.message) });
            }
            if (req.method === 'PUT' && url.pathname === '/api/config') {
                Object.assign(config, saveConfig(applyPublicConfig(config, await readJson(req))));
                monitor?.reschedule();
                if(options?.startMonitors)receiver.start();
                return json(res, 200, { ok: true, config: publicConfig(config), channels: channelStatus(config) });
            }
            if (req.method === 'GET' && url.pathname === '/api/monitors/tibo-reset') {
                return json(res, 200, { ok: true, status: monitor?.status() || null });
            }
            if (req.method === 'GET' && url.pathname === '/api/monitors/qq-login') {
                return json(res, 200, { ok: true, status: watchdog?.status() || null, bookkeeping: receiver.status() });
            }
            if (req.method === 'POST' && url.pathname === '/api/monitors/tibo-reset/check') {
                if (!monitor) return json(res, 503, { ok: false, error: '监听器未启动' });
                return json(res, 200, { ok: true, status: await monitor.checkNow() });
            }
            if (req.method === 'POST' && (url.pathname === '/api/test' || url.pathname === '/api/test/slack')) {
                var testBody = await readJson(req);
                var channel = url.pathname === '/api/test/slack' ? 'slack' : testBody.channel || 'qq';
                var result = await sendThrough(config, channel, {
                    ...testBody,
                    message: testBody.message || ('通知管理测试成功 · ' + new Date().toLocaleString('zh-CN'))
                }, options);
                return json(res, 200, { ok: true, channel: channel, result: result });
            }
            if (req.method === 'POST' && url.pathname === '/notify') {
                if (!checkNotifyAuth(req, config.server.notifyToken || '')) {
                    return json(res, 401, { ok: false, error: 'Unauthorized' });
                }
                var body = await readJson(req);
                var requested = Array.isArray(body.channels) ? body.channels : [body.channel || 'qq'];
                var results = [];
                for (var channelId of requested) {
                    results.push({ channel: channelId, result: await sendThrough(config, channelId, body, options) });
                }
                return json(res, 200, { ok: true, results: results });
            }
            if ((req.method === 'GET' || req.method === 'HEAD') && (url.pathname === '/' || url.pathname === '/index.html')) {
                return serve('index.html', res);
            }
            if (req.method === 'GET' && url.pathname === '/style.css') return serve('style.css', res);
            if (req.method === 'GET' && url.pathname === '/app.js') return serve('app.js', res);
            if (req.method === 'GET' && url.pathname === '/generated/main.js') return serve('generated/main.js', res);
            if (req.method === 'GET' && url.pathname === '/qq-targets.js') return serve('qq-targets.js', res);
            if (req.method === 'GET' && url.pathname === '/codex.js') return serve('codex.js', res);
            if (req.method === 'GET' && url.pathname === '/integrations.js') return serve('integrations.js', res);
            if (req.method === 'GET' && url.pathname === '/shopping-notifications.js') return serve('shopping-notifications.js', res);
            if (req.method === 'GET' && url.pathname === '/company-alerts-notifications.js') return serve('company-alerts-notifications.js', res);
            if (req.method === 'GET' && url.pathname === '/users-notifications.js') return serve('users-notifications.js', res);
            if (req.method === 'GET' && url.pathname === '/chain-notifications.js') return serve('chain-notifications.js', res);
            if (req.method === 'GET' && url.pathname === '/integrations.css') return serve('integrations.css', res);
            if (req.method === 'GET' && url.pathname === '/business-layout.js') return serve('business-layout.js', res);
            return json(res, 404, { ok: false, error: 'Not Found' });
        } catch (err) {
            return json(res, 400, { ok: false, error: err.message });
        }
    });
    server.on('close',()=>{receiver.stop();codex.stop();watchdog?.stop();monitor?.stop();});
    server.loginWatchdog = watchdog;
    server.codexService = codex;
    server.bookkeepingReceiver = receiver;
    server.tiboResetMonitor = monitor;
    return server;
}

async function main() {
    var config = loadConfig();
    if (usesScopedQqBotPostgres() && config.codex?.enabled && !config.codex.externalExecutor) {
        throw new Error('独立数据库角色需要启用 Codex 外部工作器');
    }
    var host = config.server.host || '127.0.0.1';
    var port = config.server.port || 8787;
    const [monitoringDb, readCodexRbac] = await Promise.all([getPostgresMonitoring(), getPostgresCodexIdentity()]);
    var businessState = null, tiboState = null;
    if (monitoringDb) {
        [businessState, tiboState] = await Promise.all([
            loadQqBotState(monitoringDb, 'business'),
            loadQqBotState(monitoringDb, 'tibo_reset')
        ]);
        if (businessState && typeof businessState === 'object') config.business = businessState;
    }
    var server = createNotificationServer(config, { startMonitors: true, monitoringDb, readCodexRbac,
        saveBusiness: monitoringDb ? function(current) {
            void saveQqBotState(monitoringDb, 'business', current.business || {}).catch(function(error) {
                console.error('[business-state]', error.code || error.name);
            });
        } : undefined,
        tiboState,
        saveTiboState: monitoringDb ? function(state) { return saveQqBotState(monitoringDb, 'tibo_reset', state); } : undefined
    });
    for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => {
        server.codexService.stop(); server.bookkeepingReceiver.stop(); server.close();
        const wait = setInterval(() => {if(!server.codexService.status().running){clearInterval(wait);process.exit(0);}},100);
        setTimeout(()=>process.exit(1),10000).unref();
    });
    server.listen(port, host, function() {
        console.log('通知管理服务已启动: http://' + host + ':' + port);
        console.log('管理页面: GET /');
        console.log('统一通知: POST /notify');
    });
}

// PM2 fork mode can replace process.argv[1] with its ProcessContainer wrapper.
// Node's test runner exposes NODE_TEST_CONTEXT, so imports stay side-effect free in tests
// while direct Node, npm and PM2 execution all start the HTTP service.
if (!process.env.NODE_TEST_CONTEXT) {
    main().catch(function(err) {
        console.error(err.message);
        process.exit(1);
    });
}
