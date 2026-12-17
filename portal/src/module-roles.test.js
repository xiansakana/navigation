import test from 'node:test';
import assert from 'node:assert/strict';
import {
    MODULE_ROLE_DEFINITIONS, MODULE_ROLES_VERSION,
    ensureModuleRoles, isModuleRole, moduleRolePermissionIds
} from './module-roles.js';
import { sanitizeRbac, deleteRole, upsertRole, syncRbacPermissions } from './rbac.js';
import { resolveUserPermissions } from '../../shared/auth/permissions.js';

const SERVICES = [
    { id: 'stock-manage', title: '股票管理' }, { id: 'qqq-dip', title: '抄底监控' },
    { id: 'notifications', title: '通知' }, { id: 'resources', title: '资源' },
    { id: 'notes', title: '笔记' }, { id: 'napcat', title: 'NapCat' }, { id: 'piclist', title: 'PicList' },
    { id: 'siyuan-publish', title: '思源发布' }, { id: 'siyuan-share', title: '思源分享' },
    { id: 'torn-toolbox', title: 'Torn 工具箱' }, { id: 'torn-company', title: '公司监听' },
    { id: 'torn-undercut', title: '压价' }
];

test('every module role is seeded with the complete permission set for its module', () => {
    const data = { roles: [], permissions: [], menus: [], users: [], accessPolicy: { memberPermissions: [] } };
    const config = { services: SERVICES, auth: { password: 'seed-test', guestUsername: 'guest' } };
    syncRbacPermissions(data, config, { persist: false });
    ensureModuleRoles(data);

    assert.equal(data.moduleRolesVersion, MODULE_ROLES_VERSION);
    for (const definition of MODULE_ROLE_DEFINITIONS) {
        const role = data.roles.find(item => item.id === definition.id);
        assert.ok(role, 'missing module role ' + definition.id);
        assert.equal(role.moduleRole, true);
        assert.equal(role.name, definition.name);
        const expected = moduleRolePermissionIds(definition, data.permissions);
        assert.ok(expected.length > 0, 'module role has no matching permissions: ' + definition.id);
        assert.deepEqual([...role.permissions].sort(), [...expected].sort());
    }
    // The stock role must carry both the service view and feature permissions.
    const stock = data.roles.find(item => item.id === 'role_module_stock');
    assert.ok(stock.permissions.includes('service:stock-manage:view'));
    assert.ok(stock.permissions.includes('service:stock-manage:dashboard:view'));
    assert.ok(stock.permissions.includes('service:stock-manage:refresh:edit'));
});

test('seeding is idempotent and keeps administrator revocations once the version matches', () => {
    const data = { roles: [], permissions: [], menus: [], users: [], accessPolicy: { memberPermissions: [] } };
    const config = { services: SERVICES, auth: { password: 'seed-test', guestUsername: 'guest' } };
    syncRbacPermissions(data, config, { persist: false });
    ensureModuleRoles(data);

    const before = JSON.stringify(data);
    assert.equal(ensureModuleRoles(data), false);
    assert.equal(JSON.stringify(data), before);

    // Administrator removes one permission from a built-in module role.
    const stock = data.roles.find(item => item.id === 'role_module_stock');
    stock.permissions = stock.permissions.filter(id => id !== 'service:stock-manage:refresh:edit');
    assert.equal(ensureModuleRoles(data), false);
    assert.ok(!stock.permissions.includes('service:stock-manage:refresh:edit'));

    // A catalog version bump re-grants the canonical set exactly once.
    delete data.moduleRolesVersion;
    assert.equal(ensureModuleRoles(data), true);
    assert.equal(data.moduleRolesVersion, MODULE_ROLES_VERSION);
    assert.ok(stock.permissions.includes('service:stock-manage:refresh:edit'));
    assert.equal(ensureModuleRoles(data), false);
});

test('built-in module roles are flagged, protected from deletion, and normal roles are untouched', () => {
    const data = { roles: [], permissions: [], menus: [], users: [], accessPolicy: { memberPermissions: [] } };
    const config = { services: SERVICES, auth: { password: 'seed-test', guestUsername: 'guest' } };
    syncRbacPermissions(data, config, { persist: false });
    ensureModuleRoles(data);
    const custom = upsertRole(data, { name: '自定义', description: '', permissions: ['blog:feed:view'] });

    assert.equal(isModuleRole(data.roles.find(item => item.id === 'role_module_stock')), true);
    assert.equal(isModuleRole(data.roles.find(item => item.id === custom.id)), false);
    assert.throws(() => deleteRole(data, 'role_module_stock'), /内置角色/);
    assert.ok(data.roles.some(item => item.id === 'role_module_stock'));

    const sanitized = sanitizeRbac(data);
    assert.equal(sanitized.roles.find(item => item.id === 'role_module_stock').moduleRole, true);
    assert.equal(sanitized.roles.find(item => item.id === custom.id).moduleRole, false);

    deleteRole(data, custom.id);
    assert.ok(!data.roles.some(item => item.id === custom.id));
});

test('a signed-in member assigned the stock module role resolves stock function permissions', () => {
    const data = { roles: [], permissions: [], menus: [], users: [], accessPolicy: { memberPermissions: [] } };
    const config = { services: SERVICES, auth: { password: 'seed-test', guestUsername: 'guest' } };
    syncRbacPermissions(data, config, { persist: false });
    ensureModuleRoles(data);

    const stockRole = data.roles.find(item => item.id === 'role_module_stock');
    const member = { id: 'usr_member', username: 'member', roleIds: ['role_module_stock'], enabled: true };
    data.users.push(member);
    const permissions = resolveUserPermissions(data, member);
    assert.ok(permissions.includes('service:stock-manage:view'));
    assert.ok(permissions.includes('service:stock-manage:dashboard:view'));
    assert.ok(permissions.includes('service:stock-manage:tab-backtest:view'));
    // The module role carries only stock permissions, not unrelated modules.
    assert.ok(!permissions.some(id => id.startsWith('bookkeeping:')));
});
