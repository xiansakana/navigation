import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTaxReport, taxRegionForTrade } from './tax-report.js';

let seq = 0;
function trade(overrides) {
  seq += 1;
  const type = overrides.type || 'buy';
  const base = {
    id: `tax-test-${seq}`,
    symbol: 'AAPL',
    name: 'Apple',
    type,
    shares: 1,
    price: 1,
    total_amount: 1,
    commission: 0,
    trade_date: '2026-01-01T15:00:00+08:00',
    created_at: '2026-01-01T00:00:00.000Z'
  };
  return { ...base, ...overrides };
}

const accounts = [
  { id: 'us-1', name: '美股券商', currency: 'USD' },
  { id: 'hk-1', name: '港股券商', currency: 'HKD' }
];
const rates = { usdCnyRate: 7, usdHkdRate: 8 };
const now = new Date('2026-12-18T04:00:00.000Z');

const sampleTrades = [
  trade({ account_id: 'us-1', type: 'buy', shares: 10, price: 100, total_amount: 1000, commission: 1, trade_date: '2025-12-20T15:00:00+08:00' }),
  trade({ account_id: 'us-1', type: 'sell', shares: 5, price: 120, total_amount: 600, commission: 1, trade_date: '2026-02-10T15:00:00+08:00' }),
  trade({ account_id: 'us-1', type: 'sell', shares: 5, price: 90, total_amount: 450, commission: 1, trade_date: '2026-03-10T15:00:00+08:00' }),
  trade({ account_id: 'us-1', type: 'other', other_category: '股息', shares: 1, price: 0, total_amount: 35, commission: 0,
    broker_gross_dividend: 50, broker_withholding_tax: 15, trade_date: '2026-04-01T15:00:00+08:00' }),
  trade({ account_id: 'us-1', type: 'other', other_category: '利息', shares: 1, price: 0, total_amount: 10, commission: 0,
    trade_date: '2026-05-01T15:00:00+08:00' }),
  trade({ account_id: 'hk-1', symbol: '00700.HK', name: 'Tencent', type: 'buy', shares: 100, price: 300, total_amount: 30000, commission: 0, currency: 'HKD', trade_date: '2026-01-05T15:00:00+08:00' }),
  trade({ account_id: 'hk-1', symbol: '00700.HK', name: 'Tencent', type: 'sell', shares: 100, price: 280, total_amount: 28000, commission: 10, currency: 'HKD', trade_date: '2026-02-05T15:00:00+08:00' }),
  trade({ account_id: 'hk-1', symbol: '00700.HK', name: 'Tencent', type: 'other', other_category: '分红', shares: 1, price: 0, total_amount: 1000, commission: 0, currency: 'HKD', trade_date: '2026-06-01T15:00:00+08:00' })
];

