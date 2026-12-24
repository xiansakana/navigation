(function () {
  if (window.__portalCommandPaletteInstalled) return;
  window.__portalCommandPaletteInstalled = true;

  var RECENT_KEY = 'portal-palette-recent';
  var RECENT_MAX = 5;
  var host = null;
  var shadow = null;
  var overlay = null;
  var input = null;
  var list = null;
  var items = [];
  var filtered = [];
  var cursor = 0;
  var loaded = null;
  var openState = false;
  var themeObserver = null;

  var STYLE = `
    :host {
      --cp-bg: #10151f;
      --cp-bg-soft: #151c29;
      --cp-border: rgba(148, 163, 184, .16);
      --cp-border-strong: rgba(148, 163, 184, .28);
      --cp-text: #eef2f9;
      --cp-muted: #7c8ca3;
      --cp-accent: #5e9eff;
      --cp-accent-soft: rgba(94, 158, 255, .13);
      --cp-mark: rgba(94, 158, 255, .28);
      --cp-backdrop: rgba(4, 7, 14, .58);
      --cp-shadow: 0 28px 80px rgba(0, 0, 0, .55);
      all: initial;
      font-family: var(--font-sans, system-ui, -apple-system, "Segoe UI", sans-serif);
    }
    :host([data-theme="light"]) {
      --cp-bg: #ffffff;
      --cp-bg-soft: #f1f4f9;
      --cp-border: rgba(15, 23, 42, .10);
      --cp-border-strong: rgba(15, 23, 42, .20);
      --cp-text: #111827;
      --cp-muted: #64748b;
      --cp-accent: #2563eb;
      --cp-accent-soft: rgba(37, 99, 235, .09);
      --cp-mark: rgba(250, 204, 21, .48);
      --cp-backdrop: rgba(15, 23, 42, .34);
      --cp-shadow: 0 24px 64px rgba(24, 39, 75, .20);
    }
    *, *::before, *::after { box-sizing: border-box; }
    .overlay {
      position: fixed; inset: 0; z-index: 2147483000;
      display: flex; align-items: flex-start; justify-content: center;
      padding: 12vh 12px 12px;
      background: var(--cp-backdrop);
      backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px);
      color: var(--cp-text);
      opacity: 0; pointer-events: none; transition: opacity .16s ease;
    }
    .overlay[data-open="true"] { opacity: 1; pointer-events: auto; }
    .panel {
      width: min(640px, calc(100vw - 24px));
      max-height: min(70vh, 560px);
      display: flex; flex-direction: column;
      background: var(--cp-bg);
      border: 1px solid var(--cp-border-strong);
      border-radius: 16px;
      box-shadow: var(--cp-shadow);
      overflow: hidden;
      transform: translateY(-10px) scale(.985);
      transition: transform .18s cubic-bezier(.2, .8, .2, 1);
    }
    .overlay[data-open="true"] .panel { transform: translateY(0) scale(1); }
    .search-row {
      display: flex; align-items: center; gap: 11px;
      padding: 13px 16px;
      border-bottom: 1px solid var(--cp-border);
      flex: none;
    }
    .search-icon { width: 18px; height: 18px; flex: none; color: var(--cp-muted); display: inline-flex; }
    .search-icon svg { width: 18px; height: 18px; display: block; }
    input {
      flex: 1; min-width: 0; border: 0; outline: 0; background: transparent;
      color: var(--cp-text); font: inherit; font-size: 15.5px;
    }
    input::placeholder { color: var(--cp-muted); }
    .esc {
      font-family: var(--font-mono, ui-monospace, monospace);
      font-size: 10.5px; color: var(--cp-muted);
      border: 1px solid var(--cp-border); border-radius: 6px;
      padding: 3px 6px; white-space: nowrap;
    }
    .results { flex: 1; min-height: 0; overflow-y: auto; padding: 8px; }
    .group {
      display: flex; align-items: center; gap: 7px;
      font-size: 10.5px; font-weight: 650; letter-spacing: .08em;
      text-transform: uppercase; color: var(--cp-muted);
      padding: 9px 10px 5px;
    }
    .group svg { width: 12px; height: 12px; }
    .item {
      display: flex; align-items: center; gap: 11px;
      width: 100%; padding: 9px 10px; border: 0; border-radius: 10px;
      background: transparent; color: inherit; font: inherit; text-align: left;
      cursor: pointer; transition: background .12s ease;
    }
    .item:hover, .item[data-active="true"] { background: var(--cp-accent-soft); }
    .item-icon {
      width: 30px; height: 30px; flex: none; display: grid; place-items: center;
      border-radius: 8px; background: var(--cp-bg-soft);
      border: 1px solid var(--cp-border); color: var(--cp-accent);
      font-size: 15px;
    }
    .item-icon svg { width: 16px; height: 16px; display: block; }
    .item-body { min-width: 0; flex: 1; }
    .item-title { display: block; font-size: 13.5px; font-weight: 550; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .item-sub { display: block; font-size: 11.5px; color: var(--cp-muted); margin-top: 1px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    mark { background: var(--cp-mark); color: inherit; border-radius: 3px; padding: 0 1px; }
    .item-hint { font-size: 11px; color: var(--cp-muted); flex: none; }
    .item-hint svg { width: 14px; height: 14px; display: block; }
    .empty { padding: 34px 16px; text-align: center; color: var(--cp-muted); font-size: 13px; }
    .empty svg { width: 26px; height: 26px; margin-bottom: 8px; opacity: .6; }
    .footer {
      display: flex; gap: 14px; align-items: center; flex-wrap: wrap;
      padding: 9px 14px; border-top: 1px solid var(--cp-border);
      font-size: 11px; color: var(--cp-muted);
    }
    .footer span { display: inline-flex; align-items: center; gap: 4px; }
    .footer kbd {
      border: 1px solid var(--cp-border); border-radius: 4px;
      padding: 1px 5px; font: inherit; font-family: var(--font-mono, ui-monospace, monospace);
    }
    @media (max-width: 640px) {
      .overlay { padding: 76px 8px 8px; }
      .panel { width: 100%; max-height: min(76vh, 620px); }
      .footer { display: none; }
    }
    @media (prefers-reduced-motion: reduce) {
      .overlay, .panel { transition: none; }
    }
  `;

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function iconSvg(name, size) {
    var icons = window.navigationIcons;
    if (icons && typeof icons.svg === 'function') return icons.svg(name || 'bolt', { size: size || 16 });
    return '';
  }

  function can(permissions, permission) {
    if (!permission) return true;
    return permissions.some(function (p) {
      return p === '*' || p === permission || p === permission.replace(/:view$/, ':edit') ||
        (p.endsWith(':*') && permission.startsWith(p.slice(0, -1)));
    });
  }

  var ALIASES = [
    [/stock-manage|持仓/, 'gupiao gp chicang cc stock holdings'],
    [/抄底|qqq/i, 'chaodi cd qqq dip'],
    [/量化/, 'lianghua lh quant'],
    [/知识库|knowledge/i, 'zhishiku zsk knowledge note biji'],
    [/命理|mingli/i, 'mingli ml bazi suanming'],
    [/资源|resources/i, 'ziyuan zy jiankong resources monitor'],
    [/通知|notification|qq-bot/i, 'tongzhi tz notify qq bot'],
    [/记账|bookkeeping/i, 'jizhang jz bookkeeping ledger'],
    [/codex/i, 'codex daimali dm cli'],
    [/云盘|upload/i, 'yunpan yp wangpan cloud upload'],
    [/piclist/i, 'piclist tuchuang tc'],
    [/权限|admin/i, 'quanxian qx admin rbac'],
    [/^torn|购物|压价|监控/i, 'torn gj shopping yajia'],
    [/博客|blog/i, 'boke bk blog'],
    [/主题/, 'theme zhuti night day'],
    [/全宽|布局/, 'layout quant width buju']
  ];

  function aliasText(text) {
    var out = '';
    ALIASES.forEach(function (pair) { if (pair[0].test(text)) out += ' ' + pair[1]; });
    return out;
  }

  function score(haystack, needle) {
    if (!needle) return 1;
    var text = haystack.toLowerCase();
    var q = needle.toLowerCase();
    var exact = text.indexOf(q);
    if (exact === 0) return 120;
    if (exact > 0) return 100 - exact;
    // fuzzy subsequence (also matches pinyin initials such as "zsk" -> 知识库 aliases)
    var qi = 0;
    for (var i = 0; i < text.length && qi < q.length; i++) if (text[i] === q[qi]) qi++;
    if (qi === q.length) return 40 - Math.min(20, (text.length - q.length) / 8);
    return 0;
  }

  function highlight(text, query) {
    var source = String(text == null ? '' : text);
    var q = String(query || '').trim();
    if (!q) return escapeHtml(source);
    var lower = source.toLowerCase(), needle = q.toLowerCase();
    var idx = lower.indexOf(needle);
    if (idx !== -1) {
      return escapeHtml(source.slice(0, idx)) + '<mark>' + escapeHtml(source.slice(idx, idx + q.length)) + '</mark>' + escapeHtml(source.slice(idx + q.length));
    }
    // subsequence highlight
    var out = '', qi = 0, marking = false, buffer = '';
    for (var i = 0; i < source.length; i++) {
      var match = qi < needle.length && source[i].toLowerCase() === needle[qi];
      if (match) {
        if (!marking) { out += escapeHtml(buffer); buffer = ''; marking = true; }
        out += '<mark>' + escapeHtml(source[i]) + '</mark>';
        qi++;
      } else if (source[i].toLowerCase() === needle[qi] || lower.indexOf(source[i].toLowerCase()) === i) {
        buffer += source[i];
      } else {
        buffer += source[i];
      }
    }
    out += escapeHtml(buffer);
    return qi === needle.length ? out : escapeHtml(source);
  }

  var ICON_RULES = [
    [/股票|持仓|stock/i, 'chart'], [/抄底|dip/i, 'activity'], [/量化|quant/i, 'sliders'],
    [/知识库|knowledge/i, 'book'], [/命理|mingli/i, 'sparkles'], [/资源|resource/i, 'server'],
    [/权限|admin/i, 'shield'], [/通知|notify/i, 'bell'], [/记账|bookkeeping/i, 'wallet'],
    [/博客|blog/i, 'edit'], [/云盘|upload/i, 'cloud'], [/codex/i, 'terminal'],
    [/theme|主题/i, 'sun'], [/layout|全宽/i, 'expand'], [/piclist/i, 'copy'], [/torn|购物/i, 'bolt']
  ];

  function iconNameFor(text) {
    for (var i = 0; i < ICON_RULES.length; i++) if (ICON_RULES[i][0].test(text)) return ICON_RULES[i][1];
    return 'bolt';
  }

  function isEmojiIcon(icon) {
    return typeof icon === 'string' && icon.length > 0 && icon.length <= 6 && !/^[a-z-]+$/i.test(icon);
  }

  function readRecent() {
    try {
      var raw = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
      return Array.isArray(raw) ? raw.filter(function (entry) { return entry && entry.key; }).slice(0, RECENT_MAX) : [];
    } catch (e) { return []; }
  }

  function writeRecent(entry) {
    try {
      var recent = readRecent().filter(function (item) { return item.key !== entry.key; });
      recent.unshift(entry);
      localStorage.setItem(RECENT_KEY, JSON.stringify(recent.slice(0, RECENT_MAX)));
    } catch (e) { /* storage may be unavailable */ }
  }

  async function buildItems() {
    if (loaded) return loaded;
    loaded = (async function () {
      var catalog = { services: [] }, me = { permissions: [] };
      try {
        var results = await Promise.all([
          window.portalPage.services().catch(function () { return { services: [] }; }),
          window.portalPage.user().catch(function () { return { permissions: [] }; })
        ]);
        catalog = results[0] || catalog;
        me = results[1] || me;
      } catch (e) { /* palette still offers local actions */ }
      var permissions = me.permissions || [];
      var out = [];

      (catalog.services || []).forEach(function (service) {
        var href = service.path || service.url;
        if (!href) return;
        var iconText = (service.title || '') + ' ' + (service.serviceId || '') + ' ' + (service.path || '');
        out.push({
          key: 'href:' + href,
          title: service.title,
          sub: service.description || '打开服务',
          href: href,
          group: '服务',
          icon: iconNameFor(iconText),
          emoji: isEmojiIcon(service.icon) ? service.icon : '',
          newTab: service.newTab,
          keywords: [service.title, service.description || '', service.id || '', service.serviceId || '', service.path || '', aliasText(iconText)].join(' ')
        });
      });

      var submenus = [
        ['持仓', '/stock-manage/', 'service:stock-manage:view', '股票'],
        ['抄底监控', '/stock-manage/dip/', 'service:qqq-dip:view', '股票'],
        ['量化分析', '/stock-manage/quant/', 'service:stock-manage:tab-quant:view', '股票'],
        ['购物助手', '/torn-toolbox/shopping/', 'torn-shopping:view', 'Torn'],
        ['监控', '/torn-toolbox/chain/', 'torn-chain:view', 'Torn'],
        ['压价助手', '/torn-toolbox/undercut/', 'service:torn-undercut:view', 'Torn'],
        ['公司申请监听', '/torn-toolbox/company/', 'service:torn-company:view', 'Torn']
      ];
      submenus.forEach(function (entry) {
        if (!can(permissions, entry[2])) return;
        out.push({
          key: 'href:' + entry[1],
          title: entry[0], sub: entry[3] + ' 子模块', href: entry[1],
          group: '子模块', icon: iconNameFor(entry[0] + ' ' + entry[3]), emoji: '',
          keywords: entry[0] + ' ' + entry[3] + ' ' + entry[1] + aliasText(entry[0])
        });
      });

      out.push({
        key: 'action:theme', title: '切换主题', sub: '在日间与夜间模式之间切换', group: '操作', icon: 'sun',
        keywords: 'theme dark light 主题 夜间 日间 ' + aliasText('主题'),
        action: function () { if (window.portalTheme) window.portalTheme.toggle(); }
      });
      out.push({
        key: 'action:layout', title: '切换全宽布局', sub: '展开或收起页面宽度限制', group: '操作', icon: 'expand',
        keywords: 'layout full width 全宽 布局 ' + aliasText('全宽布局'),
        action: function () { if (window.portalLayout) window.portalLayout.toggle(); }
      });

      return out;
    })();
    return loaded;
  }

  function render() {
    if (!shadow) return;
    var query = input.value.trim();
    var recentEntries = query ? [] : readRecent();
    var recentItems = [];
    if (recentEntries.length) {
      var byKey = {};
      items.forEach(function (item) { byKey[item.key] = item; });
      recentEntries.forEach(function (entry) {
        if (byKey[entry.key]) recentItems.push(Object.assign({}, byKey[entry.key], { group: '最近访问', isRecent: true }));
      });
    }
    var recentKeys = {};
    recentItems.forEach(function (item) { recentKeys[item.key] = true; });

    filtered = items.map(function (item) {
      return { item: item, rank: score(item.title + ' ' + item.keywords, query) };
    }).filter(function (entry) { return entry.rank > 0; })
      .sort(function (a, b) { return b.rank - a.rank; })
      .map(function (entry) { return entry.item; })
      .filter(function (item) { return !recentKeys[item.key] || query; })
      .slice(0, 40);
    if (!query) filtered = recentItems.concat(filtered).slice(0, 40);
    if (cursor >= filtered.length) cursor = 0;

    if (!filtered.length) {
      list.innerHTML = '<div class="empty">' + iconSvg('search', 26) + '<div>' + (query ? '没有找到匹配的服务或操作' : '暂无可用服务') + '</div></div>';
      return;
    }
    var html = '', lastGroup = null;
    filtered.forEach(function (item, index) {
      if (item.group !== lastGroup) {
        html += '<div class="group">' + (item.isRecent ? iconSvg('refresh', 12) : '') + escapeHtml(item.group) + '</div>';
        lastGroup = item.group;
      }
      var iconHtml = item.emoji ? '<span>' + escapeHtml(item.emoji) + '</span>' : iconSvg(item.icon, 16);
      html += '<button type="button" class="item" data-index="' + index + '" data-active="' + (index === cursor) + '" role="option">' +
        '<span class="item-icon">' + iconHtml + '</span>' +
        '<span class="item-body"><span class="item-title">' + highlight(item.title, query) + '</span>' +
        '<span class="item-sub">' + highlight(item.sub, query) + '</span></span>' +
        '<span class="item-hint">' + (index === cursor ? '↵' : (item.href && /^https?:/.test(item.href) ? iconSvg('arrowUpRight', 14) : '')) + '</span></button>';
    });
    list.innerHTML = html;
    Array.prototype.forEach.call(list.querySelectorAll('.item'), function (button) {
      button.addEventListener('mouseenter', function () { setCursor(+button.dataset.index); });
      button.addEventListener('click', function () { activate(+button.dataset.index); });
    });
  }

  function setCursor(index) {
    if (index === cursor) return;
    cursor = index;
    Array.prototype.forEach.call(list.querySelectorAll('.item'), function (button) {
      var active = +button.dataset.index === cursor;
      button.dataset.active = active;
      var hint = button.querySelector('.item-hint');
      if (hint) hint.innerHTML = active ? '↵' : '';
    });
    var active = list.querySelector('.item[data-active="true"]');
    if (active && typeof active.scrollIntoView === 'function') active.scrollIntoView({ block: 'nearest' });
  }

  function move(delta) {
    if (!filtered.length) return;
    setCursor((cursor + delta + filtered.length) % filtered.length);
  }

  function remember(item) {
    writeRecent({ key: item.key, title: item.title, sub: item.sub, group: item.group, icon: item.icon, emoji: item.emoji || '', href: item.href || '', newTab: !!item.newTab, keywords: item.keywords || '', ts: Date.now() });
  }

  function activate(index) {
    var item = filtered[index];
    if (!item) return;
    close();
    if (item.action) { item.action(); return; }
    if (item.href) remember(item);
    try {
      var url = new URL(item.href, location.origin);
      if (!['http:', 'https:'].includes(url.protocol)) return;
      if (item.newTab || url.origin !== location.origin) {
        if (item.newTab || /^https?:/.test(item.href)) { window.open(url.href, '_blank', 'noopener,noreferrer'); return; }
      }
      location.href = url.href;
    } catch (e) { /* ignore malformed targets */ }
  }

  function syncTheme() {
    if (!host) return;
    var theme = document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
    if (host.getAttribute('data-theme') !== theme) host.setAttribute('data-theme', theme);
  }

  function close() {
    if (!openState) return;
    openState = false;
    if (overlay) overlay.dataset.open = 'false';
    document.documentElement.style.removeProperty('overflow');
    if (input) input.setAttribute('aria-expanded', 'false');
  }

  async function open() {
    if (openState) return;
    if (!host) mount();
    syncTheme();
    openState = true;
    overlay.dataset.open = 'true';
    document.documentElement.style.overflow = 'hidden';
    input.value = '';
    cursor = 0;
    list.innerHTML = '<div class="empty">正在加载服务目录…</div>';
    try {
      items = await buildItems();
      render();
    } catch (e) {
      list.innerHTML = '<div class="empty">服务目录暂时不可用</div>';
    }
    requestAnimationFrame(function () { input.focus(); });
  }

  function mount() {
    host = document.createElement('div');
    host.setAttribute('data-portal-command-palette', '');
    shadow = host.attachShadow({ mode: 'open' });
    var style = document.createElement('style');
    style.textContent = STYLE;
    overlay = document.createElement('div');
    overlay.className = 'overlay';
    overlay.dataset.open = 'false';
    overlay.innerHTML =
      '<div class="panel" role="dialog" aria-modal="true" aria-label="命令面板">' +
        '<div class="search-row">' +
          '<span class="search-icon" aria-hidden="true">' + iconSvg('search', 18) + '</span>' +
          '<input type="text" placeholder="搜索服务、模块或操作…" aria-label="搜索命令" autocomplete="off" spellcheck="false" role="combobox" aria-expanded="true" aria-controls="portal-palette-results">' +
          '<span class="esc">ESC</span>' +
        '</div>' +
        '<div class="results" id="portal-palette-results" role="listbox" aria-label="搜索结果"></div>' +
        '<div class="footer"><span><kbd>↑↓</kbd>选择</span><span><kbd>↵</kbd>打开</span><span><kbd>esc</kbd>关闭</span></div>' +
      '</div>';
    shadow.append(style, overlay);
    document.body.append(host);

    input = overlay.querySelector('input');
    list = overlay.querySelector('.results');

    input.addEventListener('input', function () { cursor = 0; render(); });
    input.addEventListener('keydown', function (event) {
      if (event.key === 'ArrowDown') { event.preventDefault(); move(1); }
      else if (event.key === 'ArrowUp') { event.preventDefault(); move(-1); }
      else if (event.key === 'Home') { event.preventDefault(); setCursor(0); }
      else if (event.key === 'End') { event.preventDefault(); setCursor(filtered.length - 1); }
      else if (event.key === 'Enter') { event.preventDefault(); activate(cursor); }
      else if (event.key === 'Escape') { event.preventDefault(); close(); }
    });
    overlay.addEventListener('mousedown', function (event) {
      if (event.target === overlay) close();
    });
    themeObserver = new MutationObserver(syncTheme);
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    syncTheme();
  }

  document.addEventListener('keydown', function (event) {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
      var target = event.target;
      if (target && (target.matches('input, textarea, [contenteditable="true"]') || target.isContentEditable)) return;
      event.preventDefault();
      if (openState) close(); else open();
    } else if (event.key === 'Escape' && openState) {
      event.preventDefault();
      close();
    }
  }, true);

  window.portalCommandPalette = { open: open, close: close };

  var hint = document.createElement('button');
  hint.type = 'button';
  hint.setAttribute('data-portal-command-hint', '');
  hint.title = '命令面板 (Ctrl/⌘ + K)';
  hint.setAttribute('aria-label', '打开命令面板');
  hint.innerHTML = iconSvg('search', 14) + '<span>⌘K</span>';
  hint.addEventListener('click', open);
  function mountHint() {
    if (hint.isConnected) return;
    var actions = document.querySelector('.navbar-inner .navbar-actions');
    if (actions) actions.prepend(hint);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountHint); else mountHint();
})();
