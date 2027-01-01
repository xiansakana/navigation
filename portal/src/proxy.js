import { injectPageScripts } from './page-shell.js';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { gzipSync, brotliCompressSync, constants as zlibConstants } from 'node:zlib';
import { siyuanEntryPath } from './router.js';
import { portfolioProxyHeader } from '../../shared/portfolio-user.js';

export { siyuanEntryPath } from './router.js';

function isPortalCookie(value) {
    const name = value.split('=', 1)[0].trim();
    return name === 'portal_session' || name === 'portal_oauth_state' || name === 'portal_mfa' || name.startsWith('portal_scope_');
}

function serviceCookies(value) {
    return String(value || '').split(';').map(cookie => cookie.trim())
        .filter(cookie => cookie && !isPortalCookie(cookie)).join('; ');
}

function pickHeaders(reqHeaders, extra, opts) {
    var options = opts || {};
    var keys = [
        'x-request-id', 'content-type', 'authorization', 'x-api-key', 'accept', 'accept-language', 'cache-control',
        'cookie', 'user-agent', 'referer', 'origin',
        'x-portal-user-id', 'x-portal-username', 'x-portal-permissions', portfolioProxyHeader,
        'range', 'if-range',
        'sec-websocket-key', 'sec-websocket-version', 'sec-websocket-extensions'
    ];
    if (options.allowEncoding) keys.push('accept-encoding');
    var out = {};
    keys.forEach(function(key) {
        var val = key === 'cookie' ? serviceCookies(reqHeaders[key]) : reqHeaders[key];
        if (val) out[key] = val;
    });
    if (extra) Object.assign(out, extra);
    return out;
}

function readBody(req, maxBytes = 1024 * 1024) {
    return new Promise(function(resolve, reject) {
        var chunks = [];
        var size = 0;
        req.on('data', function(chunk) {
            size += chunk.length;
            if (size > maxBytes) { reject(new Error('代理改写请求体过大')); return; }
            chunks.push(chunk);
        });
        req.on('end', function() { resolve(Buffer.concat(chunks)); });
        req.on('error', reject);
    });
}

export function buildTargetUrl(service, reqUrl) {
    var base = new URL(service.internalUrl);
    if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password) {
        throw new Error('反代上游地址无效');
    }
    var prefix = service.path.replace(/\/$/, '');
    var url = new URL(reqUrl, 'http://127.0.0.1');
    var subPath;
    if (url.pathname === prefix || url.pathname.startsWith(prefix + '/')) {
        subPath = url.pathname.slice(prefix.length) || '/';
    } else {
        subPath = url.pathname || '/';
    }
    if (!subPath.startsWith('/')) subPath = '/' + subPath;
    if (service.upstreamPathPrefix) {
        var upPrefix = String(service.upstreamPathPrefix).replace(/\/$/, '');
        subPath = subPath === '/' ? upPrefix + '/' : upPrefix + subPath;
    }
    // Assign only path/query on a URL whose authority is already fixed. Passing
    // a path beginning with // to new URL(path, base) would replace the host.
    var target = new URL(base.origin);
    target.pathname = subPath || '/';
    target.search = url.search;
    if (target.origin !== base.origin) throw new Error('反代上游地址无效');
    if (service.adminToken && !subPath.startsWith('/api/')) {
        target.searchParams.set('token', service.adminToken);
    }
    return target;
}

function fixSiyuanAuthQuery(search, userAgent) {
    var params = new URLSearchParams(search || '');
    var to = params.get('to');
    if (!to || to === '/') {
        params.set('to', siyuanEntryPath(userAgent));
    }
    var q = params.toString();
    return q ? '?' + q : '';
}

function stripTokenQuery(search) {
    var params = new URLSearchParams(search || '');
    params.delete('token');
    var q = params.toString();
    return q ? '?' + q : '';
}

