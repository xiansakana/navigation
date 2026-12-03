import { parseCookies } from './auth.js';
import { loadRbac } from './rbac.js';
import { resolveDataAccess, listDataAccess, dataRequestAction } from './access-policy.js';
import { getDatabase } from '../../shared/db/index.js';
import { hasPermission } from '../../shared/auth/permissions.js';
import { portalIdentity } from './postgres-rbac.js';
import { portfolioProxyHeader } from '../../shared/portfolio-user.js';

const auditReady = new WeakSet();
function auditDatabase() {
  const db = getDatabase();
  if (!auditReady.has(db)) {
    db.exec('CREATE TABLE IF NOT EXISTS data_access_audit(id INTEGER PRIMARY KEY,actor_id TEXT NOT NULL,owner_id TEXT NOT NULL,module_id TEXT NOT NULL,scope TEXT NOT NULL,method TEXT NOT NULL,path TEXT NOT NULL,status INTEGER NOT NULL,created_at TEXT NOT NULL)');
    auditReady.add(db);
  }
  return db;
}

function persistAudit(values) {
  if (portalIdentity.writeAudit) return portalIdentity.writeAudit(values);
  return auditDatabase().prepare('INSERT INTO data_access_audit(actor_id,owner_id,module_id,scope,method,path,status,created_at) VALUES(?,?,?,?,?,?,?,?)').run(...values);
}

export function readSecurityAudit() {
  return portalIdentity.readSecurityAudit ? portalIdentity.readSecurityAudit() : auditDatabase().prepare(`SELECT actor_id, owner_id,
    scope AS action, status, created_at FROM data_access_audit WHERE module_id='portal-security' ORDER BY id DESC LIMIT 100`).all();
}

export async function auditSecurity(action, actor = '', target = '', status = 200) {
  try { await persistAudit([actor, target || actor, 'portal-security', action, 'POST', '/api/admin/security', status, new Date().toISOString()]); }
  catch (error) { console.error('[portal-security-audit]', error.code || 'write failed'); }
}

export function auditDataAccess(req, res, access) {
  if (access.action !== 'write') return;
  const pathname = new URL(req.url, 'http://localhost').pathname;
  res.once('finish', async () => {
    try {
      const values = [access.actorId, access.ownerId, access.moduleId, access.scope, req.method, pathname.slice(0, 512), res.statusCode, new Date().toISOString()];
      await persistAudit(values);
    } catch (error) { console.error('[data-access-audit]', error.code || 'write failed'); }
  });
}

export const scopeCookie = moduleId => 'portal_scope_' + moduleId;
export function stripPortalIdentity(req) {
  for (const name of ['x-portal-user-id', 'x-portal-username', 'x-portal-permissions', 'x-navigation-data-scope', portfolioProxyHeader]) delete req.headers[name];
}
export function requestDataAccess(req, session, moduleId, config, action, rbac) {
  const url = new URL(req.url, 'http://localhost');
  let scope = req.headers['x-navigation-data-scope'] || parseCookies(req)[scopeCookie(moduleId)];
  if (scope && (typeof scope !== 'string' || scope.length > 256)) throw Object.assign(new Error('数据范围无效'), { status: 400 });
  rbac ??= loadRbac(config);
  if ((!scope || scope === 'self') && session.isGuest && ['torn-chain', 'torn-factions', 'torn-users'].includes(moduleId)) {
    scope = listDataAccess(rbac, session, moduleId, config.services).find(item => /^(user|team):/.test(item.scope))?.scope;
  }
  const access = resolveDataAccess(rbac, session, moduleId, scope, action || dataRequestAction(req, url.pathname), config.services);
  access.writable = false;
  try { resolveDataAccess(rbac, session, moduleId, access.scope, 'write', config.services); access.writable = true; } catch { /* Keep the API and UI read-only. */ }
  access.permissions = permissionsForDataAccess(rbac, session.permissions || [], access);
  return access;
}
export function permissionsForDataAccess(rbac, permissions, access) {
  // Resource metrics are read-only even though their legacy entry permission is
  // named edit. Keep that prerequisite; the API itself rejects all mutations.
  if (access.writable || access.moduleId === 'resources') return permissions;
  const isModule = p => p.serviceId === access.moduleId || p.id.startsWith(access.moduleId + ':') || p.id.startsWith('service:' + access.moduleId + ':');
  const writable = p => p.id !== 'mingli:chart:calculate' && p.id !== 'qq-codex:execute' && (p.action && p.action !== 'view' || /:(edit|create|execute|run|stop|manage|order|restore|send|calculate)$/.test(p.id));
  const allowed = (rbac.permissions || []).filter(p => hasPermission(permissions, p.id)
    || isModule(p) && permissions.includes('service:' + access.moduleId + ':edit'));
  const result = allowed.filter(p => !isModule(p) || !writable(p)).map(p => p.id);
  if (access.moduleId === 'blog' && hasPermission(permissions, 'blog:post:edit')) result.push('blog:feed:view');
  return [...new Set(result)];
}
export function scopedSession(session, access) {
  return { ...session, actorUserId: session.userId, userId: access.ownerId, dataAccess: access };
}
export function availableDataAccess(session, moduleId, config, rbac = loadRbac(config)) {
  return listDataAccess(rbac, session, moduleId, config.services);
}