test('FIFO capital gains, dividends and interest aggregate by region and offset only within region/year', () => {
  const report = buildTaxReport(sampleTrades, { accounts, ...rates, now });
  assert.equal(report.selection.year, '2026');
  assert.deepEqual(report.selection.categoryKeys, ['capitalGain', 'dividend', 'interest', 'other']);
  assert.equal(report.regions.length, 2);
  const us = report.regions.find((region) => region.key === 'US');
  const hk = report.regions.find((region) => region.key === 'HK');
  assert.ok(us && hk);

  const usCap = us.categories.find((item) => item.key === 'capitalGain');
  assert.equal(usCap.grossGain, 689.5);
  assert.equal(usCap.grossLoss, -360.5);
  assert.equal(usCap.net, 329);
  assert.equal(usCap.recordCount, 2);

  const usDiv = us.categories.find((item) => item.key === 'dividend');
  assert.equal(usDiv.net, 350);
  assert.equal(usDiv.estimatedTax, 70);
  assert.equal(usDiv.foreignTaxPaid, 105);
  assert.equal(usDiv.foreignTaxCredit, 70);
  assert.equal(usDiv.estimatedTaxPayable, 0);
  assert.equal(usDiv.excessForeignTax, 35);
  const usInt = us.categories.find((item) => item.key === 'interest');
  assert.equal(usInt.net, 70);
  assert.equal(usInt.estimatedTax, 14);
  assert.equal(usInt.estimatedTaxPayable, 14);

  assert.equal(usCap.estimatedTax, 65.8);
  assert.equal(us.totals.grossGain, 1109.5);
  assert.equal(us.totals.grossLoss, -360.5);
  assert.equal(us.totals.offsetAmount, 360.5);
  assert.equal(us.totals.netAfterOffset, 749);
  assert.equal(us.totals.taxableIncome, 749);
  assert.equal(us.totals.foreignTaxPaid, 105);
  assert.equal(us.totals.estimatedTax, 149.8);
  assert.equal(us.totals.foreignTaxCredit, 70);
  assert.equal(us.totals.estimatedTaxPayable, 79.8);
  assert.equal(us.totals.excessForeignTax, 35);

  const hkCap = hk.categories.find((item) => item.key === 'capitalGain');
  const hkDiv = hk.categories.find((item) => item.key === 'dividend');
  assert.equal(hkCap.net, -1758.75);
  assert.equal(hkCap.estimatedTax, 0);
  assert.equal(hkDiv.net, 875);
  assert.equal(hkDiv.estimatedTax, 175);
  assert.equal(hk.totals.offsetAmount, 0);
  assert.equal(hk.totals.netAfterOffset, -883.75);
  assert.equal(hk.totals.taxableIncome, 875);
  assert.equal(hk.totals.estimatedTax, 175);
  assert.equal(hk.totals.estimatedTaxPayable, 175);

  // Cross-region and cross-category offset are forbidden: US dividend/interest
  // and HK dividend are taxed separately while capital losses cannot absorb them.
  assert.equal(report.summary.totals.netAfterOffset, -134.75);
  assert.equal(report.summary.totals.taxableIncome, 1624);
  assert.equal(report.summary.totals.estimatedTax, 324.8);
  assert.equal(report.summary.totals.foreignTaxPaid, 105);
  assert.equal(report.summary.totals.foreignTaxCredit, 70);
  assert.equal(report.summary.totals.estimatedTaxPayable, 254.8);
  assert.equal(report.summary.totals.offsetAmount, 360.5);

  const usAccount = us.byAccount.find((item) => item.accountId === 'us-1');
  assert.equal(usAccount.net, 749);
  assert.equal(report.details.capitalGains.length, 3);
  const usSell = report.details.capitalGains.find((row) => row.date === '2026-02-10');
  assert.equal(usSell.gainNative, 98.5);
  assert.equal(usSell.gainCny, 689.5);
  assert.equal(usSell.feesNative, 1.5);
});

test('account category region and year filters change the selected scope', () => {
  const onlyUs = buildTaxReport(sampleTrades, { accounts, ...rates, now, accountIds: ['us-1'] });
  assert.deepEqual(onlyUs.regions.map((region) => region.key), ['US']);
  assert.equal(onlyUs.selection.allAccountsSelected, false);
  assert.equal(onlyUs.summary.totals.netAfterOffset, 749);
  assert.equal(onlyUs.summary.totals.estimatedTaxPayable, 79.8);

  const onlyHk = buildTaxReport(sampleTrades, { accounts, ...rates, now, accountIds: ['hk-1'] });
  assert.deepEqual(onlyHk.regions.map((region) => region.key), ['HK']);
  assert.equal(onlyHk.summary.totals.netAfterOffset, -883.75);
  assert.equal(onlyHk.summary.totals.estimatedTaxPayable, 175);

  const capOnly = buildTaxReport(sampleTrades, { accounts, ...rates, now, categories: ['capitalGain'] });
  assert.deepEqual(capOnly.summary.byCategory.map((item) => item.key), ['capitalGain']);
  assert.equal(capOnly.regions.find((region) => region.key === 'US').totals.netAfterOffset, 329);
  assert.equal(capOnly.regions.find((region) => region.key === 'US').totals.estimatedTax, 65.8);
  assert.equal(capOnly.regions.find((region) => region.key === 'US').totals.foreignTaxPaid, 0);
  assert.equal(capOnly.regions.find((region) => region.key === 'HK').totals.netAfterOffset, -1758.75);
  assert.equal(capOnly.details.dividends.length, 0);
  assert.equal(capOnly.details.foreignTaxes.length, 0);

  const dividendOnlyUs = buildTaxReport(sampleTrades, { accounts, ...rates, now, categories: ['dividend'], region: 'US' });
  assert.deepEqual(dividendOnlyUs.regions.map((region) => region.key), ['US']);
  assert.equal(dividendOnlyUs.summary.totals.netAfterOffset, 350);
  assert.equal(dividendOnlyUs.summary.totals.estimatedTax, 70);
  assert.equal(dividendOnlyUs.summary.totals.foreignTaxPaid, 105);
  assert.equal(dividendOnlyUs.summary.totals.foreignTaxCredit, 70);
  assert.equal(dividendOnlyUs.summary.totals.estimatedTaxPayable, 0);
  assert.equal(dividendOnlyUs.summary.totals.excessForeignTax, 35);
  assert.equal(dividendOnlyUs.selection.region.key, 'US');

  const priorYear = buildTaxReport(sampleTrades, { accounts, ...rates, now, year: '2025' });
  assert.equal(priorYear.regions.length, 0);
  assert.equal(priorYear.summary.totals.netAfterOffset, 0);
  assert.equal(priorYear.details.capitalGains.length, 0);
});

