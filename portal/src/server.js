import { injectPageScripts } from './page-shell.js';
import { portalIdentity as identity } from './postgres-rbac.js';
import { dashboardAttention } from './dashboard-attention.js';
import { editIdentity, handlePortalSecurity } from './portal-security-api.js';
import { acceptMfaChallenge, clearMfaChallenge, consumeFactor, readMfaChallenge } from './portal-mfa.js';
import { instrumentRequest } from '../../shared/request-log.js';
import { moduleApiHandler } from './module-api.js';
import { tornToolboxAccess } from './torn-toolbox-access.js';
import { moduleInventory, moduleInventoryPostgres, findModuleApi, TORN_MONITOR_ASSETS } from './modules.js';
import { portalPostgresDatabase } from './postgres.js';
import { verifyConfiguredPostgres } from '../../shared/db/postgres/readiness.js';
import { postgresUrlFor } from '../../shared/db/postgres/config.js';
import { requestDataAccess, scopedSession, availableDataAccess, scopeCookie, auditDataAccess, auditSecurity, stripPortalIdentity } from './data-access.js';
import { accessModules, modulePolicy, moduleForPath } from './access-policy.js';
import { readJson, sameOriginRequest, sameOriginWrite, gzipJsonPayload } from '../../shared/http.js';
import { portfolioProxyHeader, readPortfolioProxyKey } from '../../shared/portfolio-user.js';
import { sessionSecret, cookieOptions, createLoginLimiter } from './login-security.js';
import { internalQqAuthorized } from './bookkeeping-qq.js';
import { getBookkeepingBackend } from './bookkeeping-runtime.js';
import { serveUiAsset } from '../../shared/ui-assets.js';
import http from 'node:http';
import { getDatabase } from '../../shared/db/index.js';
import { startMediaCleanup } from './blog-media-cleanup.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import {
    clearSessionCookie,
    parseCookies,
    revokePortalSession,
    createSessionCookie,
    getSession,
    verifyLogin,
    resolveSessionUser,
    resolveRequestUser
} from './auth.js';
import {
    getVisibleMenus,
    canViewService,
    canEditService,
    canTestNotificationSlack,
    canViewNotificationConfig,
    canManageBusinessNotification,
    canWriteService,
    hasStockManageFeature,
    canViewAdmin,
    hasPermission,
    getStockManagePrefs,
    updateUserPrefs
} from './rbac.js';
import {
    resolveRoute,
    canonicalPortalPagePath,
    resolveProxyContext,
    getServiceEntryHref,
    napcatCanonicalWebuiPath,
    siyuanEntryPath
} from './router.js';
import { proxyHttpRequest, proxyWebSocket } from './proxy.js';
import { ensureSiyuanAuth, isSiyuanCheckAuthPath, resolveSiyuanRedirectTarget, hasSiyuanCookie, loginSiyuanSession, appendCookieHeader } from './siyuan-auth.js';
import { handleAdminApi } from './admin-api.js';
import { wantsJsonResponse, renderErrorPage, sendHtml } from './error-page.js';
import { handleOAuthStart, handleOAuthCallback, listOAuthProviders } from './oauth.js';
import { getPiclistStatus, savePiclistConfig, restartPiclist } from './piclist-admin.js';
import { resumeVideoJobs } from './blog.js';
import { checkBlogPostgres, getBlogPostgresRepository } from './blog-postgres-runtime.js';
import { startThumbnailWorker } from './blog-media-process.js';
import { createResourceMonitor, canViewResources } from './resources.js';
import { canBookkeep } from './bookkeeping.js';
import { canMingli, checkMingliPostgres } from './mingli.js';
import { canTornChain } from './torn-chain.js';
import { canKnowledge } from './knowledge.js';
import { canCloudUpload, startCloudUploadWorker, stopCloudUploadWorker } from './cloud-upload.js';
import { handleKnowledgeWorkerApi } from './knowledge-worker-api.js';
import { knowledgeDirectory } from './knowledge-http.js';
import { startGeminiJobs } from './knowledge-gemini.js';
import { startKnowledgeImports } from './knowledge-import.js';
import { checkKnowledgeDatabase, getKnowledgeDatabase, knowledgePostgresDatabase } from './knowledge-runtime.js';
import { createPostgresKnowledgeStore } from './knowledge-postgres-store.js';
import { canCodexCli } from './codex-cli.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '../public');
var config = loadConfig();
const readIdentity = () => identity.load(config);
const portfolioProxyKey = readPortfolioProxyKey();
sessionSecret(config);
if (config.runtime?.externalWorkers) process.env.NAVIGATION_EXTERNAL_WORKERS = '1';
const loginLimiter = createLoginLimiter();
const enrollmentLimiter = createLoginLimiter();
const mfaSecret = () => config.auth?.mfaSecret || getSessionSecret();
const resourcesUrl = postgresUrlFor('resources');
const resourcesDb = resourcesUrl
    ? portalPostgresDatabase(resourcesUrl) : null;
const resourceMonitor = createResourceMonitor({
    async moduleReader() {
        if (!resourcesDb) return moduleInventory(getDatabase(), config.services || []);
        await verifyConfiguredPostgres(resourcesDb);
        return moduleInventoryPostgres(resourcesDb, config.services);
    },
});

function json(res, status, body) {
    var text = JSON.stringify(body);
    var headers = {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'private, no-store'
    };
    var compressed = res.headersSent ? null : gzipJsonPayload(text, res.__acceptEncoding);
    if (compressed) {
        headers['Content-Encoding'] = 'gzip';
        headers['Vary'] = 'Accept-Encoding';
        headers['Content-Length'] = compressed.length;
        res.writeHead(status, headers);
        return res.end(compressed);
    }
    headers['Content-Length'] = Buffer.byteLength(text, 'utf8');
    res.writeHead(status, headers);
    res.end(text);
}

function sendError(req, res, url, status, message, pageOptions) {
    if (wantsJsonResponse(req, url)) {
        return json(res, status, { ok: false, error: message });
    }
    var html = renderErrorPage(Object.assign({
        status: status,
        title: status === 403 ? '无权访问' : status === 404 ? '页面不存在' : '出错了',
        message: message,
        hint: ''
    }, pageOptions || {}));
    return sendHtml(res, status, injectPageScripts(html));
}

