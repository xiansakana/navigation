const palette = ['#427dd8', '#13a490', '#c98235', '#9b70d8', '#73889c', '#cd6185'];
const percent = value => Number.isFinite(value) ? value.toFixed(2) + '%' : '—';

export function buildAllocation(plan, state) {
  const { totalAssets, cashUsdEq } = state.summary || {};
  const holdings = [
    ...(state.holdings || []),
    ...(state.fundHoldings || []).map(fund => ({ ...fund, marketValue: fund.marketValueUsd }))
  ];
  const complete = totalAssets > 0 && Number.isFinite(cashUsdEq) && !state.missingQuotes?.length
    && holdings.every(row => row.price > 0 && Number.isFinite(row.marketValue));
  const byTag = new Map();
  for (const row of holdings) {
    const name = row.tag || '';
    const key = name.toLowerCase();
    const entry = byTag.get(key) || { name, usd: 0 };
    entry.usd += row.marketValue ?? 0;
    byTag.set(key, entry);
  }
  const groups = new Map();
  const targets = new Map();
  const add = (row, usd) => {
    if (!groups.has(row.category)) groups.set(row.category, { name: row.category, rows: [], current: 0, target: 0 });
    const group = groups.get(row.category);
    const current = complete ? usd * 100 / totalAssets : null;
    group.rows.push({ ...row, current });
    group.current += current ?? 0;
    group.target += row.target ?? 0;
  };
  for (const row of plan) {
    const key = row.name.toLowerCase();
    add(row, (byTag.get(key)?.usd ?? 0) + (row.cash ? cashUsdEq : 0));
    byTag.delete(key);
    if (row.bucket) targets.set(row.bucket, (targets.get(row.bucket) || 0) + row.target);
  }
  for (const { name, usd } of byTag.values()) {
    add({ category: '未纳入方案', name: name || '未打标签', target: null, note: '' }, usd);
  }
  const categories = [...groups.values()].map(group => ({
    ...group, current: complete ? group.current : null
  }));
  return {
    categories, complete, targets: [...targets],
    currentTotal: complete ? categories.reduce((sum, group) => sum + group.current, 0) : null,
    targetTotal: categories.reduce((sum, group) => sum + group.target, 0)
  };
}

function allocationChart(categories, key, title, escapeHtml) {
  if (!categories.every(group => Number.isFinite(group[key]) && group[key] >= 0)) return '';
  if (key === 'current' && categories.some(group => group.rows.some(row => row.current < 0))) return '';
  const total = categories.reduce((sum, group) => sum + group[key], 0);
  if (!(total > 0)) return '';
  const scale = Math.max(100, total);
  const text = categories.filter(group => group[key] > 0).map(group => group.name + ' ' + percent(group[key])).join('，');
  return `<div class="sm-allocation-chart-row"><strong>${title}</strong>
    <div class="sm-allocation-bar" role="img" aria-label="${escapeHtml(title + '：' + text)}">
      ${categories.map((group, i) => group[key] > 0
        ? `<span style="width:${group[key] / scale * 100}%;background:${palette[i % palette.length]}" title="${escapeHtml(group.name + ' ' + percent(group[key]))}"></span>` : '').join('')}
    </div></div>`;
}

function renderAllocation(plan, state, label, escapeHtml) {
  const { categories, complete, targets, currentTotal, targetTotal } = buildAllocation(plan, state);
  const chart = allocationChart(categories, 'current', '现有', escapeHtml) + allocationChart(categories, 'target', '目标', escapeHtml);
  const targetWarning = Math.round(targetTotal * 100) !== 10000;
  return `<p class="sm-allocation-scope"><strong>${escapeHtml(label)}</strong><span>现有比例按所选账户总资产计算</span></p>
    ${chart ? `<div class="sm-allocation-chart">${chart}</div>` : ''}
    ${!complete ? '<p class="hint">总资产或估值不可用，暂无法计算现有比例。</p>' : ''}
    <table class="sm-allocation-table"><thead><tr><th scope="col">分类</th><th scope="col">标的</th>
      <th scope="col">现有比例</th><th scope="col">目标比例</th><th scope="col">备注</th></tr></thead>
      ${categories.map((group, index) => `<tbody>${group.rows.map((row, i) => `<tr>
        ${i === 0 ? `<th scope="rowgroup" rowspan="${group.rows.length}" class="sm-allocation-category">
          <span><i style="background:${palette[index % palette.length]}"></i>${escapeHtml(group.name)}</span>
          <small>现有 ${percent(group.current)}</small><small>目标 ${percent(group.target)}</small></th>` : ''}
        <th scope="row">${escapeHtml(row.name)}${row.cash ? '<small>含账户现金</small>' : ''}</th>
        <td>${percent(row.current)}</td><td><span>${percent(row.target)}</span>${row.bucket ? `<small>${escapeHtml(row.bucket)}</small>` : ''}
        </td><td>${escapeHtml(row.note) || '—'}</td></tr>`).join('')}</tbody>`).join('')}
      <tfoot><tr><th scope="row" colspan="2">合计</th><td>${percent(currentTotal)}</td>
        <td class="${targetWarning ? 'sm-allocation-warning' : ''}">${percent(targetTotal)}</td><td></td></tr></tfoot>
    </table>
    ${targets.length ? `<div class="sm-allocation-targets"><strong>目标分组</strong>${targets.map(([name, amount]) =>
      `<span>${escapeHtml(name)} ${percent(amount)}</span>`).join('')}</div>` : ''}
    ${targetWarning ? '<p class="sm-allocation-warning" role="status">目标比例合计应为 100%。</p>' : ''}`;
}