test('explicit dividend tax is a credit rather than other income and does not double count broker withholding', () => {
  const trades = [
    trade({ account_id: 'us-1', type: 'other', other_category: '股息', total_amount: 100,
      broker_gross_dividend: 100, broker_withholding_tax: 10, trade_date: '2026-03-01T15:00:00+08:00' }),
    trade({ account_id: 'us-1', type: 'other', other_category: '股息税', total_amount: -10, trade_date: '2026-03-01T15:00:00+08:00' }),
    trade({ account_id: 'us-1', type: 'other', other_category: '股息', total_amount: 50,
      broker_gross_dividend: 50, broker_withholding_tax: 5, trade_date: '2026-04-01T15:00:00+08:00' }),
    trade({ account_id: 'us-1', type: 'other', other_category: '利息', total_amount: 20, trade_date: '2026-05-01T15:00:00+08:00' }),
    trade({ account_id: 'us-1', type: 'other', other_category: '卡券', total_amount: 3, trade_date: '2026-06-01T15:00:00+08:00' })
  ];
  const report = buildTaxReport(trades, { accounts, ...rates, now, categories: ['dividend', 'other', 'interest'] });
  const us = report.regions.find((region) => region.key === 'US');
  assert.equal(us.categories.find((item) => item.key === 'dividend').net, (100 + 50) * 7);
  assert.equal(us.categories.find((item) => item.key === 'interest').net, 140);
  const other = us.categories.find((item) => item.key === 'other');
  assert.equal(other.net, 0);
  assert.equal(other.recordCount, 0);
  assert.equal(other.excludedCount, 1);
  assert.equal(other.excludedAmount, 21);
  assert.equal(us.totals.foreignTaxPaid, (10 + 5) * 7);
  assert.equal(us.totals.estimatedTax, 210 + 28);
  assert.equal(us.totals.foreignTaxCredit, 105);
  assert.equal(us.totals.estimatedTaxPayable, 133);
  assert.equal(report.details.foreignTaxes.length, 2);
  assert.ok(report.details.foreignTaxes.some((row) => row.source === '股息税记录' && row.amountNative === 10));
  assert.ok(report.details.foreignTaxes.some((row) => row.source === '券商预扣税' && row.amountNative === 5));
  assert.ok(!report.details.other.some((row) => row.category === '股息税'));
  assert.ok(report.details.other.some((row) => row.category === '卡券' && row.excludedFromTax === true));
  assert.ok(report.warnings.some((warning) => /回赠\/奖赏/.test(warning) && /1 笔/.test(warning)));
});

test('reinvested fund dividends add estimated dividend income and buy cost; CN region is shown without overseas tax estimate', () => {
  const trades = [
    trade({ account_id: 'cny-1', symbol: '000001.OF', name: '华夏成长', type: 'buy', shares: 1000, price: 1, total_amount: 1000, commission: 0,
      trade_date: '2025-10-01T15:00:00+08:00' }),
    trade({ account_id: 'cny-1', symbol: '000001.OF', name: '华夏成长', type: 'buy', shares: 100, price: 0, total_amount: 0, commission: 0,
      reinvestedDividend: true, reinvestmentNav: 1.5, trade_date: '2026-06-01T15:00:00+08:00' }),
    trade({ account_id: 'cny-1', symbol: '000001.OF', name: '华夏成长', type: 'sell', shares: 1100, price: 1.8, total_amount: 1980, commission: 0,
      trade_date: '2026-07-01T15:00:00+08:00' })
  ];
  const report = buildTaxReport(trades, {
    accounts: [{ id: 'cny-1', name: '人民币账户', currency: 'CNY' }],
    usdCnyRate: 7, now
  });
  assert.deepEqual(report.regions.map((region) => region.key), ['CN']);
  const cn = report.regions[0];
  assert.equal(cn.overseas, false);
  assert.equal(cn.categories.find((item) => item.key === 'dividend').net, 150);
  assert.equal(cn.categories.find((item) => item.key === 'capitalGain').net, 830);
  assert.equal(cn.totals.netAfterOffset, 980);
  assert.equal(cn.totals.estimatedTax, 0);
  assert.equal(cn.totals.estimatedTaxPayable, 0);
  assert.match(cn.note, /境内所得仅列示/);
});

