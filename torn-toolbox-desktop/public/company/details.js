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

  function cell(text, value, className, noSort) {
    return { text, value, className, noSort };
  }

  function severityClass(state) {
    return state === 3 ? 'eff-red' : state === 1 ? 'eff-yellow' : '';
  }

  function lastActionState(row) {
    if (!row.lastActionAt) return 0;
    const seconds = Math.max(0, Math.floor(Date.now() / 1000) - row.lastActionAt);
    return seconds >= 172800 ? 3 : seconds >= 86400 ? 1 : 0;
  }

  function statusState(row) {
    const addiction = row.addiction <= -10 ? 3 : row.addiction <= -5 ? 1 : 0;
    const merits = row.merits <= 2 ? 3 : row.merits <= 4 ? 1 : 0;
    const total = lastActionState(row) + addiction + merits;
    return total >= 3 ? 3 : total >= 1 ? 1 : 0;
  }

  function kv(label, value) {
    const box = el('div', '', 'detail-kv');
    box.append(el('span', label), el('strong', value));
    return box;
  }

  function sortCellValue(td) {
    const raw = td?.dataset?.sort ?? td?.textContent?.trim() ?? '';
    const plain = String(raw).replace(/,/g, '').replace(/[$★↑↓]/g, '').trim();
    if (/^-?\d+(\.\d+)?$/.test(plain)) return { numeric: true, value: Number(plain) };
    const relative = String(raw).match(/(\d+)\s*(秒|分钟|小时|天)前/);
    if (relative) {
      const units = { 秒: 1, 分钟: 60, 小时: 3600, 天: 86400 };
      return { numeric: true, value: -Number(relative[1]) * units[relative[2]] };
    }
    return { numeric: false, value: String(raw) };
  }

  function sortTable(tableNode, body, index, th) {
    const headers = Array.from(tableNode.tHead.rows[0].cells);
    const direction = th.dataset.direction === 'asc' ? 'desc' : 'asc';
    for (const header of headers) {
      header.dataset.direction = '';
      header.textContent = header.dataset.label || header.textContent;
    }
    th.dataset.direction = direction;
    th.textContent = (th.dataset.label || th.textContent) + (direction === 'asc' ? ' ↑' : ' ↓');
    const allRows = Array.from(body.rows);
    const fixedRows = allRows.filter(row => row.dataset.noSort === 'true');
    const rows = allRows.filter(row => row.dataset.noSort !== 'true');
    rows.sort((a, b) => {
      const left = sortCellValue(a.cells[index]);
      const right = sortCellValue(b.cells[index]);
      const result = left.numeric && right.numeric
        ? left.value - right.value
        : String(left.value).localeCompare(String(right.value), 'zh-CN', { numeric: true });
      return direction === 'asc' ? result : -result;
    });
    for (const row of rows) body.append(row);
    for (const row of fixedRows) body.append(row);
  }

  function table(headers, rows, sortable = false) {
    const wrap = el('div', '', 'detail-table-scroll');
    const node = el('table', '', 'detail-table');
    const head = el('thead'), headRow = el('tr'), body = el('tbody');
    for (const [index, header] of headers.entries()) {
      const th = el('th', header.label);
      th.dataset.label = header.label;
      if (header.className) th.classList.add(header.className);
      if (header.title) th.title = header.title;
      if (sortable) {
        th.classList.add('sortable');
        th.title = (header.title ? header.title + ' · ' : '') + '点击排序';
        th.addEventListener('click', () => sortTable(node, body, index, th));
      }
      headRow.append(th);
    }
    head.append(headRow);
    for (const row of rows) {
      const tr = el('tr');
      for (const value of row) {
        const data = value && typeof value === 'object' ? value : { text: value };
        const td = el('td', data.text, data.className);
        if (data.value !== undefined && data.value !== null) td.dataset.sort = String(data.value);
        if (data.noSort) tr.dataset.noSort = 'true';
        tr.append(td);
      }
      body.append(tr);
    }
    node.append(head, body);
    wrap.append(node);
    return wrap;
  }

  function renderHistory(root, history) {
    root.append(el('h3', '运营历史'));
    const rows = history || [];
    if (!rows.length) {
      root.append(el('p', '暂无历史数据', 'hint'));
      return;
    }
    const numericKeys = ['Income', 'Wages', 'Ad', 'Profit', 'Effectiveness', 'Produced', 'Sold', 'Stock', 'Price', 'Cost'];
    const headers = [
      { label: '日期' }, { label: '收入' }, { label: '工资' }, { label: '广告费' }, { label: '利润' },
      { label: '总效率' }, { label: '产量' }, { label: '销量' }, { label: '库存' },
      { label: '单价' }, { label: '成本' }, { label: '记录' }
    ];
    const moneyKeys = new Set(['Income', 'Wages', 'Ad', 'Profit', 'Price', 'Cost']);
    const formatHistoryValue = (key, value) => moneyKeys.has(key) ? money(value) : fmt(value);
    const data = rows.map(row => [
      cell(row.Date),
      ...numericKeys.map(key => cell(formatHistoryValue(key, row[key]), row[key])),
      cell(row.RecordTime)
    ]);
    const averages = Object.fromEntries(numericKeys.map(key => [
      key, Math.round(rows.reduce((sum, row) => sum + (Number(row[key]) || 0), 0) / rows.length)
    ]));
    data.push([
      cell('平均', undefined, undefined, true),
      ...numericKeys.map(key => cell(formatHistoryValue(key, averages[key]), undefined, undefined, true)),
      cell('', undefined, undefined, true)
    ]);
    root.append(table(headers, data, true));
    const totalProfit = rows.reduce((sum, row) => sum + (Number(row.Profit) || 0), 0);
    const week = rows.filter(row => Date.now() - new Date(row.Date + 'T00:00:00+08:00').getTime() <= 7 * 86400000);
    const weekProfit = week.reduce((sum, row) => sum + (Number(row.Profit) || 0), 0);
    root.append(el('p', '共 ' + rows.length + ' 天数据，总利润：' + money(totalProfit)
      + '，近一周(' + week.length + '天)利润：' + money(weekProfit), 'hint'));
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
        ? details.stock.map(row => [
          cell(row.name), cell(money(row.price), row.price), cell(money(row.soldWorth), row.soldWorth),
          cell(fmt(row.soldAmount), row.soldAmount), cell(fmt(row.inStock), row.inStock)
        ])
        : [['暂无库存数据', '-', '-', '-', '-']],
      true
    ));

    root.append(el('h3', '员工效率'));
    const employeeHeaders = [
      { label: '岗位', className: 'head-basic' }, { label: '天', className: 'head-basic' },
      { label: 'MAN', className: 'head-stats' }, { label: 'INT', className: 'head-stats' }, { label: 'END', className: 'head-stats' },
      { label: '属', title: 'Working Stats', className: 'head-eff' }, { label: '估', title: 'Efficiency Prediction', className: 'head-eff' },
      { label: '登', title: '最后活动', className: 'head-basic' }, { label: '名字', className: 'head-basic' },
      { label: '天', title: 'Settled In', className: 'head-eff' }, { label: '点', title: 'Merits', className: 'head-eff' },
      { label: '课', title: 'Director Education', className: 'head-eff' }, { label: '理', title: 'Management', className: 'head-eff' },
      { label: '药', title: 'Addiction', className: 'head-eff' }, { label: '离', title: 'Inactivity', className: 'head-eff' },
      { label: '总', title: 'Total Effectiveness', className: 'head-eff' },
      { label: '薪', title: 'Wage', className: 'head-wage' }, { label: '参', title: 'Effectiveness', className: 'head-status' }
    ];
    const employeeRows = details.employees.map(row => {
      const addictionClass = severityClass(row.addiction <= -10 ? 3 : row.addiction <= -5 ? 1 : 0);
      const meritsClass = severityClass(row.merits <= 2 ? 3 : row.merits <= 4 ? 1 : 0);
      return [
        cell(row.position),
        cell(fmt(row.daysInCompany), row.daysInCompany),
        cell(fmt(row.manualLabor), row.manualLabor, row.statClasses?.[0]),
        cell(fmt(row.intelligence), row.intelligence, row.statClasses?.[1]),
        cell(fmt(row.endurance), row.endurance, row.statClasses?.[2]),
        cell(fmt(row.workingStats), row.workingStats),
        cell(row.predicted == null ? '-' : fmt(row.predicted), row.predicted ?? -1, row.predictedClass),
        cell(lastActionText(row), row.lastActionAt || 0, severityClass(lastActionState(row))),
        cell(row.name, undefined, severityClass(statusState(row))),
        cell(fmt(row.settledIn), row.settledIn),
        cell(fmt(row.merits), row.merits, meritsClass),
        cell(fmt(row.directorEducation), row.directorEducation),
        cell(fmt(row.management), row.management),
        cell(fmt(row.addiction), row.addiction, addictionClass),
        cell(fmt(row.inactivity), row.inactivity, severityClass(row.inactivity < 0 ? 3 : 0)),
        cell(fmt(row.total), row.total),
        cell(money(row.wage), row.wage),
        cell(row.effectivenessRatio == null ? '-' : Math.round(row.effectivenessRatio * 100) + '%', row.effectivenessRatio ?? -1)
      ];
    });
    root.append(table(
      employeeHeaders,
      employeeRows.length ? employeeRows : [['暂无员工数据', ...Array(17).fill('-')]],
      true
    ));

    if (details.news.length) {
      root.append(el('h3', '公司动态'));
      const list = el('div', '', 'list');
      for (const item of details.news) {
        list.append(el('p', new Date(item.timestamp * 1000).toLocaleString('sv-SE') + ' · ' + item.text, 'hint detail-news'));
      }
      root.append(list);
    }

    renderHistory(root, details.history);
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
