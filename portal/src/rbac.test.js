import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getDatabase, closeDatabase } from '../../shared/db/index.js';
import { loadRbacBlob } from '../../shared/db/rbac-store.js';

import { authenticateUser, loadRbac, ensureGuestAccess, syncRbacPermissions, canTestNotificationSlack, canWriteService, canManageBusinessNotification } from './rbac.js';

test('a fresh identity store requires a configured administrator password', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'navigation-rbac-bootstrap-'));
    const previousPath = process.env.NAVIGATION_DB_PATH;
    process.env.NAVIGATION_DB_PATH = path.join(directory, 'test.db');
    try {
        const db = getDatabase({ rbacJsonPath: path.join(directory, 'missing-rbac.json'), portfolioJsonPath: path.join(directory, 'missing-portfolio.json') });
        const config = { services: [], auth: { username: 'admin' } };
        const bootstrapError = /初始化权限库前请设置独立的 auth.password/;
        assert.throws(() => loadRbac(config), bootstrapError);
        assert.throws(() => loadRbac({ ...config, auth: { ...config.auth, password: 'change-me' } }), bootstrapError);
        assert.equal(loadRbacBlob(db), null);
        const password = 'configured-bootstrap-test';
        const rbac = loadRbac({ ...config, auth: { ...config.auth, password } });
        assert.ok(authenticateUser(rbac, 'admin', password));
        assert.equal(authenticateUser(rbac, 'admin', 'change-me'), null);
    } finally {
        closeDatabase();
        if (previousPath === undefined) delete process.env.NAVIGATION_DB_PATH;
        else process.env.NAVIGATION_DB_PATH = previousPath;
        fs.rmSync(directory, { recursive: true, force: true });
    }
});

test('sync persistently retires target and score permissions without removing custom permissions', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'navigation-rbac-retired-'));
    const previousPath = process.env.NAVIGATION_DB_PATH;
    process.env.NAVIGATION_DB_PATH = path.join(directory, 'test.db');
    try {
        const retired = ['service:stock-manage:col-target:view', 'service:stock-manage:col-signal:view', 'service:stock-manage:col-target:edit', 'service:stock-manage:col-signal:edit'];
        const custom = 'custom:report:view';
        const retiredAList = ['service:alist:view', 'service:alist:edit'];
        const legacyAList = { id: 'legacy-alist:view', name: 'Legacy AList feature', serviceId: 'alist' };
        const data = { permissions: retired.concat(retiredAList).map(id => ({ id, name: id })).concat([legacyAList, { id: custom, name: 'Custom' }]), roles: [{ id: 'custom', permissions: [...retired, ...retiredAList, legacyAList.id, custom, 'service:stock-manage:col-name:view'] }, { id: 'role_admin', permissions: ['*', ...retired, ...retiredAList, legacyAList.id] }], users: [], menus: [] };
        const config = { services: [{ id: 'stock-manage', name: '股票管理' }], auth: { guestUsername: 'guest' } };
        syncRbacPermissions(data, config);
        const saved = loadRbacBlob(getDatabase());
        assert.ok(saved.permissions.some(p => p.id === custom));
        assert.deepEqual(saved.roles.find(r => r.id === 'custom').permissions, [custom, 'service:stock-manage:col-name:view']);
        for (const id of retired.concat(retiredAList, [legacyAList.id])) {
            assert.ok(!saved.permissions.some(p => p.id === id));
            assert.ok(saved.roles.every(r => !r.permissions.includes(id)));
        }
        const before = JSON.stringify(data);
        syncRbacPermissions(data, config);
        assert.equal(JSON.stringify(data), before);
    } finally {
        closeDatabase();
        if (previousPath === undefined) delete process.env.NAVIGATION_DB_PATH;
        else process.env.NAVIGATION_DB_PATH = previousPath;
        if (path.dirname(directory) !== path.resolve(os.tmpdir())) throw new Error('Unexpected test directory');
        fs.rmSync(directory, { recursive: true, force: true });
    }
});

