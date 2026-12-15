import { createActionHistory } from './js/action-history.js?v=1';
import { loadPortalContext, can, canStock, isPortalMode } from './js/portal-auth.js?v=shared-startup-1';

const EVENT_LABELS = {
  T1: 'T1', T2: 'T2', T3: 'T3', T4: 'T4', T5: 'T5', T6: 'T6', T7: 'T7',
  R1: 'R1', R2: 'R2', T4_intraday: 'T4 盘中限价', takeProfit: '止盈',
  fakeRight: '假右侧', reset: '高点重置', openSummary: '开盘摘要（每交易日开盘 5 分钟后）',
  sleeveTqqq: 'TQQQ 袖仓', sleeveSoxl: 'SOXL 袖仓'
};

const SENTIMENT_LABELS = {
  'extreme fear': '极度恐惧', fear: '恐惧', neutral: '中性', greed: '贪婪', 'extreme greed': '极度贪婪'
};

function sentimentReading(value) {
  return `${Number(value.score).toFixed(1)} / 100 · ${SENTIMENT_LABELS[value.rating] || '—'}`;
}

let state = {
  cash: { cashUsd: 0, cashCny: 0, usdCnyRate: 7.2 },
  settings: {},
  notify: { qq: {}, targets: [], events: {} },
  evaluation: null,
  monitor: {},
  lots: [],
  tab: 'monitor'
};

function $(sel) { return document.querySelector(sel); }
function toast(type, msg) {
  const t = window.portalToast;
  if (t && typeof t[type] === 'function') t[type](String(msg));
  else if (type === 'error') console.error(msg);
}

