var currentConfig = null;
var access = { canViewConfig: false, canEdit: false, canTestSlack: false, canBusinessSave: false, canBusinessTest: false };
var byId = function(id) { return document.getElementById(id); };

async function api(path, options) {
    var response = await fetch(path, options || {});
    var data = await response.json();
    if (!response.ok || data.ok === false) throw new Error(data.error || response.statusText);
    return data;
}

function toast(message, isError) {
    if (window.NotificationShell && window.NotificationShell.toast) return window.NotificationShell.toast(message, isError);
    var el = byId('toast');
    el.textContent = message;
    el.className = 'toast' + (isError ? ' error' : '');
    el.hidden = false;
    clearTimeout(toast.timer);
    toast.timer = setTimeout(function() { el.hidden = true; }, 3200);
}

function updateTargetFields() {
    var group = byId('qq-type').value === 'group';
    byId('qq-user-wrap').classList.toggle('hidden', group);
    byId('qq-group-wrap').classList.toggle('hidden', !group);
    byId('qq-at-wrap').classList.toggle('hidden', !group);
}

function fill(data) {
    currentConfig = data.config;
    var config = data.config;
    updateQqConfigGroupSuggestions(config);
    byId('qq-enabled').checked = !!config.channels.qq.enabled;
    byId('qq-base-url').value = config.napcat.baseUrl || '';
    byId('qq-token').placeholder = config.napcat.hasAccessToken ? '已设置，留空则保持原值' : '尚未设置';
    var alertChannels = config.napcat.watchdog?.alertChannels || ['slack', 'email'];
    ['email', 'slack'].forEach(function(channel) {
        byId('alert-channel-' + channel).checked = alertChannels.includes(channel);
    });
    byId('qq-type').value = config.defaultTarget.type || 'private';
    byId('qq-user-id').value = config.defaultTarget.userId || '';
    byId('qq-group-id').value = config.defaultTarget.groupId || '';
    byId('qq-at-user-id').value = config.defaultTarget.atUserId || '';
    byId('email-enabled').checked = !!config.channels.email.enabled;
    byId('smtp-host').value = config.channels.email.smtp.host || '';
    byId('smtp-port').value = config.channels.email.smtp.port || 465;
    byId('smtp-secure').checked = config.channels.email.smtp.secure !== false;
    byId('smtp-user').value = config.channels.email.smtp.user || '';
    byId('smtp-pass').placeholder = config.channels.email.smtp.hasPassword ? '已设置，留空则保持原值' : '尚未设置';
    byId('email-from').value = config.channels.email.from || '';
    byId('email-to').value = config.channels.email.to || '';
    byId('slack-enabled').checked = !!config.channels.slack.enabled;
    byId('slack-webhook-url').value = '';
    byId('slack-webhook-url').placeholder = config.channels.slack.hasWebhookUrl ? '已设置，留空则保持原值' : 'https://hooks.slack.com/services/…';
    byId('monitor-enabled').checked = !!config.monitors.tiboReset.enabled;
    byId('monitor-interval').value = String(config.monitors.tiboReset.intervalMinutes || 5);
    ['qq', 'email', 'slack'].forEach(function(channel) {
        byId('monitor-channel-' + channel).checked = (config.monitors.tiboReset.channels || ['qq']).includes(channel);
    });
    byId('monitor-qq-default').checked = config.monitors.tiboReset.qq?.useDefaultTarget !== false;
    byId('monitor-qq-targets').innerHTML = bizTargets(config.monitors.tiboReset.qq?.targets || [], 'tibo');
    updateMonitorTargets();
    updateTargetFields();
    renderStatus(data.channels || []);
    applyAccess();
}