function redirect(res, location, setCookie) {
    var target;
    try { target = new URL(String(location), 'http://portal.local'); }
    catch { target = new URL('/', 'http://portal.local'); }
    if (target.origin !== 'http://portal.local') target = new URL('/', 'http://portal.local');
    var headers = { Location: target.pathname + target.search + target.hash };
    if (setCookie) headers['Set-Cookie'] = setCookie;
    res.writeHead(302, headers);
    res.end();
}

function serveStatic(filePath, res) {
    var relative = path.relative(path.resolve(PUBLIC_DIR), path.resolve(filePath));
    if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) return false;
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        return false;
    }
    var ext = path.extname(filePath);
    var types = {
        '.html': 'text/html; charset=utf-8',
        '.css': 'text/css; charset=utf-8',
        '.js': 'application/javascript; charset=utf-8'
    };
    if (ext === '.html') {
        const html = injectPageScripts(fs.readFileSync(filePath, 'utf8'));
        res.writeHead(200, {
            'Content-Type': types[ext], 'Cache-Control': 'no-store',
            'Content-Security-Policy': "frame-ancestors 'self'; base-uri 'self'; object-src 'none'",
            'X-Frame-Options': 'SAMEORIGIN',
            'X-Content-Type-Options': 'nosniff',
            'Referrer-Policy': 'strict-origin-when-cross-origin'
        });
        return res.end(html);
    }
    // Static JS/CSS used to ship without validators, so browsers applied
    // heuristic freshness and kept running yesterday's bundle after a deploy.
    // Revalidate every time; unchanged files still answer 304.
    const stat = fs.statSync(filePath);
    const etag = 'W/"' + stat.size.toString(16) + '-' + Math.floor(stat.mtimeMs).toString(16) + '"';
    const headers = {
        'Content-Type': types[ext] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
        ETag: etag,
        'Last-Modified': stat.mtime.toUTCString()
    };
    if (res.req && res.req.headers['if-none-match'] === etag) {
        res.writeHead(304, headers);
        res.end();
        return true;
    }
    res.writeHead(200, headers);
    fs.createReadStream(filePath).pipe(res);
    return true;
}

function getSessionSecret() {
    return sessionSecret(config);
}

async function requestIdentity(req) {
    return resolveRequestUser(req, config, await readIdentity());
}

async function requireAuth(req, res, options) {
    var opts = options || {};
    var ctx = await requestIdentity(req);
    if (!ctx) {
        redirect(res, '/login/');
        return null;
    }
    if (opts.requireLogin && ctx.isGuest) {
        redirect(res, '/login/');
        return null;
    }
    return Object.defineProperty({
        username: ctx.username,
        userId: ctx.userId,
        permissions: ctx.permissions,
        isGuest: ctx.isGuest
    }, 'rbac', { value: ctx.rbac });
}

function menuToService(menu, userAgent) {
    var service = (config.services || []).find(function(s) { return s.id === menu.serviceId; });
    var item = {
        id: menu.id,
        serviceId: menu.serviceId || null,
        title: menu.title,
        description: menu.description || (service && service.description) || '',
        type: menu.type || (service && service.type) || 'external',
        icon: menu.icon || (service && service.icon) || '📦',
        newTab: !!(service && service.newTab)
    };
    if (menu.url || (service && service.type === 'external')) {
        item.url = menu.url || (service && service.url);
    } else if (menu.path || (service && (service.type === 'proxy' || service.type === 'hub'))) {
        item.path = menu.path || (service && service.path) || '/';
        if (service && (service.type === 'proxy' || service.type === 'hub')) {
            item.path = getServiceEntryHref(service, userAgent);
        }
    } else if (service) {
        if (service.type === 'proxy' || service.type === 'hub') item.path = getServiceEntryHref(service, userAgent);
        else item.url = service.url;
    }
    return item;
}

function publicServices(userCtx, userAgent) {
    if (!userCtx) return [];
    return getVisibleMenus(userCtx.rbac, userCtx.permissions)
        .filter(function(menu) { return menu.id !== 'menu_admin'; })
        .map(function(menu) { return menuToService(menu, userAgent); });
}

