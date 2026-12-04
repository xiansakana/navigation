import { Decimal } from '../../shared/portfolio-decimal.js';
import { optionMult, roundMoney } from './trades.js';

export const budgetPrefix = 'holding-add-budget:';
export const budgetKey = (symbol, accountId) => budgetPrefix + JSON.stringify([symbol, accountId || '']);
export const maxBudgetLevels = 20;

export function normalizeBudgetLevels(levels, symbol) {
  if (!Array.isArray(levels) || levels.length > maxBudgetLevels) throw new Error('最多可记录 20 档加仓计划');
  return levels.map(row => {
    const price = Number(row?.price), shares = Number(row?.shares);
    if (!(price > 0 && price <= 1e8 && shares > 0 && shares <= 1e9)
      || (optionMult(symbol) === 100 && !Number.isInteger(shares))) throw new Error('请填写有效的正数价格和数量，期权数量须为整数');
    const total = roundMoney(new Decimal(price).times(shares).times(optionMult(symbol)));
    if (!(total > 0 && total <= 1e12)) throw new Error('单档预算金额无效');
    return { price, shares, total };
  });
}

export function importBudgetNote(note, symbol) {
  const lines = String(note || '').normalize('NFKC').trim().split(/\r?\n/);
  const number = raw => {
    const match = /^\s*(\d+(?:\.\d+)?|\.\d+)(k|万)?\s*$/i.exec(raw);
    return match ? new Decimal(match[1]).times(match[2]?.toLowerCase() === 'k' ? 1000 : match[2] === '万' ? 10000 : 1).toNumber() : NaN;
  };
  if (lines.length < 2 || lines.length > 3) return [];
  const prices = lines[0].split(',').map(number);
  const shares = lines[1].replace(/(?:股|份|张)\s*$/,'').split(',').map(number);
  if (prices.length !== shares.length) return [];
  try {
    const levels = normalizeBudgetLevels(prices.map((price, index) => ({ price, shares: shares[index] })), symbol);
    if (lines[2]) {
      const [amounts, sum, ...rest] = lines[2].split('=');
      const parts = amounts.split('+').map(number);
      if (rest.length || parts.length !== levels.length || parts.some((amount, i) => amount !== levels[i].total)
        || (sum != null && number(sum) !== roundMoney(levels.reduce((total, row) => total + row.total, 0)))) return [];
    }
    return levels;
  } catch { return []; }
}

export function applyHoldingBudgets(holdings, metadata, stored, funds, cashState, showAccounts) {
  const plans = new Map(stored.map(({ key, value }) => [key, JSON.parse(value)]));
  const pools = new Map((funds || []).map(row => [budgetKey(row.currency, row.accountId), row.ordinaryAvailable]));
  const summary = new Map();
  for (const holding of holdings) {
    const symbol = holding.tradeSymbol || holding.symbol;
    const account = holding.accountId || '';
    const key = budgetKey(symbol, account);
    const originalNote = metadata?.[symbol]?.notes?.[account || 'unassigned'] || '';
    const levels = plans.get(key) ?? importBudgetNote(originalNote, symbol);
    const price = Number(holding.price);
    holding.budgetLevels = levels.map(level => ({ ...level, reached: price > 0 && price <= level.price }));
    if (originalNote) holding.budgetOriginalNote = originalNote;
    if (!funds || !levels.length) continue;
    const currency = holding.currency;
    const poolKey = budgetKey(currency, account);
    if (!summary.has(poolKey)) {
      const available = pools.get(poolKey) ?? (!cashState.accountCashEnabled && !account
        ? Math.max(0, Number(cashState[{USD:'cashUsd',CNY:'cashCny',HKD:'cashHkd'}[currency]]) || 0) : 0);
      summary.set(poolKey, { account, currency, available, total: 0 });
    }
    const row = summary.get(poolKey);
    row.total = roundMoney(row.total + levels.reduce((total, level) => total + level.total, 0));
  }
  if (!funds) return undefined;
  return [...summary.values()].map(({ account, ...row }) => ({
    ...row, ...(showAccounts ? { accountId: account } : {}), gap: Math.max(0, roundMoney(row.total - row.available))
  }));
}
