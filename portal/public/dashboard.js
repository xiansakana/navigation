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

document.querySelectorAll('.cmd-hint-btn, [data-open-command-palette]').forEach(function (button) {
    button.addEventListener('click', function () {
        if (window.portalCommandPalette) window.portalCommandPalette.open();
    });
});

Promise.all([
    window.portalPage.user(),
    window.portalPage.services(),
    import('./generated/dashboard-view.js?v=3')
]).then(function([data, catalog, { mountServiceCatalog }]) {
    if (data.canAdmin) {
        var adminLink = document.getElementById('admin-link');
        if (adminLink) adminLink.classList.remove('hidden');
    }
    var updateAttention = mountServiceCatalog(
        document.getElementById('service-grid'),
        document.getElementById('service-search'),
        document.getElementById('service-search-status'),
        catalog.services || [],
        document.getElementById('service-filters')
    );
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
    document.getElementById('service-search-status').textContent = '服务加载失败，请刷新重试';
    window.portalToast?.error(err.message);
}).finally(function() { window.navigationSkeleton?.finish(); });
