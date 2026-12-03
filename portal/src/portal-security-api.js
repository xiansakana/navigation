import { clearSessionCookie, getSession, resolveSessionUser, verifyLogin } from './auth.js';
import { canEditAdminResource, canViewAdmin, canViewAdminResource } from './rbac.js';
import { beginEnrollment, consumeFactor, finishEnrollment } from './portal-mfa.js';
import { auditSecurity, readSecurityAudit } from './data-access.js';
import { cookieOptions } from './login-security.js';

export async function editIdentity(repository, config, edit) {
  for (let attempt = 0; ; attempt++) {
    const rbac = await repository.load(config);
    const result = edit(rbac);
    if (!result?.save) return result;
    try { await repository.save(rbac); return result; }
    catch (error) { if (error.code !== 'RBAC_CONFLICT' || attempt >= 2) throw error; }
  }
}

export async function handlePortalSecurity({ req, res, session, config, json, readJson, repository, secret, factorSecret, limiter }) {
  const fail = (status, error) => json(res, status, { ok: false, error });
  const resource = 'admin:security';
  if (!canViewAdmin(session.permissions) || !canViewAdminResource(session.permissions, resource)) return fail(403, '无权查看登录安全');
  const cookie = getSession(req, secret);
  const current = resolveSessionUser(cookie, config, await repository.load(config));
  if (!current) return fail(401, '请重新登录');

  const canAudit = canViewAdminResource(current.permissions, 'admin:security:audit');
  const canEdit = canEditAdminResource(current.permissions, resource);
  if (req.method === 'GET') return json(res, 200, {
    ok: true, enabled: !!current.user.mfa, needsPassword: !!current.user.passwordHash,
    remaining: current.user.mfa?.recovery.length || 0, canEdit,
    events: canAudit ? await readSecurityAudit() : null
  });
  if (req.method !== 'POST') return fail(405, '不支持此方法');
  if (!canEdit) return fail(403, '无权修改登录安全');

  const input = await readJson(req, 2048);
  const action = input.action;
  if (!['begin', 'enable', 'disable'].includes(action)) return fail(400, '操作无效');
  const limitKey = current.user.username;
  const delay = limiter.check(req, limitKey, config);
  if (delay) {
    res.setHeader('Retry-After', String(delay));
    return fail(429, '尝试过于频繁，请稍后重试');
  }
  const result = await editIdentity(repository, config, rbac => {
    const account = resolveSessionUser(cookie, config, rbac);
    if (!account || !canEditAdminResource(account.permissions, resource)) return { status: 403, error: '当前会话无权修改登录安全' };
    const { user } = account;
    if (action === 'begin') {
      if (user.mfa) return { status: 409, error: '已启用两步验证' };
      const passwordOK = user.passwordHash ? typeof input.password === 'string' &&
        !!verifyLogin(user.username, input.password, config, rbac) : Date.now() - cookie.issuedAt < 5 * 60_000;
      if (!passwordOK) return { status: 401, error: user.passwordHash ? '当前密码错误' : '请通过 OAuth 重新登录后进行设置' };
      const seed = beginEnrollment(user, cookie.fingerprint, factorSecret);
      return { save: true, payload: { seed } };
    }
    if (action === 'enable') {
      const recovery = finishEnrollment(user, cookie.fingerprint, input.code, factorSecret);
      return recovery ? { save: true, payload: { recovery } } : { status: 401, error: '验证码错误或设置已过期' };
    }
    if (!consumeFactor(user, input.code, factorSecret)) return { status: 401, error: '验证码或恢复码无效' };
    delete user.mfa;
    delete user.mfaEnrollment;
    user.sessionsRevokedAt = Date.now();
    return { save: true, payload: {} };
  });
  if (result.status) {
    if (result.status === 401) limiter.failure(req, limitKey, config);
    return fail(result.status, result.error);
  }
  limiter.success(req, limitKey, config);
  if (action !== 'begin') {
    await auditSecurity(action === 'enable' ? 'mfa-enable' : 'mfa-disable', session.userId);
    res.setHeader('Set-Cookie', clearSessionCookie(cookieOptions(config)));
  }
  return json(res, 200, { ok: true, ...result.payload });
}
