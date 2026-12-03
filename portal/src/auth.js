import crypto from 'node:crypto';
import {
    loadRbac,
    authenticateUser,
    findUserByUsername,
    findUserById,
    resolveUserPermissions
} from './rbac.js';

import { DEFAULT_PERSONAL_PERMISSIONS } from './access-defaults.js';


const SESSION_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export function parseCookies(req) {
    var out = {};
    (req.headers.cookie || '').split(';').forEach(function(part) {
        var i = part.indexOf('=');
        if (i < 0) return;
        var key = part.slice(0, i).trim();
        var val = part.slice(i + 1).trim();
        if (key) {
            try { Object.defineProperty(out, key, { value: decodeURIComponent(val), enumerable: true, writable: true, configurable: true }); }
            catch { /* Ignore malformed cookies. */ }
        }
    });
    return out;
}

function sign(payload, secret) {
    return crypto.createHmac('sha256', secret).update(payload).digest('hex');
}

export function createSessionCookie(userId, secret, options = {}) {
    const issuedAt = Date.now();
    const exp = issuedAt + SESSION_MAX_AGE_MS;
    const parts = [Buffer.from(userId).toString('base64url'), issuedAt, crypto.randomBytes(16).toString('hex')];
    const payload = options.mfaVersion ? ['v3', ...parts, options.mfaVersion, exp].join(':') : ['v2', ...parts, exp].join(':');
    var token = sign(payload, secret);
    return 'portal_session=' + encodeURIComponent(payload + '.' + token)
        + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + Math.floor(SESSION_MAX_AGE_MS / 1000) + (options.secure ? '; Secure' : '');
}

export function clearSessionCookie(options = {}) {
    return 'portal_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0' + (options.secure ? '; Secure' : '');
}

export function getSession(req, secret) {
    var raw = parseCookies(req).portal_session;
    if (!raw) return null;
    var dot = raw.lastIndexOf('.');
    if (dot < 0) return null;
    var payload = raw.slice(0, dot);
    var sig = raw.slice(dot + 1);
    if (!secret || !/^[a-f0-9]{64}$/.test(sig) || !crypto.timingSafeEqual(Buffer.from(sign(payload, secret), 'hex'), Buffer.from(sig, 'hex'))) return null;
    var parts = payload.split(':');
    if (parts.length < 2) return null;
    const exp = Number(parts.at(-1));
    if (!Number.isSafeInteger(exp) || Date.now() >= exp) return null;
    const mfaVersion = parts.length === 6 && parts[0] === 'v3' && /^[a-f0-9]{32}$/.test(parts[4]) ? parts[4] : null;
    const modern = (mfaVersion || parts.length === 5 && parts[0] === 'v2') && /^[a-f0-9]{32}$/.test(parts[3]);
    const issuedAt = modern ? Number(parts[2]) : exp - SESSION_MAX_AGE_MS;
    if (!Number.isSafeInteger(issuedAt) || issuedAt + SESSION_MAX_AGE_MS !== exp) return null;
    const userId = modern ? Buffer.from(parts[1], 'base64url').toString('utf8') : parts.slice(0, -1).join(':');
    return { userId, exp, issuedAt, legacyUsername: !modern, fingerprint: crypto.createHash('sha256').update(raw).digest('hex'),
        ...(mfaVersion ? { mfaVersion } : {}) };
}

export async function revokePortalSession(session, repository, config) {
    if (!session) return;
    for (let attempt = 0; attempt < 3; attempt++) {
        const rbac = await repository.load(config);
        if (rbac.revokedPortalSessions?.[session.fingerprint] >= session.exp) return;
        const now = Date.now();
        if (session.exp <= now) return;
        const revoked = Object.fromEntries(Object.entries(rbac.revokedPortalSessions || {}).filter(([, expires]) => expires > now));
        revoked[session.fingerprint] = session.exp;
        rbac.revokedPortalSessions = revoked;
        try { await repository.save(rbac); return; }
        catch (error) { if (error.code !== 'RBAC_CONFLICT' || attempt === 2) throw error; }
    }
}

export function resolveLoggedInPermissions(rbac, user, config = {}) {
    if (!user || user.enabled === false) return [];
    var permissions = resolveUserPermissions(rbac, user);
    if (user.username === (config.auth?.guestUsername || 'guest')) return permissions;
    // Signed-in members own personal ledgers/cases and may publish their own blog posts.
    // These grants do not confer access to other users' data, stock, or admin features.
    return Array.from(new Set(permissions.concat(
        ...(rbac.accessPolicy?.memberPermissions ?? [...DEFAULT_PERSONAL_PERMISSIONS, 'blog:post:edit'])
    )));
}

export function resolveSessionUser(session, config, rbac) {
    if (!session?.userId) return null;
    rbac ??= loadRbac(config);
    const legacyUsername = session.legacyUsername ?? !session.fingerprint;
    const user = findUserById(rbac, session.userId) || (legacyUsername ? findUserByUsername(rbac, session.userId) : null);
    if (!user || user.enabled === false) return null;
    if (session.fingerprint && ((user.mfa && session.mfaVersion !== user.mfa.version)
        || rbac.revokedPortalSessions?.[session.fingerprint] > Date.now()
        || session.issuedAt <= (user.sessionsRevokedAt || 0))) return null;
    return { user, permissions: resolveLoggedInPermissions(rbac, user, config), rbac };
}

export function isAnonymousGuestEnabled(config) {
    return config?.auth?.anonymousGuest !== false;
}

export function resolveGuestContext(config, rbac = loadRbac(config)) {
    var guestUsername = config?.auth?.guestUsername || 'guest';
    var user = findUserByUsername(rbac, guestUsername);
    if (!user || user.enabled === false) return null;
    return {
        user: user,
        permissions: resolveUserPermissions(rbac, user),
        rbac: rbac
    };
}

export function resolveRequestUser(req, config, rbac) {
    var secret = config?.auth?.sessionSecret;
    var session = getSession(req, secret);
    if (session) {
        rbac ??= loadRbac(config);
        var ctx = resolveSessionUser(session, config, rbac);
        if (ctx) {
            return {
                userId: ctx.user.id,
                username: ctx.user.username,
                permissions: ctx.permissions,
                rbac: ctx.rbac,
                isGuest: ctx.user.username === (config.auth?.guestUsername || 'guest'),
                session: session
            };
        }
    }
    if (!isAnonymousGuestEnabled(config)) return null;
    var guest = resolveGuestContext(config, rbac);
    if (!guest) return null;
    return {
        userId: guest.user.id,
        username: guest.user.username,
        permissions: guest.permissions,
        rbac: guest.rbac,
        isGuest: true,
        session: null
    };
}

export function verifyLogin(username, password, config, rbac = loadRbac(config)) {
    var user = authenticateUser(rbac, username, password);
    if (user && user.enabled !== false) return user;
    return null;
}
