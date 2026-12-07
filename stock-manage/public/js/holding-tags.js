import { individualHoldingWeight } from './holdings-table.js';

const examples = ['大宗', '美股', 'A股/港股'];
const tagId = name => String(name ?? '').trim().toLowerCase();

export function filterHoldingsByTags(rows, selectedTags) {
  if (!selectedTags?.size) return rows || [];
  return (rows || []).filter(row => row.tag && selectedTags.has(tagId(row.tag)));
}
const matches = (row, symbol, accountId) =>
  (row.tradeSymbol || row.symbol) === symbol && (row.accountId || '') === accountId;
const hasValuation = row => row.price > 0 && Number.isFinite(row.marketValue);

export function summarizeHoldingTags(state) {
  const tags = new Map();
  const rows = [
    ...(state.holdings || []),
    ...(state.fundHoldings || []).map(fund => ({ ...fund, marketValue: fund.marketValueUsd }))
  ];
  const totalAssets = state.summary?.totalAssets;
  const canCalculateWeight = !state.missingQuotes?.length && rows.every(hasValuation)
    && (totalAssets === undefined || totalAssets > 0);
  for (const row of rows) {
    if (!row.tag) continue;
    const key = tagId(row.tag);
    if (!tags.has(key)) tags.set(key, { name: row.tag, usd: 0, weight: 0, complete: true });
    const tag = tags.get(key);
    if (!hasValuation(row)) {
      tag.complete = false;
      continue;
    }
    tag.usd += row.marketValue;
    const weight = individualHoldingWeight(row);
    tag.weight = tag.weight == null || weight == null ? null : tag.weight + weight;
  }
  return [...tags.values()].map(tag => ({
    ...tag,
    usd: tag.complete ? tag.usd : null,
    weight: canCalculateWeight ? tag.weight : null
  }));
}

export function renderHoldingTagSummary(state, { canShowPosition, canShowWeight, escapeHtml, fmtMoneyPair, fmtPct, selectedTags = null }) {
  const tags = summarizeHoldingTags(state);
  if (!tags.length) return '';
  tags.sort((a, b) => (canShowPosition && ((b.usd ?? -Infinity) - (a.usd ?? -Infinity)))
    || a.name.localeCompare(b.name, 'zh-CN'));
  const rate = state.usdCnyRate;
  return `<h3>标签仓位</h3><ul>${tags.map(({ name, usd, weight, complete }) => {
    const key = tagId(name), active = !!selectedTags?.has(key);
    return `<li${active ? ' class="active"' : ''}><button type="button" class="sm-tag-filter" data-tag-filter="${escapeHtml(key)}"
      aria-pressed="${active}" title="点击筛选持仓，可多选">${escapeHtml(name)}</button>
      ${canShowPosition ? `<span title="市值">${fmtMoneyPair(usd, usd != null && rate > 0 ? usd * rate : null)}</span>` : ''}
      ${canShowWeight ? `<span class="sm-tag-weight" title="占总资产">${fmtPct(weight)}</span>` : ''}
      ${!complete && canShowPosition ? '<small class="hint">估值待更新</small>' : ''}</li>`;
  }).join('')}</ul>`;
}

export function renderHoldingTag(row, { canView, canEdit, escapeHtml }) {
  if (!canView) return '';
  const name = escapeHtml(row.tag);
  if (!canEdit) return name ? `<span class="sm-holding-tag">${name}</span>` : '';
  return `<button type="button" class="sm-holding-tag btn link" data-edit-tag="${escapeHtml(row.tradeSymbol || row.symbol)}"
    data-account="${escapeHtml(row.accountId)}" aria-label="${name ? '编辑标签 ' + name : '添加标签'}">${name || '+ 标签'}</button>`;
}

export function editHoldingTag(button, state, { openModal, api, escapeHtml, onSaved }) {
  const { editTag: symbol, account: accountId } = button.dataset;
  const row = [...(state.holdings || []), ...(state.fundHoldings || [])].find(holding => matches(holding, symbol, accountId));
  if (!row) return;
  const names = [...new Map([...examples, ...(state.holdingTagNames || [])].map(name => [tagId(name), name])).values()];
  openModal(`${row.name || symbol} · 持仓标签`, `
    <form class="sm-form-grid" data-validate>
      <label>标签名称<input name="tag" list="stock-holding-tag-names" maxlength="48" autocomplete="off" value="${escapeHtml(row.tag)}"></label>
      <datalist id="stock-holding-tag-names">${names.map(name => `<option value="${escapeHtml(name)}"></option>`).join('')}</datalist>
      <p class="hint">可选择已有标签或输入新名称。留空保存可移除标签。</p>
    </form>`, null, async modal => {
    const { tag } = await api('/holdings-tag/' + encodeURIComponent(symbol), {
      method: 'PUT', body: { accountId, tag: modal._formData.get('tag') }
    });
    onSaved(symbol, accountId, tag);
    return '持仓标签已保存';
  }, { reload: false });
}

export function applySavedHoldingTag(state, symbol, accountId, tag) {
  const apply = rows => (rows || []).map(row => matches(row, symbol, accountId) ? { ...row, tag } : row);
  const names = state.holdingTagNames || [];
  return {
    ...state, holdings: apply(state.holdings), fundHoldings: apply(state.fundHoldings),
    holdingTagNames: tag && !names.includes(tag) ? [...names, tag] : names
  };
}
