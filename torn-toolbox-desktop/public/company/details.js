(() => {
  const $ = id => document.getElementById(id);
  const numberFormat = new Intl.NumberFormat('en-US');
  let watchers = [], selectedId = '', initialized = false, loading = false, lastLoadedAt = 0, active = false;
  const fmt = value => numberFormat.format(Math.round(Number(value) || 0));
  const money = value => (Number(value) < 0 ? '-' : '') + '$' + fmt(Math.abs(Number(value) || 0));

  function el(tag, text, className) {
    const node = document.createElement(tag);
    if (text !== undefined && text !== null) node.textContent = String(text);
    if (className) node.className = className;
    return node;
  }

  function setStatus(text, isError) {
    const node = $('detail-status');
    node.textContent = text || '';
    node.style.color = isError ? 'var(--red)' : '';
  }

  async function api(path) {
    const response = await fetch('api/' + path, { credentials: 'same-origin' });
    const data = await response.json();
    if (!response.ok || data.ok === false) throw new Error(data.error || response.statusText);
    return data;
  }

  function fillWatcherSelect() {
    const select = $('detail-watcher');
    select.replaceChildren();
    if (!watchers.length) {
      select.append(el('option', '暂无可用账号'));
      return;
    }
    for (const watcher of watchers) {
      const option = el('option', watcher.label || watcher.id);
      option.value = watcher.id;
      select.append(option);
    }
    if (watchers.some(watcher => watcher.id === selectedId)) select.value = selectedId;
    else {
      selectedId = watchers[0].id;
      select.value = selectedId;
    }
  }

  async function initWatchers() {
    const data = await api('state');
    watchers = (data.config?.company?.watchers || []).filter(watcher => watcher.enabled !== false && watcher.hasApiKey);
    fillWatcherSelect();
    if (!watchers.length) setStatus('请先在「申请」Tab 添加并启用带 API Key 的公司账号。', true);
  }

  function lastActionText(row) {
    if (!row.lastActionAt) return row.lastActionText || '--';
    const seconds = Math.max(0, Math.floor(Date.now() / 1000) - row.lastActionAt);
    if (seconds < 60) return '刚刚';
    if (seconds < 3600) return Math.floor(seconds / 60) + ' 分钟前';
    if (seconds < 86400) return Math.floor(seconds / 3600) + ' 小时前';
    return Math.floor(seconds / 86400) + ' 天前';
  }

  function kv(label, value) {
    const box = el('div', '', 'detail-kv');
    box.append(el('span', label), el('strong', value));
    return box;
  }

  function table(headers, rows) {
    const wrap = el('div', '', 'detail-table-scroll');
    const node = el('table', '', 'detail-table');
    const head = el('thead'), headRow = el('tr');
    for (const header of headers) {
      const th = el('th', header.label);
      if (header.title) th.title = header.title;
      headRow.append(th);
    }
    head.append(headRow);
    const body = el('tbody');
    for (const row of rows) {
      const tr = el('tr');
      for (const cell of row) tr.append(el('td', cell));
      body.append(tr);
    }
    node.append(head, body);
    wrap.append(node);
    return wrap;
  }

  function render(details) {
    const root = $('detail-content');
    root.replaceChildren();
    root.append(el('h3', details.name));
    const overview = el('div', '', 'detail-grid');
    overview.append(
      kv('类型', details.companyType),
      kv('星级', details.rating + '★'),
      kv('员工', fmt(details.employeesHired) + ' / ' + fmt(details.employeesCapacity)),
      kv('公司天数', fmt(details.daysOld)),
      kv('日销售', money(details.dailyIncome)),
      kv('周销售', money(details.weeklyIncome)),
      kv('日均客户', fmt(details.dailyCustomers)),
      kv('可用训练数', fmt(details.trainsAvailable))
    );
    root.append(overview);

    const summary = el('div', '', 'chips detail-summary');
    const chips = [
      '总工资 ' + money(details.summary.wages),
      '已售 ' + fmt(details.summary.soldAmount) + ' 件 / ' + money(details.summary.soldWorth),
      '库存 ' + fmt(details.summary.inStock),
      '均价 ' + money(details.summary.averagePrice),
      '估算成本 ' + money(details.summary.stockCost),
      '估算利润 ' + money(details.summary.estimatedProfit),
      '员工总效率 ' + fmt(details.summary.totalEffectiveness)
    ];
    for (const text of chips) summary.append(el('span', text, 'chip'));
    root.append(summary);

    if (details.limitedPermissions) {
      root.append(el('p', '当前账号无员工数据权限（非董事），仅展示公司概览与库存。', 'hint'));
    }

    root.append(el('h3', '库存'));
    root.append(table(
      [{ label: '库存种类' }, { label: '单价' }, { label: '已售金额' }, { label: '已售数量' }, { label: '库存量' }],
      details.stock.length
        ? details.stock.map(row => [row.name, money(row.price), money(row.soldWorth), fmt(row.soldAmount), fmt(row.inStock)])
        : [['暂无库存数据', '-', '-', '-', '-']]
    ));

    root.append(el('h3', '员工效率'));
    const employeeHeaders = [
      { label: '岗位' }, { label: '在职天数' }, { label: 'MAN' }, { label: 'INT' }, { label: 'END' },
      { label: '属', title: 'Working Stats' }, { label: '登', title: '最后活动' }, { label: '名字' },
      { label: '定居天数', title: 'Settled In' }, { label: 'Merits' }, { label: '教育', title: 'Director Education' },
      { label: '管理', title: 'Management' }, { label: '药瘾', title: 'Addiction' },
      { label: '离', title: 'Inactivity' }, { label: '总效率', title: 'Total Effectiveness' },
      { label: '工资' }, { label: '状态' }
    ];
    const employeeRows = details.employees.map(row => [
      row.position, fmt(row.daysInCompany), fmt(row.manualLabor), fmt(row.intelligence), fmt(row.endurance),
      fmt(row.workingStats), lastActionText(row), row.name, fmt(row.settledIn), fmt(row.merits),
      fmt(row.directorEducation), fmt(row.management), fmt(row.addiction), fmt(row.inactivity),
      fmt(row.total), money(row.wage), row.status
    ]);
    root.append(table(employeeHeaders, employeeRows.length ? employeeRows : [['暂无员工数据', '-', '-', '-', '-', '-', '-', '-', '-', '-', '-', '-', '-', '-', '-', '-', '-']]));

    if (details.news.length) {
      root.append(el('h3', '公司动态'));
      const list = el('div', '', 'list');
      for (const item of details.news) {
        list.append(el('p', new Date(item.timestamp * 1000).toLocaleString('sv-SE') + ' · ' + item.text, 'hint detail-news'));
      }
      root.append(list);
    }

    $('detail-updated').textContent = '更新时间：' + new Date(details.fetchedAt * 1000).toLocaleString('sv-SE')
      + ' · 账号：' + (details.watcherLabel || selectedId);
  }

  async function refresh(force) {
    if (loading) return;
    if (!selectedId) {
      try { await initWatchers(); } catch (error) { setStatus('读取账号失败：' + error.message, true); return; }
    }
    if (!selectedId) return;
    if (!force && Date.now() - lastLoadedAt < 30000) return;
    loading = true;
    setStatus('正在读取公司详情...');
    try {
      const data = await api('company/details?watcherId=' + encodeURIComponent(selectedId));
      render(data.details);
      lastLoadedAt = Date.now();
      setStatus('');
    } catch (error) {
      setStatus('读取公司详情失败：' + error.message, true);
    } finally {
      loading = false;
    }
  }

  async function show() {
    active = true;
    if (initialized) return refresh(false);
    initialized = true;
    try { await initWatchers(); } catch (error) { setStatus('读取账号失败：' + error.message, true); return; }
    await refresh(false);
  }

  function setActive(value) { active = value; }

  window.TornCompanyDetails = { show, refresh, setActive };
  $('detail-refresh').addEventListener('click', () => refresh(true));
  $('detail-watcher').addEventListener('change', event => {
    selectedId = event.target.value;
    lastLoadedAt = 0;
    refresh(true);
  });
  window.addEventListener('hashchange', () => {
    if (location.hash === '#details') show();
  });
  if (location.hash === '#details' || window.TornShell?.companyTab === 'details') show();
})();