test('unmatched sells and invalid filters surface explicit errors or warnings', () => {
  const report = buildTaxReport([
    trade({ account_id: 'us-1', symbol: 'TSLA', type: 'sell', shares: 10, price: 200, total_amount: 2000, commission: 1, trade_date: '2026-02-01T15:00:00+08:00' })
  ], { accounts, ...rates, now });
  assert.equal(report.summary.totals.netAfterOffset, 0);
  assert.equal(report.details.capitalGains.length, 0);
  assert.equal(report.warnings.length, 1);
  assert.match(report.warnings[0], /TSLA/);

  assert.throws(() => buildTaxReport(sampleTrades, { accounts, ...rates, now, accountIds: [] }), /至少选择一个账户/);
  assert.throws(() => buildTaxReport(sampleTrades, { accounts, ...rates, now, accountIds: ['missing'] }), /账户不存在/);
  assert.throws(() => buildTaxReport(sampleTrades, { accounts, ...rates, now, categories: [] }), /至少选择一类收益项目/);
  assert.throws(() => buildTaxReport(sampleTrades, { accounts, ...rates, now, categories: ['unknown'] }), /收益项目无效/);
  assert.throws(() => buildTaxReport(sampleTrades, { accounts, ...rates, now, region: 'JP' }), /有效的地区/);
  assert.throws(() => buildTaxReport(sampleTrades, { accounts, ...rates, now, year: '20x6' }), /有效的纳税年度/);
  assert.throws(() => buildTaxReport(sampleTrades.filter((item) => item.currency === 'HKD' || item.account_id === 'hk-1'),
    { accounts, usdCnyRate: 7, now }), /缺少美元兑港币汇率/);
});

test('trade region classification follows symbol market and falls back to currency for OTHER rows', () => {
  assert.equal(taxRegionForTrade({ symbol: 'AAPL', currency: 'USD' }), 'US');
  assert.equal(taxRegionForTrade({ symbol: 'AAPL260320C200', currency: 'USD' }), 'US');
  assert.equal(taxRegionForTrade({ symbol: '00700.HK', currency: 'HKD' }), 'HK');
  assert.equal(taxRegionForTrade({ symbol: '600519', currency: 'CNY' }), 'CN');
  assert.equal(taxRegionForTrade({ symbol: '000001.OF', currency: 'CNY' }), 'CN');
  assert.equal(taxRegionForTrade({ symbol: 'HK0000478872', currency: 'CNY' }), 'HK');
  assert.equal(taxRegionForTrade({ symbol: 'OTHER', currency: 'HKD' }), 'HK');
  assert.equal(taxRegionForTrade({ symbol: '--', currency: 'CNY' }), 'CN');
  assert.equal(taxRegionForTrade({ symbol: 'OTHER', currency: 'USD' }), 'US');
  // When the owning account is known, account currency wins over HK ISIN.
  assert.equal(taxRegionForTrade({ symbol: 'HK0000503828', currency: 'USD' }), 'HK');
  assert.equal(taxRegionForTrade({ symbol: 'HK0000503828', currency: 'USD' }, { currency: 'USD' }), 'US');
  assert.equal(taxRegionForTrade({ symbol: 'HK0000478872', currency: 'HKD' }, { currency: 'HKD' }), 'HK');
  assert.equal(taxRegionForTrade({ symbol: 'AAPL', currency: 'USD' }, { currency: 'CNY' }), 'CN');
});

