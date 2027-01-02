import { createBookkeepingEntryList } from './entry-list.js?v=vue-shell-3';

(async function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const currencies = ['CNY', 'USD', 'HKD', 'JPY', 'MYR', 'EUR', 'GBP', 'SGD'];
  const types = ['支出', '收入', '转账', '还款', '借出', '收回', '退款入账', '已报销', '报销入账'];
  const transferTypes = ['转账', '还款', '借出', '收回'];
  let me, state, activeTab = 'entries', pageSize = 100, pendingImport = null, snapshots = [], editing = null, loadSequence = 0, activeLoad = null;
  const now = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 19); };
  const symbols={CNY:'¥',USD:'US$',HKD:'HK$',JPY:'JP¥',MYR:'RM',EUR:'€',GBP:'£',SGD:'S$'};
  const amountFormatter = new Intl.NumberFormat('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2});
  const money = (n,c='CNY') => (n<0?'-':'')+(symbols[c]||c+' ')+amountFormatter.format(Math.abs(n));
  const m = (n, c) => '<span data-money>' + esc(money(n, c)) + '</span>';
  const can = p => (me?.permissions || []).some(grant => grant === '*' || grant === 'bookkeeping:*' || grant === 'bookkeeping:' + p || (p.endsWith(':view') && grant === 'bookkeeping:' + p.replace(/:view$/, ':edit')));
  async function api(path, options = {}) {
    const r = await fetch('/api/bookkeeping' + path, { ...options, headers: { ...(options.body && typeof options.body === 'string' ? { 'Content-Type':'application/json' } : {}), ...options.headers } });
    const data = await r.json();
    if (!r.ok || data.ok === false) {
      const error = new Error(data.error || '请求失败');
      error.status = r.status;
      error.requestId = data.requestId || '';
      throw error;
    }
    return data;
  }
  const write = (path, data, method = 'POST') => api(path, { method, body: JSON.stringify(data) });
  async function savePreference(value) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await write('/preferences', value, 'PUT');
        return;
      } catch (error) {
        if ((error.status && error.status < 500) || attempt === 2) throw error;
        await new Promise(resolve => setTimeout(resolve, 500 * (attempt + 1)));
      }
    }
  }
  const savePeriodPreference = value => savePreference(value);
  const saveWeekdayPreference = value => savePreference({ weekday: value });
  function options(values, selected = '', empty = null) {
    return (empty != null ? '<option value="">' + esc(empty) + '</option>' : '') + values.map(v => {
      const item = typeof v === 'object' ? v : { value:v, label:v };
      return '<option value="' + esc(item.value) + '"' + (String(item.value) === String(selected) ? ' selected' : '') + '>' + esc(item.label) + '</option>';
    }).join('');
  }
  function populate(id, values, empty) { const selected = $(id).value; $(id).innerHTML = options(values, selected, empty); }
  function currencyChoices(counts, label) {
    const values = [...new Set([...currencies, ...Object.keys(counts || {})])].map(c => ({ value:c, label:c + '（' + ((counts || {})[c] || 0) + '）' }));
    const total = Object.values(counts || {}).reduce((sum, n) => sum + n, 0);
    return { values, empty:label + '（' + total + '）' };
  }
  function syncCurrencyUrl() {
    const url = new URL(location.href);
    const selected = $('currency').value || analysis?.query?.().currency || '';
    if (selected) url.searchParams.set('currency', selected); else url.searchParams.delete('currency');
    const accountCurrency = $('asset-currency')?.value || '';
    if (accountCurrency) url.searchParams.set('accountCurrency', accountCurrency); else url.searchParams.delete('accountCurrency');
    if ($('salary-only')?.checked) url.searchParams.set('salaryOnly', '1'); else url.searchParams.delete('salaryOnly');
    if ($('weekday-ignore-large')?.checked) {
      url.searchParams.set('weekdayIgnore', '1');
      const threshold = $('weekday-threshold')?.value || '';
      if (threshold && Number(threshold) > 0) url.searchParams.set('weekdayThreshold', threshold); else url.searchParams.delete('weekdayThreshold');
    } else {
      url.searchParams.delete('weekdayIgnore');
      url.searchParams.delete('weekdayThreshold');
    }
    history.replaceState(null, '', url);
  }
  function showError(message) { const node = $('error'); node.textContent = message; node.classList.remove('hidden'); }
  function query() {
    const p = new URLSearchParams();
    for (const [id, key] of [['month','month'], ['book','book'], ['currency','currency'], ['type','type'], ['category','category'], ['account','accountId'], ['search','q']]) if ($(id).value) p.set(key, $(id).value);
    if ($('salary-only')?.checked) p.set('salaryOnly', '1');
    for(const [key,value] of Object.entries({...periods.query(),...analysis.query()}))if(value)p.set(key,value);
    return p;
  }
  function metric(label, value, note = '', className = '', richNote = false, drill = null, key = '') { const tag=drill?'button':'div'; return '<'+tag+' class="bk-metric"'+(key?' data-asset-metric="' + esc(key) + '"':'')+(drill?analysis.attr(drill):'')+'><p>' + esc(label) + '</p><strong class="' + className + '">' + value + '</strong><small>' + (richNote ? note : esc(note)) + '</small></'+tag+'>'; }
  function summaryHtml(summary, equivalent=false) {
    const parts = Object.entries(summary.totals);
    if (!parts.length) return metric('支出', m(0, equivalent?'CNY':$('currency').value || 'CNY'), '当前筛选无账单','bk-expense') + metric('收入', m(0, equivalent?'CNY':$('currency').value || 'CNY'),'','bk-income') + metric('结余', m(0, equivalent?'CNY':$('currency').value || 'CNY'));
    return parts.map(([c,t]) => metric(c + ' 支出', m(t.expense,c), '已扣除退款与报销 · 点击查看', 'bk-expense',false,{currency:equivalent?$('currency').value:c,flow:'expense'}) + metric(c + ' 收入', m(t.income,c), '转账、借还款不计入 · 点击查看', 'bk-income',false,{currency:equivalent?$('currency').value:c,flow:'income'}) + metric(c + ' 结余', m(t.net,c), '收入 − 净支出 · 点击查看','',false,{currency:equivalent?$('currency').value:c,flow:'net'})).join('');
  }
  function categoriesHtml(items, max = 1000, equivalent=false, flow='expense') {
    const list = items.filter(x => x.amount !== 0).slice(0,max), totals = {};
    for (const x of items) if (x.amount > 0) totals[x.currency] = (totals[x.currency] || 0) + x.amount;
    return list.map(x => '<button class="bk-category bk-category-drill"'+analysis.attr({category:x.category,currency:equivalent?$('currency').value:x.currency,flow})+'><div class="bk-category-title"><span>' + esc(x.category) + ' <small class="bk-muted">' + esc(x.currency) + '</small>'+(flow==='income'?'<small> · '+x.count+' 笔 · '+(x.amount>0?(x.amount/(totals[x.currency]||1)*100).toFixed(1)+'%':'冲减')+'</small>':'')+'</span>' + m(x.amount,x.currency) + '</div><div class="bk-bar"><span style="width:' + Math.max(0,Math.min(100,x.amount/(totals[x.currency] || 1)*100)) + '%"></span></div></button>').join('') || '<p class="bk-empty">'+(flow==='income'?'暂无非零分类收入':'暂时没有支出记录')+'</p>';
  }

  const epoch = window.__bookkeepingViewEpoch || 'vue-shell-9-sticky-tabs';
  let viewModule;
  try {
    viewModule = await import('../generated/bookkeeping-app-view.js?epoch=' + encodeURIComponent(epoch));
  } catch (error) {
    showError('记账界面加载失败：' + error.message);
    return;
  }
  const ui = viewModule.mountBookkeepingShell(document.querySelector('.bk-shell'));
  void import('./qq.js?epoch=' + encodeURIComponent(epoch)).then(() => {
    if (state) window.initQqBookkeeping?.(can, state);
  }).catch(() => { /* QQ 面板保持不可用，不影响记账 */ });
  const periods = ui.periods;
  let periodSave = Promise.resolve(), weekdaySave = Promise.resolve(), periodReload=0;
  periods.configure({
    reload: () => reloadPeriod(),
    clearFocus: () => analysis.clearFocus(),
    save: value => { periodSave = periodSave.then(() => savePeriodPreference(value)).catch(e => { showError('日期筛选保存失败：' + e.message + (e.requestId ? '（请求编号 ' + e.requestId + '）' : '')); }); }
  });

  function renderEntries() {
    const converted=state.equivalentSummary||state.analysis?.equivalentSummary, missing=state.conversionMissing||state.analysis?.billing.missingCurrencies||[];
    const dayTotals=new Map((converted?.days||[]).filter(day=>day.currency==='CNY').map(day=>[day.date,day]));
    const summary=missing.length?'<p class="bk-muted">缺少 '+esc(missing.join('、'))+' 历史汇率，CNY 汇总待补齐。</p>':summaryHtml(converted||state.summary,true);
    $('summary').innerHTML=summary;
    entryList.render(state, {converted, missing, dayTotals});
    ui.setMiniCategories(state.equivalentSummary?.categories || state.summary.categories, !!state.equivalentSummary);
    // listOnly reloads serve the entries list; the stats-only panels are rebuilt
    // from a full load when the user opens the stats tab.
    if (state.listOnly) return;
    const statistics=state.analysis?.equivalentSummary||converted||state.summary;
    $('stats-summary').innerHTML=state.analysis?.billing.missingCurrencies.length?'<p class="bk-muted">统计范围历史汇率待补齐。</p>':summaryHtml(statistics,true);
    $('categories').innerHTML = categoriesHtml(statistics.categories,1000,true);
    $('income-categories').innerHTML=state.analysis?.billing.missingCurrencies.length?'<p class="bk-empty">缺少历史汇率，分类收入待折算。</p>':categoriesHtml(statistics.incomeCategories || [],1000,true,'income');
    renderStats();
  }
  function renderStats() {
    const monthly = state.analysis?.billing.granularity==='month', grouped = new Map();
    for (const d of state.analysis?.billing.points || []) {
      const date = monthly ? d.date.slice(0,7) : d.date;
      const key = date+' '+d.currency, existing = grouped.get(key) || { date, currency:d.currency, income:0, expense:0 };
      existing.income += d.income; existing.expense += d.expense; grouped.set(key,existing);
    }
    const days = [...grouped.values()];
    $('trend-title').textContent = monthly ? '每月收支' : '每日收支';
    const maxes = {};
    days.forEach(d => { maxes[d.currency] = Math.max(maxes[d.currency] || 1,d.income,d.expense); });
    $('trend').innerHTML = days.map(d => '<button class="bk-chart-row"'+analysis.attr({currency:$('currency').value,month:d.date.slice(0,7),...(monthly?{}:{day:d.date}),flow:'net'})+'><span>' + esc(monthly ? d.date : d.date.slice(5)) + '<br>' + esc(d.currency) + '</span><div class="bk-chart-bars"><span class="income" style="width:' + Math.max(0,d.income/maxes[d.currency]*100) + '%"></span><span class="expense" style="width:' + Math.max(0,d.expense/maxes[d.currency]*100) + '%"></span></div><span>' + m(d.income,d.currency) + '<br>' + m(d.expense,d.currency) + '</span></button>').join('') || '<p class="bk-empty">暂无收支趋势</p>';
    const month = $('month').value, budget = state.settings.budgets[month], cny = state.budgetExpense || 0;
    $('budget').innerHTML = month && budget && state.budgetExpense==null?'<p class="bk-muted">历史汇率尚未补齐，暂不能核算 CNY 预算消耗。</p>':month ? (budget ? '<p>' + esc(month) + ' 人民币月预算 ' + m(budget) + ' · 剩余 ' + m(budget-cny) + '</p><div class="bk-bar"><span style="width:' + Math.max(0,Math.min(100,cny/budget*100)) + '%"></span></div>' : '<p class="bk-muted">尚未设置 ' + esc(month) + ' 的人民币预算。</p>') : '<p class="bk-muted">选择月份以查看预算。预算仅针对 CNY 账单。</p>';
    renderFx(); analysis.render();
  }
  function renderFx() {
    const quotes = state.fx?.quotes || {}, sources = { fixed:'固定', finnhub:'Finnhub', fred:'FRED', 'fed-h10-weekly':'美联储周报', sina:'新浪财经', yahoo:'Yahoo', manual:'手动备用' };
    const used = new Set([...state.accounts.map(a => a.currency), ...Object.keys(state.summary.totals)]);
    const html = currencies.filter(c => c !== 'CNY' && (used.has(c) || quotes[c])).map(c => {
      const q = quotes[c];
      return '<div class="bk-fx-rate"><strong>' + c + ' → CNY</strong><span>' + (q ? '1 ' + c + ' = ' + Number(q.rate.toFixed(6)) + ' CNY' : '暂无可用汇率') + '</span><small>' + (q ? esc(sources[q.source] || q.source) + (q.stale ? ' · 历史缓存' : '') + (q.asOf ? ' · 数据日 ' + esc(q.asOf) : '') + (q.fetchedAt ? ' · 获取于 ' + esc(new Date(q.fetchedAt).toLocaleString('sv-SE')) : '') : '可更新汇率或填写手动备用值') + '</small></div>';
    }).join('');
    for (const id of ['fx-rates','asset-fx-rates']) $(id).innerHTML = html || '<p class="bk-muted">正在获取参考汇率…</p>';
  }
  async function refreshFx(manual = false) {
    for (const id of ['refresh-fx','refresh-asset-fx']) { $(id).disabled = true; $(id).textContent = '获取汇率中…'; }
    try {
      const data = await api(manual ? '/fx/refresh' : '/fx', manual ? { method:'POST' } : {});
      const ratesChanged = currencies.some(currency => state.fx?.rates?.[currency] !== data.fx.rates[currency]);
      state.fx = data.fx;
      if (manual || ratesChanged) {
        await load();
        renderAccounts();
      }
      renderFx();
      $('fx-status').textContent = data.fx.errors.length ? data.fx.errors.join('；') + '。优先使用手动备用值，其次使用上次成功值。' : '参考汇率已更新；行情来源可能存在延迟，请查看各币种的数据日期。';
    } catch (e) { $('fx-status').textContent = '汇率获取失败：' + e.message + '，保留已保存的汇率。'; }
    finally { for (const id of ['refresh-fx','refresh-asset-fx']) { $(id).disabled = false; $(id).textContent = '更新参考汇率'; } }
  }
  function assetMetricItems() {
    const totals = {};
    const excluded = new Set(state.analysisScope?.excludedAccountIds || []);
    for (const a of state.accounts) if (a.included && !excluded.has(a.id)) { const t = totals[a.currency] ||= { assets:0, debt:0 }; if (a.balance >= 0) t.assets += a.balance; else t.debt -= a.balance; }
    const rates = state.fx?.rates || state.settings.rates, missing = Object.keys(totals).filter(c => !rates[c]);
    const asset = state.analysis?.asset, period = asset?.period;
    const incomplete = state.accounts.filter(a => a.included && !excluded.has(a.id) && a.balance == null);
    const items = [];
    if (incomplete.length) items.push({ key:'current', label:'当前 CNY 净资产', value:'—', note:'待补齐证券行情：' + incomplete.map(a => a.name).join('、') });
    else if (missing.length) items.push({ key:'current', label:'CNY 净资产', value:'—', note:'待获取汇率：' + missing.join('、') });
    else items.push({ key:'current', label:'当前 CNY 净资产', value:m(Object.entries(totals).reduce((n,[c,t]) => n + (t.assets - t.debt) * rates[c],0)), note:'按当前汇率折算' });
    if (period) {
      items.push({ key:'opening', label:'范围期初净资产', value:Number.isFinite(period.opening) ? m(period.opening) : '待补齐', note:'截至 ' + period.openingAsOf + ' 日末 · ' + (asset.historyMode === 'hybrid' ? '反推／估值快照' : '历史反推') });
      items.push({ key:'closing', label:'范围期末净资产', value:Number.isFinite(period.closing) ? m(period.closing) : '待补齐', note:period.closingSource === 'current' ? '截至 ' + period.end + ' · 今日暂估，与当前净资产同口径' : asset.historyMode === 'hybrid' ? '观测日期 ' + (period.closingAsOf || period.end) + ' · 范围内最近估值或账面记录' : '截至 ' + period.end + ' 日末 · 历史反推' });
      items.push({ key:'change', label:'范围内资产变化', value:Number.isFinite(period.change) ? (period.change > 0 ? '+ ' : '') + m(period.change) : '待补齐', note:period.start + ' ～ ' + period.end + ' · 期末 − 期初，含余额调整' + (asset.historyMode === 'hybrid' ? '及估值变化' : ''), className:period.change > 0 ? 'bk-income' : period.change < 0 ? 'bk-expense' : '' });
    } else if (asset) {
      items.push({ key:'change', label:'范围内资产变化', value:'—', note:asset.missingCurrencies.length ? '缺少历史汇率，暂无法计算' : asset.missingValuations?.length ? '证券行情待补齐，暂不汇总部分资产' : '所选范围暂无可反推的资产数据' });
    }
    return items;
  }
  const assetMetricHtml = item => metric(item.label, item.value, item.note, item.className || '', false, null, item.key);
  function assetGroupTotal(list) {
    return list.some(a => a.balance == null) ? '证券行情待补齐，暂不显示部分合计' : Object.entries(list.reduce((t,a) => { t[a.currency] = (t[a.currency] || 0) + a.balance; return t; },{})).map(([c,v]) => esc(c) + ' ' + m(v,c)).join(' · ');
  }
  function assetGroups() {
    const grouped = {};
    const selectedGroup = state.accountGroups.some(g => g.name === $('asset-group').value) ? $('asset-group').value : '';
    const selectedCurrency = $('asset-currency')?.value || '';
    for (const a of state.accounts) if ((!a.archived || $('show-archived-accounts').checked) && (!selectedGroup || a.group === selectedGroup) && (!selectedCurrency || a.currency === selectedCurrency) && (!$('asset-search').value || (a.name + ' ' + a.note).toLowerCase().includes($('asset-search').value.toLowerCase()))) (grouped[a.group] ||= []).push(a);
    return { grouped, selectedGroup };
  }
  function renderAccounts() {
    $('assets-summary').innerHTML = assetMetricItems().map(assetMetricHtml).join('') || metric('净资产',m(0),'新增账户，建立资产基准');
    const { grouped, selectedGroup } = assetGroups();
    $('asset-group').innerHTML = options(state.accountGroups.map(g => g.name),selectedGroup,'全部分组');
    const assetCounts = state.accounts.reduce((counts, account) => { counts[account.currency] = (counts[account.currency] || 0) + 1; return counts; }, {});
    const assetCurrencies = Object.keys(assetCounts), assetSelect = $('asset-currency');
    if (assetSelect) {
      if (assetCurrencies.length && !assetCurrencies.includes(assetSelect.value)) assetSelect.value = '';
      populate('asset-currency', assetCurrencies.map(c => ({ value:c, label:c + '（' + assetCounts[c] + '）' })), '全部币种（' + state.accounts.length + '）');
    }
    $('account-groups').innerHTML = Object.entries(grouped).map(([g,list]) => '<details open class="bk-panel bk-account-group" data-account-group="' + esc(g) + '"><summary>' + esc(g) + ' · ' + list.length + ' 个账户</summary><p class="bk-muted" data-group-total data-group-total-key="' + esc(assetGroupKey(list)) + '">' + assetGroupTotal(list) + '（当前列表余额）</p>' + list.map(a => '<div class="bk-account" data-account-id="' + esc(a.id) + '"><span class="bk-badge">' + esc(a.icon || '◈') + '</span><div class="bk-entry-main"><strong>' + esc(a.name) + (a.balanceSource==='portfolio'?' <small class="bk-muted">证券联动</small>':'') + (a.archived?' <small class="bk-muted">已归档</small>':'') + (!a.included?' <small class="bk-muted">不计入</small>':'') + '</strong><p>' + esc(a.currency + ' · ' + a.accountType + (a.note?' · '+a.note:'')) + '</p>' + (a.creditLimit ? '<p>可用额度 ' + m(a.creditLimit+a.balance,a.currency) + (a.billDay?' · 账单日 '+a.billDay+' 日':'') + (a.dueDay?' · 还款日 '+a.dueDay+' 日':'') + '</p>':'') + '<div class="bk-asset-controls"><button data-account-ledger="' + a.id + '">明细</button>' + (a.investment && (me.permissions.includes('*') || me.permissions.includes('service:stock-manage:edit') || me.permissions.includes('service:stock-manage:accounts:view'))?'<a href="/stock-manage/?accountId='+encodeURIComponent(a.investment.id)+'&showAccounts=1">证券明细／现金核对</a>':'') + (can('accounts:edit')?'<button data-account-edit="' + a.id + '">编辑</button>' + (!a.archived && !a.investment?'<button data-account-adjust="' + a.id + '">核对余额</button>':'') + management.accountActions(a):'') + '</div></div><div class="bk-entry-amount ' + (a.balance<0?'bk-expense':'') + '" data-account-balance="' + esc(a.id) + '" data-balance="' + (a.balance==null?'':esc(String(a.balance))) + ':' + esc(a.currency) + '">' + (a.balance==null?'行情待补齐':m(a.balance,a.currency)) + '</div></div>').join('') + '</details>').join('') || '<p class="bk-empty">暂无账户。可新增账户或导入账户快照。</p>';
  }
  const assetGroupKey = list => list.map(a => a.id + ':' + (a.balance == null ? 'null' : a.balance) + ':' + a.currency).join('|');
  const htmlText = html => { const holder=document.createElement('span'); holder.innerHTML=html; return holder.textContent; };
  function captureAssetView() {
    return { x:window.scrollX, y:window.scrollY,
      details:new Map([...document.querySelectorAll('#account-groups details[data-account-group]')].map(node => [node.dataset.accountGroup,node.open])),
      active:document.activeElement };
  }
  function restoreAssetView(view) {
    for (const node of document.querySelectorAll('#account-groups details[data-account-group]')) if (view.details.has(node.dataset.accountGroup)) node.open=view.details.get(node.dataset.accountGroup);
    window.scrollTo({left:view.x,top:view.y});
    if (view.active?.id) document.getElementById(view.active.id)?.focus({preventScroll:true});
  }
  function patchAssetSummary() {
    const items=assetMetricItems();
    const nodes=new Map([...document.querySelectorAll('#assets-summary [data-asset-metric]')].map(node => [node.dataset.assetMetric,node]));
    if(nodes.size!==items.length)return{ok:false};
    let changed=false;
    for(const item of items){
      const node=nodes.get(item.key);if(!node)return{ok:false};
      const label=node.querySelector('p'),value=node.querySelector('strong'),note=node.querySelector('small');
      if(!label||!value||!note)return{ok:false};
      if(label.textContent!==item.label){label.textContent=item.label;changed=true;}
      if(value.textContent!==htmlText(item.value)){value.innerHTML=item.value;changed=true;}
      if(note.textContent!==item.note){note.textContent=item.note;changed=true;}
      const className=item.className||'';
      if(value.className!==className){value.className=className;changed=true;}
    }
    return{ok:true,changed};
  }
  function patchAssetRows() {
    const { grouped }=assetGroups();
    const groups=new Map([...document.querySelectorAll('#account-groups details[data-account-group]')].map(node => [node.dataset.accountGroup,node]));
    const rows=new Map([...document.querySelectorAll('#account-groups [data-account-id]')].map(node => [node.dataset.accountId,node]));
    const count=Object.values(grouped).reduce((n,list) => n+list.length,0);
    if(groups.size!==Object.keys(grouped).length||rows.size!==count)return{ok:false};
    let changed=false;
    for(const [group,list] of Object.entries(grouped)){
      const groupNode=groups.get(group);if(!groupNode)return{ok:false};
      const total=groupNode.querySelector('[data-group-total]');if(!total)return{ok:false};
      const totalKey=assetGroupKey(list);
      if(total.dataset.groupTotalKey!==totalKey){total.dataset.groupTotalKey=totalKey;total.innerHTML=assetGroupTotal(list)+'（当前列表余额）';changed=true;}
      for(const account of list){
        const row=rows.get(account.id);if(!row)return{ok:false};
        const amount=row.querySelector('[data-account-balance]');if(!amount)return{ok:false};
        const raw=(account.balance==null?'':String(account.balance))+':'+account.currency;
        if(amount.dataset.balance!==raw){amount.dataset.balance=raw;amount.innerHTML=account.balance==null?'行情待补齐':m(account.balance,account.currency);changed=true;}
        const className='bk-entry-amount '+(account.balance<0?'bk-expense':'');
        if(amount.className!==className){amount.className=className;changed=true;}
      }
    }
    return{ok:true,changed};
  }
  function patchAssetValues(previous) {
    const view=captureAssetView();
    const summary=patchAssetSummary(), rows=patchAssetRows();
    const assetChanged=JSON.stringify(previous?.analysis?.asset)!==JSON.stringify(state.analysis?.asset);
    if(!summary.ok||!rows.ok){
      renderAccounts();
      if(assetChanged)analysis.renderAsset?.();
      restoreAssetView(view);
      return false;
    }
    if(summary.changed||rows.changed||assetChanged)analysis.renderAsset?.();
    restoreAssetView(view);
    return true;
  }
  async function reloadPeriod() {
    const ticket=++periodReload, restore=periodDock.capturePosition();periodDock.setLoading(true);
    await load();
    if(ticket===periodReload){restore?.();periodDock.setLoading(false);}
  }
  const periodDock = window.createBookkeepingPeriodDock({ $, can });
  const accountScope = window.createBookkeepingScope({$,esc,can,write,load,capturePosition:()=>periodDock.capturePosition()});
  const analysis = window.createBookkeepingAnalysis({ $, esc, m, money, can, load, tab, getState:()=>state, periods,
    saveWeekday: value => { weekdaySave = weekdaySave.then(() => saveWeekdayPreference(value)).catch(e => { showError('星期消费筛选保存失败：' + e.message + (e.requestId ? '（请求编号 ' + e.requestId + '）' : '')); }); },
    openDepreciationEditor: async id => {
      try {
        const entry = state?.entries?.find(e => e.id === id) || (await api('/entries/' + encodeURIComponent(id))).entry;
        if (entry) openEditor('entry', entry, 'depreciation');
      } catch (e) { showError('打开折旧设置失败：' + e.message); }
    } });
  const management = window.createBookkeepingManagement({ $, esc, can, api, write, load, field, select, options, getState:()=>state, openEditor });
  const details = window.createBookkeepingDetails({ $, esc, m, can, api, getState:()=>state, getAccountId:()=>$('account').value, tab, openEditor, copyEntry, remove:removeEntry });
  const entryList = createBookkeepingEntryList({ $, esc, m, money, can, mountEntries: viewModule.mountBookkeepingEntries, getState:()=>state, openEditor, copyEntry, removeEntry, openDetails:details.open });
  async function removeEntry(item) {
    if(!item || !can('entries:edit'))return false;
    if(!(await window.portalUI.confirm('删除这条账单？新账单会撤销对账户余额的影响。',{title:'删除账单',danger:true,okText:'删除'})))return false;
    await api('/entries/'+item.id,{method:'DELETE'});await load();return true;
  }
  const entriesTab = () => activeTab === 'entries' || activeTab === 'entry-detail';
  async function load(append = false, { assetsOnly = false, listOnly = entriesTab(), signal, errorPrefix = '' } = {}) {
    const seqAtStart = loadSequence;
    const seq = assetsOnly ? null : ++loadSequence;
    let controller = null;
    if (!assetsOnly) {
      if (activeLoad) activeLoad.abort();
      activeLoad = controller = new AbortController();
      ui.setLoading(true); $('error').classList.add('hidden');
    }
    try {
      const params = query(); params.set('limit',String(pageSize)); params.set('offset',append?String(state.entries.length):'0');
      if (assetsOnly) params.set('assetsOnly','1');
      else if (listOnly) params.set('listOnly','1');
      let data = await api('/state?' + params, { signal: signal || controller?.signal });
      if (assetsOnly) {
        if (loadSequence !== seqAtStart || document.hidden || activeTab !== 'accounts') return;
        const previous = state;
        data = { ...previous, ...data };
        if (!Array.isArray(data.entries)) data.entries = previous?.entries || [];
        else if (previous?.entries?.length > data.entries.length) data.entries = previous.entries;
        state = data;
        patchAssetValues(previous);
        return;
      }
      if (seq !== loadSequence) return;
      if (append) data.entries = state.entries.concat(data.entries);
      state = data;
      state.listOnly = !!listOnly;
      window.initQqBookkeeping?.(can,state);
      for(const id of ['add-entry','add-account','add-category'])$(id).disabled=false;
      populate('book',state.books,'所有账本'); populate('category',state.categories,'所有分类'); populate('account',state.accounts.map(a => ({ value:a.id, label:a.name })),'所有账户');
      const choices = currencyChoices(state.currencyCounts, '全部货币');
      populate('currency', choices.values, choices.empty);
      syncCurrencyUrl();
      renderEntries(); renderAccounts(); management.render();accountScope.render(state.analysisScope);
    } catch (e) {
      if (!assetsOnly && seq === loadSequence) showError(errorPrefix + (e.name === 'TimeoutError' ? '请求超时，请刷新页面。' : e.message));
    }
    finally {
      if (!assetsOnly) {
        if (activeLoad === controller) activeLoad = null;
        if (seq === loadSequence) ui.setLoading(false);
      }
    }
  }
  function tab(name) {
    const previousTab=activeTab;
    activeTab = name;
    ui.setTab(name);
    periodDock.setTab(name);
    accountScope.setTab(name);
    if(name==='entries' && previousTab==='entry-detail')details.restoreList(()=>activeTab==='entries');
    // listOnly reloads skip the asset history and return math; refetch the full
    // state when the user actually opens a tab that renders those charts.
    if((name==='stats'||name==='accounts') && state?.listOnly) void load(false,{ listOnly:false });
  }
  function field(name, label, value = '', extra = '') { return '<label>' + esc(label) + '<input name="' + name + '" value="' + esc(value) + '" ' + extra + '></label>'; }
  function select(name, label, values, selected = '', empty = null) { return '<label>' + esc(label) + '<select name="' + name + '" aria-label="' + esc(label) + '">' + options(values,selected,empty) + '</select></label>'; }
  const accountOptions = () => {
    const list=state.accounts.filter(a=>!a.archived || [editing?.item.accountId,editing?.item.toAccountId].includes(a.id)).map(a => ({ value:a.id, label:a.name+' · '+a.currency }));
    for(const [id,name] of [[editing?.item.accountId,editing?.item.accountName],[editing?.item.toAccountId,editing?.item.toAccountName]]) if(id && !list.some(a=>a.value===id))list.push({value:id,label:name||'原关联账户'});
    return list;
  };
  function copyEntry(entry) {
    if (!entry || !can('entries:edit') || entry.type==='余额调整') return;
    const fields=['type','amount','currency','category','subcategory','accountId','toAccountId','toAmount','fee','book','tags','refund','discount','note'];
    const draft=Object.fromEntries(fields.map(key=>[key,entry[key]]));
    openEditor('entry',draft,null,true);
  }
  let locationCapture=null;
  function openEditor(mode, item = {}, detailGroup = null, isCopy = false) {
    locationCapture?.cancel(); locationCapture=null;
    editing = { mode, item, detailGroup };
    $('save-item').disabled = false;
    $('save-item').textContent = '保存';
    let editorTitle = '记一笔', deletable = false, saveHidden = false;
    let html = '';
    if (mode === 'entry') {
      editorTitle = detailGroup ? '修改'+window.bookkeepingDetailGroups[detailGroup].label : item.id ? '编辑账单' : isCopy ? '复制账单' : '记一笔';
      const cutoffFor = entry => {
        const ids=[entry.accountId,entry.toAccountId].filter(Boolean);
        if(!ids.length)return '';
        let cutoff='';
        for(const id of ids){
          const value=state.accounts.find(account=>account.id===id)?.balanceCutoff;
          if(!value)return '';
          cutoff=cutoff&&cutoff<value?cutoff:value;
        }
        return cutoff;
      };
      const historicalCutoff=item.historical?cutoffFor(item):'';
      const canIncludeHistorical=!!historicalCutoff&&String(item.date||'').slice(0,10)>historicalCutoff;
      html = select('type','类型',item.type==='余额调整'?[...types,'余额调整']:types,item.type||'支出') + field('amount','金额',item.amount??'','type="number" step="0.01" required') + select('currency','货币',currencies,item.currency||'CNY') + field('date','日期与时间',item.date||now(),'type="datetime-local" step="1" required') + select('category','一级分类',[],item.category) + select('subcategory','二级分类',[],item.subcategory,'无二级分类') + select('accountId','付款 / 收款账户',accountOptions(),item.accountId,'未关联账户') + select('toAccountId','转入账户',accountOptions(),item.toAccountId,'请选择') + field('toAmount','实际到账金额',item.toAmount??'','type="number" min="0.01" step="0.01"') + field('fee','手续费（付款币种）',item.fee||0,'type="number" min="0" step="0.01"') + field('book','账本',item.book||$('book').value||'个人账本','required') + field('tags','标签',item.tags) + '<label><span class="bk-location-heading">位置 <small id="location-status"></small></span><span class="bk-location-input"><input name="location" aria-label="位置" value="'+esc(item.location)+'"><button type="button" id="location-retry" class="btn ghost" aria-label="重新获取当前位置" title="重新获取当前位置">⌖</button></span></label>' + field('refund','退款金额',item.refund||0,'type="number" min="0" step="0.01"') + field('discount','优惠信息（辅助字段）',item.discount||0,'type="number" min="0" step="0.01"') + '<label class="full">备注<textarea name="note" maxlength="5000">' + esc(item.note) + '</textarea></label>' + '<label class="bk-check bk-depreciation-field"><input type="checkbox" name="depreciable" value="1" '+(item.depreciable?'checked':'')+'> 计入折旧统计（勾选表示仍在用）</label>' + '<label class="bk-depreciation-field">折旧使用天数（留空按购买日到截止日/今天摊完）<input name="depreciationDays" type="number" min="1" max="36500" step="1" value="'+esc(item.depreciationDays??'')+'"></label>' + '<label class="bk-depreciation-field">折旧截止日（以旧换新或卖出后填写）<input name="depreciationEndDate" type="date" value="'+esc(item.depreciationEndDate||'')+'"></label>' + '<label class="bk-depreciation-field">折旧残值（回收/变现抵扣，可选）<input name="depreciationResidual" type="number" min="0" step="0.01" value="'+esc(item.depreciationResidual||'')+'"></label>' + '<datalist id="category-suggestions">' + state.categories.map(c => '<option value="'+esc(c)+'">').join('') + '</datalist>';
      if (item.id && ['支出','已报销'].includes(item.type)) {
        editing.initialRefundDate=item.refundPostedAt||now();
        html += field('refundDate','退款实际到账时间',editing.initialRefundDate,'type="datetime-local" step="1"');
      }
      if (item.historical) {
        html += '<label class="bk-check"><input type="checkbox" name="affectsBalance" '+(canIncludeHistorical?'checked':'disabled')+'> 计入账户余额</label><p class="bk-form-hint">'+(canIncludeHistorical?'默认计入余额；取消勾选则这条历史记录只补明细。':'发生在余额基准或最近一次余额核对之前，只能作为明细，不能计入余额。')+'原导出的跨币种转账没有到账金额。</p>';
      }
    } else if (mode === 'account') {
      editorTitle = item.id?'编辑账户':'新增账户';
      html = field('name','账户名称',item.name,'required maxlength="100"') + select('group','资产分组',state.accountGroups.length?state.accountGroups.map(g=>g.name):['资金账户'],item.group||state.accountGroups[0]?.name||'资金账户') + select('accountType','账户类型',['现金','银行卡','信用卡','储值卡','投资账户','社保账户','应收款','应付款','其他资产'],item.accountType||'其他资产') + field('icon','账户图标',item.icon||'◈','maxlength="20"') + select('currency','货币',currencies,item.currency||'CNY') + (item.id?'<p class="bk-form-hint">当前余额 '+m(item.balance,item.currency)+'，如需修改请使用“核对余额”。</p>':field('balance','初始余额（负数为欠款）',0,'type="number" step="0.01" required')) + field('creditLimit','信用额度',item.creditLimit||0,'type="number" min="0" step="0.01"') + field('billDay','账单日（0 表示未设置）',item.billDay||0,'type="number" min="0" max="31"') + field('dueDay','还款日（0 表示未设置）',item.dueDay||0,'type="number" min="0" max="31"') + field('note','账户备注',item.note) + '<label>计入总资产<input type="checkbox" name="included" '+(item.included!==false?'checked':'')+'></label>';
    } else if (mode === 'adjust') {
      editorTitle = '核对余额 · ' + item.name;
      html = field('balance','实际余额（'+item.currency+'）',item.balance,'type="number" step="0.01" required') + field('date','调整时间',now(),'type="datetime-local" step="1" required') + field('note','调整原因','手动核对余额') + '<p class="bk-form-hint">保存一条余额调整记录，使账户余额等于填写值，不计入收支。</p>';
    } else {
      editorTitle = '预算与汇率';
      html = field('budgetMonth','预算月份',$('month').value||now().slice(0,7),'type="month" required') + field('budget','人民币月预算',state.settings.budgets[$('month').value]||0,'type="number" min="0" step="0.01" required') + '<p class="bk-form-hint">默认自动获取参考汇率。下列手动值仅在自动更新失败时备用；留空则使用上次成功缓存或显示缺失。</p>' + currencies.filter(c=>c!=='CNY').map(c=>field('rate_'+c,c+' → CNY（手动备用值）',state.settings.rates[c]||'','type="number" min="0.000001" step="any"')).join('');
    }
    $('editor-fields').innerHTML = html;
    const readonly = mode==='entry' && !can('entries:edit');
    $('editor-fields').querySelectorAll('input,select,textarea').forEach(el=>el.disabled=readonly);
    saveHidden = readonly;
    deletable = !!(item.id && !detailGroup && ['entry','account'].includes(mode) && can(mode==='entry'?'entries:edit':'accounts:edit'));
    ui.editor.open({ title: editorTitle, fieldEditor: !!detailGroup, deletable, saveHidden });
    if (mode==='entry') {
      const form = $('editor-form'), t = form.elements.type; form.elements.amount.inputMode='decimal';
      locationCapture=window.createBookkeepingLocation({input:form.elements.location,status:$('location-status'),retry:$('location-retry'),active:()=>editing?.mode==='entry' && $('editor').open && form.elements.location===$('editor-form').elements.location,enabled:!readonly && can('location:edit')});
      if(!item.id)void locationCapture.start();
      management.bindCategoryPicker(form,item);
      const update = () => { const transfer = transferTypes.includes(t.value); ['toAccountId','toAmount'].forEach(n=>form.elements[n].closest('label').classList.toggle('hidden',!transfer)); if (!transfer) { form.elements.toAccountId.value=''; form.elements.toAmount.value=''; } applyDetailScope(); const canDepreciate=['支出','已报销'].includes(t.value) && (!detailGroup || detailGroup==='depreciation'); $('editor-fields').querySelectorAll('.bk-depreciation-field').forEach(n=>n.classList.toggle('hidden',!canDepreciate)); };
      function applyDetailScope(){
        if(!detailGroup)return;
        const allowed=new Set(window.bookkeepingDetailGroups[detailGroup].fields);
        if(detailGroup==='category' && transferTypes.includes(t.value))for(const n of ['accountId','currency','toAccountId','toAmount'])allowed.add(n);
        if(!transferTypes.includes(t.value)){allowed.delete('toAccountId');allowed.delete('toAmount');}
        for(const label of $('editor-fields').querySelectorAll(':scope > label')){const control=label.querySelector('[name]');label.classList.toggle('hidden',!control || !allowed.has(control.name));}
        $('editor-fields').querySelectorAll('.bk-form-hint').forEach(el=>el.classList.add('hidden'));
      }
      t.addEventListener('change',update); update();
      form.elements.accountId.addEventListener('change',()=>{ const a=state.accounts.find(a=>a.id===form.elements.accountId.value); if(a) form.elements.currency.value=a.currency; });
      const recipient=state.accounts.find(a=>a.id===item.toAccountId);
      if(detailGroup==='fee' && transferTypes.includes(item.type) && recipient?.currency===item.currency &&
        (item.toAmount ?? item.amount)===item.amount){
        const feeInput=form.elements.fee, preview=document.createElement('p');
        const total=Math.round(item.amount*100)+Math.round((item.fee||0)*100);
        preview.className='bk-form-hint';
        preview.setAttribute('role','status');
        feeInput.closest('label').after(preview);
        const show=()=>{
          const fee=feeInput.valueAsNumber, net=total-Math.round(fee*100);
          preview.innerHTML=Number.isFinite(fee)&&fee>=0&&net>0
            ?'转出总额 '+m(total/100,item.currency)+' · 金额与实际到账均为 '+m(net/100,item.currency)
            :'手续费必须小于原转出总额 '+m(total/100,item.currency)+'。';
        };
        feeInput.addEventListener('input',show); show();
      }
      if(detailGroup){const control=form.elements[window.bookkeepingDetailGroups[detailGroup].fields[0]];control?.focus({preventScroll:true});if(control?.name==='amount')control.select();}
    }
  }
  $('editor-form').addEventListener('submit',async event=>{
    event.preventDefault();
    const opened = editing, save = $('save-item');
    if (!opened || save.disabled) return;
    const { mode, item } = opened;
    save.disabled = true;
    save.textContent = '保存中…';
    try {
      if (mode === 'entry') {
        await locationCapture?.wait();
        if (editing !== opened || !$('editor').open) return;
      }
      await saveEditor(event.target, opened);
      if (mode !== 'entry') await load();
    } catch (error) {
      if (editing === opened && $('editor').open) ui.editor.setError(error.message);
      else showError(error.message);
      return;
    } finally {
      if (editing === opened) {
        save.disabled = false;
        save.textContent = '保存';
      }
    }
    if (editing === opened) ui.editor.close();
    window.portalToast?.success(mode === 'entry' ? '账单已保存' : '已保存');
    if (mode !== 'entry') return;
    const signal = AbortSignal.timeout?.(20000);
    void load(false, { signal, errorPrefix: '账单已保存，列表刷新失败：' });
    if (opened.detailGroup) {
      void details.refresh(item.id, { signal }).catch(() => {
        showError('账单已保存，详情刷新失败，请重新打开该账单。');
      });
    }
  });
  async function saveEditor(form, opened) {
    const input = Object.fromEntries(new FormData(form));
    const { mode, item } = opened;
    if (mode==='entry' && item?.historical) {
      const toggle=form.elements.affectsBalance;
      input.affectsBalance=toggle?.checked?'post':'history';
    }
    if (mode==='entry') {
      if (!input.toAmount) delete input.toAmount;
      const canPostRefund=form.elements.refundDate && ['支出','已报销'].includes(input.type) && (!opened.detailGroup||opened.detailGroup==='refund');
      if (!canPostRefund) delete input.refundDate;
      else if ((opened.detailGroup==='refund'||Number(input.refund)!==Number(item.refund||0)) && Number(input.refund)>0 && !input.refundDate) {
        throw new Error('请选择退款实际到账时间');
      }
      else if (!opened.detailGroup && Number(input.refund)===Number(item.refund||0)) {
        const refundDate=input.refundDate?.length===16?input.refundDate+':00':input.refundDate;
        if(!refundDate||refundDate===opened.initialRefundDate)delete input.refundDate;
      }
      await write('/entries'+(item.id?'/'+item.id:''),input,item.id?'PUT':'POST');
    }
    else if (mode==='account') { input.included=form.elements.included.checked; await write('/accounts'+(item.id?'/'+item.id:''),input,item.id?'PUT':'POST'); }
    else if (mode==='adjust') await write('/accounts/'+item.id+'/adjust',input);
    else { const rates={ CNY:1 }, budgets={...state.settings.budgets}; for(const c of currencies) if(input['rate_'+c]) rates[c]=Number(input['rate_'+c]); budgets[input.budgetMonth]=Number(input.budget); await write('/settings',{rates,budgets},'PUT'); }
  }
  $('delete-item').addEventListener('click',async()=>{
    if(!(await window.portalUI.confirm(editing.mode==='entry'?'删除这条账单？新账单会撤销对账户余额的影响。':'删除这个账户？存在关联账单时不能删除。',{title:'确认删除',danger:true,okText:'删除'}))) return;
    try { await api('/'+(editing.mode==='entry'?'entries':'accounts')+'/'+editing.item.id,{method:'DELETE'}); await load(); ui.editor.close(); } catch(e) { ui.editor.setError(e.message); }
  });
  for(const id of ['editor','manager-editor']) {
    const dialog=$(id); let outside=false;
    const isOutside=e=>{const r=dialog.getBoundingClientRect();return e.target===dialog && (e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom);};
    dialog.addEventListener('pointerdown',e=>{outside=isOutside(e);});
    dialog.addEventListener('click',e=>{if(outside && isOutside(e))dialog.close();outside=false;});
  }
  $('editor').addEventListener('close',()=>{if(!$('editor').open)locationCapture?.cancel();ui.editor.markClosed();});
  $('close-editor').onclick=()=>ui.editor.close();
  $('add-entry').onclick=()=>openEditor('entry'); $('add-account').onclick=()=>openEditor('account'); $('settings').onclick=()=>openEditor('settings');
  document.querySelector('.bk-tabs').addEventListener('click',e=>{const b=e.target.closest('[data-tab]');if(b)tab(b.dataset.tab);});
  $('account-groups').addEventListener('click',e=>{
    const b=e.target.closest('button'); if(!b)return;
    if(b.dataset.accountLedger){analysis.clearFocus();periods.choose('all',false);for(const id of ['month','book','currency','type','category','search'])$(id).value='';$('account').value=b.dataset.accountLedger;tab('entries');load();}
    if(b.dataset.accountEdit)openEditor('account',state.accounts.find(a=>a.id===b.dataset.accountEdit));
    if(b.dataset.accountAdjust)openEditor('adjust',state.accounts.find(a=>a.id===b.dataset.accountAdjust));
  });
  for(const id of ['month','book','currency','type','category','account'])$(id).addEventListener('change',()=>{analysis.clearFocus();load();});
  $('salary-only')?.addEventListener('change',()=>{analysis.clearFocus();load();});
  $('asset-currency')?.addEventListener('change',()=>{renderAccounts();syncCurrencyUrl();});
  let searchTimer; $('search').addEventListener('input',()=>{clearTimeout(searchTimer);searchTimer=setTimeout(()=>load(),250);});
  $('reset-filters').onclick=()=>{
    clearTimeout(searchTimer);
    for(const id of ['book','currency','type','category','account','search','asset-currency'])if($(id))$(id).value='';
    if($('salary-only'))$('salary-only').checked=false;
    analysis.resetWeekdayFilter();
    periods.choose('all');
  };
  $('all-dates').onclick=()=>periods.choose('all'); $('more').onclick=()=>load(true);
  $('import-shortcut').onclick=()=>tab('import');
  function invalidateImportReview() {
    if(pendingImport)pendingImport.revision=null;
    $('confirm-import').classList.add('hidden');
  }
  function renderImportReview() {
    const task=pendingImport;
    if(!task?.review)return;
    const {candidates,balances,duplicates,inserted}=task.review;
    const amount=(value,currency)=>Number.isFinite(value)?m(value,currency):'待核对';
    const pageSize=30, lastPage=Math.max(0,Math.ceil(candidates.length/pageSize)-1);
    task.page=Math.min(task.page,lastPage);
    const decision=r=>task.decisions[r.index]??r.defaultDecision;
    const cards=balances.map(a=>'<li><strong>'+esc(a.name)+'</strong> · 当前 '+amount(a.current,a.currency)+' · 变动 '+amount(a.change,a.currency)+' · 导入后 '+amount(a.after,a.currency)+(a.latest===null?'':' · 明细末笔 '+amount(a.latest,a.currency))+(a.mismatch?' <span class="bk-error">余额与明细不一致</span>':'')+'</li>').join('');
    const rows=candidates.slice(task.page*pageSize,(task.page+1)*pageSize).map(r=>{
      const sides=r.sides.map(a=>esc(a.name+'（基准 '+(a.baseline||'未知')+(a.reconciled?'，核对 '+a.reconciled:'')+'）')).join(' → ');
      const choice=decision(r), skipped=choice==='skip';
      const status=skipped?'已跳过':choice==='post'?'计入账户余额':choice==='history'?'仅补明细':'待选择';
      const disabled=skipped||!r.historyAllowed||choice==='history'&&!r.postAllowed;
      return '<div class="bk-import-choice"><span>'+esc(r.date.replace('T',' ')+' · '+r.type)+' '+m(r.amount,r.currency)+(sides?' · '+sides:'')+'</span>'+(r.note?'<small>'+esc(r.note)+'</small>':'')+(r.flags.length?'<small>'+esc(r.flags.join('；'))+'</small>':'')+
        '<div class="bk-import-actions"><label class="bk-check"><input type="checkbox" data-import-choice="'+r.index+'"'+(choice==='history'?' checked':'')+(disabled?' disabled':'')+(!choice&&r.historyAllowed?' data-undecided':'')+'> 历史补录</label>'+
        '<small>'+status+'</small>'+(!choice&&r.postAllowed?'<button type="button" class="btn ghost" data-import-post="'+r.index+'">计入余额</button>':'')+
        '<button type="button" class="btn ghost" data-import-skip="'+r.index+'">'+(skipped?'恢复此笔':'跳过此笔')+'</button></div></div>';
    }).join('');
    const pages=lastPage?'<p><button type="button" class="btn ghost" data-import-page="-1" '+(!task.page?'disabled':'')+'>上一页</button> '+(task.page+1)+' / '+(lastPage+1)+' <button type="button" class="btn ghost" data-import-page="1" '+(task.page===lastPage?'disabled':'')+'>下一页</button></p>':'';
    const historyCount=candidates.filter(r=>decision(r)==='history').length;
    const remaining=candidates.filter(r=>!decision(r)).length;
    const bulk=candidates.some(r=>r.historyAllowed&&!['history','skip'].includes(decision(r)))?'<button type="button" class="btn ghost" data-import-all-history>勾选全部可补录记录</button>':'';
    $('import-review').innerHTML=(task.revision?'<p>预计新增 '+inserted+' 笔，跳过已导入 '+duplicates+' 笔。</p>'+(cards?'<ul class="bk-import-balances">'+cards+'</ul>':''):'')+
      (candidates.length?'<p class="bk-muted">勾选历史补录只补明细，取消勾选将计入账户余额。余额基准前的记录默认勾选。</p><div class="bk-import-actions">'+bulk+'<span>已选 '+historyCount+' 笔历史补录'+(remaining?' · '+remaining+' 笔待选择':'')+'</span></div>':'')+rows+pages;
    $('import-review').querySelectorAll('[data-undecided]').forEach(input=>{input.indeterminate=true;});
  }
  function importChoiceChanged() {
    invalidateImportReview();
    renderImportReview();
    $('import-review-status').textContent='选择已修改，请重新计算余额预览。';
  }
  $('import-review').addEventListener('change',event=>{
    if(event.target.matches('[data-import-choice]')&&pendingImport){
      const {checked,dataset}=event.target;
      pendingImport.decisions[dataset.importChoice]=checked?'history':'post';
      importChoiceChanged();
      $('import-review').querySelector('[data-import-choice="'+dataset.importChoice+'"]')?.focus();
    }
  });
  $('import-review').addEventListener('click',event=>{
    const task=pendingImport,button=event.target.closest('button');
    if(!task||!button)return;
    if(button.hasAttribute('data-import-page')){
      task.page+=Number(button.dataset.importPage);
      renderImportReview();
      return;
    }
    if(button.hasAttribute('data-import-all-history')){
      for(const row of task.review.candidates){
        if(row.historyAllowed&&task.decisions[row.index]!=='skip')task.decisions[row.index]='history';
      }
    }else if(button.hasAttribute('data-import-post'))task.decisions[button.dataset.importPost]='post';
    else if(button.hasAttribute('data-import-skip')){
      const index=button.dataset.importSkip;
      if(task.decisions[index]==='skip')delete task.decisions[index];
      else task.decisions[index]='skip';
    }else return;
    importChoiceChanged();
  });
  async function reviewImport() {
    const task=pendingImport;
    if(!task||task.errorCount)return;
    invalidateImportReview();
    const input=JSON.stringify({token:task.token,accounts:snapshots,decisions:task.decisions});
    $('review-import').disabled=true;
    $('import-review-status').textContent='正在计算账户余额…';
    try{
      const review=await api('/import/review',{method:'POST',body:input});
      if(task!==pendingImport||input!==JSON.stringify({token:task.token,accounts:snapshots,decisions:task.decisions}))return;
      task.review=review;
      task.revision=review.revision;
      renderImportReview();
      const blocked=review.balances.some(a=>a.blocking);
      $('import-review-status').textContent=blocked?'账户汇总与明细末笔仍有差额，请核对对应账户后重新预览。':'';
      $('confirm-import').classList.toggle('hidden',!!review.unresolved||blocked||!review.inserted&&!review.createdAccounts);
    }catch(error){if(task===pendingImport)$('import-review-status').textContent=error.message;}
    finally{$('review-import').disabled=false;}
  }
  $('review-import').onclick=reviewImport;
  $('snapshot-file').addEventListener('change',async()=>{
    invalidateImportReview();
    const file=$('snapshot-file').files[0];
    try {
      if(file?.size>1024*1024)throw new Error('快照文件过大');
      const data=file?JSON.parse(await file.text()):[];
      snapshots=Array.isArray(data)?data:data.accounts;
      if(!Array.isArray(snapshots))throw new Error('账户快照应为数组或含 accounts 数组');
      $('snapshot-status').textContent='已读取 '+snapshots.length+' 个账户快照。';
      if(pendingImport)await reviewImport();
    }catch(error){snapshots=[];$('snapshot-status').textContent=error.message;}
  });
  $('import-file').addEventListener('change',async()=>{
    const file=$('import-file').files[0];
    pendingImport=null;
    invalidateImportReview();
    $('review-import').classList.add('hidden');
    $('import-review').textContent='';
    $('import-review-status').textContent='';
    $('import-preview').textContent=file?'正在解析账单…':'';
    if(!file)return;
    try{
      const data=await api('/import/preview',{method:'POST',body:file,headers:{'Content-Type':'application/octet-stream'}});
      if(file!==$('import-file').files[0])return;
      pendingImport={...data,decisions:{},page:0};
      $('import-preview').innerHTML='<h3>有效 '+data.count+' 笔 · 无效 '+data.errorCount+' 行</h3>'+data.warnings.map(w=>'<p class="bk-muted">'+esc(w)+'</p>').join('')+data.errors.map(e=>'<p class="bk-error">第 '+e.line+' 行：'+esc(e.error)+'</p>').join('');
      if(!data.errorCount&&data.count){$('review-import').classList.remove('hidden');await reviewImport();}
    }catch(error){if(file===$('import-file').files[0])$('import-preview').textContent=error.message;}
  });
  $('confirm-import').onclick=async()=>{
    const task=pendingImport;
    if(!task?.revision)return;
    $('confirm-import').disabled=true;
    try{
      const result=await write('/import/confirm',{token:task.token,accounts:snapshots,decisions:task.decisions,revision:task.revision});
      if(task===pendingImport){
        $('import-preview').textContent='导入完成：新增 '+result.inserted+' 笔，跳过重复 '+result.duplicates+' 笔，创建 '+result.createdAccounts+' 个账户。';
        pendingImport=null;
        $('import-review').textContent='';
        $('import-review-status').textContent='';
        $('review-import').classList.add('hidden');
        invalidateImportReview();
      }
      await load();
    }catch(error){if(task===pendingImport){invalidateImportReview();$('import-review-status').textContent=error.message;}}
    finally{$('confirm-import').disabled=false;}
  };
  $('export').onclick=()=>{location.href='/api/bookkeeping/export?'+query();};
  $('refresh-fx').onclick = () => refreshFx(true); $('refresh-asset-fx').onclick = () => refreshFx(true);
  async function boot(){
    try {
      me = await (window.portalPage?.user() ?? fetch('/api/me').then(response => response.json()));
      if (me.isGuest || !me.ok) throw new Error('请登录后访问记账模块');
      ui.setOwner(me.dataContext && me.dataContext.scope !== 'self' ? me.dataContext.label : me.username);
      const initialParams = new URLSearchParams(location.search);
      populate('currency',currencies,'全部货币');
      if (initialParams.get('currency')) $('currency').value = initialParams.get('currency');
      if (initialParams.get('accountCurrency') && $('asset-currency')) $('asset-currency').value = initialParams.get('accountCurrency');
      if (initialParams.get('salaryOnly') === '1' && $('salary-only')) $('salary-only').checked = true;
      if ($('weekday-ignore-large') && (initialParams.get('weekdayIgnore') === '1' || initialParams.get('weekdayThreshold'))) {
        $('weekday-ignore-large').checked = true;
        const threshold = Number(initialParams.get('weekdayThreshold'));
        if (Number.isFinite(threshold) && threshold > 0) $('weekday-threshold').value = String(threshold);
        analysis.syncWeekdayFilter();
      }
      populate('type',[...types,'余额调整'],'所有类型');$('month').value=now().slice(0,7);
      $('extra-filters').open = window.innerWidth > 760;
      for(const [id,p] of [['add-entry','entries:edit'],['add-account','accounts:edit'],['settings','settings:edit'],['import-label','import:edit'],['snapshot-label','accounts:edit'],['export','export:view'],['import-shortcut','import:edit']])$(id).classList.toggle('hidden',!can(p));
      for (const id of ['refresh-fx','refresh-asset-fx']) $(id).classList.toggle('hidden', !can('fx:edit'));
      document.querySelector('[data-tab="stats"]').classList.toggle('hidden',!can('analysis:view'));
      document.querySelector('[data-tab="catalog"]').classList.toggle('hidden',!can('categories:view'));
      $('add-category').classList.toggle('hidden',!can('categories:edit')); $('manage-groups').classList.toggle('hidden',!can('accounts:edit'));
      document.querySelector('[data-tab="accounts"]').classList.toggle('hidden',!can('accounts:view'));$('account-filter-label').classList.toggle('hidden',!can('accounts:view'));
      document.querySelector('[data-tab="import"]').classList.toggle('hidden',!can('import:edit')&&!can('export:view'));
      const preferences = await api('/preferences');
      periods.hydrate(preferences.period);
      if (!(initialParams.get('weekdayIgnore') === '1' || initialParams.get('weekdayThreshold'))) analysis.hydrateWeekday(preferences.weekday);
      await load(false, { listOnly:false });
      if (state) refreshFx();
    }catch(e){showError(e.message);}
  }
  boot();
  let investmentSyncBusy=false;
  const syncInvestmentAccounts=async()=>{
    if(document.hidden || activeTab!=='accounts' || !state?.accounts?.some(a=>a.investment) || document.querySelector('dialog[open]') || investmentSyncBusy)return;
    investmentSyncBusy=true;try{await load(false,{assetsOnly:true});}catch{}finally{investmentSyncBusy=false;}
  };
  document.addEventListener('visibilitychange',syncInvestmentAccounts);
  setInterval(syncInvestmentAccounts,15000);
})();
