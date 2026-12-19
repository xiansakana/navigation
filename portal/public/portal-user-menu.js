(function () {
  if (window.portalUserMenuBooted) return;
  window.portalUserMenuBooted = true;

  var STYLE_ID = 'portal-user-menu-style';
  var MENU_ATTR = 'data-portal-user-menu';

  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    var style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = ''
      + '.portal-user-menu{display:inline-flex;align-items:center;gap:8px;padding-left:10px;border-left:1px solid var(--border);}'
      + '.portal-user-chip{display:inline-flex;align-items:center;gap:7px;max-width:180px;color:var(--text);font-size:13px;white-space:nowrap;}'
      + '.portal-user-avatar{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;flex:0 0 24px;border-radius:50%;background:var(--accent);color:var(--accent-text,#fff);font-size:12px;font-weight:700;}'
      + '.portal-user-name{overflow:hidden;text-overflow:ellipsis;}'
      + '.portal-user-badge{padding:1px 6px;border-radius:999px;background:rgba(127,127,127,.18);color:var(--muted);font-size:11px;}'
      + '.navbar-logout-btn{white-space:nowrap;}'
      + '.navbar-user.portal-user-legacy{display:none !important;}'
      + '@media (max-width:640px){.portal-user-menu{padding-left:0;border-left:0;}'
      + '.portal-user-avatar,.portal-user-badge{display:none;}'
      + '.portal-user-name{max-width:76px;}}';
    document.head.appendChild(style);
  }

  function make(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  async function loadMe() {
    if (window.portalPage && typeof window.portalPage.user === 'function') return window.portalPage.user();
    var response = await fetch('/api/me');
    var data = await response.json();
    if (!response.ok || data.ok === false) throw new Error(data.error || response.statusText);
    return data;
  }

  function fail(message) {
    var api = window.portalUI && window.portalUI.toast;
    if (api && typeof api.error === 'function') api.error(message);
    else window.alert(message);
  }

  async function boot() {
    var actions = document.querySelector('.navbar .navbar-actions');
    if (!actions || actions.querySelector('[' + MENU_ATTR + ']')) return;
    var me;
    try { me = await loadMe(); }
    catch (error) { return; }

    ensureStyle();
    var menu = make('div', 'portal-user-menu');
    menu.setAttribute(MENU_ATTR, '');

    var name = me.isGuest ? '访客' : (me.username || me.userId || '已登录');
    var chip = make('span', 'portal-user-chip');
    chip.title = me.isGuest ? '当前以访客身份浏览' : ('当前用户：' + name + (me.userId ? '（' + me.userId + '）' : ''));
    chip.append(make('span', 'portal-user-avatar', Array.from(name)[0] || '用'));
    chip.append(make('span', 'portal-user-name', name));
    if (me.canAdmin) chip.append(make('span', 'portal-user-badge', '管理员'));

    var logout = make('button', 'btn ghost navbar-logout-btn', '退出登录');
    logout.type = 'button';
    logout.title = '退出当前账号';
    logout.setAttribute('aria-label', '退出登录');
    logout.addEventListener('click', async function () {
      if (logout.disabled) return;
      var original = logout.textContent;
      logout.disabled = true;
      logout.textContent = '退出中…';
      try {
        var response = await fetch('/api/logout', {
          method: 'POST',
          headers: { 'X-Requested-With': 'XMLHttpRequest' }
        });
        var data = await response.json().catch(function () { return {}; });
        if (!response.ok || data.ok === false) throw new Error(data.error || '退出失败');
        var redirect = window.portalUserMenuRedirect || function (url) { window.location.href = url; };
        redirect('/login/');
      } catch (error) {
        logout.disabled = false;
        logout.textContent = original;
        fail(error.message || '退出失败，请重试');
      }
    });

    menu.append(chip, logout);
    actions.append(menu);
    document.querySelectorAll('.navbar-user').forEach(function (node) {
      node.classList.add('portal-user-legacy');
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