async function handleApi(req, res, url, session) {
    if (url.pathname === '/api/me/torn-toolbox-access' && req.method === 'GET') {
        res.setHeader('Cache-Control', 'no-store');
        return json(res, 200, { ok: true, ...tornToolboxAccess(req, session, config, (request, actor, module, cfg, action) =>
            requestDataAccess(request, actor, module, cfg, action, actor.rbac)) });
    }
    const moduleHandler = moduleApiHandler(url.pathname);
    if (moduleHandler) {
        try {
            const module = findModuleApi(url.pathname);
            // Author-published text remains a separate deliberately public projection.
            const publicRead = module.id === 'knowledge' && url.pathname.startsWith('/api/knowledge/public');
            const access = requestDataAccess(req, session, module.id, config, publicRead ? 'read' : undefined, session.rbac);
            auditDataAccess(req, res, access);
            if (access.binding) { stripPortalIdentity(req); req.url = url.pathname + url.search; return proxyHttpRequest(access.binding, req, res); }
            return await moduleHandler(req, res, url, scopedSession(session, access), { json, config, resourceMonitor, identity });
        } catch (error) { return json(res, error.status || 403, { ok: false, error: error.message }); }
    }
    if (url.pathname === '/api/me/data-scopes') {
        const moduleId = url.searchParams.get('module') || moduleForPath(url.searchParams.get('path') || '', config.services);
        if (!accessModules(config.services).some(m => m.id === moduleId)) return json(res, 400, { ok: false, error: '模块不存在' });
        if (req.method === 'GET') {
            let selected = null; try { selected = requestDataAccess(req, session, moduleId, config, 'read', session.rbac).scope; } catch { /* Revoked selection must be replaced explicitly. */ }
            return json(res, 200, { ok: true, module: moduleId, selected, scopes: availableDataAccess(session, moduleId, config, session.rbac) });
        }
        if (req.method !== 'PUT') return json(res, 405, { ok: false, error: '不支持此方法' });
        try {
            const input = await readJson(req, 2048);
            req.headers['x-navigation-data-scope'] = input.scope;
            const access = requestDataAccess(req, session, moduleId, config, 'read', session.rbac);
            res.setHeader('Set-Cookie', scopeCookie(moduleId) + '=' + encodeURIComponent(access.scope) + '; Path=/; HttpOnly; SameSite=Lax' + (cookieOptions(config).secure ? '; Secure' : ''));
            return json(res, 200, { ok: true, scope: access.scope });
        } catch (error) { return json(res, error.status || 400, { ok: false, error: error.message }); }
    }
    if (url.pathname === '/api/me/data-modules' && req.method === 'GET') {
        return json(res, 200, { ok: true, modules: accessModules(config.services).map(m => ({ id: m.id,
            path: m.id === 'blog' ? '/' : m.id === 'torn-chain' ? '/torn-toolbox/chain/' : m.id === 'torn-users' ? '/torn-toolbox/chain/#users' : m.id === 'torn-factions' ? '/torn-toolbox/chain/#factions' : (config.services || []).find(s => s.id === m.id)?.path || '/' + m.id + '/' })) });
    }
    if (req.method === 'GET' && url.pathname === '/api/me') {
        var rbac = session.rbac;
        var stockManagePrefs = getStockManagePrefs(rbac, session.userId);
        let dataContext = null, visiblePermissions = session.permissions;
        try {
            const source = new URL(req.headers.referer || '', 'http://' + req.headers.host);
            const moduleId = moduleForPath(source.pathname, config.services);
            if (moduleId) {
                const access = requestDataAccess(req, session, moduleId, config, 'read', session.rbac);
                visiblePermissions = access.permissions;
                dataContext = { module: moduleId, scope: access.scope, label: access.label, writable: access.writable };
            }
        } catch { visiblePermissions = []; }
        return json(res, 200, {
            ok: true,
            username: session.username,
            userId: session.userId,
            permissions: visiblePermissions,
            dataContext,
            isGuest: !!session.isGuest,
            canAdmin: !session.isGuest && canViewAdmin(session.permissions),
            prefs: { stockManage: stockManagePrefs }
        });
    }

    if (req.method === 'PUT' && url.pathname === '/api/me/prefs') {
        if (!canViewService(session.permissions, 'stock-manage')) {
            return json(res, 403, { ok: false, error: '无权保存偏好设置' });
        }
        try {
            var body = await readJson(req);
            var rbacData = await readIdentity();
            var patch = {};
            if (body.stockManage && typeof body.stockManage === 'object') {
                var sm = body.stockManage;
                var stockPatch = {};
                if (typeof sm.dashboardVisible === 'boolean') stockPatch.dashboardVisible = sm.dashboardVisible;
                if (typeof sm.pnlVisible === 'boolean') stockPatch.pnlVisible = sm.pnlVisible;
                if (sm.colVis && typeof sm.colVis === 'object') stockPatch.colVis = sm.colVis;
                patch.stockManage = stockPatch;
            }
            updateUserPrefs(rbacData, session.userId, patch, { persist: false });
            await identity.save(rbacData);
            return json(res, 200, {
                ok: true,
                prefs: { stockManage: getStockManagePrefs(rbacData, session.userId) }
            });
        } catch (err) {
            return json(res, err.status || 400, { ok: false, error: err.message });
        }
    }

    if (req.method === 'GET' && url.pathname === '/api/services') {
        return json(res, 200, { ok: true, services: publicServices(session, req.headers['user-agent']) });
    }

    if (req.method === 'GET' && url.pathname === '/api/services/attention') {
        res.setHeader('Cache-Control', 'private, no-store');
        const services = publicServices(session, req.headers['user-agent']);
        const attention = session.isGuest ? {} : await dashboardAttention({ services,
            accessFor: module => requestDataAccess(req, session, module, config, 'read', session.rbac),
            databaseFor: module => module === 'knowledge' ? getKnowledgeDatabase() : resourcesDb || getDatabase()
        });
        return json(res, 200, { ok: true, attention });
    }

    if (req.method === 'GET' && url.pathname === '/api/menus') {
        var rbacMenus = session.rbac;
        var menus = getVisibleMenus(rbacMenus, session.permissions).map(function(menu) {
            return menuToService(menu, req.headers['user-agent']);
        });
        return json(res, 200, { ok: true, menus: menus });
    }

    if (req.method === 'POST' && url.pathname === '/api/logout') {
        await revokePortalSession(getSession(req, getSessionSecret()), identity, config);
        if (!session.isGuest) await auditSecurity('session-revoke', session.userId);
        res.setHeader('Set-Cookie', clearSessionCookie(cookieOptions(config)));
        return json(res, 200, { ok: true });
    }

    if (url.pathname.startsWith('/api/piclist/')) {
        if (!sameOriginWrite(req)) return json(res, 403, { ok: false, error: '不允许跨站写入' });
        let access;
        try {
            access = requestDataAccess(req, session, 'piclist', config, undefined, session.rbac);
            auditDataAccess(req, res, access);
            if (access.binding) { stripPortalIdentity(req); return proxyHttpRequest(access.binding, req, res); }
        }
        catch (error) { return json(res, error.status || 403, { ok: false, error: error.message }); }
        var piclistService = (config.services || []).find(function(service) { return service.id === 'piclist'; });
        if (!piclistService || !canViewService(session.permissions, 'piclist')) {
            return json(res, 403, { ok: false, error: '无权访问 PicList 管理' });
        }
        const canEdit = !session.isGuest && access.writable && canEditService(session.permissions, 'piclist');
        if (req.method === 'GET' && url.pathname === '/api/piclist/status') {
            try {
                return json(res, 200, {
                    ok: true,
                    canEdit,
                    status: await getPiclistStatus(piclistService, { includeManagement: canEdit })
                });
            } catch (err) {
                return json(res, 500, { ok: false, error: err.message });
            }
        }
        if (!canEdit) {
            return json(res, 403, { ok: false, error: '无权修改 PicList 配置' });
        }
        if (req.method === 'PUT' && url.pathname === '/api/piclist/config') {
            try {
                var piclistBody = await readJson(req, 64 * 1024);
                var saved = await savePiclistConfig(piclistBody);
                try {
                    var restarted = await restartPiclist();
                    return json(res, 200, { ok: true, config: saved, restart: restarted });
                } catch (restartError) {
                    return json(res, 500, {
                        ok: false,
                        configSaved: true,
                        error: '配置已保存，但 PicList 重启失败：' + restartError.message
                    });
                }
            } catch (err) {
                return json(res, 400, { ok: false, error: err.message });
            }
        }
        if (req.method === 'POST' && url.pathname === '/api/piclist/restart') {
            try {
                return json(res, 200, { ok: true, restart: await restartPiclist() });
            } catch (err) {
                return json(res, 500, { ok: false, error: 'PicList 重启失败：' + err.message });
            }
        }
    }

    if (url.pathname.startsWith('/api/admin/')) {
        if (session.isGuest) {
            return json(res, 401, { ok: false, error: '请先登录' });
        }
        if (url.pathname === '/api/admin/security') return handlePortalSecurity({ req, res, session, config, json, readJson,
            repository: identity, secret: getSessionSecret(), factorSecret: mfaSecret(), limiter: enrollmentLimiter });
        return handleAdminApi(req, res, url, session, config, json, readJson, identity, auditSecurity);
    }

    return json(res, 404, { ok: false, error: 'Not Found' });
}