function applyAccess() {
    document.querySelectorAll('.notify-app input, .notify-app select').forEach(function(element) {
        if (element.closest('#codex-settings, #chain-notifications')) return;
        element.disabled = !access.canEdit;
    });
    byId('save').disabled = !access.canEdit;
    byId('monitor-save').disabled = !access.canEdit;
    byId('monitor-check').disabled = !access.canEdit;
    byId('monitor-qq-targets').querySelectorAll('button').forEach(function(button) { button.disabled = !access.canEdit; });
    document.querySelectorAll('[data-test]').forEach(function(button) {
        button.disabled = button.dataset.test === 'slack' ? !access.canTestSlack : !access.canEdit;
    });
}

async function loadAccess() {
    if (!location.pathname.startsWith('/notifications')) {
        access = { canViewConfig: true, canEdit: true, canTestSlack: true, canBusinessSave: true, canBusinessTest: true };
        return;
    }
    var me = await fetch('/api/me').then(function(response) {
        if (!response.ok) throw new Error('权限读取失败');
        return response.json();
    });
    var permissions = me.permissions || [];
    access.canEdit = permissions.includes('*') || permissions.includes('service:notifications:edit');
    access.canTestSlack = access.canEdit || permissions.includes('service:notifications:slack-test:edit');
    access.canBusinessSave = access.canEdit || permissions.includes('service:notifications:business-save:edit');
    access.canBusinessTest = access.canEdit || permissions.includes('service:notifications:business-test:edit');
    access.canViewConfig = access.canBusinessSave || permissions.includes('service:notifications:config:view');
    access.canViewNativeBusiness = permissions.some(permission => /^torn-(?:chain|users|shopping|company-alerts):.*notify:(?:view|edit|test:edit)$/.test(permission));
}

function renderMonitor(status) {
    var enabled = byId('monitor-enabled').checked;
    var badge = byId('monitor-badge');
    badge.className = 'monitor-badge' + (status?.lastError ? ' error' : enabled ? ' on' : '');
    badge.textContent = status?.lastError ? '异常' : enabled ? '监听中' : '已停用';
    if (!status) return byId('monitor-detail').textContent = enabled ? '监听器尚未启动' : '启用后将从最新推文开始监听';
    var parts = [];
    if (status.lastCheckedAt) parts.push('上次检查：' + new Date(status.lastCheckedAt).toLocaleString('sv-SE'));
    if (status.lastSignal?.decision?.label) parts.push('最近信号：' + status.lastSignal.decision.label);
    if (status.lastError) parts.push('错误：' + status.lastError);
    byId('monitor-detail').textContent = parts.join(' · ') || '首次检查会建立基线，不补发历史推文';
}

async function loadMonitor() {
    try { renderMonitor((await api('api/monitors/tibo-reset')).status); }
    catch (err) { byId('monitor-detail').textContent = '状态读取失败：' + err.message; }
}

async function loadQqHealth() {
    try {
        var data = await api('api/monitors/qq-login'), status = data.status;
        var connection = data.bookkeeping?.connected ? '已连接 NapCat（不代表 QQ 在线）' : '未连接 NapCat';
        var login = !status ? '自动检测未启用' : status.online === true ? 'QQ 账号在线' : status.online === false ? 'QQ 账号离线／登录失效' : 'QQ 登录状态待检测';
        byId('qq-login-status').textContent = login + ' · 消息接收：' + connection + (status?.lastCheckedAt ? ' · 检查于 ' + new Date(status.lastCheckedAt).toLocaleString('sv-SE') : '');
        var channels = (status?.alertChannels || []).map(function(c) { return (c.id === 'email' ? '邮件' : 'Slack') + (c.ready ? '已接入' : '未启用或配置不完整'); });
        byId('qq-alert-status').textContent = '独立掉线告警：' + (channels.join('；') || '未启用') + '。确认掉线后告警并尝试自动恢复，恢复失败及重新在线各通知一次。' + (status?.alertError || '');
    } catch (err) { byId('qq-login-status').textContent = 'QQ 登录状态读取失败：' + err.message; }
}

