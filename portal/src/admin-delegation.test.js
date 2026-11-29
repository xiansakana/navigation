import test from 'node:test';
import assert from 'node:assert/strict';
import { handleAdminApi } from './admin-api.js';

function fixture() {
    const data = {
        users: [
            { id: 'super', username: 'super', roleIds: ['role_admin'] },
            { id: 'operator', username: 'operator', roleIds: ['operator-role'] },
            { id: 'member', username: 'member', roleIds: ['role_user'] }
        ],
        roles: [
            { id: 'role_admin', name: '管理员', permissions: ['*'] },
            { id: 'operator-role', name: '操作员', permissions: ['admin:access:view', 'admin:users:edit', 'admin:roles:edit', 'admin:data-policy:edit', 'knowledge:view'] },
            { id: 'role_user', name: '成员', permissions: ['knowledge:view'] }
        ],
        permissions: ['knowledge:view', 'admin:users:edit'].map(id => ({ id })),
        accessPolicy: { version: 1, revision: 1, memberPermissions: [], teams: [], modules: {} }
    };
    async function request(method, path, input, userId = 'operator') {
        let status;
        const res = { writeHead(code) { status = code; }, end() {} };
        const url = new URL(path, 'https://test.invalid');
        await handleAdminApi({ method }, res, url, { userId }, {}, (_, code) => { status = code; }, async () => input, {
            load: async () => structuredClone(data),
            save: async updated => Object.assign(data, updated)
        });
        return status;
    }
    return { data, request };
}

test('delegated user management cannot change elevated identities, grants or its own account', async () => {
    const { data, request } = fixture();
    const users = '/api/admin/users';
    const before = structuredClone(data);
    assert.equal(await request('POST', users, { id: 'super', username: 'super', password: 'fixture-password' }), 403);
    assert.equal(await request('POST', users, { id: 'operator', username: 'operator', roleIds: [] }), 403);
    assert.equal(await request('POST', users, { id: 'member', username: 'member', roleIds: ['role_admin'] }), 403);
    assert.equal(await request('POST', users, { id: 'member', username: 'member', roleIds: ['operator-role'] }), 403);
    assert.equal(await request('DELETE', users + '/super'), 403);
    assert.deepEqual(data, before);
    assert.equal(await request('POST', users, { username: 'new-member', password: 'fixture-password', arbitrary: 'ignored' }), 200);
    const created = data.users.find(user => user.username === 'new-member');
    assert.ok(created.id);
    assert.equal(created.enabled, true);
    assert.deepEqual(created.roleIds, ['role_user']);
    assert.equal(created.arbitrary, undefined);

    data.accessPolicy.modules.knowledge = { grants: [{ kind: 'role', id: 'role_user', scope: 'user:super', read: true, write: true }] };
    assert.equal(await request('POST', users, { id: 'member', username: 'member', password: 'fixture-password', roleIds: [] }), 403);
    assert.equal(await request('POST', users, { username: 'another', password: 'fixture-password' }), 403);
});

test('roles remain editable within the delegation ceiling and global policy requires full administration', async () => {
    const { data, request } = fixture();
    const roles = '/api/admin/roles';
    const before = structuredClone(data);
    assert.equal(await request('POST', roles, { id: 'operator-role', name: '操作员', permissions: ['knowledge:view'] }), 403);
    assert.equal(await request('POST', roles, { id: 'role_user', name: '成员', permissions: ['*'] }), 403);
    assert.equal(await request('DELETE', roles + '/role_admin'), 403);
    assert.equal(await request('PUT', '/api/admin/data-policy', { ...data.accessPolicy, memberPermissions: ['admin:users:edit'] }), 403);
    assert.deepEqual(data, before);
    assert.equal(await request('POST', roles, { id: 'role_user', name: '新名称', permissions: ['knowledge:view'] }), 200);
    assert.equal(await request('PUT', '/api/admin/data-policy', data.accessPolicy, 'super'), 200);
});
