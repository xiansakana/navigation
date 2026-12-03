import {
    loadRbac,
    saveRbac,
    sanitizeRbac,
    upsertUser,
    deleteUser,
    upsertRole,
    deleteRole,
    updateMenus,
    hasPermission,
    resolveUserPermissions,
    canViewAdmin,
    canViewAdminResource,
    canEditAdminResource
} from './rbac.js';
import { accessModules, validateAccessPolicy } from './access-policy.js';

function forbidden(res, message) {
    res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: message || '无权限' }));
}

function requireView(res, userPerms, resource) {
    if (!canViewAdminResource(userPerms, resource)) {
        forbidden(res);
        return false;
    }
    return true;
}

function requireEdit(res, userPerms, resource) {
    if (!canEditAdminResource(userPerms, resource)) {
        forbidden(res, '需要编辑权限');
        return false;
    }
    return true;
}

function denyDelegation() {
    throw Object.assign(new Error('不能修改同级或更高权限的账号与角色，也不能授出超出自身范围的权限'), { status: 403 });
}

function requireManageUser(rbac, actor, permissions, target) {
    if (!target || permissions.includes('*')) return;
    const targetPermissions = resolveUserPermissions(rbac, target);
    if (target.id === actor.id || (target.id && target.id === rbac.guestUserId) || target.username === rbac.guestUsername
        || targetPermissions.some(permission => !hasPermission(permissions, permission))
        || permissions.every(permission => hasPermission(targetPermissions, permission))) denyDelegation();
    const hasScopedGrant = Object.values(rbac.accessPolicy?.modules || {}).some(module =>
        module.grants?.some(grant => grant.kind === 'user' ? grant.id === target.id : target.roleIds?.includes(grant.id)));
    if (hasScopedGrant) denyDelegation();
}

function requireManageRole(actor, permissions, role) {
    if (!role || permissions.includes('*')) return;
    if (actor.roleIds?.includes(role.id)
        || role.permissions.some(permission => !hasPermission(permissions, permission))) denyDelegation();
}

function stringList(value, field) {
    if (!Array.isArray(value) || value.some(item => typeof item !== 'string' || !item.trim())) {
        throw new Error(field + '格式无效');
    }
    return [...new Set(value)];
}

