(() => {
    const byId = id => document.getElementById(id);
    const form = byId('security-form');
    const status = byId('security-status');
    const submit = byId('security-submit');
    const labels = {
        'login-password': '密码登录', 'login-oauth': 'OAuth 登录', 'login-totp': '验证码登录',
        'login-recovery': '恢复码登录', 'login-factor-failed': '第二因素验证失败', 'session-revoke': '撤销会话',
        'mfa-enable': '启用两步验证', 'mfa-disable': '关闭两步验证', 'user-role-change': '分配用户角色',
        'role-save': '保存角色', 'role-delete': '删除角色'
    };
    let action = 'begin';
    let loaded = false;

    async function request(body) {
        const response = await fetch('/api/admin/security', body ? { method: 'POST',
            headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
        const result = await response.json();
        if (!response.ok || !result.ok) throw new Error(result.error || '登录安全操作失败');
        return result;
    }

    function updateForm(next, needsPassword) {
        action = next;
        const password = next === 'begin' && needsPassword;
        byId('security-password-row').hidden = !password;
        form.elements.password.required = password;
        form.elements.code.required = next !== 'begin';
        byId('security-code-row').hidden = next === 'begin';
        byId('security-seed-row').hidden = next !== 'enable';
        byId('security-code-label').textContent = next === 'disable' ? '验证码或一次性恢复码' : '验证器中的 6 位验证码';
        submit.textContent = { begin: '设置两步验证', enable: '验证并启用', disable: '关闭两步验证' }[next];
    }

    async function copyText(text, label) {
        if (!text) return;
        try {
            if (navigator.clipboard && navigator.clipboard.writeText) await navigator.clipboard.writeText(text);
            else {
                const area = document.createElement('textarea');
                area.value = text; area.style.position = 'fixed'; area.style.opacity = '0';
                document.body.appendChild(area); area.select(); document.execCommand('copy'); area.remove();
            }
            window.portalToast?.success(label + '已复制');
        } catch { window.portalToast?.error('复制失败，请手动选择文本'); }
    }

    byId('security-copy-codes')?.addEventListener('click', () => {
        const codes = Array.from(byId('security-codes').children).map(item => item.textContent.trim()).filter(Boolean);
        copyText(codes.join('\n'), '恢复码');
    });
    byId('security-copy-seed')?.addEventListener('click', () => copyText(byId('security-seed').textContent.trim(), '密钥'));

    document.querySelector('[data-tab="security"]').addEventListener('click', async () => {
        if (loaded) return;
        loaded = true;
        status.textContent = '正在加载…';
        try {
            const result = await request();
            form.hidden = !result.canEdit;
            updateForm(result.enabled ? 'disable' : 'begin', result.needsPassword);
            status.textContent = result.enabled ? `已启用两步验证，剩余 ${result.remaining} 个恢复码。` : '尚未启用两步验证。';
            if (Array.isArray(result.events)) {
                byId('security-audit').hidden = false;
                const rows = result.events.map(event => {
                    const row = document.createElement('tr');
                    for (const value of [new Date(event.created_at).toLocaleString(), labels[event.action] || event.action,
                        event.actor_id, event.owner_id, Number(event.status) < 400 ? '成功' : '失败']) {
                        row.insertCell().textContent = value || '—';
                    }
                    return row;
                });
                byId('security-events').replaceChildren(...rows);
            }
        } catch (error) {
            status.textContent = error.message;
            loaded = false;
        }
    });

    form.addEventListener('submit', async event => {
        event.preventDefault();
        if (submit.disabled) return;
        submit.disabled = true;
        try {
            const result = await request({ action, password: form.elements.password.value, code: form.elements.code.value });
            form.reset();
            if (action === 'begin') {
                byId('security-seed').textContent = result.seed;
                updateForm('enable', false);
                status.textContent = '请在 10 分钟内完成验证。';
                form.elements.code.focus();
            } else if (action === 'enable') {
                byId('security-seed').textContent = '';
                const items = result.recovery.map(code => {
                    const item = document.createElement('li');
                    item.textContent = code;
                    return item;
                });
                byId('security-codes').replaceChildren(...items);
                byId('security-recovery').hidden = false;
                status.textContent = '已启用两步验证，请保存恢复码后重新登录。';
                form.hidden = true;
            } else {
                location.href = '/login/';
            }
        } catch (error) {
            status.textContent = error.message;
        } finally {
            submit.disabled = false;
        }
    });
})();
