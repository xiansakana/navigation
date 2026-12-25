(function () {
  if (window.portalNavbarDropdown) return;
  window.portalNavbarDropdown = true;
  var style = document.createElement('link'); style.rel = 'stylesheet'; style.href = '/navbar-dropdown.css?v=9'; document.head.append(style);
  function touchMenu() { return matchMedia('(hover: none), (pointer: coarse), (max-width: 640px)').matches; }
  function icon(name, size) { return window.navigationIcons ? window.navigationIcons.svg(name, { size: size || 16 }) : ''; }

  function setupMoreMenu(navbar) {
    var actions = navbar.querySelector('.navbar-actions');
    if (!actions || actions.querySelector('.portal-nav-more')) return;
    var button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn ghost portal-nav-more';
    button.setAttribute('aria-label', '更多操作');
    button.setAttribute('aria-expanded', 'false');
    button.innerHTML = (icon('menu', 16) || '') + '<span class="portal-nav-more-label">更多</span>';
    actions.append(button);
    var panel = null;

    function closeMore(focusButton) {
      if (!panel) return;
      panel.remove();
      panel = null;
      button.setAttribute('aria-expanded', 'false');
      document.dispatchEvent(new CustomEvent('portal-navbar-more-close'));
      if (focusButton) button.focus();
    }

    function item(label, iconName, onClick, href) {
      var node = document.createElement(href ? 'a' : 'button');
      if (href) node.href = href; else node.type = 'button';
      node.className = 'portal-nav-more-item';
      node.innerHTML = (icon(iconName, 16) || '') + '<span></span>';
      node.querySelector('span').textContent = label;
      node.addEventListener('click', function (event) {
        if (href) { closeMore(); return; }
        event.preventDefault();
        closeMore();
        onClick();
      });
      return node;
    }

    function openMore() {
      if (panel) return;
      panel = document.createElement('div');
      panel.className = 'portal-nav-more-panel';
      panel.setAttribute('role', 'dialog');
      panel.setAttribute('aria-label', '更多操作');

      var chip = document.querySelector('.portal-user-chip');
      if (chip) {
        var head = document.createElement('div');
        head.className = 'portal-nav-more-user';
        var badge = chip.querySelector('.portal-user-badge');
        head.textContent = (chip.querySelector('.portal-user-name') || chip).textContent + (badge ? ' · ' + badge.textContent : '');
        panel.append(head);
      }

      var layoutBtn = document.querySelector('.navbar-layout-btn');
      if (layoutBtn) {
        var full = layoutBtn.getAttribute('aria-pressed') === 'true';
        panel.append(item(full ? '退出全宽布局' : '进入全宽布局', full ? 'compress' : 'expand', function () { layoutBtn.click(); }));
      }
      var themeBtn = document.querySelector('.navbar-theme-btn');
      if (themeBtn) {
        var isLight = document.documentElement.getAttribute('data-theme') === 'light';
        panel.append(item(isLight ? '切换到夜间模式' : '切换到日间模式', isLight ? 'moon' : 'sun', function () { themeBtn.click(); }));
      }
      var adminLink = document.getElementById('admin-link');
      if (adminLink && !adminLink.classList.contains('hidden') && !adminLink.hidden) {
        panel.append(item(adminLink.textContent.trim() || '权限管理', 'shield', null, adminLink.getAttribute('href') || '/admin/'));
      }

      var slot = document.createElement('div');
      slot.className = 'portal-nav-more-slot';
      slot.setAttribute('data-navbar-more-slot', '');
      panel.append(slot);
      document.dispatchEvent(new CustomEvent('portal-navbar-more-open', { detail: { slot: slot } }));

      var logout = document.querySelector('.navbar-logout-btn, #logout');
      if (logout) {
        var label = (logout.textContent || '').trim() || '退出登录';
        panel.append(item(label, 'arrowLeft', function () { logout.click(); }));
      }

      document.body.append(panel);
      button.setAttribute('aria-expanded', 'true');
      var first = panel.querySelector('button, a');
      if (first) first.focus({ preventScroll: true });
    }

    button.addEventListener('click', function (event) {
      event.stopPropagation();
      if (panel) closeMore(); else openMore();
    });
    document.addEventListener('pointerdown', function (event) {
      if (panel && !panel.contains(event.target) && event.target !== button && !button.contains(event.target)) closeMore();
    });
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && panel) { event.preventDefault(); closeMore(true); }
    });
    window.addEventListener('resize', function () { if (panel && window.innerWidth > 768) closeMore(); });
  }

  async function boot() {
    var navbar = document.querySelector('.navbar');
    if (!navbar) return;
    setupMoreMenu(navbar);
    try {
      var [catalog, me] = await Promise.all([window.portalPage.services(), window.portalPage.user()]);
      var services = catalog.services || [];
      var permissions = me.permissions || [];
      var can = function (p) { return permissions.includes('*') || permissions.includes(p) || permissions.includes(p.replace(/:view$/, ':edit')) || permissions.some(function (g) { return g.endsWith(':*') && p.startsWith(g.slice(0, -1)); }); };
      var path = location.pathname, active = null, timer;
      var SUBMENU_CATALOG = {
        'torn-toolbox': [
          ['购物助手', '/torn-toolbox/shopping/', 'torn-shopping:view'],
          ['监控', '/torn-toolbox/chain/', 'torn-chain:view'],
          ['压价助手', '/torn-toolbox/undercut/', 'service:torn-undercut:view'],
          ['公司申请监听', '/torn-toolbox/company/', 'service:torn-company:view']
        ],
        'stock-manage': [
          ['持仓', '/stock-manage/', 'service:stock-manage:view'],
          ['抄底监控', '/stock-manage/dip/', 'service:qqq-dip:view'],
          ['量化分析', '/stock-manage/quant/', 'service:stock-manage:tab-quant:view']
        ]
      };
      function submenuFor(service) {
        var raw = SUBMENU_CATALOG[service.serviceId || service.id] || [];
        return raw.filter(function (s) { return can(s[2]); }).map(function (s) { return { title: s[0], href: s[1] }; });
      }
      var home = services.map(function (s) {
        return { title: s.title, href: s.path || s.url, newTab: s.newTab, serviceId: s.serviceId || s.id, submenu: submenuFor(s) };
      });
      var torn = submenuFor({ serviceId: 'torn-toolbox' });
      var stock = submenuFor({ serviceId: 'stock-manage' });
      function closeSubmenu() {
        if (!active || !active.flyout) return;
        active.flyout.remove();
        active.flyout = null;
        active.row = null;
        if (active.toggle) { active.toggle.setAttribute('aria-expanded', 'false'); active.toggle = null; }
      }
      function close() {
        if (!active) return;
        clearTimeout(timer);
        closeSubmenu();
        active.panel.remove();
        active.button.setAttribute('aria-expanded', 'false');
        active = null;
      }
      function placePanel(panel, wrap) {
        var rect = wrap.getBoundingClientRect();
        panel.style.left = Math.max(8, Math.min(rect.left, innerWidth - panel.offsetWidth - 8)) + 'px';
        panel.style.top = Math.max(8, Math.min(rect.bottom - 2, innerHeight - 80)) + 'px';
        panel.style.maxHeight = Math.max(60, innerHeight - rect.bottom - 16) + 'px';
      }
      function placeFlyout(flyout, panel, row) {
        var panelRect = panel.getBoundingClientRect(), rowRect = row.getBoundingClientRect();
        var left = panelRect.right - 2;
        if (left + flyout.offsetWidth > innerWidth - 8) left = Math.max(8, panelRect.left - flyout.offsetWidth + 2);
        flyout.style.left = Math.max(8, left) + 'px';
        flyout.style.top = Math.max(8, Math.min(rowRect.top - 6, innerHeight - flyout.offsetHeight - 8)) + 'px';
        flyout.style.maxHeight = Math.max(60, innerHeight - 16) + 'px';
      }
      function reposition() {
        if (!active) return;
        placePanel(active.panel, active.wrap);
        if (active.flyout && active.row) placeFlyout(active.flyout, active.panel, active.row);
      }
      function holdOpen() { clearTimeout(timer); }
      function deferClose(event) {
        if (event.pointerType !== 'mouse' || touchMenu()) return;
        clearTimeout(timer);
        timer = setTimeout(close, 450);
      }
      function openSubmenu(item, row, toggle, panel) {
        if (!active || active.panel !== panel || active.toggle === toggle) return;
        holdOpen();
        closeSubmenu();
        var flyout = document.createElement('nav');
        flyout.className = 'portal-nav-menu portal-nav-submenu';
        flyout.setAttribute('aria-label', item.title + '子模块');
        item.submenu.forEach(function (sub) {
          var link = document.createElement('a'); link.textContent = sub.title;
          try { var url = new URL(sub.href, location.origin); if (!['https:', 'http:'].includes(url.protocol)) return; link.href = url.href; } catch { return; }
          if (sub.newTab) { link.target = '_blank'; link.rel = 'noopener noreferrer'; }
          if (new URL(link.href).pathname === path) { link.setAttribute('aria-current', 'page'); link.classList.add('portal-nav-current'); }
          flyout.append(link);
        });
        if (!flyout.children.length) return;
        document.body.append(flyout);
        active.flyout = flyout;
        active.row = row;
        active.toggle = toggle;
        toggle.setAttribute('aria-expanded', 'true');
        flyout.addEventListener('pointerenter', holdOpen);
        flyout.addEventListener('pointermove', holdOpen);
        flyout.addEventListener('pointerleave', deferClose);
        flyout.addEventListener('keydown', function (event) {
          var nodes = Array.prototype.slice.call(flyout.querySelectorAll('a,button'));
          var index = nodes.indexOf(event.target);
          if (event.key === 'ArrowDown') { event.preventDefault(); nodes[(index + 1) % nodes.length].focus(); }
          else if (event.key === 'ArrowUp') { event.preventDefault(); nodes[(index - 1 + nodes.length) % nodes.length].focus(); }
          else if (event.key === 'ArrowLeft' || event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeSubmenu(); toggle.focus(); }
        });
        placeFlyout(flyout, panel, row);
      }
      function panelKeyHandler(event) {
        var menu = event.currentTarget;
        var nodes = Array.prototype.slice.call(menu.querySelectorAll('a,button'));
        if (!nodes.length) return;
        var index = nodes.indexOf(event.target);
        if (event.key === 'ArrowDown') { event.preventDefault(); nodes[(index + 1) % nodes.length].focus(); }
        else if (event.key === 'ArrowUp') { event.preventDefault(); nodes[(index - 1 + nodes.length) % nodes.length].focus(); }
        else if (event.key === 'Home') { event.preventDefault(); nodes[0].focus(); }
        else if (event.key === 'End') { event.preventDefault(); nodes[nodes.length - 1].focus(); }
        else if (event.key === 'Escape') { event.preventDefault(); var button = active && active.button; close(); if (button) button.focus(); }
      }
      function attach(element, name, entries) {
        if (!element || element.closest('.portal-nav-dropdown') || !entries().length) return;
        var wrap = document.createElement('span'); wrap.className = 'portal-nav-dropdown';
        element.before(wrap); wrap.append(element);
        var button = document.createElement('button'); button.type = 'button'; button.className = 'portal-nav-toggle';
        button.innerHTML = icon('chevronDown', 14) || '▾';
        button.setAttribute('aria-label', '展开' + name + '子模块'); button.setAttribute('aria-expanded', 'false');
        wrap.append(button);
        function open() {
          clearTimeout(timer);
          if (active && active.button === button) return;
          close();
          var items = entries().slice(); if (!items.length) return;
          var destination = element.getAttribute('href');
          if (touchMenu() && destination && !items.some(function (item) { return item.href === destination; })) items.unshift({ title: '进入' + name, href: destination });
          var panel = document.createElement('nav'); panel.className = 'portal-nav-menu'; panel.setAttribute('aria-label', name + '子模块');
          items.forEach(function (item) {
            var hasSubmenu = !!(item.submenu && item.submenu.length);
            var link = document.createElement(item.action ? 'button' : 'a'); link.textContent = item.title;
            if (item.action) { link.type = 'button'; link.onclick = function () { close(); item.action(); }; }
            else {
              try { var url = new URL(item.href, location.origin); if (!['https:', 'http:'].includes(url.protocol)) return; link.href = url.href; } catch { return; }
              if (item.newTab) { link.target = '_blank'; link.rel = 'noopener noreferrer'; }
              if (new URL(link.href).pathname === path) { link.setAttribute('aria-current', 'page'); link.classList.add('portal-nav-current'); }
            }
            if (!hasSubmenu) { panel.append(link); return; }
            var row = document.createElement('div'); row.className = 'portal-nav-submenu-item';
            var toggle = document.createElement('button'); toggle.type = 'button'; toggle.className = 'portal-nav-submenu-toggle';
            toggle.setAttribute('aria-label', '展开' + item.title + '子模块'); toggle.setAttribute('aria-expanded', 'false');
            toggle.innerHTML = icon('chevronRight', 14) || '›';
            row.append(link, toggle);
            row.addEventListener('pointerenter', function (event) { if (event.pointerType === 'mouse' && !touchMenu()) openSubmenu(item, row, toggle, panel); });
            toggle.addEventListener('click', function (event) {
              event.stopPropagation();
              if (active && active.toggle === toggle) closeSubmenu(); else openSubmenu(item, row, toggle, panel);
            });
            link.addEventListener('keydown', function (event) { if (event.key === 'ArrowRight') { event.preventDefault(); openSubmenu(item, row, toggle, panel); active?.flyout?.querySelector('a,button')?.focus(); } });
            toggle.addEventListener('keydown', function (event) { if (event.key === 'ArrowRight' || event.key === 'ArrowDown') { event.preventDefault(); openSubmenu(item, row, toggle, panel); active?.flyout?.querySelector('a,button')?.focus(); } });
            panel.append(row);
          });
          if (!panel.children.length) return;
          document.body.append(panel); active = { panel: panel, button: button, wrap: wrap };
          panel.addEventListener('keydown', panelKeyHandler);
          placePanel(panel, wrap);
          button.setAttribute('aria-expanded', 'true');
          panel.addEventListener('pointerenter', holdOpen); panel.addEventListener('pointermove', holdOpen); panel.addEventListener('pointerleave', deferClose);
        }
        wrap.addEventListener('pointerenter', function (event) { if (event.pointerType === 'mouse' && !touchMenu()) open(); });
        wrap.addEventListener('pointermove', holdOpen);
        wrap.addEventListener('pointerleave', deferClose);
        function toggle() { if (active && active.button === button && active.clicked) close(); else { open(); if (active && active.button === button) active.clicked = true; } }
        button.addEventListener('click', toggle);
        element.addEventListener('click', function (event) { if (touchMenu() && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) { event.preventDefault(); toggle(); } });
        button.addEventListener('keydown', function (event) {
          if (event.key === 'ArrowDown') { event.preventDefault(); open(); active?.panel.querySelector('a,button')?.focus(); }
          else if (event.key === 'ArrowUp') { event.preventDefault(); open(); var nodes = active?.panel.querySelectorAll('a,button'); if (nodes && nodes.length) nodes[nodes.length - 1].focus(); }
        });
      }
      attach(navbar.querySelector('.navbar-brand'), '服务导航', function () { return home; });
      navbar.querySelectorAll('.navbar-link, .navbar-title').forEach(function (el) {
        var href = el.getAttribute('href') || '', label = el.textContent.trim();
        if (href.replace(/\/$/, '') === '/torn-toolbox' || label === 'Torn 工具箱') attach(el, 'Torn 工具箱', function () { return torn; });
        else if (href === '/' || label === '首页') attach(el, '首页', function () { return home; });
        else attach(el, label, function () {
          var items = path.startsWith('/stock-manage/') ? stock.slice() : path === '/torn-toolbox/' ? torn.slice() : [];
          var seen = new Set(items.map(function (i) { return i.href; }));
          document.querySelectorAll('main nav a, main nav button, .quant-sidebar nav button, .toolbox-card').forEach(function (target) {
            if (!target.getClientRects().length || target.hidden || target.disabled || target.closest('.portal-nav-menu')) return;
            var title = target.textContent.trim().replace(/\s+/g, ' '), href = target.getAttribute('href');
            if (!title || seen.has(href || title)) return;
            seen.add(href || title);
            items.push(href ? { title: title, href: href } : { title: title, action: function () { target.click(); target.scrollIntoView({ block: 'nearest' }); } });
          });
          return items;
        });
      });
      document.addEventListener('pointerdown', function (event) {
        if (!active) return;
        if (active.wrap.contains(event.target) || active.panel.contains(event.target) || active.flyout?.contains(event.target)) return;
        close();
      });
      document.addEventListener('keydown', function (event) {
        if (event.key !== 'Escape' || !active) return;
        event.preventDefault();
        if (active.flyout) { var toggle = active.toggle; closeSubmenu(); if (toggle) toggle.focus(); return; }
        var button = active.button; close(); button.focus();
      });
      document.addEventListener('focusin', function (event) {
        if (!active) return;
        if (active.wrap.contains(event.target) || active.panel.contains(event.target) || active.flyout?.contains(event.target)) return;
        close();
      });
      window.addEventListener('resize', reposition); window.addEventListener('scroll', close);
    } catch { /* Existing navigation links remain usable if the menu cannot load. */ }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