export async function handleAdminApi(req, res, url, session, config, json, readJson, repository = { load: loadRbac, save: saveRbac }, audit = () => {}) {
    var rbac = await repository.load(config);
    var user = rbac.users.find(function(u) { return u.id === session.userId; });
    if (!user || user.enabled === false) {
        return json(res, 401, { ok: false, error: '用户不存在' });
    }
    var userPerms = resolveUserPermissions(rbac, user);
    if (!canViewAdmin(userPerms)) {
        return forbidden(res);
    }

    if (req.method === 'GET' && url.pathname === '/api/admin/rbac') {
        return json(res, 200, {
            ok: true,
            rbac: sanitizeRbac(rbac),
            me: {
                permissions: userPerms,
                canEdit: {
                    users: canEditAdminResource(userPerms, 'admin:users'),
                    roles: canEditAdminResource(userPerms, 'admin:roles'),
                    menus: canEditAdminResource(userPerms, 'admin:menus')
                }
            }
        });
    }

    if (url.pathname === '/api/admin/data-policy') {
        if (!requireView(res, userPerms, 'admin:data-policy')) return;
        if (req.method === 'GET') return json(res, 200, { ok: true, policy: rbac.accessPolicy,
            modules: accessModules(config.services), users: sanitizeRbac(rbac).users, roles: sanitizeRbac(rbac).roles,
            permissions: rbac.permissions, services: (config.services || []).filter(s => s.type === 'proxy').map(s => ({ id: s.id, title: s.title || s.id })),
            canEdit: userPerms.includes('*') });
        if (req.method !== 'PUT') return json(res, 405, { ok: false, error: '不支持此方法' });
        if (!userPerms.includes('*')) return forbidden(res, '全局访问策略需要全权管理员');
        try {
            const input = await readJson(req);
            if (input.revision !== rbac.accessPolicy.revision) return json(res, 409, { ok: false, error: '访问策略已更新，请刷新后重试' });
            const policy = validateAccessPolicy(input, rbac, config.services);
            rbac.accessPolicy = policy; await repository.save(rbac);
            return json(res, 200, { ok: true, policy });
        } catch (err) { return json(res, err.status || 400, { ok: false, error: err.message }); }
    }

    if (url.pathname === '/api/admin/users') {
        if (req.method === 'GET') {
            if (!requireView(res, userPerms, 'admin:users')) return;
            return json(res, 200, { ok: true, users: sanitizeRbac(rbac).users });
        }
        if (req.method === 'POST') {
            if (!requireEdit(res, userPerms, 'admin:users')) return;
            try {
                const input = await readJson(req);
                const { id, username, password, enabled } = input;
                if (typeof username !== 'string' || !username.trim()) throw new Error('用户名不能为空');
                const roleIds = stringList(input.roleIds ?? (id ? [] : ['role_user']), '角色');
                const target = rbac.users.find(candidate => candidate.id === id);
                const guestUsername = config.auth?.guestUsername || 'guest';
                requireManageUser(rbac, user, userPerms, target);
                if (!userPerms.includes('*') && [username, target?.username].includes(guestUsername)) denyDelegation();
                for (const roleId of roleIds) {
                    const role = rbac.roles.find(candidate => candidate.id === roleId);
                    if (!role) throw new Error('角色不存在');
                    if (!userPerms.includes('*') && role.permissions.some(permission => !hasPermission(userPerms, permission))) denyDelegation();
                }
                requireManageUser(rbac, user, userPerms, { id, username, roleIds });
                const roleChange = !!target && [...(target.roleIds || [])].sort().join(',') !== [...roleIds].sort().join(',');
                const record = upsertUser(rbac, { ...(id ? { id } : {}), username, password, enabled: enabled !== false, roleIds });
                await repository.save(rbac);
                if (roleChange || !target) await audit('user-role-change', user.id, record.id);
                if (target && (password || enabled === false)) await audit('session-revoke', user.id, record.id);
                return json(res, 200, { ok: true, users: sanitizeRbac(rbac).users });
            } catch (err) {
                return json(res, err.status || 400, { ok: false, error: err.message });
            }
        }
    }

    if (url.pathname.startsWith('/api/admin/users/') && req.method === 'DELETE') {
        if (!requireEdit(res, userPerms, 'admin:users')) return;
        try {
            const id = url.pathname.slice('/api/admin/users/'.length);
            const target = rbac.users.find(candidate => candidate.id === id);
            if (!userPerms.includes('*') && target?.username === (config.auth?.guestUsername || 'guest')) denyDelegation();
            requireManageUser(rbac, user, userPerms, target);
            deleteUser(rbac, id);
            await repository.save(rbac);
            return json(res, 200, { ok: true });
        } catch (err) {
            return json(res, err.status || 400, { ok: false, error: err.message });
        }
    }

    if (url.pathname === '/api/admin/roles') {
        if (req.method === 'GET') {
            if (!requireView(res, userPerms, 'admin:roles')) return;
            return json(res, 200, { ok: true, roles: sanitizeRbac(rbac).roles });
        }
        if (req.method === 'POST') {
            if (!requireEdit(res, userPerms, 'admin:roles')) return;
            try {
                const { id, name, description, permissions = [] } = await readJson(req);
                const nextPermissions = stringList(permissions, '权限');
                requireManageRole(user, userPerms, rbac.roles.find(role => role.id === id));
                if (!userPerms.includes('*') && nextPermissions.some(permission => !hasPermission(userPerms, permission))) denyDelegation();
                const role = upsertRole(rbac, { id, name, description, permissions: nextPermissions });
                await repository.save(rbac);
                await audit('role-save', user.id, role.id);
                return json(res, 200, { ok: true, roles: sanitizeRbac(rbac).roles });
            } catch (err) {
                return json(res, err.status || 400, { ok: false, error: err.message });
            }
        }
    }

    if (url.pathname.startsWith('/api/admin/roles/') && req.method === 'DELETE') {
        if (!requireEdit(res, userPerms, 'admin:roles')) return;
        try {
            const id = url.pathname.slice('/api/admin/roles/'.length);
            requireManageRole(user, userPerms, rbac.roles.find(role => role.id === id));
            deleteRole(rbac, id);
            await repository.save(rbac);
            await audit('role-delete', user.id, id);
            return json(res, 200, { ok: true, roles: sanitizeRbac(rbac).roles });
        } catch (err) {
            return json(res, err.status || 400, { ok: false, error: err.message });
        }
    }

    if (url.pathname === '/api/admin/menus' && req.method === 'PUT') {
        if (!requireEdit(res, userPerms, 'admin:menus')) return;
        try {
            var menuBody = await readJson(req);
            updateMenus(rbac, menuBody.menus || []);
            await repository.save(rbac);
            return json(res, 200, { ok: true, menus: sanitizeRbac(rbac).menus });
        } catch (err) {
            return json(res, err.status || 400, { ok: false, error: err.message });
        }
    }

    return json(res, 404, { ok: false, error: 'Not Found' });
}