function renderStatus(channels) {
    var enabled = channels.filter(function(item) { return item.enabled; }).length;
    var ready = channels.filter(function(item) { return item.enabled && item.ready; }).length;
    var summaryText = enabled ? ready + ' / ' + enabled + ' 个已启用渠道就绪' : '尚未启用通知渠道';
    if (window.NotificationShell && window.NotificationShell.setSummary) window.NotificationShell.setSummary(summaryText);
    else byId('summary').textContent = summaryText;
    channels.forEach(function(status) {
        var card = document.querySelector('.channel-grid .channel-card[data-channel="' + status.id + '"]');
        if (!card) return;
        card.classList.toggle('ready', status.enabled && status.ready);
        card.classList.toggle('not-ready', status.enabled && !status.ready);
        card.querySelector('.status-text').textContent = !status.enabled ? '已停用' : status.ready ? '配置已就绪' : '配置不完整';
    });
}

function channelPayload() {
    return {
        napcat: {
            baseUrl: byId('qq-base-url').value,
            accessToken: byId('qq-token').value,
            watchdog: { alertChannels: ['email', 'slack'].filter(function(channel) { return byId('alert-channel-' + channel).checked; }) }
        },
        defaultTarget: {
            type: byId('qq-type').value,
            userId: byId('qq-user-id').value,
            groupId: byId('qq-group-id').value,
            atUserId: byId('qq-at-user-id').value
        },
        channels: {
            qq: { enabled: byId('qq-enabled').checked },
            email: {
                enabled: byId('email-enabled').checked,
                from: byId('email-from').value,
                to: byId('email-to').value,
                smtp: {
                    host: byId('smtp-host').value,
                    port: Number(byId('smtp-port').value),
                    secure: byId('smtp-secure').checked,
                    user: byId('smtp-user').value,
                    pass: byId('smtp-pass').value
                }
            },
            slack: {
                enabled: byId('slack-enabled').checked,
                webhookUrl: byId('slack-webhook-url').value
            }
        }
    };
}

function monitorPayload() {
    return { monitors: { tiboReset: {
            qq: {
                useDefaultTarget: byId('monitor-qq-default').checked,
                targets: bizReadTargets(byId('monitor-qq-targets'))
            },
            enabled: byId('monitor-enabled').checked,
            intervalMinutes: Number(byId('monitor-interval').value),
            channels: ['qq', 'email', 'slack'].filter(function(channel) {
                return byId('monitor-channel-' + channel).checked;
            })
        } }
    };
}

function updateMonitorTargets() {
    byId('monitor-qq-targets').hidden = byId('monitor-qq-default').checked;
}
byId('monitor-qq-default').addEventListener('change', updateMonitorTargets);
['input', 'change'].forEach(function(eventName) {
    byId('monitor-qq-targets').addEventListener(eventName, function() { byId('monitor-save-state').textContent = '有尚未保存的修改'; });
});
byId('monitor-qq-targets').addEventListener('change', function(event) {
    if (event.target.dataset.field !== 'type') return;
    var row = event.target.closest('.biz-target');
    var group = event.target.value === 'group';
    ['groupId', 'atUserId'].forEach(function(field) { row.querySelector('[data-field="' + field + '"]').hidden = !group; });
    row.querySelector('[data-field="userId"]').hidden = group;
});
byId('monitor-qq-targets').addEventListener('click', function(event) {
    var button = event.target.closest('[data-action]');
    if (!button || !access.canEdit) return;
    if (button.dataset.action === 'remove-target') button.closest('.biz-target').remove();
    if (button.dataset.action === 'add-target') {
        byId('monitor-qq-targets').querySelector('.biz-target-list').insertAdjacentHTML('beforeend', bizTargetRow({
            id: 't-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6), type: 'group'
        }));
    }
    byId('monitor-save-state').textContent = '有尚未保存的修改';
    applyAccess();
});

