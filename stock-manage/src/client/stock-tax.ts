import { cls, escapeHtml, fmt, fmtMoney } from './stock-format';
import { openModal } from './stock-modal';

export interface StockTaxDeps {
  api: (path: string, opts?: any) => Promise<any>;
  toastOk: (message: string) => void;
  toastErr: (message: string) => void;
}

const TAX_SELECTION_STORAGE_KEY = 'stock-manage:tax-report-selection:v1';

interface StoredTaxSelection {
  year?: string;
  region?: string;
  accounts?: string[];
  categories?: string[];
  allAccounts?: boolean;
  allCategories?: boolean;
  rateMode?: 'current' | 'filing';
  filingMonth?: string;
}

function readStoredTaxSelection(): StoredTaxSelection | null {
  try {
    const raw = window.localStorage.getItem(TAX_SELECTION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed as StoredTaxSelection : null;
  } catch {
    return null;
  }
}

function writeStoredTaxSelection(value: StoredTaxSelection): void {
  try {
    window.localStorage.setItem(TAX_SELECTION_STORAGE_KEY, JSON.stringify(value));
  } catch {
    // 本地存储不可用时不影响报税计算本身
  }
}

const CN = (n: number) => {
  if (!Number.isFinite(n)) return '—';
  return (n < 0 ? '-¥' : '¥') + fmt(Math.abs(n));
};
const CNSigned = (n: number) => {
  if (!Number.isFinite(n)) return '—';
  return (n > 0 ? '+¥' : n < 0 ? '-¥' : '¥') + fmt(Math.abs(n));
};
const pct = (n: number) => Number.isFinite(n) ? `${n.toFixed(2)}%` : '—';

function csvCell(value: unknown): string {
  return `"${String(value ?? '').replace(/"/g, '""')}"`;
}

function filingRateLabel(rates: any): string {
  const source = rates.rateSource === 'cfets' ? '中国外汇交易中心自动获取' : '手动录入';
  const dateText = rates.rateDateRequested && rates.rateDate && rates.rateDateRequested !== rates.rateDate
    ? `上一月末日 ${rates.rateDateRequested} 为非交易日，取最近公布日 ${rates.rateDate}`
    : `上一月最后一日 ${rates.rateDate}`;
  return `申报月 ${rates.filingMonth} ${dateText} 人民币汇率中间价（${source}）`;
}

function summaryRows(data: any): string[][] {
  const rows: string[][] = [];
  rows.push(['所选账户', data.selection.accounts.map((a: any) => a.name + (a.unassigned ? '（待归属）' : `（${a.currency}）`)).join('、') || '无']);
  rows.push(['纳税年度', data.selection.year]);
  rows.push(['地区口径', data.selection.region.key === 'all' ? '全部地区（按地区分别抵消）' : data.selection.region.label]);
  rows.push(['收益项目', data.selection.categories.map((c: any) => c.label).join('、')]);
  const rates = data.options.rates || {};
  rows.push(['折算汇率口径', rates.mode === 'filing'
    ? filingRateLabel(rates)
    : '当前记账汇率（估算）']);
  rows.push(['折算汇率', `1 USD = ¥${Number(rates.usdCnyRate).toFixed(4)}` +
    (rates.hkdCnyRate != null ? `；1 HKD = ¥${Number(rates.hkdCnyRate).toFixed(4)}` : '')]);
  rows.push(['各类别净额合计（人民币，仅参考）', data.summary.totals.netAfterOffset]);
  rows.push(['应纳税所得额（人民币）', data.summary.totals.taxableIncome]);
  rows.push(['估算应纳税额（人民币，20%）', data.summary.totals.estimatedTax]);
  rows.push(['境外已纳税额（人民币）', data.summary.totals.foreignTaxPaid]);
  rows.push(['可抵免境外税额（人民币，按类别限额）', data.summary.totals.foreignTaxCredit]);
  rows.push(['估算应补税额（人民币）', data.summary.totals.estimatedTaxPayable]);
  return rows;
}

function buildCsv(data: any): string {
  const lines: string[] = [];
  const push = (...cells: unknown[]) => lines.push(cells.map(csvCell).join(','));
  push('海外报税计算（中国大陆税收居民个人）');
  for (const row of summaryRows(data)) push(...row);
  push('');
  push('地区', '收益项目', '收益金额（CNY）', '亏损/支出（CNY）', '抵消后净额（CNY）', '应纳税所得额（CNY）',
    '境外已纳税额（CNY）', '估算税额（CNY）', '可抵免税额（CNY）', '估算应补税额（CNY）', '笔数', '已剔除笔数（不计税基）');
  for (const region of data.regions) {
    for (const item of region.categories) {
      push(region.label, item.label, item.grossGain, item.grossLoss, item.net, item.taxableIncome,
        item.foreignTaxPaid, item.estimatedTax, item.foreignTaxCredit, item.estimatedTaxPayable,
        item.recordCount, item.excludedCount);
    }
    push(region.label, '地区合计', region.totals.grossGain, region.totals.grossLoss,
      region.totals.netAfterOffset, region.totals.taxableIncome, region.totals.foreignTaxPaid,
      region.totals.estimatedTax, region.totals.foreignTaxCredit, region.totals.estimatedTaxPayable, '', '');
  }
  push('');
  push('地区', '收益合计（CNY）', '亏损合计（CNY）', '资本利得互抵金额（CNY）', '各类别净额合计（CNY）', '应纳税所得额（CNY）',
    '境外已纳税额（CNY）', '估算税额（CNY）', '可抵免税额（CNY）', '估算应补税额（CNY）');
  for (const region of data.regions) {
    const t = region.totals;
    push(region.label, t.grossGain, t.grossLoss, t.offsetAmount, t.netAfterOffset, t.taxableIncome,
      t.foreignTaxPaid, t.estimatedTax, t.foreignTaxCredit, t.estimatedTaxPayable);
  }
  push('');
  push('账户', '地区', '收益合计（CNY）', '亏损合计（CNY）', '各类别净额合计（CNY）');
  for (const region of data.regions) {
    for (const account of region.byAccount) {
      push(account.accountName, region.label, account.grossGain, account.grossLoss, account.net);
    }
  }
  return lines.join('\r\n');
}

function renderScope(data: any): string {
  const selection = data.selection;
  const rates = data.options.rates;
  const accountText = selection.accounts.length
    ? selection.accounts.map((account: any) => `${account.name}${account.unassigned ? '（待归属）' : `（${account.currency}）`}`).join('、')
    : '未选择';
  const rateText = `1 USD = ¥${Number(rates.usdCnyRate).toFixed(4)}` +
    (rates.hkdCnyRate != null ? `；1 HKD = ¥${Number(rates.hkdCnyRate).toFixed(4)}` : '') +
    (rates.mode === 'filing'
      ? `（${filingRateLabel(rates)}）`
      : '（当前记账汇率估算，非申报折算汇率）');
  return `
    <div class="sm-tax-scope">
      <h4>本次计算口径</h4>
      <dl>
        <div><dt>税务身份</dt><dd>中国大陆税收居民个人（境外所得分类所得）</dd></div>
        <div><dt>纳税年度</dt><dd>${escapeHtml(selection.year)} 年（1 月 1 日至 12 月 31 日）</dd></div>
        <div><dt>所选账户</dt><dd>${escapeHtml(accountText)}</dd></div>
        <div><dt>所选收益项目</dt><dd>${escapeHtml(selection.categories.map((c: any) => c.label).join('、'))}</dd></div>
        <div><dt>地区口径</dt><dd>${escapeHtml(selection.region.key === 'all' ? '全部地区（按地区分别计算，不跨地区互抵）' : selection.region.label)}</dd></div>
        <div><dt>折算汇率</dt><dd>${escapeHtml(rateText)}</dd></div>
      </dl>
      <p class="hint">计税规则：仅资本利得（财产转让所得）在同一地区、同一自然年度内允许盈亏互抵；股息红利、利息、其它收益分别单独计算，互不抵减。股息红利按毛额计税，境外已纳税额按类别分别限额抵免（股息预扣税仅抵股息税）；利息负项、回赠/奖赏类记录不计入税基。金额统一折算为人民币。</p>
    </div>`;
}

function renderSummaryCards(data: any): string {
  const totals = data.summary.totals;
  const card = (label: string, value: string, hint: string, valueClass = '') => `
    <div class="sm-tax-card">
      <div class="label">${escapeHtml(label)}</div>
      <div class="value ${valueClass}">${escapeHtml(value)}</div>
      <div class="hint">${escapeHtml(hint)}</div>
    </div>`;
  return `
    <div class="sm-tax-cards">
      ${card('各类别净额合计（人民币，参考）', CNSigned(totals.netAfterOffset), '仅资本利得在类别内互抵；其它类别不合并计税', cls(totals.netAfterOffset))}
      ${card('估算应纳税额（20%）', CN(totals.estimatedTax), '各收益类别分别按 20% 估算后合计')}
      ${card('境外已纳税额', CN(totals.foreignTaxPaid), '股息境外预扣税 / 股息税记录')}
      ${card('可抵免境外税额', CN(totals.foreignTaxCredit), '按类别分别限额（股息预扣税仅抵股息税）')}
      ${card('估算应补税额', CN(totals.estimatedTaxPayable), '各类别估算税额 − 可抵免税额')}
    </div>`;
}

function renderRegionTotals(data: any): string {
  if (!data.regions.length) {
    return `<p class="sm-tax-empty">所选账户与收益项目在 ${escapeHtml(data.selection.year)} 年没有可计算的收益记录。</p>`;
  }
  const rows = data.regions.map((region: any) => {
    const t = region.totals;
    const taxCells = region.overseas
      ? `<td>${CN(t.estimatedTax)}</td><td>${CN(t.foreignTaxCredit)}</td><td>${CN(t.estimatedTaxPayable)}</td>`
      : '<td colspan="3" class="sm-tax-domestic">境内所得，不估算境外税额</td>';
    return `<tr>
      <td>${escapeHtml(region.label)}${region.overseas ? '' : '（境内）'}</td>
      <td>${CN(t.grossGain)}</td>
      <td>${CN(t.grossLoss)}</td>
      <td>${CN(t.offsetAmount)}</td>
      <td class="${cls(t.netAfterOffset)}"><strong>${CNSigned(t.netAfterOffset)}</strong></td>
      <td>${CN(t.taxableIncome)}</td>
      <td>${CN(t.foreignTaxPaid)}</td>
      ${taxCells}
    </tr>`;
  }).join('');
  return `
    <h4>分地区税额汇总（人民币，按类别分别计税）</h4>
    <div class="sm-tax-table-scroll">
      <table class="sm-table sm-tax-table">
        <thead><tr>
          <th>地区</th><th>收益合计</th><th>亏损合计</th><th>资本利得互抵</th><th>各类别净额合计</th><th>应纳税所得额</th>
          <th>境外已纳税额</th><th>估算税额</th><th>可抵免税额</th><th>估算应补税额</th>
        </tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;
}

function renderCategoryTable(data: any): string {
  if (!data.regions.length) return '';
  const body = data.regions.map((region: any) => {
    const categoryRows = region.categories.map((item: any) => {
      const excludedNote = item.excludedCount
        ? `<div class="sm-tax-sub">已剔除 ${item.excludedCount} 笔（${CNSigned(item.excludedAmount)}）不计税基</div>`
        : '';
      const taxCells = region.overseas
        ? `<td>${CN(item.estimatedTax)}</td><td>${CN(item.foreignTaxCredit)}</td><td>${CN(item.estimatedTaxPayable)}</td>`
        : '<td>—</td><td>—</td><td>—</td>';
      return `
      <tr>
        <td class="sm-tax-indent">${escapeHtml(item.label)}${excludedNote}</td>
        <td>${item.grossGain ? '+¥' + fmt(item.grossGain) : '—'}</td>
        <td>${item.grossLoss ? '-¥' + fmt(Math.abs(item.grossLoss)) : '—'}</td>
        <td class="${cls(item.net)}"><strong>${CNSigned(item.net)}</strong></td>
        <td>${CN(item.foreignTaxPaid)}</td>
        ${taxCells}
        <td>${item.recordCount}</td>
        <td>${item.excludedCount || '—'}</td>
      </tr>`;
    }).join('');
    const t = region.totals;
    const subtotalTaxCells = region.overseas
      ? `<td>${CN(t.estimatedTax)}</td><td>${CN(t.foreignTaxCredit)}</td><td>${CN(t.estimatedTaxPayable)}</td>`
      : '<td>—</td><td>—</td><td>—</td>';
    return `
      <tr class="sm-tax-region-row">
        <td colspan="10"><strong>${escapeHtml(region.label)}</strong>${region.note ? `<span class="sm-tax-note">${escapeHtml(region.note)}</span>` : ''}</td>
      </tr>
      ${categoryRows}
      <tr class="sm-tax-subtotal-row">
        <td>${escapeHtml(region.label)} 合计（各类别分别计税）</td>
        <td>${CN(t.grossGain)}</td>
        <td>${CN(t.grossLoss)}</td>
        <td class="${cls(t.netAfterOffset)}"><strong>${CNSigned(t.netAfterOffset)}</strong></td>
        <td>${CN(t.foreignTaxPaid)}</td>
        ${subtotalTaxCells}
        <td>—</td>
        <td>—</td>
      </tr>`;
  }).join('');
  const globalRows = data.summary.byCategory.map((item: any) => `
    <tr>
      <td>${escapeHtml(item.label)}</td>
      <td>${CN(item.grossGain)}</td>
      <td>${CN(item.grossLoss)}</td>
      <td class="${cls(item.net)}"><strong>${CNSigned(item.net)}</strong></td>
      <td>${CN(item.estimatedTax)}</td>
      <td>${CN(item.estimatedTaxPayable)}</td>
      <td>${item.recordCount}</td>
      <td>${item.excludedCount || '—'}</td>
    </tr>`).join('');
  const totals = data.summary.totals;
  return `
    <h4>分地区 × 收益项目金额与税额（人民币）</h4>
    <div class="sm-tax-table-scroll">
      <table class="sm-table sm-tax-table">
        <thead><tr>
          <th>地区 / 收益项目</th><th>收益金额</th><th>亏损 / 支出</th><th>抵消后净额</th><th>境外已纳税额</th>
          <th>估算税额</th><th>可抵免税额</th><th>估算应补税额</th><th>笔数</th><th>已剔除</th>
        </tr></thead>
        <tbody>${body}</tbody>
        <tfoot>
          <tr class="sm-tax-grand-row">
            <td>全部所选地区合计（不跨地区互抵）</td>
            <td>${CN(totals.grossGain)}</td>
            <td>${CN(totals.grossLoss)}</td>
            <td class="${cls(totals.netAfterOffset)}"><strong>${CNSigned(totals.netAfterOffset)}</strong></td>
            <td>${CN(totals.foreignTaxPaid)}</td>
            <td>${CN(totals.estimatedTax)}</td>
            <td>${CN(totals.foreignTaxCredit)}</td>
            <td>${CN(totals.estimatedTaxPayable)}</td>
            <td>—</td>
            <td>—</td>
          </tr>
        </tfoot>
      </table>
    </div>
    <h4>各收益项目汇总（所有所选地区合计，仅参考）</h4>
    <div class="sm-tax-table-scroll">
      <table class="sm-table sm-tax-table">
        <thead><tr><th>收益项目</th><th>收益合计</th><th>亏损合计</th><th>抵消后净额</th><th>估算税额</th><th>估算应补税额</th><th>笔数</th><th>已剔除</th></tr></thead>
        <tbody>${globalRows}</tbody>
      </table>
    </div>`;
}

function renderAccountTable(data: any): string {
  const rows: string[] = [];
  for (const region of data.regions) {
    for (const account of region.byAccount) {
      rows.push(`<tr>
        <td>${escapeHtml(account.accountName)}</td>
        <td>${escapeHtml(region.label)}</td>
        <td>${CN(account.grossGain)}</td>
        <td>${CN(account.grossLoss)}</td>
        <td class="${cls(account.net)}">${CNSigned(account.net)}</td>
      </tr>`);
    }
  }
  if (!rows.length) return '';
  return `
    <h4>所选账户贡献（按地区列示，仅资本利得类别内互抵）</h4>
    <div class="sm-tax-table-scroll">
      <table class="sm-table sm-tax-table">
        <thead><tr><th>账户</th><th>地区</th><th>收益合计</th><th>亏损合计</th><th>各类别净额合计</th></tr></thead>
        <tbody>${rows.join('')}</tbody>
      </table>
    </div>`;
}

function renderIncomeDetails(data: any): string {
  const details = data.details;
  const rows = [
    ...details.dividends.map((row: any) => ({ ...row, kindLabel: '股息红利' })),
    ...details.interest.map((row: any) => ({ ...row, kindLabel: '利息' })),
    ...details.other.map((row: any) => ({ ...row, kindLabel: '其它收益' }))
  ].sort((a: any, b: any) => b.date.localeCompare(a.date) || a.accountName.localeCompare(b.accountName) || a.symbol.localeCompare(b.symbol));
  if (!rows.length) return '';
  const body = rows.map((row: any) => {
    const notes: string[] = [];
    if (row.excludedFromTax) notes.push(`不计入税基${row.excludeReason ? '：' + row.excludeReason : ''}`);
    if (row.foreignTaxNative > 0) notes.push(`券商预扣税 ${fmtMoney(row.foreignTaxNative, row.currency)}`);
    if (row.brokerFeeNative > 0) notes.push(`股息代收费 ${fmtMoney(row.brokerFeeNative, row.currency)}`);
    return `<tr>
      <td>${escapeHtml(row.date)}</td>
      <td>${escapeHtml(row.accountName)}</td>
      <td>${escapeHtml(row.regionLabel)}</td>
      <td>${escapeHtml(row.kindLabel)}</td>
      <td>${escapeHtml(row.symbol)}${row.name && row.name !== row.symbol ? `<div class="sm-tax-sub">${escapeHtml(row.name)}</div>` : ''}</td>
      <td>${fmtMoney(row.amountNative, row.currency)}</td>
      <td class="${cls(row.amountCny)}">${CNSigned(row.amountCny)}</td>
      <td>${escapeHtml(notes.join('；') || row.category || '—')}</td>
    </tr>`;
  }).join('');
  return `
    <details class="sm-tax-details">
      <summary>股息 / 利息 / 其它收支明细（${rows.length} 条）</summary>
      <div class="sm-tax-table-scroll">
        <table class="sm-table sm-tax-table">
          <thead><tr><th>日期</th><th>账户</th><th>地区</th><th>类别</th><th>代码 / 名称</th><th>原币金额</th><th>人民币金额</th><th>备注</th></tr></thead>
          <tbody>${body}</tbody>
        </table>
      </div>
    </details>`;
}

function renderCapitalGainDetails(data: any): string {
  const rows = data.details.capitalGains;
  if (!rows.length) return '';
  const body = rows.map((row: any) => `<tr>
    <td>${escapeHtml(row.date)}</td>
    <td>${escapeHtml(row.accountName)}</td>
    <td>${escapeHtml(row.regionLabel)}</td>
    <td>${escapeHtml(row.symbol)}${row.name && row.name !== row.symbol ? `<div class="sm-tax-sub">${escapeHtml(row.name)}</div>` : ''}</td>
    <td>${fmt(row.shares)}</td>
    <td>${fmtMoney(row.proceedsNative, row.currency)}</td>
    <td>${fmtMoney(row.costNative, row.currency)}</td>
    <td>${fmtMoney(row.feesNative, row.currency)}</td>
    <td class="${cls(row.gainNative)}">${row.gainNative > 0 ? '+' : ''}${fmtMoney(row.gainNative, row.currency)}</td>
    <td class="${cls(row.gainCny)}"><strong>${CNSigned(row.gainCny)}</strong></td>
  </tr>`).join('');
  return `
    <details class="sm-tax-details">
      <summary>资本利得逐笔明细（${rows.length} 条，FIFO）</summary>
      <div class="sm-tax-table-scroll">
        <table class="sm-table sm-tax-table">
          <thead><tr><th>卖出日期</th><th>账户</th><th>地区</th><th>代码 / 名称</th><th>份额</th><th>收入</th><th>买入成本</th><th>分摊费用</th><th>盈亏（原币）</th><th>盈亏（人民币）</th></tr></thead>
          <tbody>${body}</tbody>
        </table>
      </div>
    </details>`;
}

function renderForeignTaxDetails(data: any): string {
  const rows = data.details.foreignTaxes;
  if (!rows.length) return '';
  const body = rows.map((row: any) => `<tr>
    <td>${escapeHtml(row.date)}</td>
    <td>${escapeHtml(row.accountName)}</td>
    <td>${escapeHtml(row.regionLabel)}</td>
    <td>${escapeHtml(row.symbol)}${row.name && row.name !== row.symbol ? `<div class="sm-tax-sub">${escapeHtml(row.name)}</div>` : ''}</td>
    <td>${escapeHtml(row.source)}</td>
    <td>${fmtMoney(row.amountNative, row.currency)}</td>
    <td>${CN(row.amountCny)}</td>
  </tr>`).join('');
  return `
    <details class="sm-tax-details">
      <summary>境外已纳税额构成（${rows.length} 条）</summary>
      <div class="sm-tax-table-scroll">
        <table class="sm-table sm-tax-table">
          <thead><tr><th>日期</th><th>账户</th><th>地区</th><th>代码 / 名称</th><th>来源</th><th>原币税额</th><th>人民币</th></tr></thead>
          <tbody>${body}</tbody>
        </table>
      </div>
    </details>`;
}

function renderResult(data: any): string {
  const warnings = data.warnings?.length
    ? `<div class="sm-tax-warnings" role="status"><strong>数据提示</strong><ul>${data.warnings.map((w: string) => `<li>${escapeHtml(w)}</li>`).join('')}</ul></div>`
    : '';
  return `
    ${renderScope(data)}
    ${warnings}
    ${renderSummaryCards(data)}
    ${renderRegionTotals(data)}
    ${renderCategoryTable(data)}
    ${renderAccountTable(data)}
    ${renderIncomeDetails(data)}
    ${renderCapitalGainDetails(data)}
    ${renderForeignTaxDetails(data)}
    <p class="hint sm-tax-disclaimer">本结果依据股票管理模块已记录的交易、股息与税费数据自动估算，仅供个人所得税年度汇算参考，不构成税务意见。利息、股息、红利所得及财产转让所得按 20% 比例税率分别估算：仅资本利得（财产转让所得）允许在同一地区、同一纳税年度内盈亏互抵，净亏损按 0 且不结转、不抵其他类别；股息红利、利息及其它收益分别单独计算，利息负项及回赠/奖赏类记录不计入税基。境外已纳税额按类别分别限额抵免（股息预扣税仅抵股息税），超过部分可能按现行规定在以后 5 个纳税年度结转；不同地区之间不互抵。金额按所选折算汇率统一折算：当前记账汇率仅作估算；申报月口径按《个人所得税法实施条例》第三十二条填写办理申报上一月最后一日人民币汇率中间价（境外已纳税额按同一汇率折算）。请以税务机关口径及完税凭证为准。</p>`;
}

function renderControls(data: any, ui: any): string {
  const options = data.options;
  const accountBoxes = options.accounts.map((account: any) => `
    <label class="sm-tax-check">
      <input type="checkbox" data-tax-account value="${escapeHtml(account.id)}" ${ui.accounts.has(account.id) ? 'checked' : ''}>
      <span><strong>${escapeHtml(account.name)}</strong>${account.unassigned ? `（待归属 · ${account.tradeCount} 笔）` : ` · ${escapeHtml(account.currency)} · ${account.tradeCount} 笔`}</span>
    </label>`).join('');
  const categoryBoxes = options.categories.map((category: any) => `
    <label class="sm-tax-check">
      <input type="checkbox" data-tax-category value="${escapeHtml(category.key)}" ${ui.categories.has(category.key) ? 'checked' : ''}>
      <span><strong>${escapeHtml(category.label)}</strong><small>${escapeHtml(category.description)}</small></span>
    </label>`).join('');
  const yearOptions = options.years.map((year: string) =>
    `<option value="${escapeHtml(year)}" ${year === ui.year ? 'selected' : ''}>${escapeHtml(year)} 年</option>`).join('');
  const regionOptions = [
    `<option value="all" ${ui.region === 'all' ? 'selected' : ''}>全部地区（分地区计算）</option>`,
    ...options.regions.map((region: any) => `<option value="${escapeHtml(region.key)}" ${ui.region === region.key ? 'selected' : ''}>${escapeHtml(region.label)}</option>`)
  ].join('');
  const rateMode = ui.rateMode === 'filing' ? 'filing' : 'current';
  const manualHidden = rateMode === 'filing' ? '' : ' hidden';
  const emptyOptions = !options.accounts.length
    ? '<p class="sm-tax-empty">尚未创建证券账户且没有待归属交易，暂时无法计算。</p>'
    : '';
  return `
    <div class="sm-tax-head">
      <div>
        <h3>面向中国大陆税收居民个人的海外所得估算</h3>
        <p class="hint">按地区、自然年度与所选收益项目自动汇总；支持勾选纳入计算的证券账户。金额按所选折算汇率统一折算为人民币。</p>
      </div>
      <button type="button" class="btn ghost sm-btn-sm" data-tax-action="refresh">重新计算</button>
    </div>
    ${emptyOptions}
    <div class="sm-tax-controls">
      <div class="sm-tax-control-row">
        <label>纳税年度<select data-tax-year>${yearOptions}</select></label>
        <label>地区口径<select data-tax-region>${regionOptions}</select></label>
        <label>折算汇率<select data-tax-rate-mode>
          <option value="current" ${rateMode === 'current' ? 'selected' : ''}>当前记账汇率（估算）</option>
          <option value="filing" ${rateMode === 'filing' ? 'selected' : ''}>申报月上一月最后一日中间价（自动获取）</option>
        </select></label>
      </div>
      <div data-tax-rate-manual${manualHidden}>
        <div class="sm-tax-control-row">
          <label>申报月份<input type="month" data-tax-filing-month value="${escapeHtml(ui.filingMonth || '')}"></label>
        </div>
        <p class="hint" data-tax-auto-rates>${ui.rateMode === 'filing' ? `正在自动获取 ${escapeHtml(ui.filingMonth || '')} 上一月最后一日人民币汇率中间价…` : '选择申报月份后自动获取上一月最后一日人民币汇率中间价。'}</p>
        <p class="hint">按《个人所得税法实施条例》第三十二条，自动获取办理纳税申报的上一月最后一日人民币汇率中间价（遇非交易日取该日前最近一个公布日）；境外已纳税额按同一汇率折算。</p>
      </div>
      <div class="sm-tax-group">
        <div class="sm-tax-group-head">
          <strong>纳入计算的账户</strong>
          <span class="sm-tax-group-actions">
            <button type="button" class="btn link" data-tax-action="accounts-all">全选</button>
            <button type="button" class="btn link" data-tax-action="accounts-none">清空</button>
          </span>
        </div>
        <div class="sm-tax-checks sm-tax-checks--accounts">${accountBoxes || '<p class="hint">暂无账户</p>'}</div>
      </div>
      <div class="sm-tax-group">
        <div class="sm-tax-group-head">
          <strong>纳入计算的收益项目</strong>
          <span class="sm-tax-group-actions">
            <button type="button" class="btn link" data-tax-action="categories-all">全选</button>
            <button type="button" class="btn link" data-tax-action="categories-none">清空</button>
          </span>
        </div>
        <div class="sm-tax-checks sm-tax-checks--categories">${categoryBoxes}</div>
      </div>
    </div>
    <div data-tax-result aria-live="polite"></div>`;
}

export function openTaxReportModal(deps: StockTaxDeps): HTMLElement {
  const layer = openModal(
    '海外报税计算',
    '<div class="sm-tax-modal" data-tax-root aria-live="polite"><p class="hint">正在加载报税数据…</p></div>',
    '<button type="button" class="btn ghost" data-tax-export disabled>导出 CSV</button><button type="button" class="btn primary" data-close>关闭</button>',
    null,
    { size: 'xl' }
  );
  layer.querySelector('[role="dialog"]')?.classList.add('sm-modal--tax');
  const root = layer.querySelector('[data-tax-root]') as HTMLElement;
  const exportButton = layer.querySelector('[data-tax-export]') as HTMLButtonElement | null;

  const ui: {
    year: string;
    region: string;
    accounts: Set<string>;
    categories: Set<string>;
    rateMode: 'current' | 'filing';
    filingMonth: string;
  } = {
    year: '',
    region: 'all',
    accounts: new Set<string>(),
    categories: new Set<string>(),
    rateMode: 'current',
    filingMonth: ''
  };
  let options: any = null;
  let report: any = null;
  let requestSeq = 0;

  function persistUi(): void {
    if (!options) return;
    const validAccountIds = new Set(options.accounts.map((account: any) => account.id));
    const validCategoryKeys = new Set(options.categories.map((category: any) => category.key));
    const accounts = [...ui.accounts].filter((id) => validAccountIds.has(id));
    const categories = [...ui.categories].filter((key) => validCategoryKeys.has(key));
    writeStoredTaxSelection({
      year: ui.year,
      region: ui.region,
      accounts,
      categories,
      allAccounts: options.accounts.length > 0 && accounts.length === options.accounts.length,
      allCategories: options.categories.length > 0 && categories.length === options.categories.length,
      rateMode: ui.rateMode,
      filingMonth: ui.filingMonth
    });
  }

  function applyStoredSelection(saved: StoredTaxSelection | null): boolean {
    if (!saved || !options) return false;
    let applied = false;
    if (typeof saved.year === 'string' && options.years.includes(saved.year)) {
      ui.year = saved.year;
      applied = true;
    }
    const regionKeys = new Set(['all', ...options.regions.map((region: any) => region.key)]);
    if (typeof saved.region === 'string' && regionKeys.has(saved.region)) {
      ui.region = saved.region;
      applied = true;
    }
    const validAccountIds = new Set(options.accounts.map((account: any) => account.id));
    if (saved.allAccounts === true) {
      if (options.accounts.length > 0) {
        ui.accounts = new Set(options.accounts.map((account: any) => account.id));
        applied = true;
      }
    } else if (Array.isArray(saved.accounts)) {
      const selected = new Set(saved.accounts.filter((id) => typeof id === 'string' && validAccountIds.has(id)));
      if (selected.size > 0) {
        ui.accounts = selected;
        applied = true;
      }
    }
    const validCategoryKeys = new Set(options.categories.map((category: any) => category.key));
    if (saved.allCategories === true) {
      if (options.categories.length > 0) {
        ui.categories = new Set(options.categories.map((category: any) => category.key));
        applied = true;
      }
    } else if (Array.isArray(saved.categories)) {
      const selected = new Set(saved.categories.filter((key) => typeof key === 'string' && validCategoryKeys.has(key)));
      if (selected.size > 0) {
        ui.categories = selected;
        applied = true;
      }
    }
    const filingMonth = typeof saved.filingMonth === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(saved.filingMonth)
      ? saved.filingMonth
      : '';
    if (filingMonth) {
      ui.filingMonth = filingMonth;
      if (saved.rateMode === 'filing') {
        ui.rateMode = 'filing';
        applied = true;
      }
    }
    if (saved.rateMode === 'current') {
      ui.rateMode = 'current';
      applied = true;
    }
    return applied;
  }

  function buildQuery(): string {
    const ids = options ? options.accounts.filter((a: any) => ui.accounts.has(a.id)).map((a: any) => a.id) : [...ui.accounts];
    const categories = options ? options.categories.filter((c: any) => ui.categories.has(c.key)).map((c: any) => c.key) : [...ui.categories];
    const params = new URLSearchParams();
    params.set('year', ui.year || (report?.selection?.year ?? ''));
    params.set('region', ui.region || 'all');
    params.set('accounts', ids.join(','));
    params.set('categories', categories.join(','));
    params.set('rateMode', ui.rateMode);
    if (ui.rateMode === 'filing') {
      params.set('filingMonth', ui.filingMonth);
    }
    return params.toString();
  }

  function resultElement(): HTMLElement | null {
    return root.querySelector('[data-tax-result]') as HTMLElement | null;
  }

  function setAutoRateNote(text: string): void {
    const note = root.querySelector('[data-tax-auto-rates]') as HTMLElement | null;
    if (note) note.textContent = text;
  }

  function autoRateNoteText(data: any): string {
    const rates = data?.options?.rates;
    if (!rates || rates.mode !== 'filing') {
      return ui.filingMonth
        ? `将自动获取 ${ui.filingMonth} 申报对应的上一月最后一日人民币汇率中间价。`
        : '选择申报月份后自动获取上一月最后一日人民币汇率中间价。';
    }
    const requested = rates.rateDateRequested;
    const actual = rates.rateDate;
    const dateNote = requested && actual && requested !== actual
      ? `上一月末日 ${requested} 为非交易日，取最近公布日 ${actual}`
      : `${actual || requested || ''}`;
    const source = rates.rateSource === 'cfets' ? '自动获取' : '手动录入';
    return `1 USD = ¥${Number(rates.usdCnyRate).toFixed(4)}；1 HKD = ¥${Number(rates.hkdCnyRate).toFixed(4)}（${dateNote} 人民币汇率中间价，${source}）`;
  }

  function showResultMessage(message: string, isError = false): void {
    const target = resultElement();
    if (!target) return;
    target.innerHTML = `<p class="${isError ? 'sm-error' : 'sm-tax-empty'}" ${isError ? 'role="alert"' : ''}>${escapeHtml(message)}</p>`;
  }

  async function requestReport(): Promise<void> {
    if (ui.accounts.size === 0) {
      showResultMessage('请至少勾选一个需要纳入计算的账户。');
      return;
    }
    if (ui.categories.size === 0) {
      showResultMessage('请至少勾选一类需要纳入计算的收益项目。');
      return;
    }
    if (ui.rateMode === 'filing') {
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(ui.filingMonth || '')) {
        setAutoRateNote('请输入有效的申报月份。');
        showResultMessage('请选择有效的申报月份。');
        return;
      }
      setAutoRateNote(`正在自动获取 ${ui.filingMonth} 申报对应的上一月最后一日人民币汇率中间价…`);
    }
    const seq = ++requestSeq;
    const target = resultElement();
    if (target) {
      target.setAttribute('aria-busy', 'true');
      target.innerHTML = '<p class="hint">正在计算报税结果…</p>';
    }
    try {
      const data = await deps.api('/tax/report?' + buildQuery());
      if (seq !== requestSeq || !layer.isConnected) return;
      report = data;
      if (ui.rateMode === 'filing') setAutoRateNote(autoRateNoteText(data));
      if (exportButton) exportButton.disabled = false;
      const current = resultElement();
      if (current) {
        current.removeAttribute('aria-busy');
        current.innerHTML = renderResult(data);
      }
    } catch (error: any) {
      if (seq !== requestSeq || !layer.isConnected) return;
      if (ui.rateMode === 'filing') setAutoRateNote('未能自动获取该申报月份对应的中间价，请稍后重试。');
      showResultMessage(error?.message || '报税计算失败', true);
      deps.toastErr(error?.message || '报税计算失败');
    }
  }

  function bindInitial(data: any): void {
    options = data.options;
    ui.year = data.selection.year;
    ui.region = data.selection.region.key;
    ui.accounts = new Set(data.selection.accounts.map((account: any) => account.id));
    ui.categories = new Set(data.selection.categories.map((category: any) => category.key));
    const rates = data.options.rates || {};
    const yearNumber = Number(data.selection.year) || new Date().getFullYear();
    ui.rateMode = rates.mode === 'filing' ? 'filing' : 'current';
    ui.filingMonth = rates.filingMonth || `${yearNumber + 1}-03`;
  }

  function attachEvents(): void {
    root.addEventListener('change', (event: Event) => {
      const target = event.target as HTMLInputElement | HTMLSelectElement;
      if (!target) return;
      if (target.matches('[data-tax-year]')) {
        ui.year = target.value;
        persistUi();
        void requestReport();
      } else if (target.matches('[data-tax-region]')) {
        ui.region = target.value;
        persistUi();
        void requestReport();
      } else if (target.matches('[data-tax-rate-mode]')) {
        ui.rateMode = target.value === 'filing' ? 'filing' : 'current';
        const manual = root.querySelector('[data-tax-rate-manual]') as HTMLElement | null;
        if (manual) manual.hidden = ui.rateMode !== 'filing';
        persistUi();
        void requestReport();
      } else if (target.matches('[data-tax-filing-month]')) {
        ui.filingMonth = target.value;
        persistUi();
        void requestReport();
      } else if (target.matches('[data-tax-account]')) {
        const input = target as HTMLInputElement;
        if (input.checked) ui.accounts.add(input.value); else ui.accounts.delete(input.value);
        persistUi();
        void requestReport();
      } else if (target.matches('[data-tax-category]')) {
        const input = target as HTMLInputElement;
        if (input.checked) ui.categories.add(input.value); else ui.categories.delete(input.value);
        persistUi();
        void requestReport();
      }
    });
    root.addEventListener('click', (event: Event) => {
      const button = (event.target as HTMLElement).closest('[data-tax-action]') as HTMLButtonElement | null;
      if (!button) return;
      const action = button.dataset.taxAction;
      if (action === 'refresh') {
        void requestReport();
        return;
      }
      if (action === 'accounts-all' || action === 'accounts-none') {
        const check = action === 'accounts-all';
        root.querySelectorAll<HTMLInputElement>('[data-tax-account]').forEach((input) => { input.checked = check; });
        ui.accounts = new Set(check && options ? options.accounts.map((account: any) => account.id) : []);
        persistUi();
        void requestReport();
        return;
      }
      if (action === 'categories-all' || action === 'categories-none') {
        const check = action === 'categories-all';
        root.querySelectorAll<HTMLInputElement>('[data-tax-category]').forEach((input) => { input.checked = check; });
        ui.categories = new Set(check && options ? options.categories.map((category: any) => category.key) : []);
        persistUi();
        void requestReport();
      }
    });
  }

  exportButton?.addEventListener('click', () => {
    if (!report) return;
    const blob = new Blob(['\ufeff' + buildCsv(report)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `海外报税_${report.selection.year}.csv`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    deps.toastOk('报税结果已导出 CSV');
  });

  const storedSelection = readStoredTaxSelection();
  void (async () => {
    try {
      const data = await deps.api('/tax/report');
      if (!layer.isConnected) return;
      report = data;
      bindInitial(data);
      const appliedStored = applyStoredSelection(storedSelection);
      root.innerHTML = renderControls(data, ui);
      attachEvents();
      if (appliedStored) {
        await requestReport();
      } else {
        const target = resultElement();
        if (target) target.innerHTML = renderResult(data);
        if (exportButton) exportButton.disabled = false;
      }
    } catch (error: any) {
      if (!layer.isConnected) return;
      root.innerHTML = `<p class="sm-error" role="alert">${escapeHtml(error?.message || '报税数据加载失败')}</p>`;
      deps.toastErr(error?.message || '报税数据加载失败');
    }
  })();

  return layer;
}