test('returns/rebates and negative interest are excluded and credit is capped per category', () => {
  const trades = [
    trade({ account_id: 'us-1', symbol: 'HK0000503828', type: 'buy', shares: 245.5193, price: 1.2219, total_amount: 300, commission: 0, trade_date: '2026-04-23T15:00:00+08:00' }),
    trade({ account_id: 'us-1', symbol: 'HK0000503828', type: 'sell', shares: 245.5193, price: 1.2232, total_amount: 300.32, commission: 0, trade_date: '2026-05-04T15:00:00+08:00' }),
    trade({ account_id: 'us-1', type: 'other', other_category: '股息', total_amount: 100, broker_gross_dividend: 100, broker_withholding_tax: 15, trade_date: '2026-06-01T15:00:00+08:00' }),
    trade({ account_id: 'us-1', type: 'other', other_category: '利息', total_amount: 20, commission: 0, trade_date: '2026-07-01T15:00:00+08:00' }),
    trade({ account_id: 'us-1', type: 'other', other_category: '融资利息', total_amount: -5, commission: 0, trade_date: '2026-08-01T15:00:00+08:00' }),
    trade({ account_id: 'us-1', type: 'other', other_category: '卡券', total_amount: 10, commission: 0, trade_date: '2026-09-01T15:00:00+08:00' }),
    trade({ account_id: 'us-1', type: 'other', other_category: '现金回赠', total_amount: 5, commission: 0, trade_date: '2026-10-01T15:00:00+08:00' })
  ];
  const report = buildTaxReport(trades, { accounts, ...rates, now });
  assert.deepEqual(report.regions.map((region) => region.key), ['US']);
  const us = report.regions[0];
  const cap = us.categories.find((item) => item.key === 'capitalGain');
  assert.equal(cap.net, 2.24);
  assert.equal(cap.estimatedTax, 0.45);
  assert.equal(report.details.capitalGains[0].region, 'US');
  const div = us.categories.find((item) => item.key === 'dividend');
  assert.equal(div.net, 700);
  assert.equal(div.estimatedTax, 140);
  assert.equal(div.foreignTaxPaid, 105);
  assert.equal(div.foreignTaxCredit, 105);
  assert.equal(div.estimatedTaxPayable, 35);
  assert.equal(div.excessForeignTax, 0);
  const interest = us.categories.find((item) => item.key === 'interest');
  assert.equal(interest.grossGain, 140);
  assert.equal(interest.grossLoss, 0);
  assert.equal(interest.net, 140);
  assert.equal(interest.estimatedTax, 28);
  assert.equal(interest.recordCount, 1);
  assert.equal(interest.excludedCount, 1);
  assert.equal(interest.excludedAmount, -35);
  const other = us.categories.find((item) => item.key === 'other');
  assert.equal(other.net, 0);
  assert.equal(other.recordCount, 0);
  assert.equal(other.excludedCount, 2);
  assert.equal(other.excludedAmount, 105);
  assert.equal(us.totals.estimatedTax, 168.45);
  assert.equal(us.totals.foreignTaxCredit, 105);
  assert.equal(us.totals.estimatedTaxPayable, 63.45);
  assert.ok(report.warnings.some((warning) => /利息负项/.test(warning) && /1 笔/.test(warning)));
  assert.ok(report.warnings.some((warning) => /回赠\/奖赏/.test(warning) && /2 笔/.test(warning)));
  assert.ok(report.details.interest.some((row) => row.excludedFromTax === true && row.amountNative === -5));
});