async function api(path, opts = {}) {
  const res = await fetch('./api' + path, {
    method: opts.method || 'GET',
    headers: opts.body ? { 'Content-Type': 'application/json' } : undefined,
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatDateTime(value, fallback = '—') {
  if (value == null || value === '') return fallback;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleString('sv-SE') : fallback;
}

function fmtCny(n) {
  if (!Number.isFinite(Number(n))) return '—';
  return `¥${Number(n).toLocaleString('zh-CN', { maximumFractionDigits: 2 })}`;
}

function fmtUsd(n) {
  if (!Number.isFinite(Number(n))) return '—';
  return Number(n).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
}

function fmtPrice(value) {
  return value != null && Number.isFinite(Number(value)) ? Number(value).toFixed(3) : '—';
}

function fmtPctB(pctB) {
  const pct = (Number(pctB) || 0) * 100;
  const rounded = Math.round(pct * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

const MONEY_MASK = '••••••';

function canViewLotMoney() {
  if (!isPortalMode()) return true;
  return can('lots') || can('lots-edit', 'edit');
}

function maskMoney(html) {
  return canViewLotMoney() ? html : `<span class="sm-mask">${MONEY_MASK}</span>`;
}

function maskMoneyText(text) {
  return canViewLotMoney() ? text : MONEY_MASK;
}

function fmtPct(n, digits = 2) {
  if (n == null || n === '') return '—';
  if (!Number.isFinite(Number(n))) return '—';
  const v = Number(n);
  const sign = v > 0 ? '+' : '';
  return `${sign}${v.toFixed(digits)}%`;
}

function fmtFxHint(cash) {
  if (!cash?.fxUpdatedAt) return '打开页面或刷新行情时自动更新';
  const src = cash.fxSource === 'manual' ? '手动' : (cash.fxSource || '自动');
  const ts = Date.parse(cash.fxUpdatedAt);
  if (!Number.isFinite(ts)) return `${src}更新`;
  const mins = Math.max(1, Math.round((Date.now() - ts) / 60000));
  if (mins < 60) return `${src} · ${mins} 分钟前`;
  const hours = Math.round(mins / 60);
  if (hours < 48) return `${src} · ${hours} 小时前`;
  const days = Math.round(hours / 24);
  return `${src} · ${days} 天前`;
}

function pctClass(n) {
  if (!Number.isFinite(Number(n))) return '';
  return Number(n) >= 0 ? 'up' : 'down';
}

function holdingsHref() {
  if (location.pathname.includes('/stock-manage')) return '/stock-manage/';
  return 'http://127.0.0.1:5000/';
}

function quantHref() {
  if (location.pathname.includes('/stock-manage')) return '/stock-manage/quant/';
  return 'http://127.0.0.1:5000/quant/';
}

function backtestHref() {
  if (location.pathname.includes('/stock-manage')) return '/stock-manage/backtest/';
  return 'http://127.0.0.1:5000/backtest/';
}

function dipHref(tab) {
  const underPortal = location.pathname.includes('/stock-manage/dip');
  const base = underPortal ? '/stock-manage/dip/' : './';
  return tab === 'qq' ? `${base}?tab=qq` : base;
}

function currentTab() {
  const q = new URLSearchParams(location.search).get('tab');
  return q === 'qq' ? 'qq' : 'monitor';
}

function renderTabs() {
  const tab = currentTab();
  const showMonitor = can('tab-monitor');
  const showQq = can('tab-qq');
  let tabsHtml = `<a class="sm-feature-tab" href="${holdingsHref()}">持仓</a>`;
  if (showMonitor) {
    tabsHtml += `<a class="sm-feature-tab ${tab === 'monitor' ? 'active' : ''}" href="${dipHref('monitor')}">抄底监控</a>`;
  }
  if (canStock('tab-quant')) {
    tabsHtml += `<a class="sm-feature-tab" href="${quantHref()}">量化分析</a>`;
  }
  if (canStock('tab-backtest')) {
    tabsHtml += `<a class="sm-feature-tab" href="${backtestHref()}">回测计算器</a>`;
  }
  $('#feature-tabs').innerHTML = tabsHtml;
  if (!showMonitor && !showQq) {
    $('#panel-monitor').hidden = true;
    $('#panel-qq').hidden = true;
    const line = $('#error-line');
    if (line) {
      line.hidden = false;
      line.textContent = '无权访问抄底监控，请联系管理员在权限管理中分配 Tab 权限。';
    }
    return;
  }
  if (tab === 'qq' || (!showMonitor && showQq)) {
    location.replace('/notifications/#business-stock');
    return;
  }
  if (tab === 'qq' && !showQq && showMonitor) {
    location.replace(dipHref('monitor'));
    return;
  }
  $('#panel-monitor').hidden = tab !== 'monitor' || !showMonitor;
  $('#panel-qq').hidden = tab !== 'qq' || !showQq;
  state.tab = tab;
  document.title = tab === 'qq' ? 'QQ 提醒' : '抄底监控';
}

function applyPermissions() {
  if (!isPortalMode()) return;

  const cashEditable = canViewLotMoney() && can('cash', 'edit');
  ['cash-usd', 'cash-cny', 'cash-fx'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.readOnly = id !== 'cash-fx' || !cashEditable;
  });
  const fxBtn = $('#btn-fx');
  if (fxBtn) fxBtn.hidden = !cashEditable;

  $('#btn-refresh')?.toggleAttribute('hidden', !can('refresh', 'edit'));
  $('#btn-monitor-toggle')?.toggleAttribute('hidden', !can('monitor-control', 'edit'));
  document.querySelectorAll('[data-doc]').forEach((el) => {
    el.toggleAttribute('hidden', !can('docs'));
  });

  if (!can('buy-preview') || !canViewLotMoney()) {
    $('#primary-actions')?.replaceChildren();
  }

  const canEditLots = can('lots-edit', 'edit');
  $('#btn-add-lot')?.classList.toggle('hidden', !canEditLots);
  // 仓位表始终可进；无查看权限时数字脱敏（见 renderLots）
  document.querySelectorAll('[data-perm-panel="lots"]').forEach((el) => {
    el.classList.remove('hidden');
    el.hidden = false;
  });

  const canViewActions = can('actions') || can('actions-note', 'edit');
  document.querySelectorAll('[data-perm-panel="actions"]').forEach((el) => {
    el.classList.toggle('hidden', !canViewActions);
    el.hidden = !canViewActions;
  });
  $('#btn-add-note')?.classList.toggle('hidden', !can('actions-note', 'edit'));
  if (!canViewActions) $('#action-list')?.replaceChildren();

  ['opt-vboost', 'opt-soxl', 'opt-spy'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.disabled = !can('settings', 'edit');
  });

  if ($('#panel-qq') && !$('#panel-qq').hidden) {
    $('#btn-save-qq')?.toggleAttribute('hidden', !can('qq-save', 'edit'));
    $('#btn-test-qq')?.toggleAttribute('hidden', !can('qq-test', 'edit'));
    $('#btn-qq-start')?.toggleAttribute('hidden', !can('qq-monitor', 'edit'));
    $('#btn-qq-stop')?.toggleAttribute('hidden', !can('qq-monitor', 'edit'));
    const qqReadonly = !can('qq-save', 'edit');
    ['qq-enabled', 'auto-start', 'qq-url', 'qq-token', 'interval-sec'].forEach((id) => {
      const el = document.getElementById(id);
      if (!el) return;
      if (el.type === 'checkbox') el.disabled = qqReadonly;
      else el.readOnly = qqReadonly;
    });
    $('#btn-add-target')?.toggleAttribute('hidden', qqReadonly);
    $('#qq-targets')?.querySelectorAll('[data-remove-target]').forEach((el) => {
      el.toggleAttribute('hidden', qqReadonly);
    });
    $('#event-checks')?.querySelectorAll('input').forEach((el) => {
      el.disabled = qqReadonly;
    });
  }
}

function guardEdit(feature, action = 'edit') {
  if (!can(feature, action)) {
    toast('error', '无权执行此操作');
    return false;
  }
  return true;
}

function statusLabel(s) {
  return {
    confirmed: '已触发',
    intraday: '盘中触及',
    executed: '已执行',
    locked: '锁定',
    frozen: '冻结',
    void: '已作废',
    idle: '未到'
  }[s] || s || '—';
}

function applyState(data) {
  if (data.cash) state.cash = data.cash;
  if (data.settings) state.settings = data.settings;
  if (data.notify) state.notify = data.notify;
  if (data.evaluation) state.evaluation = data.evaluation;
  if (data.monitor) state.monitor = data.monitor;
  if (data.actions) actionHistory.acceptSnapshot(data.actions);
  if (data.lots) state.lots = data.lots;
  if (data.market && state.monitor) state.monitor.market = data.market;
  render();
}

function renderMarket() {
  const m = state.monitor?.market || {};
  const pill = $('#market-pill');
  pill.textContent = `${m.label || '—'} · ${m.clock || ''} ET`;
  pill.classList.toggle('open', !!m.rth);
  const running = !!state.monitor?.running;
  $('#btn-monitor-toggle').textContent = running ? '停止监听' : '开始监听';
  const err = state.evaluation?.quoteErrors;
  const line = $('#error-line');
  if (err && Object.keys(err).length) {
    line.hidden = false;
    line.textContent = Object.entries(err).map(([k, v]) => `${k}: ${v}`).join('；');
  } else if (state.monitor?.lastError && typeof state.monitor.lastError === 'string') {
    line.hidden = false;
    line.textContent = state.monitor.lastError;
  } else {
    line.hidden = true;
  }
  $('#monitor-hint').textContent = running
    ? `监听中 · 已检查 ${state.monitor.checks || 0} 次。现金与持仓账本共享，执行登记会同步扣款。`
    : '规则来自 QQQ 抄底手册。不是投资建议。可点「手册速查」或「操作手册」预览完整文档。';
}

function renderAmmo() {
  const active = document.activeElement;
  // Update the readonly cash fields even while the user is editing FX.
  if ($('#cash-usd')) $('#cash-usd').value = state.cash.strategyCashUsd ?? 0;
  if ($('#cash-cny')) $('#cash-cny').value = state.cash.strategyCashCny ?? 0;
  if (active?.id === 'cash-fx') return;
  const ev = state.evaluation;
  const c = state.cash;
  const B = ev?.B ?? 0;
  const bags = ev?.bags;
  const rem = ev?.remaining;
  const vxnQuote = ev?.vxnQuote;
  const vxnSource = { cboe: 'Cboe', fred: 'FRED', yahoo: 'Yahoo' }[vxnQuote?.source];
  const sentiment = ev?.sentiment;
  const showMoney = can('cash');
  const cashUsdField = showMoney
    ? `<input type="number" readonly id="cash-usd" value="${c.strategyCashUsd ?? 0}" aria-label="抄底美元现金">`
    : `<div class="value sm-mask">${MONEY_MASK}</div>`;
  const cashCnyField = showMoney
    ? `<input type="number" readonly id="cash-cny" value="${c.strategyCashCny ?? 0}" aria-label="抄底人民币现金">`
    : `<div class="value sm-mask">${MONEY_MASK}</div>`;
  $('#ammo-cards').innerHTML = `
    <div class="sm-summary-card"><div class="label">抄底美元现金</div>
      ${cashUsdField}<div class="hint">专用资金池可用余额，约2秒同步</div></div>
    <div class="sm-summary-card"><div class="label">抄底人民币现金</div>
      ${cashCnyField}<div class="hint">专用资金池可用余额，账户管理中划拨／释放</div></div>
    <div class="sm-summary-card"><div class="label">USD/CNY 汇率</div>
      <input type="number" step="0.0001" id="cash-fx" value="${c.usdCnyRate ?? 7.2}">
      <div class="hint" id="fx-hint">${escapeHtml(fmtFxHint(c))}</div>
      <button type="button" class="btn link" id="btn-fx">立即刷新汇率</button></div>
    <div class="sm-summary-card"><div class="label">本轮预算 B₀</div><div class="value">${maskMoney(fmtUsd(B))}</div>
      <div class="hint">${ev?.budgetLocked ? '已触发／已有计划，预算已锁定' : '尚未触发，预算随专用资金更新'}</div>
      <div class="hint">专用可用：${maskMoneyText(fmtUsd(c.strategyCashUsd ?? 0))} / ${maskMoneyText(fmtCny(c.strategyCashCny ?? 0))}；账户管理中划拨，不重复增加资产</div>
      ${(c.strategyFunds || []).some((f) => f.deficit > 0) ? '<div class="hint">存在策略资金缺口：受影响账户暂停执行，请核对外部成交或释放预留。</div>' : ''}
      <div class="hint">${state.settings.variant === 'vBoost' ? 'V 型加强 55/20/25' : '默认 40/30/30'}</div></div>
    <div class="sm-summary-card"><div class="label">实际专用可用（美元等价）</div><div class="value">${maskMoney(fmtUsd(ev?.availableCash))}</div>
      <div class="hint">总预算余额 ${maskMoneyText(fmtUsd(ev?.budgetRemaining))} · 资金缺口 ${maskMoneyText(fmtUsd(ev?.fundingGap))}</div>
      <div class="hint">预算额度不等于现金；各袋不各自占有一份可用余额</div></div>
    <div class="sm-summary-card"><div class="label">左侧预算余额</div><div class="value">${maskMoney(fmtUsd(rem?.left))}</div>
      <div class="hint">预算上限 ${maskMoneyText(fmtUsd(bags?.left))}，非独立现金</div></div>
    <div class="sm-summary-card"><div class="label">危机预算余额</div><div class="value">${maskMoney(fmtUsd(rem?.crisis))}</div>
      <div class="hint">预算上限 ${maskMoneyText(fmtUsd(bags?.crisis))}，非独立现金</div></div>
    <div class="sm-summary-card"><div class="label">右侧预算余额</div><div class="value">${maskMoney(fmtUsd(rem?.right))}</div>
      <div class="hint">预算上限 ${maskMoneyText(fmtUsd(bags?.right))}，非独立现金</div></div>
    <div class="sm-summary-card"><div class="label">VXN</div>
      <div class="value">${ev?.vxnStale && Number(vxnQuote?.price) > 0 ? Number(vxnQuote.price).toFixed(2) : ev?.vxn != null ? ev.vxn.toFixed(2) : '—'}</div>
      ${ev?.vxnStale ? '<div class="hint">最新收盘值待更新 · 旧值仅供参考</div>' : ''}
      <div class="hint">${ev?.vxn == null ? '期权门槛暂停判定' : `T2≥25 ${ev.vxnGates?.t2?.ok ? '过' : '未过'} · T3≥32 ${ev.vxnGates?.t3?.ok ? '过' : '未过'}`}${vxnQuote?.asOf ? ` · ${escapeHtml(vxnSource || '')} 收盘 ${escapeHtml(vxnQuote.asOf)}` : ''}</div></div>
    <div class="sm-summary-card" id="market-sentiment-card"><div class="label">恐惧与贪婪指数</div>
      <div class="value">${sentiment ? escapeHtml(sentimentReading(sentiment)) : '—'}</div>
      <div class="hint">${sentiment ? `${escapeHtml(sentiment.asOf)} · CNN 公开归档${sentiment.stale ? ' · 数据待更新' : ''}` : '暂无可用数据'}</div>
      <div class="hint">${Number.isFinite(sentiment?.change5) ? `较 5 期前 ${sentiment.change5 > 0 ? '+' : ''}${sentiment.change5.toFixed(1)} 点 · ` : ''}仅供观察</div></div>
    <div class="sm-summary-card"><div class="label">规则</div>
      <label class="hint"><input type="checkbox" id="opt-vboost" ${state.settings.variant === 'vBoost' ? 'checked' : ''}> V 型加强 55/20/25</label>
      <label class="hint"><input type="checkbox" id="opt-soxl" ${state.settings.soxlEnabled ? 'checked' : ''}> 启用 SOXL 芯片观点（−70%／−90%）</label>
      <label class="hint"><input type="checkbox" id="opt-spy" ${state.settings.showSpy !== false ? 'checked' : ''}> 显示 SPY</label></div>
  `;
  bindCash();
}

function bindCash() {
  const save = async () => {
    if (!canViewLotMoney()) {
      toast('error', '无权查看弹药现金');
      return;
    }
    if (!can('cash', 'edit')) {
      toast('error', '无权修改弹药现金');
      return;
    }
    try {
      const data = await api('/cash', {
        method: 'PUT',
        body: {
          usdCnyRate: Number($('#cash-fx')?.value)
        }
      });
      applyState(data);
      toast('success', '汇率已保存，专用现金由资金池同步');
    } catch (e) { toast('error', e.message); }
  };
  ['cash-fx'].forEach((id) => {
    const el = document.getElementById(id);
    if (!el || el.dataset.bound) return;
    el.dataset.bound = '1';
    el.addEventListener('change', save);
  });
  const fxBtn = $('#btn-fx');
  if (fxBtn && !fxBtn.dataset.bound) {
    fxBtn.dataset.bound = '1';
    fxBtn.addEventListener('click', async () => {
      try {
        if (!canViewLotMoney() || !can('cash', 'edit')) {
          toast('error', '无权修改弹药现金');
          return;
        }
        const fx = await api('/fx');
        const data = await api('/cash', {
          method: 'PUT',
          body: {
            usdCnyRate: fx.rate,
            fxSource: fx.source,
            fxUpdatedAt: new Date().toISOString()
          }
        });
        applyState(data);
        toast('success', `汇率已更新 ${fx.rate}（${fx.source || '自动'}）`);
      } catch (e) { toast('error', e.message); }
    });
  }
  const saveSettings = async () => {
    if (!can('settings', 'edit')) {
      toast('error', '无权修改规则开关');
      return;
    }
    try {
      const data = await api('/settings', {
        method: 'PUT',
        body: {
          variant: $('#opt-vboost')?.checked ? 'vBoost' : 'default',
          soxlEnabled: !!$('#opt-soxl')?.checked,
          showSpy: $('#opt-spy') ? $('#opt-spy').checked : true
        }
      });
      applyState(data);
      toast('success', '规则已更新');
    } catch (e) { toast('error', e.message); }
  };
  ['opt-vboost', 'opt-soxl', 'opt-spy'].forEach((id) => {
    const el = document.getElementById(id);
    if (!el || el.dataset.bound) return;
    el.dataset.bound = '1';
    el.addEventListener('change', saveSettings);
  });
}

function renderPrimary() {
  const p = state.evaluation?.primary;
  const preview = state.evaluation?.buyPreview;
  const actions = $('#primary-actions');
  if (preview?.available && can('buy-preview') && canViewLotMoney()) {
    actions.innerHTML = `<button type="button" class="btn primary sm-btn-sm" id="btn-buy-preview">预览买入</button>`;
  } else {
    actions.innerHTML = '';
  }
  if (!p) {
    $('#primary-rec').innerHTML = '<p class="hint">暂无推荐。配置 API Key 后刷新行情。</p>';
    return;
  }
  const prohib = (p.prohibitions || []).map((x) => `<li>${escapeHtml(x)}</li>`).join('');
  const remainder = preview?.savedRemainder;
  const previewHint = preview?.available && canViewLotMoney() && remainder
    ? `<p class="hint">已成交约 ${fmtUsd(remainder.executedUsd)} · 计划未用余额 ${fmtUsd(remainder.remainingUsd)} + ${fmtCny(remainder.remainingCny)}。点「预览买入」查看剩余计划。</p>`
    : preview?.available && canViewLotMoney()
    ? `<p class="hint">本档预算 ${fmtUsd(preview.totalUsd)}；拟用 ${fmtUsd(preview.cashPlan?.useUsd ?? preview.totalUsd)} + ${fmtCny(preview.cashPlan?.useCny || 0)}（人民币按25%/10%溢价规则选券）。QQQ ${preview.spot?.toFixed(3) ?? '—'} · 159509 ${preview.proxyPrice != null ? preview.proxyPrice.toFixed(3) : '—'}。点「预览买入」查看拆单。</p>`
    : (preview?.reason ? `<p class="hint">${escapeHtml(preview.reason)}</p>` : '');
  $('#primary-rec').innerHTML = `
    <h3>${escapeHtml(p.title)}</h3>
    <p>${escapeHtml(p.body)}</p>
    ${previewHint}
    ${prohib ? `<ul>${prohib}</ul>` : ''}
  `;
}

function legRow(leg) {
  if (leg.kind === 'equity') {
    const isCny = leg.currency === 'CNY';
    const budget = isCny
      ? `${fmtCny(leg.cny)}（≈${fmtUsd(leg.usd)}）`
      : fmtUsd(leg.usd);
    const qty = `${leg.shares} 股 @ ${leg.price != null ? leg.price.toFixed(3) : '—'}`;
    const ref = isCny
      ? (leg.estCny != null ? `≈ ${fmtCny(leg.estCny)}` : '—')
      : `≈ ${fmtUsd(leg.estUsd)}`;
    return `<tr>
      <td>正股${isCny ? '·CNY' : '·USD'}</td>
      <td>${escapeHtml(leg.symbol)}</td>
      <td>${leg.routeBlocked ? '保留预算' : '买入'}</td>
      <td>${leg.pct}%</td>
      <td>${budget}</td>
      <td>${leg.routeBlocked ? '0 股（待条件满足）' : qty}</td>
      <td>${ref}</td>
      <td>${escapeHtml(leg.note || '')}</td>
    </tr>`;
  }
  const carry = leg.carryInfo ? `<div class="hint">${escapeHtml(leg.carryInfo)}</div>` : '';
  if (leg.skipped) {
    const reference = leg.referenceContract;
    const cost = leg.minimumCost != null ? `最低一张 ${fmtUsd(leg.minimumCost)}（手续费另计）` : '报价不可用';
    const contract = reference ? `${escapeHtml(reference.ticker)}<div class="hint">${escapeHtml(reference.expiry)} · ${fmtPrice(reference.strike)} Call</div>` : '暂不推荐';
    const price = reference ? `卖价 ${fmtUsd(reference.ask)} × 100 · ${cost}` : cost;
    return `<tr><td>Call·USD</td><td>${contract}</td><td>跳过</td><td>${leg.pct}%</td><td>${fmtUsd(leg.usd)}（保留）</td><td>0 张</td><td>${price}</td><td>${escapeHtml(leg.reason)}${carry}</td></tr>`;
  }
  return `<tr>
    <td>Call·USD</td>
    <td>${escapeHtml(leg.occSymbol || leg.symbol)}</td>
    <td>买入</td>
    <td>${leg.pct}%</td>
    <td>${fmtUsd(leg.usd)}</td>
    <td>${leg.shares ?? 0} 张 · ${fmtPrice(leg.strike)} / ${escapeHtml(leg.expiry || '—')}</td>
    <td>${leg.otmPct != null ? leg.otmPct.toFixed(1) + '% 虚值' : '—'} · 卖价 ${fmtPrice(leg.price)} × 100 = ${fmtUsd(leg.oneContractCost)} / 张（手续费另计）</td>
    <td>${escapeHtml(leg.note || '')}${carry}</td>
  </tr>`;
}

function openBuyPreview() {
  if (!guardEdit('buy-preview', 'view')) return;
  if (!canViewLotMoney()) {
    toast('error', '无权查看仓位金额');
    return;
  }
  const preview = state.evaluation?.buyPreview;
  if (!preview?.available) {
    toast('error', preview?.reason || '当前无法预览买入');
    return;
  }
  const notes = (preview.notes || []).map((n) => `<li>${escapeHtml(n)}</li>`).join('');
  const checklist = (preview.checklist || []).map((n) => `<li>${escapeHtml(n)}</li>`).join('');
  const prohib = (preview.prohibitions || []).map((n) => `<li>${escapeHtml(n)}</li>`).join('');
  const legs = (preview.legs || []).map(legRow).join('');
  const summary = [
    preview.title,
    preview.savedRemainder ? `未用余额 ${fmtUsd(preview.savedRemainder.remainingUsd)} / ${fmtCny(preview.savedRemainder.remainingCny)}` : `预算 ${fmtUsd(preview.totalUsd)}`,
    `USD ${fmtUsd(preview.cashPlan?.useUsd ?? 0)} / CNY ${fmtCny(preview.cashPlan?.useCny || 0)}`,
    `QQQ ${preview.spot?.toFixed(3) ?? '—'}`,
    preview.pendingClose ? (preview.equityMarket ? '正股已触价 · 期权待收盘确认' : '等待收盘数据或有效现价') : null
  ].filter(Boolean).join(' · ');

  openModal(`
      <h3>${escapeHtml(summary)}</h3>
      <p class="hint">${escapeHtml(preview.recommendation || '')}</p>
      ${notes ? `<ul class="sm-buy-notes">${notes}</ul>` : ''}
      <div class="sm-table-wrap">
        <table class="sm-table sm-buy-table">
          <thead>
            <tr>
              <th>类型</th><th>标的</th><th>方向</th><th>占比</th><th>预算</th><th>数量/合约</th><th>参考</th><th>说明</th>
            </tr>
          </thead>
          <tbody>${legs}</tbody>
        </table>
      </div>
      ${checklist ? `<h4>下单前核对</h4><ul class="sm-buy-checklist">${checklist}</ul>` : ''}
      ${prohib ? `<h4>禁令</h4><ul>${prohib}</ul>` : ''}
      <p class="hint">期权张数需按实际买卖价重算；有效期权链会填入 OCC 代码。指示或延迟报价仅供参考，下单前须复核券商实时买卖盘、费用和交割单位。标记已执行会按填写金额扣减美元/人民币现金。</p>
      <div class="sm-modal-actions">
        <button type="button" class="btn ghost" id="btn-copy-buy">复制清单</button>
        ${can('tier-exec', 'edit') && (state.evaluation?.round?.executionPlans?.[preview.tier] || (preview.pendingClose && preview.equityMarket && canStock('dip-spend', 'edit')))
          ? `<button type="button" class="btn ghost" data-exec-preview="${escapeHtml(preview.tier)}">${state.evaluation?.round?.executionPlans?.[preview.tier] ? '查看成交计划' : '建立正股计划'}</button>` : ''}
        <button type="button" class="btn primary" data-close>关闭</button>
      </div>
  `, 'sm-modal--buy');

  $('#btn-copy-buy')?.addEventListener('click', async () => {
    const lines = [
      summary,
      '',
      ...(preview.legs || []).map((leg) => {
        if (leg.kind === 'equity') {
          if (leg.currency === 'CNY') {
            return `${leg.symbol} 正股·CNY 买入 ${leg.shares}股 预算${fmtCny(leg.cny)}≈${fmtUsd(leg.usd)} @${leg.price?.toFixed(3)}`;
          }
          return `${leg.symbol} 正股·USD 买入 ${leg.shares}股 预算${fmtUsd(leg.usd)} @${leg.price?.toFixed(3)}`;
        }
        if (leg.skipped) {
          const ref = leg.referenceContract;
          return `Call 跳过：${leg.reason}；保留预算${fmtUsd(leg.usd)}${ref ? `；参考 ${ref.ticker}，卖价 ${fmtUsd(ref.ask)}，一张 ${fmtUsd(leg.minimumCost)}` : ''}`;
        }
        return `${leg.occSymbol || leg.symbol} Call·USD 买入 ${leg.shares}张 卖价${fmtPrice(leg.price)} 一张${fmtUsd(leg.oneContractCost)}（手续费另计） 预算${fmtUsd(leg.usd)} K${fmtPrice(leg.strike)} 到期${leg.expiry}`;
      }),
      '',
      '核对:',
      ...(preview.checklist || [])
    ];
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      toast('success', '已复制买入清单');
    } catch {
      toast('error', '复制失败');
    }
  });

  const execBtn = document.querySelector('[data-exec-preview]');
  execBtn?.addEventListener('click', () => {
    const tierId = execBtn.getAttribute('data-exec-preview');
    $('#modal-root').innerHTML = '';
    void openExecModal(tierId);
  });
}

async function openExecModal(tierId) {
  if (!guardEdit('tier-exec')) return;
  if (!state.evaluation?.round?.executionPlans?.[tierId]) {
    try {
      const data = await api('/actions', { method: 'POST', body: { type: 'execute', operation: 'create', tier: tierId } });
      applyState(data);
    } catch (error) { toast('error', error.message); return; }
  }
  const plan = state.evaluation?.round?.executionPlans?.[tierId];
  if (plan && !plan.cancelled && !plan.inFlight && canStock('dip-spend', 'edit')
    && plan.legs.some((leg) => leg.currency === 'CNY' && !leg.complete && leg.cny > (leg.spent || 0))) {
    try {
      const data = await api('/actions', { method: 'POST', body: { type: 'execute', operation: 'sync-cny', tier: tierId, planId: plan.id } });
      applyState(data);
    } catch (error) { toast('error', `计划同步失败：${error.message}`); return; }
  }
  openPlanFillModal(tierId);
}

function openPlanFillModal(tierId) {
  const plan = state.evaluation?.round?.executionPlans?.[tierId];
  if (!plan) { toast('error', '当前没有成交计划，请核对最新行情和市场状态'); return; }
  const tier = state.evaluation?.tiers?.find((row) => row.id === tierId);
  const waitingClose = tier?.pendingClose || state.evaluation?.closeDataPending;
  const requestId = crypto.randomUUID();
  openModal(`
    <h3>${escapeHtml(tierId)} ${plan.intradayEquity ? '盘中正股计划与' : '分腿'}实际成交登记</h3>
    <p class="hint">当前计划预算 ${maskMoney(fmtUsd(plan.totalUsd))}（含期权预算顺延调整）。</p>
    <p class="hint">${escapeHtml(state.evaluation?.cnMarket?.label || '等待A股交易时段')}。这里只补记券商实际成交，不自动下单。未填写数量的交易腿保持待执行。</p>
    <p class="hint">不设固定截止时间；当前策略条件仍满足时可继续分批成交。仍须在对应市场交易时段登记真实成交；取消不撤销已成交持仓。</p>
    ${waitingClose ? '<p class="hint">期权待收盘确认。盘中正股须在对应市场开盘、现价仍达标时登记；人民币标的须复核当前价格、参考溢价和停牌状态。已成交但超出策略条件的交易可在持仓页如实补记。</p>' : ''}
    <p class="hint" id="fill-quote-status">正在获取各腿最新报价并估算数量；预填值不是实际成交，请核对后手动修改。本次仅登记所选资金池同币种的交易腿。</p>
    <label class="field">实际成交时间（本机时区）<input id="fill-time" type="datetime-local" step="1"></label>
    <label class="field">本次成交所属抄底资金池<select id="fill-account"><option value="">请选择同币种证券账户</option>${(state.cash?.strategyFunds || []).map((f) => `<option value="${escapeHtml(f.accountId)}">${escapeHtml(f.name)} · ${f.currency} · 策略可用 ${maskMoneyText(String(f.strategyAvailable))} · 缺口 ${maskMoneyText(String(f.deficit))}</option>`).join('')}</select></label>
    ${plan.legs.filter((leg) => !leg.routingReplaced || leg.spent > 0).map((leg) => `<fieldset data-fill-leg="${leg.id}" data-currency="${escapeHtml(leg.currency)}" ${leg.complete || leg.pendingOption || plan.cancelled
      || (waitingClose && (leg.kind === 'call' || tier?.equityMarket !== (leg.currency === 'CNY' ? 'CN' : 'US'))) ? 'disabled' : ''}>
      <legend>${escapeHtml(leg.occSymbol || leg.symbol)} · ${leg.budgetCarryOut ? '已顺延' : leg.complete ? '已完成' : leg.spent > 0 ? '部分成交' : '待执行'} · ${escapeHtml(leg.currency)} 已用 ${maskMoneyText(String(leg.spent))} · 按当前策略条件复核</legend>
      ${leg.budgetCarryOut ? `<p class="hint">已将 ${maskMoney(fmtUsd(leg.budgetCarryOut.usd))} 顺延到 ${escapeHtml(leg.budgetCarryOut.tier)} 的同类期权。</p>` : ''}
      ${leg.budgetCarryIns?.length ? `<p class="hint">合并后期权预算 ${maskMoney(fmtUsd(leg.usd))}，含 ${leg.budgetCarryIns.map((entry) => `${escapeHtml(entry.tier)} 顺延 ${maskMoney(fmtUsd(entry.usd))}`).join('、')}。</p>` : ''}
      <label class="field">本次实际数量（期权填张数）<input data-qty type="number" min="0" step="${['159509', '513850', '161128'].includes(leg.symbol) ? '100' : '1'}"></label>
      <label class="field">实际成交单价<input data-price type="number" min="0" step="0.001"></label>
      <label class="field">本次费用<input data-fee type="number" min="0" step="0.01" value="0"></label>
      <p class="hint" data-quote-info>${leg.pendingOption ? `期权待用预算 ${maskMoney(fmtUsd(leg.usd))}。有有效报价且不足一张时，可顺延到同袋后续符合条件的同类期权。` : ''}</p>
      <label><input data-complete type="checkbox">此腿已全部完成（不再补单）</label>
    </fieldset>`).join('')}
    <p class="hint">打开计划时自动按25%/10%溢价规则同步未成交的人民币标的。行情或净值缺失时保留原计划及预算，等待有效数据。</p>
    <label><input id="fill-review" type="checkbox">已复核当前信号、人民币标的最新报价/停牌/参考溢价及真实成交；不使用昨夜估价</label>
    <div class="sm-modal-actions"><button class="btn ghost" data-close>关闭</button>
      <button class="btn ghost" id="plan-cancel">取消剩余计划</button>
      ${can('cny-routing', 'edit') && canStock('dip-spend', 'edit') && !plan.cancelled ? '<button class="btn ghost" id="plan-refresh-cny">更新未成交人民币标的</button>' : ''}
      <button class="btn primary" id="fill-save" ${canStock('dip-spend', 'edit') ? '' : 'hidden'}>登记本次成交</button></div>`, 'sm-modal--plan');
  const modal = $('#fill-quote-status').closest('.sm-modal') || $('#fill-quote-status').parentElement;
  const rows = [...modal.querySelectorAll('[data-fill-leg]')];
  const recalcQuantity = (row) => {
    const leg = plan.legs.find((item) => item.id === row.dataset.fillLeg);
    const qty = row.querySelector('[data-qty]');
    if (qty.dataset.dirty) return;
    const price = Number(row.querySelector('[data-price]').value);
    const fee = Number(row.querySelector('[data-fee]').value || 0);
    const budget = Math.max(0, Number(leg.currency === 'CNY' ? leg.cny : leg.usd) - Number(leg.spent || 0) - fee);
    const lot = ['159509', '513850', '161128'].includes(leg.symbol) ? 100 : 1;
    const multiplier = leg.kind === 'call' ? 100 : 1;
    qty.value = price > 0 ? Math.max(0, Math.floor(budget / (price * multiplier * lot) + 1e-10) * lot) : '';
  };
  for (const row of rows) {
    row.querySelector('[data-qty]').addEventListener('input', (event) => { event.target.dataset.dirty = '1'; });
    row.querySelector('[data-price]').addEventListener('input', (event) => { event.target.dataset.dirty = '1'; recalcQuantity(row); });
    row.querySelector('[data-fee]').addEventListener('input', () => recalcQuantity(row));
  }
  void api(`/execution-plans/${encodeURIComponent(tierId)}/defaults`).then((data) => {
    if (!modal.isConnected || data.planId !== plan.id) return;
    for (const quote of data.legs || []) {
      const row = rows.find((item) => item.dataset.fillLeg === quote.legId);
      if (!row || row.disabled) continue;
      row.querySelector('[data-quote-info]').textContent = quote.error || `${quote.warning || ''}${quote.oneContractCost != null ? ` 一张成本 ${fmtUsd(quote.oneContractCost)}（报价 × 100，手续费另计）。` : ''}来源 ${quote.source}；报价时间 ${formatDateTime(quote.asOf, '接口未提供')}；获取时间 ${formatDateTime(quote.fetchedAt)}。休市或延迟报价仅供估算；数量按剩余预算计算，不含后续费用。`;
      const price = row.querySelector('[data-price]');
      if (!quote.error && !price.dataset.dirty) price.value = quote.price;
      if (!quote.error) recalcQuantity(row);
    }
    modal.querySelector('#fill-quote-status').textContent = '报价加载完成，预填仅供估算，可手动修改。登记前须复核真实成交；本次只提交所选资金池同币种交易腿。';
  }).catch((error) => {
    if (modal.isConnected) modal.querySelector('#fill-quote-status').textContent = `报价预填失败：${error.message}。可手动填写。`;
  });
  $('#fill-save').addEventListener('click', async () => {
    const button = $('#fill-save');
    button.disabled = true;
    try {
      const fund = (state.cash?.strategyFunds || []).find((item) => item.accountId === $('#fill-account').value);
      if (!fund) throw new Error('请选择本次成交所属抄底资金池');
      const fills = rows.filter((row) => !row.disabled && row.dataset.currency === fund.currency && Number(row.querySelector('[data-qty]').value) > 0)
        .map((row) => ({ legId: row.dataset.fillLeg, shares: Number(row.querySelector('[data-qty]').value),
          price: Number(row.querySelector('[data-price]').value), commission: Number(row.querySelector('[data-fee]').value),
          complete: row.querySelector('[data-complete]').checked }));
      const date = new Date($('#fill-time').value);
      if (!Number.isFinite(date.getTime())) throw new Error('请填写实际成交时间');
      const data = await api('/actions', { method: 'POST', body: { type: 'execute', tier: tierId,
        planId: plan.id, requestId, fills, accountId: $('#fill-account').value, reviewed: $('#fill-review').checked, filledAt: date.toISOString(),
        message: `登记 ${tierId} 分腿实际成交` } });
      $('#modal-root').innerHTML = '';
      applyState(data);
      await actionHistory.load();
    } catch (error) { toast('error', error.message); button.disabled = false; }
  });
  $('#plan-cancel').addEventListener('click', async () => {
    try {
      const data = await api('/actions', { method: 'POST', body: { type: 'execute', operation: 'cancel', tier: tierId, planId: plan.id } });
      $('#modal-root').innerHTML = ''; applyState(data);
    } catch (error) { toast('error', error.message); }
  });
  $('#plan-refresh-cny')?.addEventListener('click', async (event) => {
    event.target.disabled = true;
    try {
      const data = await api('/actions', { method: 'POST', body: { type: 'execute', operation: 'refresh-cny', tier: tierId, planId: plan.id } });
      $('#modal-root').innerHTML = ''; applyState(data);
      openPlanFillModal(tierId);
    } catch (error) { toast('error', error.message); event.target.disabled = false; }
  });
}

function planLabel(plan) {
  if (plan.cancelled) return '已取消';
  if (plan.legs.every((leg) => leg.complete)) return '已完成';
  return `${plan.legs.some((leg) => leg.spent > 0) ? '部分成交' : '待执行'} · ${state.evaluation?.cnMarket?.label || ''}`;
}

function sleeveBySymbol(symbol) {
  return (state.evaluation?.sleeves || []).find((s) => s.symbol === symbol) || null;
}

function nextLevelHint(label, stats) {
  if (['159509', '513850', '161128'].includes(label)) {
    return `${stats?.H ? `自身 H ${stats.H.toFixed(3)}（近60根日线）` : '自身 H — · 历史行情不可用'} · 梯度按 QQQ 触发`;
  }
  if (!stats?.H) return '—';
  const H = stats.H;
  const hTxt = `H ${H.toFixed(3)}`;
  if (label === 'QQQ') {
    const next = stats.triggers?.T1;
    return `${hTxt} · T1(−8%) ${fmtPrice(next)}`;
  }
  if (label === 'SPY') {
    return `${hTxt} · 非独立梯子（最多可作 QQQ T1 的 20% 降波）`;
  }
  if (label === 'TQQQ') {
    const sleeve = sleeveBySymbol('TQQQ');
    const t35 = sleeve?.trigger35 ?? roundPriceClient(H * 0.65);
    const t50 = sleeve?.trigger50 ?? roundPriceClient(H * 0.5);
    const dd = stats.drawdownLive;
    if (dd != null && dd <= -50) return `${hTxt} · 袖仓已到 −50%（上限档 ${fmtPrice(t50)}）`;
    if (dd != null && dd <= -35) return `${hTxt} · 下一袖仓 −50% ${fmtPrice(t50)}`;
    return `${hTxt} · 下一袖仓 −35% ${fmtPrice(t35)}`;
  }
  if (label === 'SOXL') {
    const sleeve = sleeveBySymbol('SOXL');
    const t70 = sleeve?.trigger70 ?? roundPriceClient(H * 0.3);
    const t90 = sleeve?.trigger90 ?? roundPriceClient(H * 0.1);
    const dd = stats.drawdownLive;
    if (!state.settings?.soxlEnabled) return `${hTxt} · 芯片观点未开`;
    if (dd != null && dd <= -90) return `${hTxt} · 袖仓已到 −90% 上限档（${fmtPrice(t90)}）`;
    if (dd != null && dd <= -70) return `${hTxt} · 已到开始档 −70% ${fmtPrice(t70)}；下一袖仓 −90% ${fmtPrice(t90)}`;
    return `${hTxt} · 下一袖仓 −70% ${fmtPrice(t70)}；上限档 −90% ${fmtPrice(t90)}`;
  }
  return hTxt;
}

function roundPriceClient(n) {
  return Math.round((Number(n) || 0) * 1000) / 1000;
}

function symbolRow(label, stats) {
  if (!stats) return '';
  return `<tr>
    <td>${label}</td>
    <td>${stats.price != null ? stats.price.toFixed(3) : '—'}</td>
    <td class="${pctClass(stats.changePercent)}">${fmtPct(stats.changePercent)}</td>
    <td class="${pctClass(stats.drawdownLive)}">${fmtPct(stats.drawdownLive)}</td>
    <td>${nextLevelHint(label, stats)}${stats.premiumStatus ? `<div class="hint">${stats.premiumStatus.valid ? `参考溢价 ${stats.premiumStatus.premium.toFixed(2)}% · 净值日期 ${escapeHtml(stats.premiumStatus.navDate)}` : escapeHtml(stats.premiumStatus.reason)} · 非实时IOPV</div>` : ''}</td>
  </tr>`;
}

function renderSymbols() {
  const ev = state.evaluation || {};
  const rows = [symbolRow('QQQ', ev.qqq)];
  if (state.settings?.showSpy !== false) rows.push(symbolRow('SPY', ev.spy));
  if (ev.cnyFundStats) {
    for (const s of ['159509', '513850', '161128']) rows.push(symbolRow(s, ev.cnyFundStats[s]));
  } else if (ev.cnyProxy) rows.push(symbolRow('159509', ev.cnyProxy));
  rows.push(symbolRow('TQQQ', ev.tqqq));
  if (state.settings?.soxlEnabled) rows.push(symbolRow('SOXL', ev.soxl));
  $('#symbol-table tbody').innerHTML = rows.join('');
  const leaps = ev.leaps;
  const contracts = (ev.suggestedContracts || []).slice(0, 6)
    .map((c) => `${c.expiry} ${fmtPrice(c.strike)}C`).join(' · ');
  const expiries = [...new Set((ev.suggestedContracts || []).map((c) => c.expiry).filter(Boolean))].sort();
  const window = leaps?.expiryWindow;
  const range = window?.from && window?.to ? `${window.from}–${window.to}` : '—';
  const listed = expiries.length ? `行情链返回到期日：${expiries.join(' / ')}` : '暂未取得期限内合约报价';
  $('#leap-hint').textContent = leaps?.medium
    ? `中虚值行权价约 ${fmtPrice(leaps.medium.low)}–${fmtPrice(leaps.medium.high)}；期限筛选 12–21 个月（${range}），只从行情链实际挂牌合约中选。${listed}${contracts ? `。报价参考：${contracts}` : ''}`
    : '';
}

function bagLabel(bag) {
  return ({ left: '左侧', crisis: '危机', right: '右侧' })[bag] || bag || '—';
}

function renderTierBudget(tier, plan) {
  const original = `<div>原档预算 ${maskMoney(fmtUsd(tier.usd))}</div>`;
  if (!plan || !tier.planBalance) return `${original}<div class="hint">尚未建计划</div>`;

  const { remainingUsd, remainingCny } = tier.planBalance;
  const total = `<div><strong>未用余额 ${maskMoney(fmtUsd(remainingUsd))} + ${maskMoney(fmtCny(remainingCny))}</strong></div>`;
  const transfers = plan.legs.flatMap((leg) => [
    ...(leg.budgetCarryIns || []).map((entry) => `从 ${escapeHtml(entry.tier)} 顺延入 ${maskMoney(fmtUsd(entry.usd))}`),
    ...(leg.budgetCarryOut ? [`顺延至 ${escapeHtml(leg.budgetCarryOut.tier)} ${maskMoney(fmtUsd(leg.budgetCarryOut.usd))}`] : [])
  ]);
  const callLabels = { medium: '中虚值 Call', deep: '深虚值 Call', shallow: '浅虚值 Call', 'shallow-medium': '中浅虚值 Call' };
  const legs = plan.legs.flatMap((leg) => {
    const cny = leg.currency === 'CNY';
    const format = cny ? fmtCny : fmtUsd;
    const amount = (value) => maskMoney(format(value));
    const allocated = Number(cny ? leg.cny : leg.usd) || 0;
    const spent = Number(leg.spent) || 0;
    if (allocated <= 0 && spent <= 0) return [];
    const label = leg.kind === 'call' ? callLabels[leg.otmClass] || '期权 Call' : escapeHtml(leg.symbol);
    const left = Math.max(0, Math.round((allocated - spent) * 100) / 100);
    const remainder = plan.cancelled ? '已取消' : leg.complete
      ? (left > 0 ? `已结束，余款 ${amount(left)}` : '已完成')
      : `剩 ${amount(left)}${leg.pendingOption ? '（待补买）' : ''}`;
    return [`<div class="hint">${label}：分配 ${amount(allocated)} · 已成交 ${amount(spent)} · ${remainder}</div>`];
  });
  const details = transfers.map((line) => `<div class="hint">${line}</div>`).join('');
  return `${total}${original}${details}${legs.join('')}`;
}

function renderTiers() {
  const tiers = state.evaluation?.tiers || [];
  $('#tier-table tbody').innerHTML = tiers.map((t) => {
    const action = t.recommendation || '—';
    const cond = t.triggerCondition || '—';
    const plan = state.evaluation?.round?.executionPlans?.[t.id];
    return `
    <tr class="tier-row st-row-${escapeHtml(t.status || '')}">
      <td><strong>${escapeHtml(t.id)}</strong></td>
      <td>${escapeHtml(bagLabel(t.bag))}</td>
      <td class="tier-cond" title="${escapeHtml(cond)}">${escapeHtml(cond)}</td>
      <td>${fmtPrice(t.triggerPrice)}${t.intradayPrice ? ` / 盘中 ${fmtPrice(t.intradayPrice)}` : ''}</td>
      <td>${fmtPctB(t.pctB)}%</td>
      <td>${renderTierBudget(t, plan)}</td>
      <td class="st-${t.status}">${t.pendingClose ? (t.equityMarket ? '正股已触价 · 期权待确认' : '触价 · 等待收盘数据或有效现价') : statusLabel(t.status)}${plan
        ? `<div class="hint">${escapeHtml(planLabel(plan))}</div>` : ''}</td>
      <td class="tier-action" title="${escapeHtml(action)}">${escapeHtml(action)}</td>
      <td>${can('tier-exec', 'edit') && (state.evaluation?.round?.executionPlans?.[t.id]
        || (t.pendingClose && t.equityMarket && !state.evaluation?.sameDaySkip?.includes(t.id) && canStock('dip-spend', 'edit')))
        ? `<button class="btn link" data-exec="${t.id}">${state.evaluation?.round?.executionPlans?.[t.id] ? '成交/计划' : '建立正股计划'}</button>` : ''}</td>
    </tr>`;
  }).join('');
}

function renderLots() {
  const lots = state.evaluation?.lots || state.lots || [];
  $('#lot-table tbody').innerHTML = lots.length ? lots.map((lot) => {
    const qty = Number(lot.qty);
    const cost = Number(lot.cost);
    const mark = Number(lot.mark);
    const hasQty = Number.isFinite(qty) && qty > 0;
    const hasPnl = hasQty && Number.isFinite(cost) && cost > 0 && lot.mark != null && Number.isFinite(mark) && mark > 0;
    const pnl = (mark - cost) * qty * (lot.type === 'call' ? 100 : 1);
    const pnlText = `${pnl > 0 ? '+' : ''}${lot.currency === 'CNY' ? fmtCny(pnl) : fmtUsd(pnl)} (${fmtPct((mark / cost - 1) * 100)})`;
    const unit = lot.type === 'call' ? '张' : /^\d{6}$/.test(lot.symbol || '') ? '份' : '股';
    return `
    <tr>
      <td>${escapeHtml(lot.symbol || '')}</td>
      <td>${lot.type === 'call' ? 'Call' : '正股'}</td>
      <td>${hasQty ? maskMoney(`${qty.toLocaleString('zh-CN', { maximumFractionDigits: 8 })} ${unit}`) : '—'}</td>
      <td>${maskMoney((lot.currency === 'CNY' ? '¥' : '$') + fmtPrice(lot.cost))}</td>
      <td>${lot.mark != null ? maskMoney((lot.currency === 'CNY' ? '¥' : '$') + fmtPrice(lot.mark)) : '—'}</td>
      <td class="${hasPnl && canViewLotMoney() ? pctClass(pnl) : ''}">${hasPnl ? maskMoney(pnlText) : '—'}</td>
      <td>${lot.multiple != null ? lot.multiple.toFixed(2) + '×' : '—'}</td>
      <td>${(lot.alerts || []).map((a) => a.action).join('；') || '—'}</td>
      <td>${can('lots-edit', 'edit') ? `<button class="btn link danger" data-del-lot="${lot.id}">删除</button>` : ''}</td>
    </tr>
  `;
  }).join('') : '<tr><td colspan="9" class="hint">还没有登记抄底仓位</td></tr>';
}

const actionHistory = createActionHistory(document, {
  api, escapeHtml, formatDateTime, sentimentReading,
  onError: (error) => toast('error', error.message)
});

function defaultTarget() {
  return {
    id: 't-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
    type: 'group',
    groupId: '',
    atUserId: '',
    userId: ''
  };
}

function renderQq() {
  if (state.tab !== 'qq') return;
  const active = document.activeElement;
  if (active && $('#panel-qq')?.contains(active) && active.tagName !== 'BUTTON') return;
  const n = state.notify || {};
  const qq = n.qq || {};
  $('#qq-enabled').checked = qq.enabled !== false;
  $('#auto-start').checked = !!state.settings.autoStart;
  $('#qq-url').value = qq.url || 'http://127.0.0.1:8787/notify';
  if (!$('#qq-token').dataset.filled) {
    $('#qq-token').placeholder = qq.hasToken ? `已保存 ${qq.token}` : '与 qq-bot notifyToken 一致';
  }
  $('#interval-sec').value = state.settings.intervalSeconds || 30;
  const targets = n.targets?.length ? n.targets : [defaultTarget()];
  $('#qq-targets').innerHTML = targets.map((t, i) => {
    const isGroup = t.type !== 'private';
    return `
      <div class="notify-target" data-target-id="${escapeHtml(t.id)}">
        <div class="notify-target-head"><span>通知方式 ${i + 1}</span>
          <button type="button" class="btn sm-btn-sm danger" data-remove-target="${escapeHtml(t.id)}">删除</button></div>
        <div class="sm-grid">
          <label class="field">类型
            <select data-field="targetType">
              <option value="group" ${isGroup ? 'selected' : ''}>群聊</option>
              <option value="private" ${!isGroup ? 'selected' : ''}>私聊</option>
            </select>
          </label>
          <label class="field"${isGroup ? '' : ' hidden'}>群号
            <input data-field="groupId" value="${escapeHtml(t.groupId || '')}">
          </label>
          <label class="field"${isGroup ? '' : ' hidden'}>@ QQ 号（留空直接发）
            <input data-field="atUserId" value="${escapeHtml(t.atUserId || '')}">
          </label>
          <label class="field" ${isGroup ? 'hidden' : ''}>私聊 QQ 号
            <input data-field="userId" value="${escapeHtml(t.userId || '')}">
          </label>
        </div>
      </div>`;
  }).join('');
  const events = n.events || {};
  $('#event-checks').innerHTML = Object.keys(EVENT_LABELS).map((k) => `
    <label><input type="checkbox" data-event="${k}" ${events[k] !== false ? 'checked' : ''}> ${EVENT_LABELS[k]}</label>
  `).join('');
  const m = state.monitor || {};
  $('#qq-monitor-status').textContent = `${m.running ? '监听中' : '已停止'} · ${(m.market && m.market.label) || ''} · 检查 ${m.checks || 0} 次`;
}

function collectNotify() {
  const targets = Array.from(document.querySelectorAll('#qq-targets .notify-target')).map((row) => ({
    id: row.dataset.targetId,
    type: row.querySelector('[data-field="targetType"]').value,
    groupId: row.querySelector('[data-field="groupId"]').value.trim(),
    atUserId: row.querySelector('[data-field="atUserId"]').value.trim(),
    userId: row.querySelector('[data-field="userId"]').value.trim()
  }));
  const events = {};
  document.querySelectorAll('[data-event]').forEach((el) => {
    events[el.dataset.event] = el.checked;
  });
  const token = $('#qq-token').value.trim();
  return {
    qq: {
      enabled: $('#qq-enabled').checked,
      url: $('#qq-url').value.trim(),
      token
    },
    targets,
    events
  };
}

function render() {
  renderTabs();
  renderMarket();
  renderAmmo();
  renderPrimary();
  renderSymbols();
  renderTiers();
  renderLots();
  actionHistory.render();
  if (state.tab === 'qq') renderQq();
  applyPermissions();
}

function openModal(html, extraClass = '') {
  const root = $('#modal-root');
  root.innerHTML = `<div class="sm-modal-backdrop"><div class="sm-modal ${escapeHtml(extraClass)}">${html}</div></div>`;
  root.querySelector('[data-close]')?.addEventListener('click', () => { root.innerHTML = ''; });
  root.querySelector('.sm-modal-backdrop')?.addEventListener('click', (e) => {
    if (e.target.classList.contains('sm-modal-backdrop')) root.innerHTML = '';
  });
  return root;
}

async function openDocPreview(id) {
  const root = $('#modal-root');
  const widthPreference = 'qqq-dip-doc-wide-v2';
  const wideStored = sessionStorage.getItem(widthPreference) !== '0';
  root.innerHTML = `
    <div class="sm-modal-backdrop ${wideStored ? 'sm-modal-backdrop--wide' : ''}">
      <div class="sm-modal sm-modal--doc ${wideStored ? 'sm-modal--doc-wide' : ''}" role="dialog" aria-modal="true">
        <div class="sm-doc-toolbar">
          <strong id="doc-title">加载中…</strong>
          <div class="sm-doc-toolbar-actions">
            <button type="button" class="btn ghost sm-btn-sm" data-doc-switch="cheatsheet">速查</button>
            <button type="button" class="btn ghost sm-btn-sm" data-doc-switch="manual">完整手册</button>
            <button type="button" class="btn ghost sm-btn-sm" id="btn-doc-print" disabled>打印 / 导出 PDF</button>
            <button type="button" class="btn ghost sm-btn-sm" id="btn-doc-download" disabled>下载 Markdown</button>
            <button type="button" class="btn ghost sm-btn-sm" id="btn-doc-wide" aria-pressed="${wideStored}">${wideStored ? '退出宽屏' : '宽屏'}</button>
            <button type="button" class="btn ghost sm-btn-sm" data-close>关闭</button>
          </div>
        </div>
        <div class="sm-doc-layout">
          <aside class="sm-doc-toc" id="doc-toc" hidden>
            <div class="sm-doc-toc-title">目录</div>
            <nav class="sm-doc-toc-nav" id="doc-toc-nav"></nav>
          </aside>
          <div class="sm-doc-body sm-doc-content" id="doc-body"><p class="hint">加载中…</p></div>
        </div>
      </div>
    </div>`;
  const modal = root.querySelector('.sm-modal--doc');
  const backdrop = root.querySelector('.sm-modal-backdrop');
  const tocEl = $('#doc-toc');
  const tocNav = $('#doc-toc-nav');
  let tocObserver = null;
  let currentDoc = null;

  function downloadMarkdown() {
    if (!currentDoc?.markdown) return;
    const url = URL.createObjectURL(new Blob([currentDoc.markdown], { type: 'text/markdown;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = currentDoc.fileName || `${currentDoc.id}.md`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function printDocument() {
    const bodyEl = $('#doc-body');
    if (!currentDoc || !bodyEl) return;
    const printWindow = window.open('', '_blank');
    if (!printWindow) {
      toast('error', '浏览器拦截了打印窗口，请允许弹出窗口后重试');
      return;
    }
    printWindow.opener = null;
    const content = bodyEl.cloneNode(true);
    content.querySelectorAll('a[href^="doc:"]').forEach((link) => link.removeAttribute('href'));
    printWindow.document.open();
    printWindow.document.write(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${escapeHtml(currentDoc.title)}</title><style>
      @page{size:auto;margin:16mm}*{box-sizing:border-box}body{margin:0;color:#111;background:#fff;font:11pt/1.65 Arial,"Microsoft YaHei",sans-serif}
      h1,h2,h3,h4{line-height:1.3;break-after:avoid}h1{font-size:22pt}h2{font-size:17pt;border-bottom:1px solid #bbb;padding-bottom:.25em}h3{font-size:13pt}
      p,ul,ol{margin:.55em 0}li{margin:.2em 0}a{color:#0645ad;text-decoration:underline}table{width:100%;border-collapse:collapse;margin:10px 0;font-size:9pt;break-inside:auto}
      tr{break-inside:avoid}th,td{border:1px solid #777;padding:5px 7px;text-align:left;vertical-align:top}th{background:#eee}pre{white-space:pre-wrap;overflow-wrap:anywhere;border:1px solid #bbb;padding:8px}code{font-family:Consolas,monospace;overflow-wrap:anywhere}blockquote{border-left:3px solid #888;padding-left:10px;color:#444}
    </style></head><body>${content.outerHTML}</body></html>`);
    printWindow.document.close();
    printWindow.focus();
    window.setTimeout(() => printWindow.print(), 300);
  }

  root.querySelector('#btn-doc-print')?.addEventListener('click', printDocument);
  root.querySelector('#btn-doc-download')?.addEventListener('click', downloadMarkdown);

  backdrop?.addEventListener('click', (e) => {
    if (e.target === backdrop) {
      document.body.classList.remove('sm-doc-open-wide');
      root.innerHTML = '';
    }
  });
  root.querySelector('[data-close]')?.addEventListener('click', () => {
    document.body.classList.remove('sm-doc-open-wide');
    root.innerHTML = '';
  });

  $('#btn-doc-wide')?.addEventListener('click', (event) => {
    const wide = modal.classList.toggle('sm-modal--doc-wide');
    backdrop?.classList.toggle('sm-modal-backdrop--wide', wide);
    sessionStorage.setItem(widthPreference, wide ? '1' : '0');
    event.currentTarget.textContent = wide ? '退出宽屏' : '宽屏';
    event.currentTarget.setAttribute('aria-pressed', String(wide));
    document.body.classList.toggle('sm-doc-open-wide', wide);
  });

  document.body.classList.toggle('sm-doc-open-wide', wideStored);

  function slugHeading(text, index) {
    const base = String(text || '').trim()
      .replace(/\s+/g, '-')
      .replace(/[^\w\u4e00-\u9fff-]+/g, '')
      .slice(0, 48);
    return base || `section-${index}`;
  }

  function buildDocToc(bodyEl) {
    const headings = [...bodyEl.querySelectorAll('h1,h2,h3,h4')];
    const used = new Set();
    const toc = [];
    headings.forEach((h, i) => {
      let id = h.id;
      if (!id) {
        let base = slugHeading(h.textContent, i);
        let candidate = base;
        let n = 0;
        while (used.has(candidate)) candidate = `${base}-${++n}`;
        used.add(candidate);
        id = candidate;
        h.id = id;
      } else {
        used.add(id);
      }
      toc.push({
        id,
        text: h.textContent.trim(),
        level: Number(h.tagName.slice(1))
      });
    });
    return toc;
  }

  function renderDocToc(toc, bodyEl) {
    if (!tocNav || !tocEl) return;
    if (!toc.length) {
      tocNav.innerHTML = '';
      tocEl.hidden = true;
      return;
    }
    tocEl.hidden = false;
    tocNav.innerHTML = toc.map((item) =>
      `<a href="#${escapeHtml(item.id)}" class="sm-doc-toc-item sm-doc-toc-l${item.level}" data-toc-id="${escapeHtml(item.id)}">${escapeHtml(item.text)}</a>`
    ).join('');
    tocNav.querySelectorAll('a').forEach((a) => {
      a.addEventListener('click', (e) => {
        e.preventDefault();
        const target = bodyEl.querySelector(`#${CSS.escape(a.dataset.tocId)}`);
        target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    });
  }

  function bindDocTocScroll(bodyEl) {
    if (tocObserver) tocObserver.disconnect();
    const links = [...(tocNav?.querySelectorAll('[data-toc-id]') || [])];
    if (!links.length) return;
    const byId = new Map(links.map((l) => [l.dataset.tocId, l]));
    tocObserver = new IntersectionObserver((entries) => {
      const visible = entries.filter((e) => e.isIntersecting).sort((a, b) => b.intersectionRatio - a.intersectionRatio);
      if (!visible.length) return;
      const id = visible[0].target.id;
      links.forEach((l) => l.classList.toggle('active', l.dataset.tocId === id));
      const active = byId.get(id);
      active?.scrollIntoView({ block: 'nearest' });
    }, { root: bodyEl, rootMargin: '-8% 0px -75% 0px', threshold: [0, 0.1, 0.5, 1] });
    bodyEl.querySelectorAll('h1,h2,h3,h4').forEach((h) => tocObserver.observe(h));
  }

  async function load(docId) {
    const titleEl = $('#doc-title');
    const bodyEl = $('#doc-body');
    currentDoc = null;
    root.querySelector('#btn-doc-print')?.setAttribute('disabled', '');
    root.querySelector('#btn-doc-download')?.setAttribute('disabled', '');
    titleEl.textContent = '加载中…';
    bodyEl.innerHTML = '<p class="hint">加载中…</p>';
    if (tocNav) tocNav.innerHTML = '';
    if (tocObserver) tocObserver.disconnect();
    try {
      const data = await api(`/docs/${docId}`);
      const doc = data.doc;
      currentDoc = { ...doc, id: docId };
      root.querySelector('#btn-doc-print')?.removeAttribute('disabled');
      root.querySelector('#btn-doc-download')?.removeAttribute('disabled');
      titleEl.textContent = doc.version ? `${doc.title}（${doc.version}）` : doc.title;
      bodyEl.innerHTML = doc.html;
      bodyEl.querySelectorAll('a[href^="doc:"]').forEach((a) => {
        a.addEventListener('click', (e) => {
          e.preventDefault();
          load(a.getAttribute('href').slice(4));
        });
      });
      const toc = buildDocToc(bodyEl);
      renderDocToc(toc, bodyEl);
      bindDocTocScroll(bodyEl);
      bodyEl.scrollTop = 0;
      root.querySelectorAll('[data-doc-switch]').forEach((btn) => {
        btn.classList.toggle('active', btn.getAttribute('data-doc-switch') === docId);
      });
    } catch (e) {
      currentDoc = null;
      titleEl.textContent = '加载失败';
      bodyEl.innerHTML = `<p class="hint sm-error">${escapeHtml(e.message)}</p>`;
      if (tocEl) tocEl.hidden = true;
    }
  }

  root.querySelectorAll('[data-doc-switch]').forEach((btn) => {
    btn.addEventListener('click', () => load(btn.getAttribute('data-doc-switch')));
  });
  await load(id);
}

function bind() {
  document.addEventListener('click', (e) => {
    if (e.target.id === 'btn-buy-preview') {
      openBuyPreview();
    }
    const docBtn = e.target.closest('[data-doc]');
    if (docBtn && docBtn.closest('#panel-monitor')) {
      if (!can('docs')) {
        toast('error', '无权查看手册');
        return;
      }
      openDocPreview(docBtn.getAttribute('data-doc'));
    }
  });
  $('#btn-refresh').addEventListener('click', async () => {
    if (!guardEdit('refresh')) return;
    try {
      const data = await api('/quotes/refresh', { method: 'POST' });
      applyState({ evaluation: data.evaluation, monitor: data.monitor });
      toast('success', '已刷新');
    } catch (e) { toast('error', e.message); }
  });
  $('#btn-monitor-toggle').addEventListener('click', async () => {
    if (!guardEdit('monitor-control')) return;
    try {
      const running = !!state.monitor?.running;
      const data = await api(running ? '/monitor/stop' : '/monitor/start', { method: 'POST' });
      state.monitor = data.monitor;
      render();
    } catch (e) { toast('error', e.message); }
  });
  $('#btn-qq-start').addEventListener('click', async () => {
    if (!guardEdit('qq-monitor')) return;
    try {
      const data = await api('/monitor/start', { method: 'POST' });
      state.monitor = data.monitor;
      render();
    } catch (e) { toast('error', e.message); }
  });
  $('#btn-qq-stop').addEventListener('click', async () => {
    if (!guardEdit('qq-monitor')) return;
    try {
      const data = await api('/monitor/stop', { method: 'POST' });
      state.monitor = data.monitor;
      render();
    } catch (e) { toast('error', e.message); }
  });
  actionHistory.bind();
  $('#tier-table').addEventListener('click', async (e) => {
    const id = e.target.dataset.exec;
    if (!id) return;
    if (!guardEdit('tier-exec')) return;
    await openExecModal(id);
  });
  $('#btn-add-note').addEventListener('click', () => {
    if (!guardEdit('actions-note')) return;
    openModal(`
      <h3>手动记录</h3>
      <label class="field">类型
        <select id="note-type">
          <option value="note">备注</option>
          ${can('tier-exec', 'edit') ? '<option value="sell">卖出（同步持仓）</option>' : ''}
        </select>
      </label>
      <label class="field">内容<textarea id="note-text" rows="3"></textarea></label>
      <div id="sell-fields" class="sm-grid" hidden>
        <label class="field">代码<input id="sell-sym" placeholder="QQQ / 159509 / OCC"></label>
        <label class="field">数量<input id="sell-shares" type="number" step="1"></label>
        <label class="field">价格<input id="sell-price" type="number" step="0.001"></label>
        <label class="field">币种<select id="sell-cur"><option value="USD">USD</option><option value="CNY">CNY</option></select></label>
      </div>
      <div class="sm-modal-actions">
        <button class="btn ghost" data-close>取消</button>
        <button class="btn primary" id="note-ok">保存</button>
      </div>
    `);
    const typeEl = $('#note-type');
    const sellFields = $('#sell-fields');
    typeEl.addEventListener('change', () => {
      sellFields.hidden = typeEl.value !== 'sell';
    });
    $('#note-ok').addEventListener('click', async () => {
      try {
        const type = typeEl.value;
        const body = { type, message: $('#note-text').value };
        if (type === 'sell') {
          body.symbol = $('#sell-sym').value;
          body.shares = Number($('#sell-shares').value) || 0;
          body.price = Number($('#sell-price').value) || 0;
          body.currency = $('#sell-cur').value;
          body.note = body.message;
          if (!body.symbol || !(body.shares > 0) || !(body.price > 0)) {
            throw new Error('卖出需填写代码、数量与价格');
          }
          body.message = body.message || `卖出 ${body.symbol} × ${body.shares} @ ${fmtPrice(body.price)}`;
        }
        const data = await api('/actions', { method: 'POST', body });
        $('#modal-root').innerHTML = '';
        applyState(data);
        await actionHistory.load();
        toast('success', type === 'sell' ? '已同步卖出到持仓' : '已保存');
      } catch (err) { toast('error', err.message); }
    });
  });
  $('#btn-add-lot').addEventListener('click', () => {
    if (!guardEdit('lots-edit')) return;
    openModal(`
      <h3>登记抄底仓位</h3>
      <div class="sm-grid">
        <label class="field">代码<input id="lot-sym" placeholder="QQQ 或 QQQ270115C00700000"></label>
        <label class="field">类型<select id="lot-type"><option value="equity">正股</option><option value="call">Call</option></select></label>
        <label class="field">成本<input id="lot-cost" type="number" step="0.001"></label>
        <label class="field">数量<input id="lot-qty" type="number" step="1" value="1"></label>
        <label class="field">档位<input id="lot-tier" placeholder="T2"></label>
        <label class="field">虚值分类<select id="lot-otm">
          <option value="">正股</option>
          <option value="medium">中虚值</option>
          <option value="deep">深虚值</option>
          <option value="shallow">浅虚值</option>
        </select></label>
        <label class="field">行权价<input id="lot-strike" type="number" step="0.001"></label>
        <label class="field">到期<input id="lot-exp" type="date"></label>
      </div>
      <div class="sm-modal-actions">
        <button class="btn ghost" data-close>取消</button>
        <button class="btn primary" id="lot-ok">保存</button>
      </div>
    `);
    $('#lot-ok').addEventListener('click', async () => {
      try {
        const data = await api('/lots', {
          method: 'POST',
          body: {
            symbol: $('#lot-sym').value.trim().toUpperCase(),
            type: $('#lot-type').value,
            cost: Number($('#lot-cost').value),
            qty: Number($('#lot-qty').value) || 1,
            tier: $('#lot-tier').value,
            otmClass: $('#lot-otm').value || ( $('#lot-type').value === 'call' ? 'medium' : 'equity'),
            strike: Number($('#lot-strike').value) || undefined,
            expiry: $('#lot-exp').value || undefined,
            openedAt: new Date().toISOString()
          }
        });
        $('#modal-root').innerHTML = '';
        applyState(data);
      } catch (err) { toast('error', err.message); }
    });
  });
  $('#lot-table').addEventListener('click', async (e) => {
    const id = e.target.dataset.delLot;
    if (!id) return;
    if (!guardEdit('lots-edit')) return;
    try {
      const data = await api('/lots/' + id, { method: 'DELETE' });
      applyState(data);
    } catch (err) { toast('error', err.message); }
  });
  $('#btn-add-target').addEventListener('click', () => {
    const n = collectNotify();
    n.targets.push(defaultTarget());
    state.notify = { ...state.notify, ...n, qq: { ...state.notify.qq, ...n.qq } };
    renderQq();
  });
  $('#qq-targets').addEventListener('click', (e) => {
    const id = e.target.dataset.removeTarget;
    if (!id) return;
    const n = collectNotify();
    n.targets = n.targets.filter((t) => t.id !== id);
    if (!n.targets.length) n.targets.push(defaultTarget());
    state.notify = { ...state.notify, ...n };
    renderQq();
  });
  $('#qq-targets').addEventListener('change', (e) => {
    if (e.target.dataset.field !== 'targetType') return;
    const row = e.target.closest('.notify-target');
    const isGroup = e.target.value === 'group';
    row.querySelector('[data-field="groupId"]').closest('.field').hidden = !isGroup;
    row.querySelector('[data-field="atUserId"]').closest('.field').hidden = !isGroup;
    row.querySelector('[data-field="userId"]').closest('.field').hidden = isGroup;
  });
  $('#btn-save-qq').addEventListener('click', async () => {
    if (!guardEdit('qq-save')) return;
    try {
      const notify = collectNotify();
      const nres = await api('/notify', { method: 'PUT', body: notify });
      const sres = await api('/settings', {
        method: 'PUT',
        body: {
          autoStart: $('#auto-start').checked,
          intervalSeconds: Number($('#interval-sec').value) || 30
        }
      });
      applyState({ notify: nres.notify, settings: sres.settings, evaluation: sres.evaluation });
      toast('success', '已保存');
    } catch (e) { toast('error', e.message); }
  });
  $('#btn-test-qq').addEventListener('click', async () => {
    if (!guardEdit('qq-test')) return;
    try {
      await api('/notify', { method: 'PUT', body: collectNotify() });
      const r = await api('/notify/test', { method: 'POST' });
      toast('success', '已发送：' + (r.targets || []).join('，'));
    } catch (e) { toast('error', e.message); }
  });
}

function connectSse() {
  try {
    const es = new EventSource('./api/events');
    es.addEventListener('state', (ev) => {
      try { applyState(JSON.parse(ev.data)); } catch { /* ignore */ }
    });
    es.addEventListener('cash', (ev) => {
      try { applyState(JSON.parse(ev.data)); } catch { /* retry on next update */ }
    });
  } catch { /* ignore */ }
}

async function init() {
  applyPermissions();
  bind();
  await loadPortalContext();
  applyPermissions();
  renderTabs();
  try {
    applyState(await api('/state'));
  } catch (e) {
    $('#error-line').hidden = false;
    $('#error-line').textContent = e.message;
  }
  connectSse();
}

init().catch((error) => {
  $('#error-line').hidden = false;
  $('#error-line').textContent = error.message;
}).finally(() => window.navigationSkeleton?.finish());
