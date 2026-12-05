export function budgetCurrencyTotals(rows = []) {
  const totals = new Map();
  for (const row of rows) {
    const sum = totals.get(row.currency) || { currency: row.currency, total: 0, gap: 0 };
    sum.total += row.total;
    sum.gap += row.gap;
    totals.set(row.currency, sum);
  }
  return [...totals.values()];
}

export function renderBudgetTotals(holdings, fmtMoney, label = '合计') {
  const totals = new Map();
  for (const holding of holdings) {
    const levels = holding.budgetLevels || [];
    if (!levels.length) continue;
    const currency = holding.currency || 'USD';
    const cents = levels.reduce((sum, level) => sum + Math.round(level.total * 100), 0);
    totals.set(currency, (totals.get(currency) || 0) + cents);
  }
  return [...totals].map(([currency, cents]) =>
    `<div class="sm-budget-total">${label} ${fmtMoney(cents / 100, currency)}</div>`).join('');
}

export function renderBudgetCell(holding, currency, { editable, escapeHtml, fmtMoney, formatPrice, formatQuantity, digits }) {
  const levels = holding.budgetLevels || [];
  const display = levels.map(row => `<div class="sm-budget-tier${row.reached ? ' sm-budget-reached' : ''}">
    <span>${formatPrice(row.price, currency, digits)} × ${formatQuantity(row.shares)}</span>
    <span>${fmtMoney(row.total, currency)}${row.reached ? ' · 已达价' : ''}</span>
  </div>`).join('');
  const edit = editable ? `<button type="button" class="btn link" data-edit-note="${escapeHtml(holding.tradeSymbol || holding.symbol)}"
    data-account="${escapeHtml(holding.accountId || '')}" aria-label="编辑加仓预算">${levels.length ? '编辑' : '添加'}</button>` : '';
  return display + renderBudgetTotals([holding], fmtMoney) + edit || '—';
}

export function applySavedBudget(state, symbol, accountId, levels) {
  const field = ['holdings', 'fundHoldings'].find(key => (state[key] || []).some(row =>
    (row.tradeSymbol || row.symbol) === symbol && (row.accountId || '') === accountId));
  if (!field) return state;
  const rows = state[field];
  const index = rows.findIndex(row => (row.tradeSymbol || row.symbol) === symbol && (row.accountId || '') === accountId);
  const previous = rows[index];
  const price = Number(previous.price);
  const updated = [...rows];
  updated[index] = { ...previous, budgetLevels: levels.map(level => ({
    ...level, reached: price > 0 && price <= level.price
  })) };
  const valuation = state.holdingBudgetSummary?.map(row => {
    if (row.accountId !== accountId || row.currency !== previous.currency) return row;
    const totalCents = items => (items || []).reduce((sum, item) => sum + Math.round(item.total * 100), 0);
    const cents = Math.round(row.total * 100) + totalCents(levels) - totalCents(previous.budgetLevels);
    return { ...row, total: cents / 100, gap: Math.max(0, cents - Math.round(row.available * 100)) / 100 };
  }).filter(row => row.total > 0);
  return { ...state, [field]: updated, holdingBudgetSummary: valuation };
}

export function openBudgetModal(symbol, account, holding, { openModal, api, escapeHtml, fmtMoney, onSaved }) {
  const currency = holding.currency || 'USD';
  const unit = holding.type === 'option' ? '张' : holding.type === 'fund' ? '份' : '股';
  const layer = openModal('编辑加仓预算', `
    <form data-validate class="sm-budget-form">
      <p>${escapeHtml(holding.symbol)}${holding.accountName ? ` · ${escapeHtml(holding.accountName)}` : ''} · ${escapeHtml(currency)}</p>
      <div data-budget-levels></div>
      <button type="button" class="btn ghost sm-btn-sm" data-budget-add>＋ 添加价位</button>
      <p class="hint">仅记录计划。最近报价低于或等于计划价格时，列表会标注已达价。</p>
    </form>`, null, async modal => {
    const form = modal._formData;
    const prices = form.getAll('price');
    const sizes = form.getAll('shares');
    const { levels } = await api('/holdings-budget/' + encodeURIComponent(symbol), {
      method: 'PUT', body: { accountId: account, levels: prices.map((price, i) => ({ price, shares: sizes[i] })) }
    });
    onSaved(levels);
    return '加仓预算已保存';
  }, { reload: false });
  const rows = layer.querySelector('[data-budget-levels]');
  const add = layer.querySelector('[data-budget-add]');
  const addRow = (item = {}) => {
    if (rows.children.length >= 20) return;
    const row = document.createElement('div');
    row.className = 'sm-budget-input-row';
    row.innerHTML = `<label>价格<input name="price" type="number" step="any" min="0.00000001" max="100000000" required></label>
      <label>数量（${unit}）<input name="shares" type="number" step="${unit === '张' ? '1' : 'any'}" min="${unit === '张' ? '1' : '0.00000001'}" max="1000000000" required></label>
      <span>总价 <output>—</output></span><button type="button" class="btn link" aria-label="移除此档">移除</button>`;
    const price = row.querySelector('[name="price"]');
    const shares = row.querySelector('[name="shares"]');
    price.value = item.price ?? '';
    shares.value = item.shares ?? '';
    const update = () => {
      const total = Number(price.value) * Number(shares.value) * (unit === '张' ? 100 : 1);
      row.querySelector('output').textContent = total > 0 ? fmtMoney(total, currency) : '—';
    };
    row.addEventListener('input', update);
    row.querySelector('button').addEventListener('click', () => { row.remove(); add.disabled = false; });
    rows.appendChild(row);
    add.disabled = rows.children.length >= 20;
    update();
  };
  const levels = holding.budgetLevels || [];
  if (levels.length) levels.forEach(addRow);
  else addRow();
  add.addEventListener('click', () => addRow());
  setTimeout(() => rows.querySelector('input')?.focus(), 0);
}