test('filing-month manual middle rates convert USD and HKD directly and expose the rate date', () => {
  const report = buildTaxReport(sampleTrades, {
    accounts, rateMode: 'filing', filingMonth: '2027-03', usdCnyRate: 7.1, hkdCnyRate: 0.9, now
  });
  assert.equal(report.options.rates.mode, 'filing');
  assert.equal(report.options.rates.filingMonth, '2027-03');
  assert.equal(report.options.rates.rateDate, '2027-02-28');
  assert.equal(report.options.rates.usdCnyRate, 7.1);
  assert.equal(report.options.rates.hkdCnyRate, 0.9);
  assert.match(report.options.rates.note, /2027-02-28/);
  const us = report.regions.find((region) => region.key === 'US');
  const hk = report.regions.find((region) => region.key === 'HK');
  const usCap = us.categories.find((item) => item.key === 'capitalGain');
  assert.equal(usCap.grossGain, 699.35);
  assert.equal(usCap.grossLoss, -365.65);
  assert.equal(usCap.net, 333.7);
  assert.equal(us.categories.find((item) => item.key === 'dividend').net, 355);
  assert.equal(us.categories.find((item) => item.key === 'interest').net, 71);
  assert.equal(us.categories.find((item) => item.key === 'dividend').foreignTaxPaid, 106.5);
  assert.equal(us.categories.find((item) => item.key === 'dividend').foreignTaxCredit, 71);
  assert.equal(hk.categories.find((item) => item.key === 'capitalGain').net, -1809);
  assert.equal(hk.categories.find((item) => item.key === 'dividend').net, 900);

  const april = buildTaxReport(sampleTrades, {
    accounts, rateMode: 'filing', filingMonth: '2027-04', usdCnyRate: 7.1, hkdCnyRate: 0.9, now
  });
  assert.equal(april.options.rates.rateDate, '2027-03-31');
  const january = buildTaxReport(sampleTrades, {
    accounts, rateMode: 'filing', filingMonth: '2027-01', usdCnyRate: 7.1, hkdCnyRate: 0.9, now
  });
  assert.equal(january.options.rates.rateDate, '2026-12-31');

  assert.throws(() => buildTaxReport(sampleTrades, { accounts, rateMode: 'filing', filingMonth: '2027-03', usdCnyRate: 7.1, now }), /港元兑人民币汇率/);
  assert.throws(() => buildTaxReport(sampleTrades, { accounts, rateMode: 'filing', filingMonth: '2027-13', usdCnyRate: 7.1, hkdCnyRate: 0.9, now }), /申报月份/);
  assert.throws(() => buildTaxReport(sampleTrades, { accounts, rateMode: 'unknown', now }), /折算汇率方式/);
});

test('filing-month auto-fetched middle rates expose the actual published rate date', () => {
  const report = buildTaxReport(sampleTrades, {
    accounts, rateMode: 'filing', filingMonth: '2026-11', usdCnyRate: 7.1, hkdCnyRate: 0.9,
    rateDate: '2026-10-30', rateSource: 'cfets', now
  });
  assert.equal(report.options.rates.rateDate, '2026-10-30');
  assert.equal(report.options.rates.rateDateRequested, '2026-10-31');
  assert.equal(report.options.rates.rateSource, 'cfets');
  assert.match(report.options.rates.note, /中国外汇交易中心自动获取/);
  const invalidFutureDate = buildTaxReport(sampleTrades, {
    accounts, rateMode: 'filing', filingMonth: '2026-11', usdCnyRate: 7.1, hkdCnyRate: 0.9,
    rateDate: '2026-11-02', rateSource: 'cfets', now
  });
  assert.equal(invalidFutureDate.options.rates.rateDate, '2026-10-31');
  assert.equal(invalidFutureDate.options.rates.rateSource, 'manual');
});

test('money market fund income is classified as interest rather than other income', () => {
  const report = buildTaxReport([
    trade({ account_id: 'cny-1', symbol: '000891.OF', name: '博时现金宝货币B', type: 'other', other_category: '货币基金收益',
      total_amount: 0.51, commission: 0, trade_date: '2021-07-28T15:00:00+08:00' })
  ], { accounts: [{ id: 'cny-1', name: '天天基金', currency: 'CNY' }], usdCnyRate: 7, now, year: '2021' });
  const cn = report.regions.find((region) => region.key === 'CN');
  assert.equal(cn.categories.find((item) => item.key === 'interest').net, 0.51);
  assert.equal(cn.categories.find((item) => item.key === 'interest').recordCount, 1);
  assert.equal(cn.categories.find((item) => item.key === 'other').net, 0);
  assert.equal(cn.categories.find((item) => item.key === 'other').recordCount, 0);
  assert.equal(report.details.interest.length, 1);
  assert.equal(report.details.interest[0].category, '货币基金收益');
  assert.equal(report.details.other.length, 0);
});

test('options use recorded total_amount for FIFO cost and proceeds', () => {
  const report = buildTaxReport([
    trade({ account_id: 'us-1', symbol: 'AAPL260320C200', type: 'buy', shares: 1, price: 2, total_amount: 200, commission: 1, trade_date: '2026-01-05T15:00:00+08:00' }),
    trade({ account_id: 'us-1', symbol: 'AAPL260320C200', type: 'sell', shares: 1, price: 3, total_amount: 300, commission: 1, trade_date: '2026-01-20T15:00:00+08:00' })
  ], { accounts, ...rates, now });
  const us = report.regions.find((region) => region.key === 'US');
  assert.equal(us.categories.find((item) => item.key === 'capitalGain').net, (300 - 200 - 2) * 7);
  assert.equal(report.details.capitalGains[0].symbol, 'AAPL260320C200');
});