async function handleLoginApi(req, res) {
    if (req.method !== 'POST' || new URL(req.url, 'http://127.0.0.1').pathname !== '/api/login') {
        return false;
    }
    try {
        if (!sameOriginWrite(req)) return json(res, 403, { ok: false, error: '不允许跨站写入' });
        var body = await readJson(req, 8192);
        const oauth = body.oauthFactor === true;
        const challenge = oauth ? readMfaChallenge(parseCookies(req).portal_mfa, getSessionSecret()) : null;
        if (oauth && !challenge) return json(res, 401, { ok: false, error: 'OAuth 登录验证已过期，请重新登录' });
        if (!oauth && (typeof body.username !== 'string' || typeof body.password !== 'string' || body.username.length > 128 || body.password.length > 1024)) return json(res, 400, { ok: false, error: '登录信息无效' });
        const current = await readIdentity();
        const loginName = oauth ? current.users.find(user => user.id === challenge.uid)?.username || '' : body.username;
        const retry = loginLimiter.check(req, loginName, config);
        if (retry) { res.setHeader('Retry-After', String(retry)); return json(res, 429, { ok: false, error: '登录尝试过于频繁，请稍后重试' }); }
        const firstFactor = rbac => oauth ? rbac.users.find(user => user.id === challenge.uid && user.enabled !== false) :
            verifyLogin(body.username, body.password, config, rbac);
        const initialUser = firstFactor(current);
        if (!initialUser) {
            loginLimiter.failure(req, loginName, config);
            return json(res, 401, { ok: false, error: '用户名或密码错误' });
        }
        const needsFactor = oauth || !!initialUser.mfa;
        if (needsFactor && !body.code) return json(res, 401, { ok: false, factorRequired: true, error: '请输入验证器验证码或恢复码' });
        const login = needsFactor ? await editIdentity(identity, config, rbac => {
            const user = firstFactor(rbac);
            if (!user) return null;
            const method = oauth ? acceptMfaChallenge(user, challenge, body.code, mfaSecret()) : consumeFactor(user, body.code, mfaSecret());
            return method ? { save: true, user, method } : null;
        }) : { user: initialUser };
        if (!login) {
            loginLimiter.failure(req, loginName, config);
            await auditSecurity('login-factor-failed', initialUser.id, '', 401);
            return json(res, 401, { ok: false, factorRequired: true, error: '验证码或恢复码无效' });
        }
        loginLimiter.success(req, loginName, config);
        const options = cookieOptions(config);
        res.setHeader('Set-Cookie', [createSessionCookie(login.user.id, getSessionSecret(), { ...options, mfaVersion: login.user.mfa?.version }), clearMfaChallenge(options)]);
        await auditSecurity(login.method ? `login-${login.method}` : 'login-password', login.user.id);
        return json(res, 200, { ok: true });
    } catch (err) {
        return json(res, err.status || 400, { ok: false, error: err.message });
    }
}

function isWriteMethod(method) {
    return method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE';
}

function isPublicProxyService(service) {
    return !!(service && service.publicAccess);
}

function proxyRouteOpts(req) {
    return { referer: req.headers.referer || req.headers.referrer || '' };
}

/** NapCat / 思源笔记需编辑权限才能进入；PicList 复用笔记编辑权限。 */
function canAccessProxiedService(permissions, service) {
    if (service.id === 'piclist') {
        return canEditService(permissions, 'notes');
    }
    if (service.id === 'napcat' || service.id === 'notes') {
        return canEditService(permissions, service.id);
    }
    return canViewService(permissions, service.id);
}

function handleProxyRoute(req, res, presetCtx) {
    return handleProxyRouteAsync(req, res, presetCtx);
}

