import { Decimal, roundDecimal } from '../../shared/portfolio-decimal.js';
import { hongKongFundIsin } from '../../shared/fund-holdings.js';
import { tradesWithReinvestmentIncome } from '../../shared/fund-reinvestment.js';
import { isDividendTax } from '../../shared/dividend-tax.js';
import { inferMarket, normalizeSymbol } from './markets.js';
import { tradeCalendarDate, tradeCurrency } from './trades.js';

export const TAX_RATE_PERCENT = 20;
const TAX_RATE = new Decimal(TAX_RATE_PERCENT).div(100);
const DEFAULT_USD_CNY_RATE = 7.2;

export const TAX_CATEGORIES = Object.freeze([
  {
    key: 'capitalGain',
    label: '资本利得',
    description: '股票、期权、场外基金卖出按 FIFO 计算的已实现盈亏，已扣除分摊的买入/卖出费用'
  },
  {
    key: 'dividend',
    label: '股息红利',
    description: '现金股息、基金分红与红利再投资估算收入（按毛额计入）；境外已预扣税单列用于抵免'
  },
  {
    key: 'interest',
    label: '利息',
    description: '存款、债券、回购等利息收入（扣除对应费用）'
  },
  {
    key: 'other',
    label: '其它收益',
    description: '未归入股息、利息的其它收支，收入为正、支出为负'
  }
]);

export const TAX_REGIONS = Object.freeze([
  { key: 'US', label: '美国', overseas: true },
  { key: 'HK', label: '中国香港', overseas: true },
  { key: 'CN', label: '中国大陆', overseas: false, note: '中国境内所得仅列示，不纳入境外税额估算' }
]);

const CATEGORY_MAP = new Map(TAX_CATEGORIES.map((item) => [item.key, item]));
const REGION_MAP = new Map(TAX_REGIONS.map((item) => [item.key, item]));

function dec(value) {
  const number = Number(value);
  return new Decimal(Number.isFinite(number) ? number : 0);
}

function roundMoney(value) {
  return roundDecimal(value, 2);
}

function normalizeOtherCategory(value) {
  return String(value || '').normalize('NFKC').trim();
}

function isWithholdingCategory(category) {
  return isDividendTax(category) || /股息税|预扣税|withholding\s*tax/i.test(category);
}

function isDividendCategory(category) {
  return !isWithholdingCategory(category) && /股息|分红|红利|dividend/i.test(category);
}

function isInterestCategory(category) {
  return !isWithholdingCategory(category) && /利息|interest/i.test(category);
}

function currentShanghaiYear(now) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric' }).format(now);
}

/** Map a trade to its income source region (US / HK / CN). */
export function taxRegionForTrade(trade) {
  const rawSymbol = String(trade?.symbol || '').trim().toUpperCase();
  const isPlaceholder = !rawSymbol || ['OTHER', '--', '—', 'N/A'].includes(rawSymbol);
  if (!isPlaceholder) {
    const symbol = normalizeSymbol(rawSymbol);
    if (hongKongFundIsin(symbol)) return 'HK';
    if (/^\d{6}\.OF$/i.test(symbol)) return 'CN';
    const market = inferMarket(symbol);
    if (market === 'HK') return 'HK';
    if (market === 'CN') return 'CN';
    if (market === 'US' || market === 'OPTION') return 'US';
  }
  const currency = String(tradeCurrency(trade) || trade?.currency || 'USD').toUpperCase();
  if (currency === 'CNY') return 'CN';
  if (currency === 'HKD') return 'HK';
  return 'US';
}

function tradeDateKey(trade) {
  const key = tradeCalendarDate(trade?.trade_date);
  return typeof key === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(key) ? key : '';
}

