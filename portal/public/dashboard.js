async function api(path, options) {
    var resp = await fetch('/api/' + path, options || {});
    if (resp.status === 401) {
        location.href = '/login/';
        throw new Error('未登录');
    }
    var data = await resp.json();
    if (!resp.ok || data.ok === false) throw new Error(data.error || resp.statusText);
    return data;
}

document.getElementById('logout').addEventListener('click', function() {
    var btn = document.getElementById('logout');
    if (btn.dataset.mode === 'login') {
        location.href = '/login/';
        return;
    }
    api('logout', { method: 'POST' }).finally(function() {
        location.href = '/';
    });
});

Promise.all([
    window.portalPage.user(),
    window.portalPage.services(),
    import('./generated/dashboard-view.js?v=2')
]).then(function([data, catalog, { mountServiceCatalog }]) {
    var logoutBtn = document.getElementById('logout');
    if (data.isGuest) {
        document.getElementById('welcome').textContent = '访客（guest 权限）';
        logoutBtn.textContent = '登录';
        logoutBtn.dataset.mode = 'login';
    } else {
        document.getElementById('welcome').textContent = '欢迎，' + data.username;
        logoutBtn.textContent = '退出登录';
        logoutBtn.dataset.mode = 'logout';
        if (data.canAdmin) {
            var adminLink = document.getElementById('admin-link');
            if (adminLink) adminLink.classList.remove('hidden');
        }
    }
    var updateAttention = mountServiceCatalog(document.getElementById('service-grid'), document.getElementById('service-search'),
        document.getElementById('service-search-status'), catalog.services || []);
    if (!data.isGuest) {
        fetch('/api/services/attention').then(response => response.ok ? response.json() : null).then(payload => {
            if (payload?.attention) updateAttention(payload.attention);
        }).catch(() => {});
        const stocks = catalog.services?.find(service => service.serviceId === 'stock-manage');
        if (stocks?.path && new URL(stocks.path, location.origin).origin === location.origin) {
            const endpoint = new URL('api/portfolio/quote-attention', new URL(stocks.path.replace(/\/?$/, '/'), location.origin));
            fetch(endpoint).then(response => response.ok ? response.json() : null).then(payload => {
                if (payload?.outdated > 0) updateAttention({ 'stock-manage': `${payload.outdated} 个美股持仓的行情待刷新` });
            }).catch(() => {});
        }
    }
}).catch(function(err) {
    if (err.status === 401) { location.href = '/login/'; return; }
    document.getElementById('welcome').textContent = '加载失败';
    document.getElementById('service-search-status').textContent = '服务加载失败，请刷新重试';
    window.portalToast?.error(err.message);
}).finally(function() { window.navigationSkeleton?.finish(); });