byId('qq-type').addEventListener('change', updateTargetFields);
document.querySelectorAll('.monitor-card input, .monitor-card select, .channel-grid input, .channel-grid select').forEach(function(input) {
    var status = input.closest('.monitor-card') ? 'monitor-save-state' : 'save-state';
    ['input', 'change'].forEach(function(eventName) {
        input.addEventListener(eventName, function() { byId(status).textContent = '有尚未保存的修改'; });
    });
});

byId('save').addEventListener('click', async function() {
    if (!access.canEdit) return;
    var button = byId('save');
    button.disabled = true;
    try {
        var data = await api('api/config', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(channelPayload()) });
        byId('qq-token').value = '';
        byId('smtp-pass').value = '';
        byId('slack-webhook-url').value = '';
        currentConfig = data.config;
        updateQqConfigGroupSuggestions(data.config);
        renderStatus(data.channels || []);
        byId('save-state').textContent = '渠道配置已保存';
        toast('通知渠道配置已保存');
    } catch (err) { toast(err.message, true); }
    finally { button.disabled = false; }
});

byId('monitor-save').addEventListener('click', async function() {
    if (!access.canEdit) return;
    var button = byId('monitor-save');
    button.disabled = true;
    try {
        var data = await api('api/config', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(monitorPayload()) });
        currentConfig = data.config;
        updateQqConfigGroupSuggestions(data.config);
        await loadMonitor();
        byId('monitor-save-state').textContent = '监听配置已保存';
        toast('Tibo 监听配置已保存');
    } catch (err) { toast(err.message, true); }
    finally { button.disabled = false; }
});

byId('monitor-check').addEventListener('click', async function() {
    if (!access.canEdit) return;
    var button = byId('monitor-check');
    button.disabled = true;
    try {
        var data = await api('api/monitors/tibo-reset/check', { method: 'POST' });
        renderMonitor(data.status);
        toast('Tibo 推文检查完成');
    } catch (err) { toast(err.message, true); }
    finally { button.disabled = false; }
});

document.querySelectorAll('[data-test]').forEach(function(button) {
    button.addEventListener('click', async function() {
        var channel = button.dataset.test;
        if (channel === 'slack' ? !access.canTestSlack : !access.canEdit) return;
        button.disabled = true;
        try {
            await api(channel === 'slack' ? 'api/test/slack' : 'api/test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ channel: channel, message: byId('test-message').value }) });
            toast(({ qq: 'QQ', email: '邮件', slack: 'Slack' })[channel] + '测试通知已发送');
        } catch (err) { toast(err.message, true); }
        finally { applyAccess(); }
    });
});

Promise.all([api('api/status'), loadAccess()]).then(async function([status]) {
    renderStatus(status.channels);
    var monitorStatusText = status.tiboEnabled ? 'Tibo 监听已启用' : 'Tibo 监听未启用';
    if (window.NotificationShell && window.NotificationShell.setMonitorStatus) window.NotificationShell.setMonitorStatus(monitorStatusText);
    else byId('notification-monitor-status').textContent = monitorStatusText;
    if (window.NotificationShell && window.NotificationShell.setAccess) {
        window.NotificationShell.setAccess(access);
    } else {
        for (const section of document.querySelectorAll('[data-notification-config]')) section.classList.toggle('hidden', !access.canViewConfig);
        if (access.canViewNativeBusiness) document.querySelector('.business-section').classList.remove('hidden');
        byId('business-refresh').hidden = !access.canViewConfig;
        document.querySelector('.send-test').classList.toggle('hidden', !access.canEdit && !access.canTestSlack);
    }
    applyAccess();
    if (!access.canViewConfig) return;
    fill(await api('api/config'));
    await Promise.all([loadMonitor(), loadQqHealth()]);
}).catch(function(err) { toast('加载失败：' + err.message, true); }).finally(function() { window.navigationSkeleton?.finish(); });
setInterval(function() { if (!document.hidden && access.canViewConfig) { loadQqHealth(); loadMonitor(); } }, 30000);