async function handleProxyRouteAsync(req, res, presetCtx) {
    var ctx = presetCtx || resolveProxyContext(config.services, req.url, proxyRouteOpts(req));
    if (!ctx) return false;

    var browserUrl = new URL(req.url, 'http://127.0.0.1');

    var proxySession = null;
    var dataAccess = null;
    if (isPublicProxyService(ctx.service)) {
        // 无需 Portal 登录；读写限制由上游发布内核（:6808 只读模式）负责。
        // 思源 API 即使用 POST 拉取文档，不可在 Portal 层拦截 POST。
        try {
            const rbac = await readIdentity();
            const publicSession = resolveRequestUser(req, config, rbac);
            dataAccess = requestDataAccess(req, publicSession || {}, ctx.service.id, config, 'read', rbac);
            if (dataAccess.binding) ctx = { ...ctx, service: { ...dataAccess.binding, id: ctx.service.id, path: ctx.service.path } };
        } catch (error) { sendError(req, res, browserUrl, error.status || 403, error.message); return true; }
    } else {
        if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !sameOriginRequest(req)) {
            sendError(req, res, browserUrl, 403, '不允许跨站写入');
            return true;
        }
        proxySession = await requireAuth(req, res);
        if (!proxySession) return true;

        if (!canAccessProxiedService(proxySession.permissions, ctx.service)) {
            var serviceTitle = ctx.service.title || ctx.service.id;
            var hint = ctx.service.id === 'napcat'
                ? 'NapCat 管理需编辑权限，请联系管理员分配。'
                : ctx.service.id === 'notes'
                ? '笔记需编辑权限，请联系管理员分配。'
                : '如需访问，请联系管理员分配权限，或登录具备相应权限的账号。';
            sendError(req, res, new URL(req.url, 'http://127.0.0.1'), 403, '无权访问该服务', {
                title: '无权访问该服务',
                message: '您没有访问「' + serviceTitle + '」的权限',
                hint: hint
            });
            return true;
        }
        if (ctx.service.id === 'stock-manage'
            && browserUrl.pathname.startsWith('/stock-manage/quant')
            && !hasStockManageFeature(proxySession.permissions, 'tab-quant', 'view')) {
            sendError(req, res, new URL(req.url, 'http://127.0.0.1'), 403, '无权访问量化分析', {
                title: '无权访问量化分析',
                message: '您没有量化分析菜单权限',
                hint: '请联系管理员分配「量化分析 Tab」权限。'
            });
            return true;
        }
        if (ctx.service.id === 'stock-manage'
            && browserUrl.pathname.startsWith('/stock-manage/backtest')
            && !hasStockManageFeature(proxySession.permissions, 'tab-backtest', 'view')) {
            sendError(req, res, new URL(req.url, 'http://127.0.0.1'), 403, '无权访问回测计算器', {
                title: '无权访问回测计算器',
                message: '您没有回测计算器菜单权限',
                hint: '请联系管理员分配「回测计算器 Tab」权限。'
            });
            return true;
        }
        var canWriteProxy = ctx.service.id === 'piclist'
            ? canEditService(proxySession.permissions, 'notes')
            : canWriteService(proxySession.permissions, ctx.service.id);
        if (ctx.service.id === 'notifications'
            && browserUrl.pathname === '/notifications/api/test/slack'
            && req.method === 'POST') {
            canWriteProxy = canTestNotificationSlack(proxySession.permissions);
        }
        if (ctx.service.id === 'notifications'
            && /^\/notifications\/api\/integrations\/(stock|undercut|company)(\/test)?$/.test(browserUrl.pathname)
            && isWriteMethod(req.method)) {
            canWriteProxy = canManageBusinessNotification(proxySession.permissions,
                browserUrl.pathname.endsWith('/test') ? 'test' : 'save');
        }
        if (isWriteMethod(req.method) && !canWriteProxy) {
            sendError(req, res, new URL(req.url, 'http://127.0.0.1'), 403, '该服务为只读权限，无法修改');
            return true;
        }
        try {
            dataAccess = requestDataAccess(req, proxySession, ctx.service.id, config,
                ['notes', 'napcat', 'piclist'].includes(ctx.service.id) ? 'write' : undefined, proxySession.rbac);
            auditDataAccess(req, res, dataAccess);
            if (dataAccess.binding) ctx = { ...ctx, service: { ...dataAccess.binding, id: ctx.service.id, path: ctx.service.path } };
        } catch (error) { sendError(req, res, browserUrl, error.status || 403, error.message); return true; }
    }

    var proxyUrl = new URL(ctx.proxyUrl, 'http://127.0.0.1');
    if (ctx.service.id === 'notifications' && ['GET', 'HEAD'].includes(req.method)) {
        const prefix = ctx.service.path.replace(/\/$/, '');
        const path = proxyUrl.pathname.startsWith(prefix + '/') ? proxyUrl.pathname.slice(prefix.length) : proxyUrl.pathname;
        const readsConfig = (path.startsWith('/api/') || path === '/health') && path !== '/api/status';
        if (readsConfig && !canViewNotificationConfig(dataAccess.permissions)) {
            sendError(req, res, browserUrl, 403, '无权查看通知配置');
            return true;
        }
    }

    var napcatCanonical = napcatCanonicalWebuiPath(ctx.service, browserUrl.pathname);
    if (napcatCanonical) {
        var napcatTarget = new URL(napcatCanonical + browserUrl.search, 'http://127.0.0.1');
        napcatTarget.searchParams.delete('token');
        redirect(res, napcatTarget.pathname + napcatTarget.search);
        return true;
    }

    if (ctx.service.id === 'notes') {
        var notesPrefix = ctx.service.path.replace(/\/$/, '');
        if (browserUrl.pathname === notesPrefix || browserUrl.pathname === notesPrefix + '/') {
            var notesEntry = new URL(getServiceEntryHref(ctx.service, req.headers['user-agent']), 'http://127.0.0.1');
            redirect(res, notesEntry.pathname + notesEntry.search);
            return true;
        }
    }

    if (ctx.service.id === 'siyuan-publish') {
        var publishPrefix = ctx.service.path.replace(/\/$/, '');
        if (browserUrl.pathname === publishPrefix) {
            redirect(res, publishPrefix + '/');
            return true;
        }
    }

    if (browserUrl.pathname.endsWith('/web_login')) {
        if (ctx.service.id === 'napcat') {
            var napcatEntry = new URL(getServiceEntryHref(ctx.service, req.headers['user-agent']), 'http://127.0.0.1');
            redirect(res, napcatEntry.pathname + napcatEntry.search);
            return true;
        }
        var entry = new URL(getServiceEntryHref(ctx.service, req.headers['user-agent']), 'http://127.0.0.1');
        if (ctx.service.adminToken && ctx.service.id !== 'napcat') {
            entry.searchParams.set('token', ctx.service.adminToken);
        }
        redirect(res, entry.pathname + entry.search);
        return true;
    }

    if (ctx.service.adminToken && ctx.service.id !== 'napcat' && !proxyUrl.searchParams.get('token')) {
        if (browserUrl.pathname.startsWith('/api/')) {
            // 非 NapCat API 不走 URL token 重定向，直接转发
        } else if (browserUrl.pathname === '/webui' || browserUrl.pathname.startsWith('/webui/')) {
            browserUrl.searchParams.set('token', ctx.service.adminToken);
            redirect(res, browserUrl.pathname + browserUrl.search);
        } else {
            proxyUrl.searchParams.set('token', ctx.service.adminToken);
            redirect(res, proxyUrl.pathname + proxyUrl.search);
        }
        if (!browserUrl.pathname.startsWith('/api/')) {
            return true;
        }
    }

    var notesCanEdit = ctx.service.id === 'notes'
        && proxySession
        && canEditService(proxySession.permissions, 'notes')
        && ctx.service.accessAuthCode;

    if (notesCanEdit) {
        if (isSiyuanCheckAuthPath(browserUrl.pathname, ctx.service) && req.method === 'GET') {
            var authed = await ensureSiyuanAuth(ctx.service, req, res, true, { refresh: true });
            if (authed) {
                var target = resolveSiyuanRedirectTarget(
                    ctx.service,
                    browserUrl,
                    req.headers['user-agent'],
                    siyuanEntryPath
                );
                redirect(res, target);
                return true;
            }
        } else {
            await ensureSiyuanAuth(ctx.service, req, res, true);
        }
    }

    stripPortalIdentity(req);
    const identityService = ['stock-manage', 'qqq-dip', 'torn-undercut', 'torn-company'].includes(ctx.service.id);
    if (identityService && proxySession) {
        if (portfolioProxyKey && ['stock-manage', 'qqq-dip'].includes(ctx.service.id)) {
            if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(ctx.service.internalUrl).hostname)) {
                sendError(req, res, browserUrl, 503, '股票服务代理目标必须绑定本机');
                return true;
            }
            req.headers[portfolioProxyHeader] = portfolioProxyKey;
        }
        req.headers['x-portal-user-id'] = String(dataAccess?.ownerId || proxySession.userId);
        req.headers['x-portal-username'] = String(proxySession.username || '');
        req.headers['x-portal-permissions'] = Buffer
            .from(JSON.stringify(dataAccess?.permissions || proxySession.permissions || []), 'utf8')
            .toString('base64url');
    }
    req.url = ctx.proxyUrl;
    await proxyHttpRequest(ctx.service, req, res);
    return true;
}