test('sync removes retired AList permissions and grants without changing other services', () => {
    const data = {
        permissions: [
            { id: 'service:alist:view', name: '查看「AList」', serviceId: 'alist', action: 'view' },
            { id: 'service:alist:edit', name: '编辑「AList」', serviceId: 'alist', action: 'edit' },
            { id: 'legacy-alist:view', name: 'AList legacy', serviceId: 'alist', action: 'view' },
            { id: 'service:piclist:view', name: '查看「PicList」', serviceId: 'piclist', action: 'view' },
            { id: 'custom:report:view', name: 'Custom report' }
        ],
        roles: [
            { id: 'role_admin', permissions: ['*', 'service:alist:view', 'service:alist:edit'] },
            { id: 'role_guest', permissions: ['service:alist:view', 'service:piclist:view'] },
            { id: 'role_custom', permissions: ['custom:report:view', 'service:alist:view'] }
        ],
        users: [],
        menus: [{ id: 'menu_alist', title: 'AList', serviceId: 'alist', permission: 'service:alist:view' }]
    };
    const config = { services: [{ id: 'piclist', title: 'PicList', type: 'proxy' }], auth: { guestUsername: 'guest' } };

    syncRbacPermissions(data, config, { persist: false });

    assert.ok(!data.permissions.some(permission => permission.serviceId === 'alist' || /^(?:service:)?alist(?::|$)/i.test(permission.id)));
    assert.ok(data.permissions.some(permission => permission.id === 'service:piclist:view'));
    assert.ok(data.permissions.some(permission => permission.id === 'custom:report:view'));
    assert.ok(data.roles.every(role => role.permissions.every(id => !/^(?:service:)?alist(?::|$)/i.test(id))));
    assert.ok(data.roles.find(role => role.id === 'role_guest').permissions.includes('service:piclist:view'));
    assert.ok(data.roles.find(role => role.id === 'role_custom').permissions.includes('custom:report:view'));
    assert.ok(data.menus.every(menu => menu.serviceId !== 'alist' && menu.id !== 'menu_alist'));

    const before = JSON.stringify(data);
    syncRbacPermissions(data, config, { persist: false });
    assert.equal(JSON.stringify(data), before);
});

test('sync preserves permissions saved for every existing role', function() {
    var data = {
        permissions: [],
        roles: [
            {
                id: 'role_guest',
                name: '游客',
                permissions: [
                    'service:piclist:view',
                    'service:notifications:edit',
                    'service:stock-manage:cash:view',
                    'service:stock-manage:cash:edit'
                ]
            },
            {
                id: 'role_custom',
                name: '自定义角色',
                permissions: ['service:napcat:view']
            }
        ],
        users: [
            {
                id: 'usr_guest',
                username: 'guest',
                roleIds: ['role_guest'],
                enabled: true
            }
        ],
        menus: [],
        userPrefs: {}
    };
    var config = {
        auth: { guestUsername: 'guest' },
        services: [
            { id: 'piclist', name: 'PicList 图床' },
            { id: 'notifications', name: '通知管理' },
            { id: 'napcat', name: 'NapCat' }
        ]
    };

    ensureGuestAccess(data, config);

    assert.deepEqual(
        data.roles.find(function(role) { return role.id === 'role_guest'; }).permissions,
        ['service:piclist:view', 'service:notifications:edit', 'codex-cli:view', 'knowledge:view', 'knowledge:notes:view', 'mingli:view', 'mingli:chart:calculate', 'torn-users:view', 'torn-chain:view', 'torn-factions:view', 'service:stock-manage:tab-backtest:view', 'service:stock-manage:tax:view']
    );
    assert.deepEqual(
        data.roles.find(function(role) { return role.id === 'role_custom'; }).permissions,
        ['service:napcat:view']
    );
});

test('Slack test permission grants only that notification action', function() {
    var slackOnly = ['service:notifications:view', 'service:notifications:slack-test:edit'];
    assert.equal(canTestNotificationSlack(slackOnly), true);
    assert.equal(canWriteService(slackOnly, 'notifications'), false);
    assert.equal(canTestNotificationSlack(['service:notifications:view']), false);
    assert.equal(canTestNotificationSlack(['service:notifications:edit']), true);
});

test('business notification save and test permissions remain separate', function() {
    assert.equal(canManageBusinessNotification(['service:notifications:business-save:edit'], 'save'), true);
    assert.equal(canManageBusinessNotification(['service:notifications:business-save:edit'], 'test'), false);
    assert.equal(canManageBusinessNotification(['service:notifications:business-test:edit'], 'test'), true);
    assert.equal(canManageBusinessNotification(['service:notifications:edit'], 'save'), true);
});