function compareTradesForFifo(a, b) {
  const opening = Number(!a.openingFund) - Number(!b.openingFund);
  if (opening !== 0) return opening;
  const timeA = Date.parse(a.trade_date);
  const timeB = Date.parse(b.trade_date);
  const ta = Number.isFinite(timeA) ? timeA : 0;
  const tb = Number.isFinite(timeB) ? timeB : 0;
  if (ta !== tb) return ta - tb;
  const typeOrder = (trade) => trade.type === 'buy' ? 0 : trade.type === 'sell' ? 1 : 2;
  const typeDiff = typeOrder(a) - typeOrder(b);
  if (typeDiff !== 0) return typeDiff;
  return String(a.id || '').localeCompare(String(b.id || ''));
}

function optionalStringList(value, label) {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) throw new Error(`${label}格式无效`);
  return value.map((item) => String(item ?? '').trim());
}

/**
 * Build the overseas income tax estimate for a mainland-China tax resident.
 *
 * Offsetting rule: only within the same region and the same Gregorian tax year.
 * Different regions and different years never offset each other.
 */
export function buildTaxReport(rawTrades, options = {}) {
  const inputTrades = Array.isArray(rawTrades) ? rawTrades : [];
  const openingTrades = Array.isArray(options.openingTrades) ? options.openingTrades : [];
  const trades = [...openingTrades, ...tradesWithReinvestmentIncome(inputTrades)];
  const accountsInput = Array.isArray(options.accounts) ? options.accounts : [];
  const now = options.now instanceof Date && !Number.isNaN(options.now.getTime()) ? options.now : new Date();
  const nowYear = currentShanghaiYear(now);

  const accounts = [];
  const accountMap = new Map();
  for (const raw of accountsInput) {
    const id = String(raw?.id || '').trim();
    if (!id || accountMap.has(id) || id === 'unassigned') continue;
    const item = {
      id,
      name: String(raw?.name || id).trim() || id,
      currency: String(raw?.currency || 'USD').trim().toUpperCase() || 'USD'
    };
    accounts.push(item);
    accountMap.set(id, item);
  }

  const bucketForTrade = (trade) => {
    const id = String(trade?.account_id || '').trim();
    return id && accountMap.has(id) ? id : 'unassigned';
  };

  const tradeCounts = new Map(accounts.map((account) => [account.id, 0]));
  let unassignedCount = 0;
  for (const trade of inputTrades) {
    if (!trade || trade.openingFund) continue;
    const bucket = bucketForTrade(trade);
    if (bucket === 'unassigned') unassignedCount += 1;
    else tradeCounts.set(bucket, (tradeCounts.get(bucket) || 0) + 1);
  }
  const optionAccounts = accounts.map((account) => ({
    ...account,
    unassigned: false,
    tradeCount: tradeCounts.get(account.id) || 0
  }));
  if (unassignedCount > 0) {
    optionAccounts.push({
      id: 'unassigned',
      name: '待归属交易',
      currency: '',
      unassigned: true,
      tradeCount: unassignedCount
    });
  }
  const optionAccountMap = new Map(optionAccounts.map((account) => [account.id, account]));
  const accountOrder = new Map(optionAccounts.map((account, index) => [account.id, index]));
  const accountNameFor = (id) => optionAccountMap.get(id)?.name || '待归属交易';

  const requestedAccountIds = optionalStringList(options.accountIds, '账户列表');
  let selectedAccountIds;
  if (requestedAccountIds === undefined) {
    selectedAccountIds = optionAccounts.map((account) => account.id);
  } else {
    if (requestedAccountIds.length === 0) throw new Error('请至少选择一个账户');
    const seen = new Set();
    for (const id of requestedAccountIds) {
      if (!optionAccountMap.has(id)) throw new Error('所选账户不存在或无权访问');
      seen.add(id);
    }
    selectedAccountIds = optionAccounts.filter((account) => seen.has(account.id)).map((account) => account.id);
  }
  const selectedAccountSet = new Set(selectedAccountIds);

  const requestedCategories = optionalStringList(options.categories, '收益项目');
  let selectedCategoryKeys;
  if (requestedCategories === undefined) {
    selectedCategoryKeys = TAX_CATEGORIES.map((item) => item.key);
  } else {
    if (requestedCategories.length === 0) throw new Error('请至少选择一类收益项目');
    const seen = new Set();
    for (const key of requestedCategories) {
      if (!CATEGORY_MAP.has(key)) throw new Error('所选收益项目无效');
      seen.add(key);
    }
    selectedCategoryKeys = TAX_CATEGORIES.filter((item) => seen.has(item.key)).map((item) => item.key);
  }
  const selectedCategorySet = new Set(selectedCategoryKeys);

  const regionRaw = options.region === undefined || options.region === null || String(options.region).trim() === ''
    ? 'all'
    : String(options.region).trim();
  if (regionRaw !== 'all' && !REGION_MAP.has(regionRaw)) throw new Error('请选择有效的地区');
  const selectedRegionKey = regionRaw;

  const dataYears = new Set();
  for (const trade of trades) {
    if (!trade || trade.openingFund) continue;
    const dateKey = tradeDateKey(trade);
    if (dateKey) dataYears.add(dateKey.slice(0, 4));
  }
  const availableYears = [...new Set([...dataYears, nowYear])].sort((a, b) => b.localeCompare(a));
  const defaultYear = [...dataYears].sort((a, b) => b.localeCompare(a))[0] || nowYear;

  let selectedYear;
  if (options.year === undefined || options.year === null) {
    selectedYear = defaultYear;
  } else {
    const rawYear = String(options.year).trim();
    if (!/^\d{4}$/.test(rawYear) || Number(rawYear) < 1990 || Number(rawYear) > 2200) {
      throw new Error('请选择有效的纳税年度');
    }
    selectedYear = rawYear;
  }

  const usdCnyRateInput = Number(options.usdCnyRate) > 0 ? Number(options.usdCnyRate) : DEFAULT_USD_CNY_RATE;
  const usdCnyRate = new Decimal(usdCnyRateInput);
  const usdHkdRateInput = Number(options.usdHkdRate);
  const usdHkdRate = Number.isFinite(usdHkdRateInput) && usdHkdRateInput > 0 ? new Decimal(usdHkdRateInput) : null;
  const hkdCnyRate = usdHkdRate ? usdCnyRate.div(usdHkdRate) : null;

  function toCny(value, currency) {
    const amount = value instanceof Decimal ? value : dec(value);
    const cur = String(currency || 'USD').toUpperCase();
    if (cur === 'CNY') return amount;
    if (cur === 'HKD') {
      if (!usdHkdRate || !hkdCnyRate) throw new Error('缺少美元兑港币汇率，请先刷新价格更新汇率');
      return amount.div(usdHkdRate).times(usdCnyRate);
    }
    return amount.times(usdCnyRate);
  }

  // Capital gains: FIFO per account + symbol across all history, realized on sell date.
  const capitalGains = [];
  const unmatchedIssues = [];
  const fifoTrades = trades.filter((trade) => trade && ['buy', 'sell'].includes(trade.type));
  fifoTrades.sort(compareTradesForFifo);
  const queues = new Map();
  for (const trade of fifoTrades) {
    const symbol = normalizeSymbol(trade.symbol) || String(trade.symbol || '').trim().toUpperCase();
    if (!symbol) continue;
    const accountId = bucketForTrade(trade);
    const queueKey = `${accountId}\u0000${symbol}`;
    if (!queues.has(queueKey)) queues.set(queueKey, []);
    const queue = queues.get(queueKey);
    if (trade.type === 'buy') {
      const shares = dec(trade.shares);
      if (!shares.gt(0)) continue;
      queue.push({
        shares,
        cost: dec(trade.total_amount),
        commission: dec(trade.commission)
      });
      continue;
    }

    const shares = dec(trade.shares);
    if (!shares.gt(0)) continue;
    let remaining = shares;
    let matched = new Decimal(0);
    let matchedCost = new Decimal(0);
    let matchedBuyFee = new Decimal(0);
    while (remaining.gt(0) && queue.length > 0) {
      const lot = queue[0];
      const used = Decimal.min(remaining, lot.shares);
      const ratio = used.div(lot.shares);
      const costUsed = lot.cost.times(ratio);
      const feeUsed = lot.commission.times(ratio);
      matched = matched.plus(used);
      matchedCost = matchedCost.plus(costUsed);
      matchedBuyFee = matchedBuyFee.plus(feeUsed);
      lot.shares = lot.shares.minus(used);
      lot.cost = lot.cost.minus(costUsed);
      lot.commission = lot.commission.minus(feeUsed);
      remaining = remaining.minus(used);
      if (lot.shares.lte(1e-12)) queue.shift();
    }

    const dateKey = tradeDateKey(trade);
    if (!dateKey) continue;
    const year = dateKey.slice(0, 4);
    if (remaining.gt(1e-8)) {
      unmatchedIssues.push({
        year,
        accountId,
        region: taxRegionForTrade(trade),
        date: dateKey,
        symbol,
        shares: remaining.toNumber()
      });
    }
    if (!matched.gt(0)) continue;
    const matchedRatio = matched.div(shares);
    const proceeds = dec(trade.total_amount).times(matchedRatio);
    const sellFee = dec(trade.commission).times(matchedRatio);
    const gain = proceeds.minus(matchedCost).minus(matchedBuyFee).minus(sellFee);
    capitalGains.push({
      year,
      accountId,
      region: taxRegionForTrade(trade),
      date: dateKey,
      symbol,
      name: String(trade.name || symbol),
      shares: matched.toNumber(),
      currency: tradeCurrency(trade),
      proceedsNative: proceeds.toNumber(),
      costNative: matchedCost.toNumber(),
      feesNative: matchedBuyFee.plus(sellFee).toNumber(),
      gainNative: gain.toNumber(),
      unmatchedShares: remaining.toNumber()
    });
  }

  // Dividends / interest / other income and foreign withholding records.
  const dividendRecords = [];
  const interestRecords = [];
  const otherRecords = [];
  const explicitTaxRecords = [];
  for (const trade of trades) {
    if (!trade || trade.type !== 'other' || trade.openingFund) continue;
    const dateKey = tradeDateKey(trade);
    if (!dateKey) continue;
    const year = dateKey.slice(0, 4);
    const accountId = bucketForTrade(trade);
    const region = taxRegionForTrade(trade);
    const symbol = normalizeSymbol(trade.symbol) || String(trade.symbol || '').trim().toUpperCase() || 'OTHER';
    const name = String(trade.name || symbol);
    const currency = tradeCurrency(trade);
    const category = normalizeOtherCategory(trade.other_category) || '未分类收支';
    const base = { year, accountId, region, date: dateKey, symbol, name, currency };

    if (isWithholdingCategory(category)) {
      explicitTaxRecords.push({
        ...base,
        source: '股息税记录',
        category,
        amountNative: Math.abs(dec(trade.total_amount).toNumber())
      });
      continue;
    }
    if (isDividendCategory(category)) {
      const grossMeta = Number(trade.broker_gross_dividend);
      const gross = Number.isFinite(grossMeta) && grossMeta > 0 ? grossMeta : dec(trade.total_amount).toNumber();
      const taxMeta = Number(trade.broker_withholding_tax);
      const brokerTax = Number.isFinite(taxMeta) && taxMeta > 0 ? taxMeta : 0;
      const feeMeta = Number(trade.broker_dividend_fee);
      dividendRecords.push({
        ...base,
        kind: 'dividend',
        category,
        amountNative: gross,
        brokerTaxNative: brokerTax,
        brokerFeeNative: Number.isFinite(feeMeta) && feeMeta > 0 ? feeMeta : 0
      });
      continue;
    }
    const amount = dec(trade.total_amount).minus(dec(trade.commission)).toNumber();
    const record = {
      ...base,
      kind: isInterestCategory(category) ? 'interest' : 'other',
      category,
      amountNative: amount
    };
    if (record.kind === 'interest') interestRecords.push(record);
    else otherRecords.push(record);
  }

  // Explicit 股息税 rows and broker withholding metadata may describe the same tax.
  const explicitTaxKeys = new Set(
    explicitTaxRecords.map((record) => `${record.accountId}|${record.date}|${record.symbol}`)
  );
  const taxEntries = explicitTaxRecords.map((record) => ({
    year: record.year,
    accountId: record.accountId,
    region: record.region,
    date: record.date,
    symbol: record.symbol,
    name: record.name,
    currency: record.currency,
    amountNative: record.amountNative,
    source: record.source
  }));
  for (const record of dividendRecords) {
    if (!(record.brokerTaxNative > 0)) continue;
    const key = `${record.accountId}|${record.date}|${record.symbol}`;
    if (explicitTaxKeys.has(key)) {
      record.brokerTaxNative = 0;
      continue;
    }
    taxEntries.push({
      year: record.year,
      accountId: record.accountId,
      region: record.region,
      date: record.date,
      symbol: record.symbol,
      name: record.name,
      currency: record.currency,
      amountNative: record.brokerTaxNative,
      source: '券商预扣税'
    });
  }

  const kindRecords = {
    capitalGain: capitalGains,
    dividend: dividendRecords,
    interest: interestRecords,
    other: otherRecords
  };

  const selectedCategories = TAX_CATEGORIES.filter((category) => selectedCategorySet.has(category.key));
  const selectedRegionDefs = selectedRegionKey === 'all'
    ? TAX_REGIONS
    : TAX_REGIONS.filter((region) => region.key === selectedRegionKey);

  const inSelectedScope = (record) =>
    selectedAccountSet.has(record.accountId)
    && record.year === selectedYear
    && (selectedRegionKey === 'all' || record.region === selectedRegionKey);

  const regions = [];
  for (const regionDef of selectedRegionDefs) {
    const categoryResults = [];
    let regionHasRecords = false;

    for (const category of selectedCategories) {
      const records = (kindRecords[category.key] || []).filter(
        (record) => inSelectedScope(record) && record.region === regionDef.key
      );
      if (records.length > 0) regionHasRecords = true;

      let grossGain = new Decimal(0);
      let grossLoss = new Decimal(0);
      const byAccountMap = new Map();
      for (const record of records) {
        const nativeAmount = category.key === 'capitalGain' ? record.gainNative : record.amountNative;
        const amountCny = toCny(nativeAmount, record.currency);
        if (amountCny.gt(0)) grossGain = grossGain.plus(amountCny);
        else if (amountCny.lt(0)) grossLoss = grossLoss.plus(amountCny);

        let accountEntry = byAccountMap.get(record.accountId);
        if (!accountEntry) {
          accountEntry = {
            accountId: record.accountId,
            accountName: accountNameFor(record.accountId),
            currency: accountMap.get(record.accountId)?.currency || record.currency,
            grossGain: new Decimal(0),
            grossLoss: new Decimal(0),
            recordCount: 0
          };
          byAccountMap.set(record.accountId, accountEntry);
        }
        if (amountCny.gt(0)) accountEntry.grossGain = accountEntry.grossGain.plus(amountCny);
        else if (amountCny.lt(0)) accountEntry.grossLoss = accountEntry.grossLoss.plus(amountCny);
        accountEntry.recordCount += 1;
      }
      const byAccount = [...byAccountMap.values()]
        .sort((a, b) => (accountOrder.get(a.accountId) ?? 9999) - (accountOrder.get(b.accountId) ?? 9999))
        .map((entry) => ({
          accountId: entry.accountId,
          accountName: entry.accountName,
          currency: entry.currency,
          grossGain: roundMoney(entry.grossGain),
          grossLoss: roundMoney(entry.grossLoss),
          net: roundMoney(entry.grossGain.plus(entry.grossLoss)),
          recordCount: entry.recordCount
        }));
      categoryResults.push({
        key: category.key,
        label: category.label,
        description: category.description,
        ratePercent: TAX_RATE_PERCENT,
        grossGain: roundMoney(grossGain),
        grossLoss: roundMoney(grossLoss),
        net: roundMoney(grossGain.plus(grossLoss)),
        foreignTaxPaid: 0,
        recordCount: records.length,
        byAccount
      });
    }

    let foreignTaxPaidDec = new Decimal(0);
    if (regionDef.overseas && selectedCategorySet.has('dividend')) {
      for (const entry of taxEntries) {
        if (!inSelectedScope(entry) || entry.region !== regionDef.key) continue;
        foreignTaxPaidDec = foreignTaxPaidDec.plus(toCny(entry.amountNative, entry.currency));
      }
    }
    const foreignTaxPaid = roundMoney(foreignTaxPaidDec);
    if (selectedCategorySet.has('dividend')) {
      const dividendCategory = categoryResults.find((item) => item.key === 'dividend');
      if (dividendCategory) dividendCategory.foreignTaxPaid = foreignTaxPaid;
    }
    if (!regionHasRecords && foreignTaxPaid === 0) continue;

    let totalGain = 0;
    let totalLoss = 0;
    let totalNet = 0;
    for (const item of categoryResults) {
      totalGain = roundMoney(dec(totalGain).plus(item.grossGain));
      totalLoss = roundMoney(dec(totalLoss).plus(item.grossLoss));
      totalNet = roundMoney(dec(totalNet).plus(item.net));
    }
    const offsetAmount = roundMoney(Decimal.min(totalGain, Math.abs(totalLoss)));
    const estimatedTax = regionDef.overseas && totalNet > 0
      ? roundMoney(dec(totalNet).times(TAX_RATE))
      : 0;
    const foreignTaxCredit = roundMoney(Decimal.min(foreignTaxPaid, estimatedTax));
    const estimatedTaxPayable = roundMoney(Math.max(0, estimatedTax - foreignTaxCredit));
    const excessForeignTax = roundMoney(Math.max(0, foreignTaxPaid - foreignTaxCredit));

    const accountTotals = new Map();
    for (const item of categoryResults) {
      for (const accountItem of item.byAccount) {
        let entry = accountTotals.get(accountItem.accountId);
        if (!entry) {
          entry = {
            accountId: accountItem.accountId,
            accountName: accountItem.accountName,
            currency: accountItem.currency,
            grossGain: 0,
            grossLoss: 0,
            net: 0
          };
          accountTotals.set(accountItem.accountId, entry);
        }
        entry.grossGain = roundMoney(dec(entry.grossGain).plus(accountItem.grossGain));
        entry.grossLoss = roundMoney(dec(entry.grossLoss).plus(accountItem.grossLoss));
        entry.net = roundMoney(dec(entry.net).plus(accountItem.net));
      }
    }
    const byAccount = [...accountTotals.values()].sort(
      (a, b) => (accountOrder.get(a.accountId) ?? 9999) - (accountOrder.get(b.accountId) ?? 9999)
    );

    regions.push({
      key: regionDef.key,
      label: regionDef.label,
      overseas: regionDef.overseas,
      note: regionDef.note || '',
      categories: categoryResults,
      byAccount,
      totals: {
        grossGain: totalGain,
        grossLoss: totalLoss,
        offsetAmount,
        netAfterOffset: totalNet,
        estimatedTax,
        foreignTaxPaid,
        foreignTaxCredit,
        estimatedTaxPayable,
        excessForeignTax,
        ratePercent: TAX_RATE_PERCENT
      }
    });
  }

  const categorySummary = selectedCategories.map((category) => {
    let grossGain = 0;
    let grossLoss = 0;
    let net = 0;
    let recordCount = 0;
    for (const region of regions) {
      const item = region.categories.find((entry) => entry.key === category.key);
      if (!item) continue;
      grossGain = roundMoney(dec(grossGain).plus(item.grossGain));
      grossLoss = roundMoney(dec(grossLoss).plus(item.grossLoss));
      net = roundMoney(dec(net).plus(item.net));
      recordCount += item.recordCount;
    }
    return {
      key: category.key,
      label: category.label,
      ratePercent: TAX_RATE_PERCENT,
      grossGain,
      grossLoss,
      net,
      recordCount
    };
  });

  const totals = {
    grossGain: 0,
    grossLoss: 0,
    offsetAmount: 0,
    netAfterOffset: 0,
    estimatedTax: 0,
    foreignTaxPaid: 0,
    foreignTaxCredit: 0,
    estimatedTaxPayable: 0,
    excessForeignTax: 0,
    ratePercent: TAX_RATE_PERCENT
  };
  for (const region of regions) {
    for (const key of ['grossGain', 'grossLoss', 'offsetAmount', 'netAfterOffset', 'estimatedTax',
      'foreignTaxPaid', 'foreignTaxCredit', 'estimatedTaxPayable', 'excessForeignTax']) {
      totals[key] = roundMoney(dec(totals[key]).plus(region.totals[key]));
    }
  }

  const warnings = [];
  const selectedUnmatched = unmatchedIssues.filter(
    (issue) => selectedAccountSet.has(issue.accountId) && issue.year === selectedYear
      && (selectedRegionKey === 'all' || issue.region === selectedRegionKey)
      && selectedCategorySet.has('capitalGain')
  );
  if (selectedUnmatched.length > 0) {
    const sample = selectedUnmatched.slice(0, 3)
      .map((issue) => `${issue.date} ${issue.symbol}（${accountNameFor(issue.accountId)}，${issue.shares} 份）`)
      .join('、');
    warnings.push(`有 ${selectedUnmatched.length} 笔卖出缺少对应买入批次，未匹配部分未计入资本利得：${sample}${selectedUnmatched.length > 3 ? ' 等' : ''}`);
  }

  const detailFor = (record) => ({
    date: record.date,
    accountId: record.accountId,
    accountName: accountNameFor(record.accountId),
    region: record.region,
    regionLabel: REGION_MAP.get(record.region)?.label || record.region,
    symbol: record.symbol,
    name: record.name,
    currency: record.currency,
    amountNative: roundMoney(record.amountNative),
    amountCny: roundMoney(toCny(record.amountNative, record.currency)),
    category: record.category || ''
  });

  let capitalGainDetails = [];
  let dividendDetails = [];
  let interestDetails = [];
  let otherDetails = [];
  let foreignTaxDetails = [];
  if (selectedCategorySet.has('capitalGain')) {
    capitalGainDetails = capitalGains
      .filter((record) => inSelectedScope(record))
      .map((record) => ({
        date: record.date,
        accountId: record.accountId,
        accountName: accountNameFor(record.accountId),
        region: record.region,
        regionLabel: REGION_MAP.get(record.region)?.label || record.region,
        symbol: record.symbol,
        name: record.name,
        shares: record.shares,
        currency: record.currency,
        proceedsNative: roundMoney(record.proceedsNative),
        costNative: roundMoney(record.costNative),
        feesNative: roundMoney(record.feesNative),
        gainNative: roundMoney(record.gainNative),
        proceedsCny: roundMoney(toCny(record.proceedsNative, record.currency)),
        costCny: roundMoney(toCny(record.costNative, record.currency)),
        feesCny: roundMoney(toCny(record.feesNative, record.currency)),
        gainCny: roundMoney(toCny(record.gainNative, record.currency)),
        unmatchedShares: record.unmatchedShares
      }))
      .sort((a, b) => b.date.localeCompare(a.date) || a.symbol.localeCompare(b.symbol));
  }
  if (selectedCategorySet.has('dividend')) {
    dividendDetails = dividendRecords
      .filter((record) => inSelectedScope(record))
      .map((record) => {
        const detail = detailFor(record);
        const brokerTaxCny = record.brokerTaxNative > 0 ? roundMoney(toCny(record.brokerTaxNative, record.currency)) : 0;
        return {
          ...detail,
          foreignTaxNative: record.brokerTaxNative > 0 ? roundMoney(record.brokerTaxNative) : 0,
          foreignTaxCny: brokerTaxCny,
          brokerFeeNative: record.brokerFeeNative > 0 ? roundMoney(record.brokerFeeNative) : 0
        };
      })
      .sort((a, b) => b.date.localeCompare(a.date) || a.symbol.localeCompare(b.symbol));
  }
  if (selectedCategorySet.has('interest')) {
    interestDetails = interestRecords
      .filter((record) => inSelectedScope(record))
      .map(detailFor)
      .sort((a, b) => b.date.localeCompare(a.date) || a.symbol.localeCompare(b.symbol));
  }
  if (selectedCategorySet.has('other')) {
    otherDetails = otherRecords
      .filter((record) => inSelectedScope(record))
      .map(detailFor)
      .sort((a, b) => b.date.localeCompare(a.date) || a.symbol.localeCompare(b.symbol));
  }
  if (selectedCategorySet.has('dividend')) {
    foreignTaxDetails = taxEntries
      .filter((entry) => inSelectedScope(entry) && REGION_MAP.get(entry.region)?.overseas)
      .map((entry) => ({
        date: entry.date,
        accountId: entry.accountId,
        accountName: accountNameFor(entry.accountId),
        region: entry.region,
        regionLabel: REGION_MAP.get(entry.region)?.label || entry.region,
        symbol: entry.symbol,
        name: entry.name,
        currency: entry.currency,
        amountNative: roundMoney(entry.amountNative),
        amountCny: roundMoney(toCny(entry.amountNative, entry.currency)),
        source: entry.source
      }))
      .sort((a, b) => b.date.localeCompare(a.date) || a.symbol.localeCompare(b.symbol));
  }

  const selectedAccounts = optionAccounts
    .filter((account) => selectedAccountSet.has(account.id))
    .map((account) => ({
      id: account.id,
      name: account.name,
      currency: account.currency,
      unassigned: account.unassigned,
      tradeCount: account.tradeCount
    }));
  const selectedRegion = selectedRegionKey === 'all'
    ? { key: 'all', label: '全部地区', overseas: null }
    : (() => {
      const def = REGION_MAP.get(selectedRegionKey);
      return { key: def.key, label: def.label, overseas: def.overseas };
    })();

  return {
    generatedAt: now.toISOString(),
    ratePercent: TAX_RATE_PERCENT,
    options: {
      accounts: optionAccounts,
      years: availableYears,
      defaultYear,
      categories: TAX_CATEGORIES,
      regions: TAX_REGIONS,
      rates: {
        usdCnyRate: usdCnyRate.toNumber(),
        usdHkdRate: usdHkdRate ? usdHkdRate.toNumber() : null,
        hkdCnyRate: hkdCnyRate ? hkdCnyRate.toNumber() : null,
        note: '按当前记账汇率统一折算为人民币，非交易发生日历史汇率'
      }
    },
    selection: {
      year: selectedYear,
      accounts: selectedAccounts,
      accountIds: selectedAccounts.map((account) => account.id),
      allAccountsSelected: selectedAccounts.length === optionAccounts.length && optionAccounts.length > 0,
      categories: selectedCategories.map((category) => ({ key: category.key, label: category.label })),
      categoryKeys: selectedCategoryKeys,
      region: selectedRegion
    },
    regions,
    summary: {
      byCategory: categorySummary,
      totals
    },
    details: {
      capitalGains: capitalGainDetails,
      dividends: dividendDetails,
      interest: interestDetails,
      other: otherDetails,
      foreignTaxes: foreignTaxDetails
    },
    warnings
  };
}