async function handleRequest(req, res) {
    if (req.method === 'GET' && ['/healthz', '/readyz'].includes(new URL(req.url, 'http://localhost').pathname)) {
        if (req.url.startsWith('/readyz')) {
            if (process.env.NAVIGATION_DATABASE_ENGINE !== 'postgres') getDatabase().prepare('SELECT 1').get();
            try {
                await identity.ready(); await checkMingliPostgres(); await checkBlogPostgres(); await checkKnowledgeDatabase();
                if (resourcesDb) await verifyConfiguredPostgres(resourcesDb);
                const tornUrl = postgresUrlFor('tornUsers');
                if (tornUrl) await verifyConfiguredPostgres(portalPostgresDatabase(tornUrl));
            }
            catch { return json(res, 503, { ok: false, service: 'portal' }); }
        }
        return json(res, 200, { ok: true, service: 'portal' });
    }
    if (serveUiAsset(req, res)) return;
    var url = new URL(req.url, 'http://127.0.0.1');
    var canonicalPage = canonicalPortalPagePath(url.pathname);
    if (canonicalPage && canonicalPage !== url.pathname) {
        res.writeHead(308, { Location: canonicalPage + url.search });
        return res.end();
    }
    if (url.pathname.startsWith('/api/knowledge/worker/')) {
        const rbac = await readIdentity();
        const db = knowledgePostgresDatabase();
        return handleKnowledgeWorkerApi(req, res, url, json, uid => {
            const ctx = resolveSessionUser({ userId: uid }, config, rbac);
            const s = ctx && { userId: uid, permissions: ctx.permissions, isGuest: ctx.user.username === (config.auth?.guestUsername || 'guest') };
            return ctx?.rbac?.accessPolicy?.modules?.knowledge?.enabled !== false && canKnowledge(s) && canKnowledge(s, 'process:edit') && canKnowledge(s, 'worker:edit');
        }, db && createPostgresKnowledgeStore(db) || undefined);
    }
    if (url.pathname === '/api/internal/bookkeeping/qq') {
        if (req.method !== 'POST' || !internalQqAuthorized(req)) return json(res, 403, {ok:false,error:'Forbidden'});
        try {
            const rbac = await readIdentity();
            const backend = await getBookkeepingBackend();
            const input = await readJson(req, 65536), service = backend.createQq(uid => {
                const ctx = resolveSessionUser({userId:uid}, config, rbac);
                return ctx && ctx.rbac?.accessPolicy?.modules?.bookkeeping?.enabled !== false ? {permissions:ctx.permissions,isGuest:ctx.user.username === (config.auth?.guestUsername || 'guest')} : null;
            });
            if (input.ack) { await service.ack(String(input.ack)); return json(res,200,{ok:true}); }
            return json(res,200,{ok:true,...(await service.process(input.event || {}))});
        } catch(e) {return json(res,400,{ok:false,error:e.message});}
    }
    var route = resolveRoute(config.services, url.pathname, req.method, url.search, proxyRouteOpts(req));

    if (route.kind === 'portal-oauth') {
        if (route.oauthAction === 'providers') {
            return json(res, 200, { ok: true, providers: listOAuthProviders(config) });
        }
        if (route.oauthAction === 'start') {
            return handleOAuthStart(route.oauthProvider, req, res, config, getSessionSecret());
        }
        return handleOAuthCallback(route.oauthProvider, req, res, config, getSessionSecret(), identity, auditSecurity);
    }

    if (route.kind === 'portal-api') {
        if (!sameOriginWrite(req)) return json(res, 403, { ok: false, error: '不允许跨站写入' });
        if (url.pathname === '/api/login') {
            await handleLoginApi(req, res);
            return;
        }
        var session = await requireAuth(req, res);
        if (!session) return;
        return handleApi(req, res, url, session);
    }

    if (route.kind === 'proxy') {
        if (await handleProxyRoute(req, res, { service: route.service, proxyUrl: route.proxyUrl })) return;
        return json(res, 404, { ok: false, error: 'Not Found' });
    }

    if (route.kind === 'not-found') {
        return json(res, 404, { ok: false, error: 'Not Found' });
    }
    if (req.method === 'GET' && (url.pathname.endsWith('/') || url.pathname.endsWith('.html'))) {
        const pageModule = url.pathname === '/' || url.pathname === '/index.html' ? null
            : url.pathname.startsWith('/torn-toolbox/chain/') ? 'torn-chain'
            : accessModules(config.services).find(m => url.pathname.startsWith('/' + m.id + '/'))?.id;
        if (pageModule && !modulePolicy(await readIdentity(), pageModule, config.services).enabled) return sendError(req, res, url, 403, '模块已由管理员停用');
    }

    if (req.method === 'GET' && (url.pathname === '/piclist/manage'
        || url.pathname === '/piclist/manage/'
        || url.pathname === '/piclist/manage/index.html')) {
        var piclistSession = await requireAuth(req, res, { requireLogin: true });
        if (!piclistSession) return;
        if (!canViewService(piclistSession.permissions, 'piclist')) {
            return sendError(req, res, url, 403, '无权访问该服务', {
                title: '无权访问 PicList',
                message: '您没有访问「PicList 图床」的权限',
                hint: '请联系管理员分配 PicList 查看权限。'
            });
        }
        return serveStatic(path.join(PUBLIC_DIR, 'piclist.html'), res);
    }

    if (['/resources', '/resources/', '/resources/index.html', '/resources.html'].includes(path.posix.normalize(url.pathname))) {
        var resourceSession = await requireAuth(req, res);
        if (!resourceSession) return;
        res.setHeader('Cache-Control', 'no-store');
        if (!canViewResources(resourceSession)) {
            return sendError(req, res, url, 403, '无权查看资源管理', {
                title: '无权访问资源管理', hint: '资源管理需编辑权限，请联系管理员分配，或登录具备相应权限的账号。'
            });
        }
        return serveStatic(path.join(PUBLIC_DIR, 'resources', 'index.html'), res);
    }

    if (['/knowledge', '/knowledge/', '/knowledge/index.html', '/knowledge/public', '/knowledge/public/', '/knowledge/public.html', '/knowledge/public/index.html'].includes(path.posix.normalize(url.pathname))) {
        const knowledgeSession = await requireAuth(req, res);
        if (!knowledgeSession) return;
        res.setHeader('Cache-Control', 'no-store');
        if (!canKnowledge(knowledgeSession)) return sendError(req, res, url, 403, '请登录具备知识库权限的账号', { title: '无权访问知识库' });
        const publicReader = knowledgeSession.isGuest || url.pathname.startsWith('/knowledge/public');
        return serveStatic(path.join(PUBLIC_DIR, 'knowledge', publicReader ? 'public.html' : 'index.html'), res);
    }

    if (['/cloud-upload', '/cloud-upload/', '/cloud-upload/index.html'].includes(path.posix.normalize(url.pathname))) {
        const cloudSession = await requireAuth(req, res);
        if (!cloudSession) return;
        res.setHeader('Cache-Control', 'no-store');
        if (!canCloudUpload(cloudSession)) return sendError(req, res, url, 403, '请登录具备云盘上传权限的账号', { title: '无权访问云盘上传' });
        return serveStatic(path.join(PUBLIC_DIR, 'cloud-upload', 'index.html'), res);
    }

    if (['/mingli', '/mingli/', '/mingli/index.html'].includes(path.posix.normalize(url.pathname))) {
        var mingliSession = await requireAuth(req, res);
        if (!mingliSession) return;
        res.setHeader('Cache-Control', 'no-store');
        if (!canMingli(mingliSession)) return sendError(req, res, url, 403, '无权访问命理模块', {
            title: '无权访问命理模块', hint: '请登录后访问；每个账号仅可查看自己的案例。'
        });
        return serveStatic(path.join(PUBLIC_DIR, 'mingli', 'index.html'), res);
    }

    if (['/bookkeeping', '/bookkeeping/', '/bookkeeping/index.html'].includes(path.posix.normalize(url.pathname))) {
        var bookkeepingSession = await requireAuth(req, res);
        if (!bookkeepingSession) return;
        res.setHeader('Cache-Control', 'no-store');
        if (!canBookkeep(bookkeepingSession)) return sendError(req, res, url, 403, '无权访问记账模块', {
            title: '无权访问记账模块', hint: '请登录具备记账权限的账号；每个账号仅可访问自己的账本。'
        });
        return serveStatic(path.join(PUBLIC_DIR, 'bookkeeping', 'index.html'), res);
    }

    if (url.pathname === '/codex-cli' || url.pathname.startsWith('/codex-cli/')) {
        var codexSession = await requireAuth(req,res);
        if (!codexSession) return;
        if (!canCodexCli(codexSession)) return sendError(req,res,url,403,'无权访问Codex CLI模块');
        var codexFile = url.pathname.replace(/^\/codex-cli\/?/,'') || 'index.html';
        if (codexSession.isGuest && !['index.html','public.html','public.js','style.css','generated/main.js'].includes(codexFile)) return json(res,403,{ok:false,error:'请登录后访问会话工作台'});
        if (codexSession.isGuest && codexFile === 'index.html') codexFile = 'public.html';
        if (!['index.html','app.js','style.css','chat.js','chat.css','todos.js','todos.css','public.html','public.js','generated/main.js'].includes(codexFile)) return json(res,404,{ok:false,error:'Not Found'});
        return serveStatic(path.join(PUBLIC_DIR,'codex-cli',codexFile),res);
    }

    if (url.pathname === '/torn-toolbox/shopping' || url.pathname.startsWith('/torn-toolbox/shopping/')) {
      const session = await requireAuth(req,res); if (!session) return;
      if (!hasPermission(session.permissions, 'torn-shopping:view')) return json(res,403,{ok:false,error:'无权访问扫货助手'});
      const file = url.pathname.replace(/^\/torn-toolbox\/shopping\/?/, '') || 'index.html';
      if (!['index.html','app.js','style.css'].includes(file)) return json(res,404,{ok:false});
      res.setHeader('Cache-Control','no-store'); return serveStatic(path.join(PUBLIC_DIR,'torn-toolbox','shopping',file),res);
    }
    if (url.pathname === '/torn-toolbox/chain' || url.pathname.startsWith('/torn-toolbox/chain/')) {
        const chainSession = await requireAuth(req, res);
        if (!chainSession) return;
        if (!canTornChain(chainSession)) return sendError(req, res, url, 403, '无权访问监控');
        const file = url.pathname.replace(/^\/torn-toolbox\/chain\/?/, '') || 'index.html';
        if (!TORN_MONITOR_ASSETS.includes(file)) return json(res, 404, { ok: false, error: 'Not Found' });
        res.setHeader('Cache-Control', 'no-store');
        return serveStatic(path.join(PUBLIC_DIR, 'torn-toolbox', 'chain', file), res);
    }

    var hubPath = '/torn-toolbox';
    if (url.pathname === hubPath || url.pathname === hubPath + '/' || url.pathname === hubPath + '/index.html') {
        var hubSession = await requireAuth(req, res);
        if (!hubSession) return;
        if (!canViewService(hubSession.permissions, 'torn-toolbox')) {
            return sendError(req, res, url, 403, '无权访问该服务', {
                title: '无权访问该服务',
                message: '您没有访问「Torn 工具箱」的权限',
                hint: '如需访问，请联系管理员分配权限，或登录具备相应权限的账号。'
            });
        }
        if (serveStatic(path.join(PUBLIC_DIR, 'torn-toolbox', 'index.html'), res)) return;
    }

    if (url.pathname === '/' || url.pathname === '/index.html') {
        var homeSession = await requireAuth(req, res);
        if (!homeSession) return;
        return serveStatic(path.join(PUBLIC_DIR, 'dashboard.html'), res);
    }

    if (url.pathname === '/admin/') {
        var adminSession = await requireAuth(req, res, { requireLogin: true });
        if (!adminSession) return;
        if (!canViewAdmin(adminSession.permissions)) {
            return redirect(res, '/');
        }
        if (serveStatic(path.join(PUBLIC_DIR, 'admin.html'), res)) return;
    }

    if (url.pathname === '/login/') {
        var loginSession = getSession(req, getSessionSecret());
        if (loginSession && resolveSessionUser(loginSession, config, await readIdentity())) {
            return redirect(res, '/');
        }
        if (serveStatic(path.join(PUBLIC_DIR, 'login.html'), res)) return;
    }

    if (url.pathname === '/error.html') {
        var q = url.searchParams;
        var html = renderErrorPage({
            status: Number(q.get('status')) || 403,
            title: q.get('title') || '无权访问',
            message: q.get('message') || '无权访问该服务',
            hint: q.get('hint') || '',
            showLogin: q.get('login') !== '0'
        });
        return sendHtml(res, Number(q.get('status')) || 403, html);
    }

    var staticPath = path.normalize(path.join(PUBLIC_DIR, url.pathname));
    if (serveStatic(staticPath, res)) return;

    json(res, 404, { ok: false, error: 'Not Found' });
}