export function rewriteSiyuanPublishBody(text, prefix) {
    var pub = prefix.replace(/\/$/, '');
    var pubEsc = pub.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\//g, '\\/');
    var rootAlt = 'api|stage|appearance|plugins|widgets|templates|emojis|snippets|assets|export|public|history|repo|manifest|favicon|protyle|ws|upload|check-auth';
    var out = String(text)
        .replace(/https?:\/\/127\.0\.0\.1:6808/g, pub)
        .replace(/https?:\/\/[^"'\s]+:6808/g, pub);
    // 压缩 JS 里大量 "/api/xxx" 字符串，需统一加 /publish 前缀
    out = out.replace(
        new RegExp('(["\'`])/(?!' + pubEsc + '/)(' + rootAlt + ')(?=/|["\'`])', 'g'),
        '$1' + pub + '/$2'
    );
    out = out.replace(
        new RegExp('(["\'`])/(?!' + pubEsc + '/)manifest(?=\\.)', 'g'),
        '$1' + pub + '/manifest'
    );
    return out;
}

function injectSiyuanPublishShim(html, prefix) {
    if (!html.includes('<head') || html.includes('portal-siyuan-publish-shim')) return html;
    var pub = prefix.replace(/\/$/, '');
    var shim = '<script id="portal-siyuan-publish-shim">(function(){'
        + 'var P=' + JSON.stringify(pub) + ';'
        + 'var ROOT=/^\\/(api|stage|appearance|plugins|widgets|templates|emojis|snippets|assets|export|public|history|repo|manifest|favicon|protyle|ws|upload|check-auth)(\\/|$)/;'
        + 'function fix(u){if(typeof u!=="string"||u.startsWith(P+"/"))return u;'
        + 'if(u.startsWith("/")&&ROOT.test(u))return P+u;'
        + 'try{var abs=new URL(u,location.href);'
        + 'if(abs.origin===location.origin&&ROOT.test(abs.pathname))return P+abs.pathname+abs.search+abs.hash;'
        + '}catch(e){}'
        + 'if(/^wss?:\\/\\//i.test(u)){try{var w=new URL(u);'
        + 'if(w.host===location.host&&ROOT.test(w.pathname)){w.pathname=P+w.pathname;return w.toString();}'
        + '}catch(e){}}'
        + 'return u;}'
        + 'var f=window.fetch;window.fetch=function(i,o){'
        + 'if(typeof i==="string")i=fix(i);'
        + 'else if(i&&i.url){var u=fix(i.url);if(u!==i.url)i=new Request(u,i);}'
        + 'return f.call(this,i,o);};'
        + 'var WS=window.WebSocket;window.WebSocket=function(u,p){return new WS(fix(u),p);};'
        + 'var xo=XMLHttpRequest.prototype.open;XMLHttpRequest.prototype.open=function(m,u,a,s,t){return xo.call(this,m,fix(u),a,s,t);};'
        + '})();</script>';
    return html.replace(/<head[^>]*>/i, function(m) { return m + shim; });
}

function alreadyUnderPrefix(pathname, prefix) {
    return pathname === prefix || pathname.startsWith(prefix + '/') || pathname.startsWith(prefix + '?');
}

function rewriteLocation(location, service, userAgent, upstreamUrl) {
    if (!location) return location;
    var prefix = service.path.replace(/\/$/, '');
    try {
        // 相对 Location（如 desktop/）必须相对「当前上游 URL」解析，
        // 不能相对 internalUrl 根，否则 /stage/build/desktop → /desktop/。
        var loc = new URL(location, upstreamUrl || service.internalUrl);
        var base = new URL(service.internalUrl);
        if (loc.origin === base.origin) {
            if (alreadyUnderPrefix(loc.pathname, prefix)) {
                var keepSearch = service.id === 'napcat'
                    ? stripTokenQuery(loc.search)
                    : loc.search;
                return loc.pathname + keepSearch + loc.hash;
            }
            if (service.id === 'notes' && loc.pathname === '/check-auth') {
                return prefix + loc.pathname + fixSiyuanAuthQuery(loc.search, userAgent);
            }
            if (service.id === 'napcat') {
                return prefix + loc.pathname + stripTokenQuery(loc.search) + loc.hash;
            }
            if (service.id === 'siyuan-publish') {
                return prefix + loc.pathname + loc.search + loc.hash;
            }
            return prefix + loc.pathname + loc.search + loc.hash;
        }
    } catch (e) { /* ignore */ }
    if (String(location).startsWith('/') && !String(location).startsWith('//')) {
        if (alreadyUnderPrefix(String(location), prefix)) {
            if (service.id === 'napcat') {
                var keepIdx = location.indexOf('?');
                var keepPath = keepIdx >= 0 ? location.slice(0, keepIdx) : location;
                var keepQ = keepIdx >= 0 ? location.slice(keepIdx) : '';
                return keepPath + stripTokenQuery(keepQ);
            }
            return location;
        }
        if (service.id === 'notes' && String(location).startsWith('/check-auth')) {
            var qIdx = location.indexOf('?');
            var path = qIdx >= 0 ? location.slice(0, qIdx) : location;
            var search = qIdx >= 0 ? location.slice(qIdx) : '';
            return prefix + path + fixSiyuanAuthQuery(search, userAgent);
        }
        if (service.id === 'napcat') {
            var napIdx = location.indexOf('?');
            var napPath = napIdx >= 0 ? location.slice(0, napIdx) : location;
            var napSearch = napIdx >= 0 ? location.slice(napIdx) : '';
            return prefix + napPath + stripTokenQuery(napSearch);
        }
        if (service.id === 'siyuan-publish') {
            var pubIdx = location.indexOf('?');
            var pubPath = pubIdx >= 0 ? location.slice(0, pubIdx) : location;
            var pubSearch = pubIdx >= 0 ? location.slice(pubIdx) : '';
            return prefix + pubPath + pubSearch;
        }
        return prefix + location;
    }
    var out = String(location)
        .replace(/https?:\/\/127\.0\.0\.1:6099/g, prefix)
        .replace(/https?:\/\/[^/]+:6099/g, prefix);
    if (service.id === 'siyuan-publish') {
        out = out
            .replace(/https?:\/\/127\.0\.0\.1:6808/g, prefix)
            .replace(/https?:\/\/[^"'\s]+:6808/g, prefix);
    }
    return out;
}

/**
 * @param {string} kind 'html' | 'js' | 'css' | 'json' | ''
 * 注意：绝不能对 JS 做「去掉 ?token=」类全局替换，会把三元运算 cond?"a":"b" 弄成 SyntaxError。
 */
function rewriteProxiedBody(text, service, kind) {
    var prefix = service.path.replace(/\/$/, '');
    var out = String(text)
        .replace(/https?:\/\/127\.0\.0\.1:6099/g, prefix)
        .replace(/https?:\/\/[^"'\s]+:6099/g, prefix)
        .replace(/(["'])\/webui/g, '$1' + prefix + '/webui');
    if (service.id === 'napcat') {
        var webuiBase = prefix + '/webui/';
        out = out
            .replace(/basename:"\/webui\/"/g, 'basename:"' + webuiBase + '"')
            .replace(/basename:'\/webui\/'/g, "basename:'" + webuiBase + "'")
            .replace(/const e="\/webui\/"/g, 'const e="' + webuiBase + '"')
            // CSS: url(/webui/fonts/...) 无引号
            .replace(/url\(\/webui\//g, 'url(' + prefix + '/webui/');
        // 仅 HTML 清理 URL 里的 token，禁止作用于 JS
        if (kind === 'html') {
            out = out
                .replace(/([?&])token=[^&"'`\s)]+/g, '$1')
                .replace(/\?&/g, '?')
                .replace(/\?(?=[#'"`\s])/g, '')
                .replace(/&(?=[#'"`\s])/g, '');
        }
    }
    if (service.id === 'siyuan-publish') {
        return rewriteSiyuanPublishBody(out, prefix);
    }
    if (prefix.startsWith('/torn-toolbox/')) {
        out = out
            .replace(/(["'])\/style\.css/g, '$1' + prefix + '/style.css')
            .replace(/(["'])\/shared\//g, '$1' + prefix + '/shared/')
            .replace(/(["'])\/app\.js/g, '$1' + prefix + '/app.js');
    }
    return out;
}

function injectProxiedBackLink(html, variant) {
    var positionByVariant = {
        notes: '.portal-proxied-back--notes{top:8px!important;left:172px!important;right:auto!important;padding:5px 10px;font-size:13px;line-height:1.2}',
        napcat: '.portal-proxied-back--napcat{top:8px!important;left:132px!important;right:auto!important;padding:5px 10px;font-size:13px;line-height:1.2}',
        publish: '.portal-proxied-back--publish{top:8px!important;left:172px!important;right:auto!important;padding:5px 10px;font-size:13px;line-height:1.2}'
    };
    var positionRule = positionByVariant[variant] || positionByVariant.publish;
    var css = '<style>'
        + '.portal-proxied-back{position:fixed;z-index:2147483647;display:inline-flex;align-items:center;padding:8px 12px;border-radius:8px;font:14px/1.4 system-ui,sans-serif;text-decoration:none;color:#e8edf5;background:rgba(15,17,21,.88);border:1px solid rgba(255,255,255,.12);box-shadow:0 4px 16px rgba(0,0,0,.25);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);pointer-events:auto}'
        + '.portal-proxied-back:hover{background:rgba(23,27,34,.95)}'
        + '@media (prefers-color-scheme:light){.portal-proxied-back{color:#152033;background:rgba(255,255,255,.92);border-color:rgba(15,23,42,.12);box-shadow:0 4px 16px rgba(15,23,42,.12)}.portal-proxied-back:hover{background:#fff}}'
        + positionRule
        + '@media (max-width:768px){.portal-proxied-back--notes,.portal-proxied-back--napcat,.portal-proxied-back--publish{top:auto!important;bottom:calc(12px + env(safe-area-inset-bottom,0px))!important;left:12px!important;right:auto!important;padding:8px 12px!important;font-size:14px!important;line-height:1.3!important}}'
        + '</style>';
    // 上游 SPA 可能会拦截服务导航链接，必须强制整页跳转。
    var keeper = '<script>(function(){var c="portal-proxied-back portal-proxied-back--' + variant + '";'
        + 'function go(ev){if(ev){ev.preventDefault();ev.stopPropagation();if(ev.stopImmediatePropagation)ev.stopImmediatePropagation();}'
        + 'window.location.assign("/");}'
        + 'function bind(e){if(e.__portalHardNav)return;e.__portalHardNav=1;'
        + 'e.addEventListener("click",go,true);}'
        + 'function m(){var e=document.querySelector("a.portal-proxied-back");'
        + 'if(!e){e=document.createElement("a");e.className=c;e.href="/";e.textContent="← 服务导航";'
        + 'document.body.appendChild(e);}bind(e);}'
        + 'm();new MutationObserver(m).observe(document.documentElement,{childList:true,subtree:true});'
        + '})();</script>';
    if (html.includes('</head>')) html = html.replace('</head>', css + '</head>');
    else html = css + html;
    if (html.includes('</body>')) {
        return html.replace('</body>', keeper + '</body>');
    }
    if (!html.includes('<body')) return html;
    return html.replace(/<body([^>]*)>/, function(match, attrs) {
        return '<body' + attrs + '>' + keeper;
    });
}

function ensureViewportMeta(html) {
    if (/name=["']viewport["']/i.test(html)) return html;
    var tag = '<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">';
    if (html.includes('<head>')) return html.replace('<head>', '<head>' + tag);
    return tag + html;
}

function injectNapcatTokenShim(html, token, mountPath) {
    if (!token || !html.includes('<head')) return html;
    var mount = (mountPath || '/napcat').replace(/\/$/, '');
    var loginUrl = mount + '/api/auth/login';
    var shim = '<script src="/sha256-fallback.js"></script>'
        + '<script>(function(){var t=' + JSON.stringify(token) + ';'
        + 'var loginUrl=' + JSON.stringify(loginUrl) + ';'
        + 'var g=URLSearchParams.prototype.get;URLSearchParams.prototype.get=function(k){'
        + 'if(k==="token")return g.call(this,k)||t;return g.call(this,k);};'
        + 'function napcatSha256(s){var enc=new TextEncoder().encode(s);'
        + 'if(window.crypto&&crypto.subtle){return crypto.subtle.digest("SHA-256",enc).then(function(buf){'
        + 'return Array.from(new Uint8Array(buf)).map(function(b){return b.toString(16).padStart(2,"0");}).join("");});}'
        + 'return Promise.resolve(window.portalSha256Hex(s));}'
        + 'napcatSha256(t+".napcat").then(function(hash){return fetch(loginUrl,{method:"POST",headers:{'
        + '"Content-Type":"application/json"},body:JSON.stringify({hash:hash})});}).then(function(r){return r.json();})'
        + '.then(function(data){if(data&&data.code===0&&data.data&&data.data.Credential){'
        + 'localStorage.setItem("token",JSON.stringify(data.data.Credential));}}).catch(function(){});})();</script>';
    return html.replace(/<head[^>]*>/i, function(m) { return m + shim; });
}

function injectPortalShell(html, service, upstreamPath) {
    if (!html.includes('<body')) return html;
    html = ensureViewportMeta(html);
    html = injectPageScripts(html);
    var themeBoot = '<script>(function(){document.documentElement.classList.add("portal-loading");document.documentElement.setAttribute("aria-busy","true");try{var t=localStorage.getItem("portal-theme");if(t==="light"||t==="dark")document.documentElement.setAttribute("data-theme",t);}catch(e){}})();</script>';
    var themeJs = '<script src="/theme.js"></script>';
    var toastJs = '<script src="/toast.js?v=3"></script>';
    var dialogJs = '<script src="/dialog.js?v=3"></script>';
    var layoutJs = '<script src="/layout.js?v=layout-20261224"></script>';
    var themeBtn = '<button type="button" class="btn ghost navbar-theme-btn" aria-label="切换主题"><span class="navbar-theme-icon" aria-hidden="true" data-nav-icon="sun" data-nav-icon-size="15"></span><span class="label navbar-theme-label">日间</span></button>';
    var layoutBtn = '<button type="button" class="btn ghost navbar-layout-btn" aria-pressed="false" aria-label="全宽布局"><span class="label">全宽</span></button>';
    var baseTag = '';
    if (service.injectBase !== false) {
        const quant = service.id === 'stock-manage' && /^\/quant(?:\/index\.html|\/)?$/.test(upstreamPath);
        baseTag = '<base href="' + service.path.replace(/\/$/, '') + (quant ? '/quant/' : '/') + '">';
    }
    var portalCss = '<link rel="stylesheet" href="/portal.css?v=layout-20261224">';
    if (service.injectBar === false) {
        var isSiyuanAuthPage = service.id === 'notes' && html.includes('id="authCode"');
        var skipShell = service.id === 'napcat' || service.id === 'siyuan-publish' || isSiyuanAuthPage;
        var headInject = skipShell ? '' : themeBoot + themeJs + toastJs + dialogJs + baseTag;
        if (!headInject && service.id !== 'napcat' && service.id !== 'notes'
            && service.id !== 'siyuan-publish') return html;
        if (headInject) html = html.replace('<head>', '<head>' + headInject);
        if (service.id === 'napcat') {
            html = injectNapcatTokenShim(html, service.adminToken, service.path);
            html = injectProxiedBackLink(html, 'napcat');
        }
        if (service.id === 'notes' && !isSiyuanAuthPage) html = injectProxiedBackLink(html, 'notes');
        if (service.id === 'siyuan-publish') html = injectProxiedBackLink(html, 'publish');
        return html;
    }
    var title = service.title || '服务';
    var isToolbox = service.path.startsWith('/torn-toolbox/');
    var navLinks = '';
    if (isToolbox) {
        navLinks = '<a class="navbar-link" href="/torn-toolbox/"><span class="label">Torn 工具箱</span></a>'
            + '<span class="navbar-sep"></span>'
            + '<span class="navbar-title">' + title + '</span>';
    } else {
        navLinks = '<span class="navbar-title">' + title + '</span>';
    }
    var bar = '<header class="navbar"><div class="navbar-inner">'
        + '<a class="navbar-brand" href="/"><span class="navbar-logo" data-nav-icon="bolt" data-nav-icon-size="17"></span><span>服务导航</span></a>'
        + '<nav class="navbar-nav">' + navLinks + '</nav>'
        + '<div class="navbar-actions">' + layoutBtn + themeBtn + '</div>'
        + '</div></header>';
    var bodyClass = 'has-navbar portal-layout-enabled';
    var useExperience = isToolbox || ['stock-manage', 'qqq-dip', 'notifications'].includes(service.id);
    if (useExperience) bodyClass += ' portal-experience';
    if (isToolbox) bodyClass += ' toolbox-proxied';
    if (service.id === 'stock-manage' || service.id === 'qqq-dip') bodyClass += ' stock-proxied';
    if (service.id === 'notes') bodyClass += ' notes-proxied';
    if (service.id === 'notifications') bodyClass += ' notifications-proxied';
    return html
        .replace('<head>', '<head>' + themeBoot + baseTag + portalCss + themeJs + toastJs + dialogJs + layoutJs)
        .replace(/<\/head>/i, (useExperience ? '<link rel="stylesheet" href="/experience.css?v=design-7">' : '') + '</head>')
        .replace(/<body([^>]*)>/, function(match, attrs) {
            var cls = bodyClass;
            if (/class="([^"]*)"/.test(attrs)) {
                attrs = attrs.replace(/class="([^"]*)"/, 'class="$1 ' + cls + '"');
            } else {
                attrs += ' class="' + cls + '"';
            }
            return '<body' + attrs + '>' + bar;
        });
}

function shouldPipeJsonResponse(service, reqUrl) {
    var url = new URL(reqUrl, 'http://127.0.0.1');
    var prefix = service.path.replace(/\/$/, '');
    if (service.id === 'notes') {
        if (url.pathname.startsWith('/api/')) return true;
        return url.pathname.startsWith(prefix + '/api/');
    }
    if (service.id === 'siyuan-publish') {
        return url.pathname.startsWith(prefix + '/api/');
    }
    if (service.id === 'stock-manage') {
        return url.pathname === prefix + '/api/portfolio';
    }
    return false;
}

/** 发布站不对游客暴露的插件静态目录（含密钥/图床配置入口） */
var PUBLISH_BLOCKED_PLUGIN_PREFIXES = [
    '/plugins/siyuan-plugin-picgo',
    '/plugins/siyuan-plugin-share'
];

function publishUpstreamPath(service, reqUrl) {
    var target = buildTargetUrl(service, reqUrl);
    return target.pathname || '/';
}

function isBlockedPublishPluginPath(subPath) {
    return PUBLISH_BLOCKED_PLUGIN_PREFIXES.some(function(prefix) {
        return subPath === prefix || subPath.startsWith(prefix + '/');
    });
}

function forcePublishLoadPetalsBody(body, subPath) {
    if (subPath !== '/api/petal/loadPetals' || !body || !body.length) return body;
    try {
        var json = JSON.parse(body.toString('utf8'));
        if (!json || typeof json !== 'object' || Array.isArray(json)) return body;
        json.frontend = 'publish';
        return Buffer.from(JSON.stringify(json), 'utf8');
    } catch (e) {
        return body;
    }
}

function sendPublishForbidden(res) {
    var text = JSON.stringify({ ok: false, error: '发布站禁止访问该资源' });
    res.writeHead(403, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(text, 'utf8')
    });
    res.end(text);
}

/**
 * 思源前端 startup 对核心接口只给 3 秒超时（/api/petal/loadPetals 等），
 * 而 loadPetals 会把所有已启用插件的 JS 内联返回（picgo + share 约 2.4 MB）。
 * 直接流式透传（gzip + chunked）经 Cloudflare 回源时首字节偶尔超过 3 秒，
 * 页面就会卡在 stage=plugins / Error: url=/api/petal/loadPetals。
 * 这里改成一次性缓冲上游结果，用带 Content-Length 的完整响应返回，
 * 并按浏览器的 Accept-Encoding 预压缩成 Brotli / gzip，再做短 TTL 缓存。
 */
const SIYUAN_PETALS_CACHE_TTL_MS = 20000;
const SIYUAN_PETALS_CACHE_MAX_ENTRIES = 4;
const SIYUAN_PETALS_MAX_RESPONSE_BYTES = 32 * 1024 * 1024;
const SIYUAN_PETALS_MAX_REQUEST_BYTES = 64 * 1024;
const siyuanPetalsCache = new Map();

function isSiyuanLoadPetalsRequest(service, method, target) {
    return (service.id === 'notes' || service.id === 'siyuan-publish')
        && method === 'POST'
        && target.pathname === '/api/petal/loadPetals';
}

function requestSiyuanUpstream(service, req, target, method, payload) {
    return new Promise(function(resolve, reject) {
        var lib = target.protocol === 'https:' ? https : http;
        var fwdHost = req.headers.host || target.host;
        var extra = {
            host: service.id === 'notes' ? (req.headers.host || target.host) : target.host,
            'x-forwarded-host': fwdHost,
            'x-forwarded-proto': req.headers['x-forwarded-proto']
                || (req.socket && req.socket.encrypted ? 'https' : 'http'),
            'x-forwarded-for': req.headers['x-forwarded-for'] || (req.socket && req.socket.remoteAddress) || '',
            'x-real-ip': (req.socket && req.socket.remoteAddress) || '',
            'accept': req.headers.accept || 'application/json, text/plain, */*',
            'content-type': req.headers['content-type'] || 'application/json'
        };
        if (payload && payload.length) extra['content-length'] = String(payload.length);
        var headersOut = pickHeaders(req.headers, extra, { allowEncoding: false });
        if (service.id === 'notes' && req.headers['x-siyuan-app-id']) {
            headersOut['x-siyuan-app-id'] = req.headers['x-siyuan-app-id'];
        }
        var upstream = lib.request(target, { method: method, headers: headersOut }, function(upstreamRes) {
            var chunks = [];
            var size = 0;
            upstreamRes.on('data', function(chunk) {
                size += chunk.length;
                if (size > SIYUAN_PETALS_MAX_RESPONSE_BYTES) {
                    upstream.destroy(new Error('思源响应过大'));
                    return;
                }
                chunks.push(chunk);
            });
            upstreamRes.on('error', reject);
            upstreamRes.on('end', function() {
                resolve({
                    status: upstreamRes.statusCode || 502,
                    headers: upstreamRes.headers || {},
                    body: Buffer.concat(chunks)
                });
            });
        });
        upstream.setTimeout(Number(service.timeoutMs) || 30000, function() {
            upstream.destroy(new Error('思源响应超时'));
        });
        upstream.on('error', reject);
        upstream.end(payload && payload.length ? payload : undefined);
    });
}

function siyuanPetalsCacheStore(cacheKey, entry) {
    if (siyuanPetalsCache.size >= SIYUAN_PETALS_CACHE_MAX_ENTRIES) siyuanPetalsCache.clear();
    siyuanPetalsCache.set(cacheKey, entry);
}

function petalsFrontendForHtml(service, upstreamPath) {
    if (service.id === 'siyuan-publish') return 'publish';
    return /\/stage\/build\/mobile(?:\/|$)/.test(String(upstreamPath || '')) ? 'browser-mobile' : 'browser-desktop';
}

async function fetchSiyuanInlineJson(service, req, endpoint, method, payloadBuffer) {
    try {
        var target = new URL(endpoint, service.internalUrl);
        var upstream = await requestSiyuanUpstream(service, req, target, method, payloadBuffer);
        if (upstream.status !== 200) return null;
        var text = upstream.body.toString('utf8');
        JSON.parse(text);
        return text;
    } catch (e) {
        return null;
    }
}

/**
 * 思源 startup 的 3 秒超时接口（F 集合）全部预取一遍，内联进页面：
 *   POST /api/system/getConf
 *   POST /api/petal/loadPetals
 *   POST /api/storage/getLocalStorage
 *   POST /api/setting/getCloudUser
 *   POST /api/system/getEmojiConf
 *   GET  /appearance/langs/zh-CN.json
 * 发布站只内联插件列表：getConf 里带 api token / accessAuthCode，不能进公开页面。
 */
async function fetchSiyuanInlineEntries(service, req, frontend) {
    var empty = Buffer.from('{}', 'utf8');
    var specs = [
        { name: 'petal', endpoint: '/api/petal/loadPetals', method: 'POST', payload: Buffer.from(JSON.stringify({ frontend: frontend }), 'utf8'), frontend: frontend },
        { name: 'conf', endpoint: '/api/system/getConf', method: 'POST', payload: empty },
        { name: 'emoji', endpoint: '/api/system/getEmojiConf', method: 'POST', payload: empty },
        { name: 'storage', endpoint: '/api/storage/getLocalStorage', method: 'POST', payload: empty },
        { name: 'cloudUser', endpoint: '/api/setting/getCloudUser', method: 'POST', payload: empty },
        { name: 'lang:zh-CN', endpoint: '/appearance/langs/zh-CN.json', method: 'GET', payload: null },
        { name: 'lang:en', endpoint: '/appearance/langs/en.json', method: 'GET', payload: null }
    ];
    if (service.id === 'siyuan-publish') specs = specs.slice(0, 1);
    var results = await Promise.all(specs.map(function(spec) {
        return fetchSiyuanInlineJson(service, req, spec.endpoint, spec.method, spec.payload);
    }));
    var entries = [];
    specs.forEach(function(spec, index) {
        if (results[index]) {
            entries.push({ name: spec.name, frontend: spec.frontend || '', text: results[index] });
        }
    });
    return entries;
}

function escapeInlineJson(text) {
    return String(text)
        .replace(/</g, '\\u003c')
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029');
}

/**
 * 把预取的核心接口响应内联进思源页面 HTML，并拦截前端的 fetch：
 * 页面启动阶段不再依赖那些 3 秒超时的网络请求，数据随主文档一起下发（Brotli 压缩）。
 */
function injectSiyuanStartupInline(html, entries) {
    if (!entries || !entries.length || html.includes('portal-siyuan-petals-shim')) return html;
    var blocks = '';
    entries.forEach(function(entry, index) {
        var petalId = index === 0 && entry.name === 'petal' ? ' id="portal-siyuan-petals-data"' : '';
        var frontend = entry.frontend ? ' data-frontend="' + String(entry.frontend).replace(/"/g, '') + '"' : '';
        blocks += '<script' + petalId + ' type="application/json" data-portal-inline="' + entry.name + '"' + frontend + '>'
            + escapeInlineJson(entry.text) + '</script>';
    });
    var shim = blocks
        + '<script id="portal-siyuan-petals-shim">(function(){'
        + 'var nodes=document.querySelectorAll("script[data-portal-inline]"),inline={};'
        + 'for(var i=0;i<nodes.length;i++){var n=nodes[i],k=n.getAttribute("data-portal-inline");if(k)inline[k]={text:n.textContent,frontend:n.getAttribute("data-frontend")||""};}'
        + 'if(!inline.petal)return;'
        + 'var api=/^\\/(?:(?:notes|publish)\\/)?api\\/(.+)$/;'
        + 'var langRe=/^\\/(?:(?:notes|publish)\\/)?appearance\\/langs\\/([A-Za-z-]+)\\.json$/;'
        + 'function pathOf(u){try{var x=new URL(u,location.href);return x.origin===location.origin?x.pathname:null;}catch(e){return null;}}'
        + 'function bodyOf(init){var b=init&&init.body;if(b==null||b==="")return {};if(typeof b!=="string")return null;try{var o=JSON.parse(b);return o&&typeof o==="object"&&!Array.isArray(o)?o:null;}catch(e){return null;}}'
        + 'function pick(p,init){'
        + 'var m=api.exec(p);'
        + 'if(m){var ep=m[1],body=bodyOf(init);if(!body)return null;'
        + 'if(ep==="petal/loadPetals"){if(!inline.petal)return null;if(inline.petal.frontend&&body.frontend&&body.frontend!==inline.petal.frontend)return null;return inline.petal.text;}'
        + 'if(ep==="system/getConf")return inline.conf&&!Object.keys(body).length?inline.conf.text:null;'
        + 'if(ep==="system/getEmojiConf")return inline.emoji&&!Object.keys(body).length?inline.emoji.text:null;'
        + 'if(ep==="storage/getLocalStorage")return inline.storage&&!Object.keys(body).length?inline.storage.text:null;'
        + 'if(ep==="setting/getCloudUser"){if(!inline.cloudUser)return null;if(body.token&&String(body.token).trim())return null;return inline.cloudUser.text;}'
        + 'return null;}'
        + 'var lm=langRe.exec(p);if(lm){var lg=inline["lang:"+lm[1]];if(lg)return lg.text;}'
        + 'return null;}'
        + 'var f=window.fetch;if(typeof f!=="function")return;'
        + 'window.fetch=function(input,init){'
        + 'var u=typeof input==="string"?input:(input&&typeof input.url==="string"?input.url:"");'
        + 'if(u){var p=pathOf(u);if(p){var hit=pick(p,init);if(hit!=null){try{return Promise.resolve(new Response(hit,{status:200,headers:{"Content-Type":"application/json; charset=utf-8"}}));}catch(e){}}}}'
        + 'return f.apply(this,arguments);};'
        + '})();</script>';
    if (/<head[^>]*>/i.test(html)) {
        return html.replace(/<head[^>]*>/i, function(match) { return match + shim; });
    }
    return shim + html;
}

function sendSiyuanPetals(res, entry, req) {
    var accept = String(req.headers['accept-encoding'] || '');
    var encoding = /\bbr\b/.test(accept) ? 'br' : (/\bgzip\b/.test(accept) ? 'gzip' : '');
    if (encoding && !entry.compressed[encoding]) {
        entry.compressed[encoding] = encoding === 'br'
            ? brotliCompressSync(entry.body, {
                params: {
                    [zlibConstants.BROTLI_PARAM_QUALITY]: 5,
                    [zlibConstants.BROTLI_PARAM_SIZE_HINT]: entry.body.length
                }
            })
            : gzipSync(entry.body, { level: 6 });
    }
    var payload = encoding ? entry.compressed[encoding] : entry.body;
    var headers = Object.assign({}, entry.headers);
    delete headers['transfer-encoding'];
    delete headers['connection'];
    delete headers['keep-alive'];
    delete headers['content-encoding'];
    delete headers['content-length'];
    if (!headers['content-type']) headers['content-type'] = 'application/json; charset=utf-8';
    headers['content-length'] = String(payload.length);
    headers['vary'] = 'Accept-Encoding';
    if (encoding) headers['content-encoding'] = encoding;
    res.writeHead(entry.status, headers);
    res.end(payload);
}

async function serveSiyuanLoadPetals(service, req, res, target, bodyBuf) {
    var payload = bodyBuf.length ? bodyBuf : Buffer.from('{}', 'utf8');
    var frontend = '';
    try {
        var parsed = JSON.parse(payload.toString('utf8'));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            if (service.id === 'siyuan-publish') parsed.frontend = 'publish';
            frontend = String(parsed.frontend || '');
            payload = Buffer.from(JSON.stringify(parsed), 'utf8');
        }
    } catch (e) { /* 非法 JSON 交给思源自己处理 */ }
    var cacheKey = service.id + '|' + frontend.slice(0, 64);
    var cached = siyuanPetalsCache.get(cacheKey);
    if (cached && Date.now() - cached.at < SIYUAN_PETALS_CACHE_TTL_MS) {
        sendSiyuanPetals(res, cached, req);
        return;
    }
    var upstream = await requestSiyuanUpstream(service, req, target, 'POST', payload);
    var entry = {
        status: upstream.status,
        headers: upstream.headers,
        body: upstream.body,
        at: Date.now(),
        compressed: {}
    };
    if (entry.status === 200 && /json/i.test(String(entry.headers['content-type'] || ''))) {
        siyuanPetalsCacheStore(cacheKey, entry);
    }
    sendSiyuanPetals(res, entry, req);
}

export async function proxyHttpRequest(service, req, res) {
    var target = buildTargetUrl(service, req.url);
    if (isSiyuanLoadPetalsRequest(service, req.method, target)) {
        var petalsBody;
        try { petalsBody = await readBody(req, SIYUAN_PETALS_MAX_REQUEST_BYTES); }
        catch { res.writeHead(413, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify({ ok: false, error: '请求体过大或已中断' })); return; }
        try {
            await serveSiyuanLoadPetals(service, req, res, target, petalsBody);
        } catch (error) {
            if (!res.headersSent) {
                res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ ok: false, error: '上游服务不可用' }));
            } else if (!res.destroyed) {
                res.destroy();
            }
        }
        return;
    }
    var lib = target.protocol === 'https:' ? https : http;
    // Only this small JSON endpoint changes request content; all uploads keep backpressure.
    const rewriteRequest = service.id === 'siyuan-publish'
        && publishUpstreamPath(service, req.url) === '/api/petal/loadPetals';
    var body = null;
    if (rewriteRequest) {
        try { body = await readBody(req); }
        catch { res.writeHead(413); res.end('请求体过大或已中断'); return; }
    }
    var pipeJson = shouldPipeJsonResponse(service, req.url);

    if (service.id === 'siyuan-publish') {
        var pubSubPath = publishUpstreamPath(service, req.url);
        if (isBlockedPublishPluginPath(pubSubPath)) {
            sendPublishForbidden(res);
            return;
        }
        if (body) {
            var nextBody = forcePublishLoadPetalsBody(body, pubSubPath);
            if (nextBody !== body) {
                body = nextBody;
                req.headers['content-length'] = String(body.length);
                delete req.headers['transfer-encoding'];
            }
        }
    }

    await new Promise(function(resolve) {
        let finished = false;
        const done = () => { if (!finished) { finished = true; resolve(); } };
        let upstream;
        const fail = (status = 502) => {
            if (finished) return;
            if (!res.headersSent && !res.destroyed) { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify({ ok: false, error: '上游服务不可用' })); }
            else if (!res.destroyed) res.destroy();
            upstream?.destroy();
            done();
        };
        // X-Forwarded-Host is client-controlled unless the ingress explicitly replaces it.
        // Use the Host received from the trusted Portal ingress and overwrite any supplied value.
        var fwdHost = req.headers.host || target.host;
        var fwdProto = req.headers['x-forwarded-proto']
            || (req.socket && req.socket.encrypted ? 'https' : 'http');
        var fwdFor = req.headers['x-forwarded-for'] || req.socket.remoteAddress || '';
        var headersOut = pickHeaders(req.headers, {
            host: service.id === 'notes' ? (req.headers.host || target.host) : target.host,
            'x-forwarded-host': fwdHost,
            'x-forwarded-proto': fwdProto,
            'x-forwarded-for': fwdFor,
            'x-real-ip': req.socket.remoteAddress || ''
        }, { allowEncoding: pipeJson });
        if (service.id === 'notes' && req.headers['x-siyuan-app-id']) {
            headersOut['x-siyuan-app-id'] = req.headers['x-siyuan-app-id'];
        }
        if (body && body.length) {
            headersOut['content-length'] = String(body.length);
        } else if (!rewriteRequest) {
            if (req.headers['content-length']) headersOut['content-length'] = req.headers['content-length'];
        }
        upstream = lib.request(target, {
            method: req.method,
            headers: headersOut
        }, function(upstreamRes) {
            upstreamRes.on('error', () => fail());
            upstreamRes.on('aborted', () => fail());
            var headers = Object.assign({}, upstreamRes.headers);
            if (headers['set-cookie']) {
                const cookies = headers['set-cookie'].filter(cookie => !isPortalCookie(cookie));
                if (cookies.length) headers['set-cookie'] = cookies;
                else delete headers['set-cookie'];
            }
            if (headers.location) {
                headers.location = rewriteLocation(
                    headers.location,
                    service,
                    req.headers['user-agent'],
                    target.href
                );
            }
            var ctype = String(upstreamRes.headers['content-type'] || '');
            var isHtml = ctype.includes('text/html') && upstreamRes.statusCode >= 200 && upstreamRes.statusCode < 500;
            var isJs = (ctype.includes('javascript') || ctype.includes('text/js')) && upstreamRes.statusCode === 200;
            var isCss = ctype.includes('text/css') && upstreamRes.statusCode === 200
                && service.id === 'napcat';
            var isJson = ctype.includes('json') && upstreamRes.statusCode === 200
                && !pipeJson;
            var isStream = ctype.includes('text/event-stream');
            var rewriteKind = isHtml ? 'html' : isJs ? 'js' : isCss ? 'css' : isJson ? 'json' : '';
            // Keep upstream protection for passthrough responses; shell injection needs a service-specific policy.
            if (isHtml) delete headers['content-security-policy'];

            if (isStream) {
                res.writeHead(upstreamRes.statusCode, headers);
                upstreamRes.pipe(res);
                upstreamRes.on('end', done);
                return;
            }

            if (!rewriteKind) {
                res.writeHead(upstreamRes.statusCode, headers);
                upstreamRes.pipe(res);
                upstreamRes.on('end', done);
                return;
            }

            // 缓冲改写时去掉压缩标记，避免 Content-Encoding 与明文 body 不一致
            delete headers['content-encoding'];
            delete headers['transfer-encoding'];

            var chunks = [];
            let responseBytes = 0;
            upstreamRes.on('data', function(chunk) {
                responseBytes += chunk.length;
                if (responseBytes > 32 * 1024 * 1024) { upstreamRes.destroy(); fail(); return; }
                chunks.push(chunk);
            });
            upstreamRes.on('end', function() {
                (async function() {
                    if (finished) return;
                    var buf = Buffer.concat(chunks);
                    var text = rewriteProxiedBody(buf.toString('utf8'), service, rewriteKind);
                    var htmlEncoding = '';
                    if (isHtml) {
                        text = injectPortalShell(text, service, target.pathname);
                        if (service.id === 'siyuan-publish') {
                            text = injectSiyuanPublishShim(text, service.path.replace(/\/$/, ''));
                        }
                        var isSiyuanAuthPage = service.id === 'notes' && text.includes('id="authCode"');
                        if ((service.id === 'notes' || service.id === 'siyuan-publish') && !isSiyuanAuthPage) {
                            var frontend = petalsFrontendForHtml(service, target.pathname);
                            var inlineEntries = await fetchSiyuanInlineEntries(service, req, frontend);
                            if (inlineEntries.length) {
                                var before = text;
                                text = injectSiyuanStartupInline(text, inlineEntries);
                                if (text !== before) {
                                    var accept = String(req.headers['accept-encoding'] || '');
                                    if (/\bbr\b/.test(accept)) htmlEncoding = 'br';
                                    else if (/\bgzip\b/.test(accept)) htmlEncoding = 'gzip';
                                    // 注入后的 HTML 与上游原文的 ETag/Last-Modified 不再一致，
                                    // 且内联的数据要跟着思源配置更新走，禁止浏览器复用旧 HTML。
                                    delete headers['etag'];
                                    delete headers['last-modified'];
                                    headers['cache-control'] = 'private, no-cache';
                                }
                            }
                            if (finished) return;
                        }
                    }
                    var payload = Buffer.from(text, 'utf8');
                    if (htmlEncoding === 'br') {
                        payload = brotliCompressSync(payload, {
                            params: {
                                [zlibConstants.BROTLI_PARAM_QUALITY]: 5,
                                [zlibConstants.BROTLI_PARAM_SIZE_HINT]: payload.length
                            }
                        });
                    } else if (htmlEncoding === 'gzip') {
                        payload = gzipSync(payload, { level: 6 });
                    }
                    delete headers['transfer-encoding'];
                    if (htmlEncoding) {
                        headers['content-encoding'] = htmlEncoding;
                        headers['vary'] = headers['vary'] ? headers['vary'] + ', Accept-Encoding' : 'Accept-Encoding';
                    } else {
                        delete headers['content-encoding'];
                    }
                    headers['content-length'] = String(payload.length);
                    res.writeHead(upstreamRes.statusCode, headers);
                    res.end(payload);
                    done();
                })().catch(function() { fail(); });
            });
        });

        upstream.on('error', () => fail());
        upstream.setTimeout(Number(service.timeoutMs) || 120000, () => fail(504));
        req.once('aborted', () => { upstream.destroy(); done(); });
        req.once('error', () => { upstream.destroy(); done(); });
        res.once('close', () => { upstream.destroy(); done(); });
        if (rewriteRequest) upstream.end(body);
        else req.pipe(upstream);
    });
}

export function proxyWebSocket(service, req, socket, head) {
    var target = buildTargetUrl(service, req.url);
    var port = Number(target.port) || (target.protocol === 'https:' ? 443 : 80);
    var proxySocket = net.connect(port, target.hostname, function() {
        var lines = [req.method + ' ' + target.pathname + target.search + ' HTTP/' + req.httpVersion];
        var host = service.id === 'notes' ? (req.headers.host || target.host) : target.host;
        var headers = Object.assign({}, req.headers, { host: host });
        headers.cookie = serviceCookies(headers.cookie) || undefined;
        Object.keys(headers).forEach(function(key) {
            var val = headers[key];
            if (val == null) return;
            if (Array.isArray(val)) val.forEach(function(v) { lines.push(key + ': ' + v); });
            else lines.push(key + ': ' + val);
        });
        proxySocket.write(lines.join('\r\n') + '\r\n\r\n');
        if (head && head.length) proxySocket.write(head);
        proxySocket.pipe(socket);
        socket.pipe(proxySocket);
    });
    proxySocket.on('error', function() { socket.destroy(); });
    socket.on('error', function() { proxySocket.destroy(); });
}
