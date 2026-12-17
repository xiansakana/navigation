import fs from 'node:fs';
import path from 'node:path';
import { exec } from 'node:child_process';

export function readJson(req) {
    return new Promise(function(resolve, reject) {
        var chunks = [];
        req.on('data', function(chunk) { chunks.push(chunk); });
        req.on('end', function() {
            if (!chunks.length) return resolve({});
            try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
            catch (e) { reject(new Error('请求体不是合法 JSON')); }
        });
        req.on('error', reject);
    });
}

export function json(res, status, body) {
    var text = JSON.stringify(body);
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(text, 'utf8')
    });
    res.end(text);
}

export function createStaticHandler(publicDir, sharedDir) {
    return function serveStatic(req, res) {
        var urlPath = (req.url || '/').split('?')[0];
        var root = publicDir;
        if (urlPath === '/style.css' && sharedDir) {
            root = sharedDir;
        } else if (urlPath === '/shared/generated/main.js' && sharedDir) {
            root = sharedDir;
            urlPath = '/generated/main.js';
        } else if (urlPath.startsWith('/shared/') && sharedDir) {
            root = sharedDir;
        } else if (urlPath === '/') {
            urlPath = '/index.html';
        }
        var resolvedRoot = path.resolve(root);
        var filePath = path.resolve(resolvedRoot, '.' + urlPath);
        var relative = path.relative(resolvedRoot, filePath);
        if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
            return json(res, 403, { ok: false, error: 'Forbidden' });
        }
        if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
            return json(res, 404, { ok: false, error: 'Not Found' });
        }
        var ext = path.extname(filePath);
        var types = {
            '.html': 'text/html; charset=utf-8',
            '.css': 'text/css; charset=utf-8',
            '.js': 'application/javascript; charset=utf-8'
        };
        const headers = { 'Content-Type': types[ext] || 'application/octet-stream' };
        if (ext === '.html') headers['Cache-Control'] = 'no-store';
        res.writeHead(200, headers);
        fs.createReadStream(filePath).pipe(res);
    };
}

export function openBrowser(url) {
    var cmd = process.platform === 'win32' ? 'start "" "' + url + '"'
        : process.platform === 'darwin' ? 'open "' + url + '"'
        : 'xdg-open "' + url + '"';
    exec(cmd);
}

export function parseCookies(req) {
    var out = {};
    (req.headers.cookie || '').split(';').forEach(function(part) {
        var i = part.indexOf('=');
        if (i < 0) return;
        var key = part.slice(0, i).trim();
        var rawValue = part.slice(i + 1).trim();
        var val;
        try { val = decodeURIComponent(rawValue); } catch { val = rawValue; }
        if (key) Object.defineProperty(out, key, { value: val, enumerable: true, writable: true, configurable: true });
    });
    return out;
}

function isLocalRequest(req) {
    var ip = req.socket && req.socket.remoteAddress;
    return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
}

export function createAuthGuard(getConfig) {
    return function authorize(req, res, url) {
        var config = getConfig();
        var bindHost = config.server?.host || '127.0.0.1';
        if (bindHost === '127.0.0.1' && isLocalRequest(req)) return true;

        var adminToken = (config.server && config.server.adminToken) || '';
        if (!adminToken) return true;
        var queryToken = url.searchParams.get('token') || '';
        if (queryToken === adminToken) {
            res.setHeader('Set-Cookie', 'ttb_admin=' + encodeURIComponent(adminToken) + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000');
            return true;
        }
        if ((req.headers.authorization || '') === 'Bearer ' + adminToken) return true;
        if (parseCookies(req).ttb_admin === adminToken) return true;
        return false;
    };
}

export function denyAccess(res) {
    res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Unauthorized: 请在 URL 加上 ?token=你的adminToken');
}

export function createSseBroadcaster() {
    var sseClients = new Set();
    var send = function(client, event, data) {
        client.write('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n');
    };
    return {
        clients: sseClients,
        broadcast: function(event, data) {
            sseClients.forEach(function(client) { send(client, event, data); });
        },
        // Owner-scoped broadcast: `dataForOwner(ownerId)` returns the payload for
        // that room, or null to skip. Clients without an owner (standalone) get the
        // unfiltered payload so local desktop use is unchanged.
        broadcastOwned: function(event, dataForOwner, fallback) {
            sseClients.forEach(function(client) {
                var owner = client.__portalOwner || '';
                var data = owner ? dataForOwner(owner) : fallback;
                if (data !== null && data !== undefined) send(client, event, data);
            });
        },
        attach: function(req, res, initialEvents, ownerId) {
            res.writeHead(200, {
                'Content-Type': 'text/event-stream; charset=utf-8',
                'Cache-Control': 'no-cache',
                Connection: 'keep-alive'
            });
            res.__portalOwner = ownerId ? String(ownerId) : '';
            var initial = typeof initialEvents === 'function'
                ? initialEvents(res.__portalOwner)
                : initialEvents;
            (initial || []).forEach(function(item) {
                if (item.data !== null && item.data !== undefined) send(res, item.event, item.data);
            });
            sseClients.add(res);
            req.on('close', function() { sseClients.delete(res); });
        }
    };
}

export function maskNotifyForClient(notify) {
    return {
        desktop: notify?.desktop,
        slack: { enabled: notify?.slack?.enabled === true },
        qq: {
            enabled: notify?.qq?.enabled,
            url: notify?.qq?.url,
            hasToken: !!(notify?.qq?.token),
            token: notify?.qq?.token ? '***' + notify.qq.token.slice(-4) : ''
        }
    };
}

export function mergeNotifyConfig(bodyNotify, config) {
    if (!bodyNotify) return;
    var prevQq = config.notify?.qq || {};
    config.notify = { ...config.notify, ...bodyNotify };
    if (bodyNotify.qq) {
        config.notify.qq = { ...prevQq, ...bodyNotify.qq };
        if (!bodyNotify.qq.token || !String(bodyNotify.qq.token).trim()) {
            config.notify.qq.token = prevQq.token || '';
        }
    }
}