var server = http.createServer((req, res) => {
    instrumentRequest(req, res, 'portal');
    res.__acceptEncoding = String(req.headers['accept-encoding'] || '');
    if (cookieOptions(config).secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    handleRequest(req, res).catch(error => {
        console.error(JSON.stringify({ service: 'portal', requestId: req.requestId, event: 'request_failed', code: error.code || 'REQUEST_ERROR' }));
        if (!res.headersSent && !res.destroyed) json(res, error.status || 503, { ok: false, error: '请求暂时无法处理，请稍后重试', requestId: req.requestId });
        else res.destroy();
    });
});

server.on('upgrade', async function(req, socket, head) {
    var proxyCtx = resolveProxyContext(config.services, req.url, proxyRouteOpts(req));
    if (!proxyCtx) {
        socket.destroy();
        return;
    }
    if (isPublicProxyService(proxyCtx.service)) {
        try {
            const rbac = await readIdentity();
            const access = requestDataAccess(req, resolveRequestUser(req, config, rbac) || {}, proxyCtx.service.id, config, 'read', rbac);
            if (access.binding) proxyCtx = { ...proxyCtx, service: { ...access.binding, id: proxyCtx.service.id, path: proxyCtx.service.path } };
        } catch { socket.destroy(); return; }
        stripPortalIdentity(req);
        req.url = proxyCtx.proxyUrl;
        proxyWebSocket(proxyCtx.service, req, socket, head);
        return;
    }
    if (!sameOriginRequest(req)) {
        socket.destroy();
        return;
    }
    let ctx;
    try { ctx = await requestIdentity(req); }
    catch { socket.destroy(); return; }
    if (!ctx) {
        socket.destroy();
        return;
    }
    if (!canAccessProxiedService(ctx.permissions, proxyCtx.service)) {
        socket.destroy();
        return;
    }
    try {
        const access = requestDataAccess(req, ctx, proxyCtx.service.id, config, 'write', ctx.rbac);
        if (access.binding) proxyCtx = { ...proxyCtx, service: { ...access.binding, id: proxyCtx.service.id, path: proxyCtx.service.path } };
    } catch { socket.destroy(); return; }
    if (proxyCtx.service.id === 'notes'
        && canEditService(ctx.permissions, 'notes')
        && proxyCtx.service.accessAuthCode
        && !hasSiyuanCookie(req)) {
        var setCookies = await loginSiyuanSession(proxyCtx.service);
        if (setCookies) appendCookieHeader(req, setCookies);
    }
    stripPortalIdentity(req);
    req.url = proxyCtx.proxyUrl;
    proxyWebSocket(proxyCtx.service, req, socket, head);
});

var host = config.server?.host || '127.0.0.1';
var port = config.server?.port || 8080;
const preflightPort = process.env.NAVIGATION_PORTAL_PREFLIGHT_PORT;
if (preflightPort !== undefined) {
    if (!/^\d{5}$/.test(preflightPort) || Number(preflightPort) > 65535) throw new Error('Invalid Portal preflight port');
    host = '127.0.0.1';
    port = Number(preflightPort);
}

await checkKnowledgeDatabase();
server.listen(port, host, async function() {
    // Allow an isolated readiness check without a second consumer of the live queues.
    if (preflightPort !== undefined) return;
    if (!config.runtime?.externalWorkers) {
        try {
            const blogDb = (await getBlogPostgresRepository())?.db || getDatabase();
            startMediaCleanup(blogDb);
            (await getBookkeepingBackend()).startAssetHistory({});
            await resumeVideoJobs(blogDb, config);
            startThumbnailWorker(blogDb);
        } catch (error) { console.error('[portal background start]', error.code || error.name); }
    }
    startGeminiJobs(getKnowledgeDatabase(), knowledgeDirectory, async uid => {
        const ctx = resolveSessionUser({ userId: uid }, config, await readIdentity());
        const s = ctx && { userId: uid, permissions: ctx.permissions, isGuest: ctx.user.username === (config.auth?.guestUsername || 'guest') };
        return ctx?.rbac?.accessPolicy?.modules?.knowledge?.enabled !== false && canKnowledge(s) && canKnowledge(s, 'process:edit');
    });
    startKnowledgeImports(getKnowledgeDatabase(), knowledgeDirectory, async (uid, batch = false) => {
        const ctx = resolveSessionUser({ userId: uid }, config, await readIdentity());
        const s = ctx && { userId: uid, permissions: ctx.permissions, isGuest: ctx.user.username === (config.auth?.guestUsername || 'guest') };
        return ctx?.rbac?.accessPolicy?.modules?.knowledge?.enabled !== false && ['view', 'import:edit', 'upload:edit', 'process:edit', ...(batch ? ['queue:edit'] : [])].every(action => canKnowledge(s, action));
    });
    startCloudUploadWorker({ identity, config, authorize: async uid => {
        const ctx = resolveSessionUser({ userId: uid }, config, await readIdentity());
        const s = ctx && { userId: uid, permissions: ctx.permissions, isGuest: ctx.user.username === (config.auth?.guestUsername || 'guest') };
        return !!ctx && !s.isGuest && ctx.rbac?.accessPolicy?.modules?.['cloud-upload']?.enabled !== false
            && canCloudUpload(s) && canCloudUpload(s, 'upload:edit');
    } });
    console.log('服务导航门户已启动: http://' + (host === '0.0.0.0' ? '127.0.0.1' : host) + ':' + port);
    if (host === '0.0.0.0' && port === 80) {
        console.log('外网访问: http://<公网IP>/');
    }
    console.log('未登录访客默认使用 guest 账号权限；管理员可访问 /admin/');
});

for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
    stopCloudUploadWorker();
    server.close(() => process.exit(0));
    server.closeIdleConnections();
    setTimeout(() => { server.closeAllConnections(); process.exit(0); }, 30000).unref();
});