function editorRow(row, esc) {
  return `<div class="sm-allocation-editor-row" data-allocation-row ${row.cash ? 'data-has-cash' : ''}>
    <label>分类<input name="category" required maxlength="48" value="${esc(row.category)}"></label>
    <label>标的标签<input name="name" list="sm-allocation-tag-names" required maxlength="48" value="${esc(row.name)}"></label>
    <label>目标比例（%）<input name="target" required type="number" min="0" max="100" step="0.01" value="${row.target}"></label>
    <label>目标分组<input name="bucket" maxlength="48" value="${esc(row.bucket)}"></label>
    <label>备注<input name="note" maxlength="300" value="${esc(row.note)}"></label>
    ${row.cash ? '<small>含账户现金</small>' : '<button type="button" class="btn ghost sm-btn-sm" data-allocation-remove>移除</button>'}
  </div>`;
}

function editAllocation(plan, names, refresh, { openModal, api, escapeHtml }) {
  const editor = openModal('编辑资产配置方案', `
    <form class="sm-allocation-editor" data-validate>
      <p class="hint">标的标签与持仓标签同名时自动汇总。此方案适用于所有账户视图。</p>
      <datalist id="sm-allocation-tag-names">${names.map(name => `<option value="${escapeHtml(name)}"></option>`).join('')}</datalist>
      <div data-allocation-inputs>${plan.map(row => editorRow(row, escapeHtml)).join('')}</div>
      <button type="button" class="btn ghost sm-btn-sm" data-allocation-add>添加标的</button>
      <output data-allocation-total aria-live="polite"></output>
    </form>`, null, async layer => {
    const rows = [...layer.querySelectorAll('[data-allocation-row]')].map(row => ({
      category: row.querySelector('[name=category]').value,
      name: row.querySelector('[name=name]').value,
      target: Number(row.querySelector('[name=target]').value),
      bucket: row.querySelector('[name=bucket]').value,
      note: row.querySelector('[name=note]').value,
      cash: row.hasAttribute('data-has-cash')
    }));
    const result = await api('/asset-allocation', { method: 'PUT', body: { rows } });
    refresh(result.rows);
    return '资产配置方案已保存';
  }, { size: 'xl', reload: false });
  const inputs = editor.querySelector('[data-allocation-inputs]');
  const add = editor.querySelector('[data-allocation-add]');
  const total = editor.querySelector('[data-allocation-total]');
  const update = () => {
    const amount = [...inputs.querySelectorAll('[name=target]')].reduce((sum, input) => sum + Number(input.value), 0);
    total.textContent = '目标合计 ' + percent(amount);
    total.classList.toggle('sm-allocation-warning', Math.round(amount * 100) !== 10000);
    add.disabled = inputs.children.length >= 40;
  };
  editor.addEventListener('input', update);
  editor.addEventListener('click', event => {
    if (event.target.closest('[data-allocation-remove]')) {
      event.target.closest('[data-allocation-row]').remove();
      update();
    } else if (event.target === add && !add.disabled) {
      inputs.insertAdjacentHTML('beforeend', editorRow({ category: '', name: '', target: 0, note: '' }, escapeHtml));
      inputs.lastElementChild.querySelector('[name=category]').focus();
      update();
    }
  });
  update();
}

export async function openAssetAllocation(state, accountId, { openModal, api, escapeHtml, canEdit }) {
  const label = state.investmentAccounts?.find(account => account.id === accountId)?.name
    || (accountId === 'unassigned' ? '待归属交易' : '全部账户');
  const layer = openModal('资产配置', '<div data-allocation-body aria-live="polite">正在加载资产配置…</div>',
    `${canEdit ? '<button type="button" class="btn ghost" data-allocation-edit disabled>编辑方案</button>' : ''}
      <button type="button" class="btn primary" data-close>关闭</button>`, null, { size: 'xl' });
  const container = layer.querySelector('[data-allocation-body]');
  const button = layer.querySelector('[data-allocation-edit]');
  let plan;
  const refresh = rows => {
    plan = rows;
    container.innerHTML = renderAllocation(rows, state, label, escapeHtml);
  };
  try {
    const result = await api('/asset-allocation');
    refresh(result.rows);
    if (button) {
      button.disabled = false;
      button.addEventListener('click', () => editAllocation(plan, state.holdingTagNames || [], refresh, { openModal, api, escapeHtml }));
    }
  } catch (error) {
    container.textContent = '加载资产配置失败：' + error.message;
  }
}
