/** QQQ dip-playbook rules. Pure functions, no I/O. */
import { cnMarketStatus } from './cn-market-hours.js';
import { selectAffordableCall } from './option-selection.js';
import { equityTouchMarket } from './equity-touch.js';
import { expectedVxnSession } from './vxn-session.js';
import { sentimentStatus } from './market-sentiment.js';
import { CNY_FUNDS, routeCnyBudget, premiumStatus, selectCnyFunds } from './cny-routing.js';
import { cnyNightGate } from './overnight.js';
import { optionEntryBlock } from './option-entry-gate.js';

export const TIER_ORDER = ['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'R1', 'R2'];
export const LEFT_TIERS = ['T1', 'T2', 'T3', 'T4'];
export const CRISIS_TIERS = ['T5', 'T6', 'T7'];
export const RIGHT_TIERS = ['R1', 'R2'];

export const BAG_RATIOS = {
  default: { left: 0.4, crisis: 0.3, right: 0.3 },
  vBoost: { left: 0.55, crisis: 0.2, right: 0.25 }
};

export const TIER_DEFS = {
  T1: { bag: 'left', pctB: 0.06, closeMult: 0.92, vxnMin: null },
  T2: { bag: 'left', pctB: 0.08, closeMult: 0.88, vxnMin: 25, optionKind: 'medium' },
  T3: { bag: 'left', pctB: 0.14, closeMult: 0.82, vxnMin: 32, optionKind: 'deep-start' },
  T4: { bag: 'left', pctB: 0.12, closeMult: 0.78, intradayMult: 0.75, vxnMin: null, optionKind: 'left-fill' },
  T5: { bag: 'crisis', pctB: 0.1, closeMult: 0.7, vxnMin: null },
  T6: { bag: 'crisis', pctB: 0.1, closeMult: 0.6, vxnMin: null, optionKind: 'new-shallow-medium' },
  T7: { bag: 'crisis', pctB: 0.1, closeMult: 0.5, vxnMin: null, optionKind: 'new-shallow-medium' },
  R1: { bag: 'right', pctB: 0.1, vxnMin: 25, optionKind: 'r1' },
  R2: { bag: 'right', pctB: 0.2, optionKind: 'equity-only' }
};

export const EVENT_KEYS = [
  'T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'R1', 'R2',
  'T4_intraday', 'takeProfit', 'fakeRight', 'reset', 'openSummary',
  'sleeveTqqq', 'sleeveSoxl'
];

export const DEFAULT_EVENTS = Object.fromEntries(
  EVENT_KEYS.map((k) => [k, k !== 'openSummary'])
);

export function roundPrice(n) {
  const value = Number(n);
  return Math.round((value + Number.EPSILON * Math.abs(value)) * 1000) / 1000;
}

export function roundMoney(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export function drawdownPct(price, high) {
  if (!high || !Number.isFinite(high) || high <= 0) return null;
  if (!Number.isFinite(price)) return null;
  return ((price - high) / high) * 100;
}

export function computeH(candles, lookback = 60) {
  const rows = Array.isArray(candles) ? candles.filter((c) => Number.isFinite(c?.h) || Number.isFinite(c?.c)) : [];
  const slice = rows.slice(-lookback);
  if (!slice.length) return null;
  return Math.max(...slice.map((c) => Number.isFinite(c.h) ? c.h : c.c));
}

export function sma(values, n) {
  if (!values || values.length < n) return null;
  const slice = values.slice(-n);
  return slice.reduce((a, b) => a + b, 0) / slice.length;
}

export function maxClose(values, n) {
  if (!values || !values.length) return null;
  const slice = values.slice(-n);
  return Math.max(...slice);
}

export function triggerPrices(H) {
  if (!Number.isFinite(H) || H <= 0) return null;
  return {
    T1: roundPrice(H * 0.92),
    T2: roundPrice(H * 0.88),
    T3: roundPrice(H * 0.82),
    T4: roundPrice(H * 0.78),
    T4_intraday: roundPrice(H * 0.75),
    T5: roundPrice(H * 0.7),
    T6: roundPrice(H * 0.6),
    T7: roundPrice(H * 0.5),
    reset: roundPrice(H * 0.98)
  };
}

/** Onshore Nasdaq-tech ETF used as CNY proxy for QQQ equity. */
export const CNY_EQUITY_PROXY = '159509';

export function computeAmmoB(cashUsd, cashCny, usdCnyRate) {
  const usd = Number(cashUsd) || 0;
  const cny = Number(cashCny) || 0;
  const rate = Number(usdCnyRate) || 0;
  const fromCny = rate > 0 ? cny / rate : 0;
  return roundMoney(usd + fromCny);
}

/**
 * Split an equity USD-equivalent budget: CNY (159509) first, remainder USD (QQQ).
 * Remainder of the budget always lands on USD even if cash is short (preview guidance).
 */
export function planEquityCurrencySpend({ equityUsd, cashUsd, cashCny, rate }) {
  const need = roundMoney(Math.max(0, Number(equityUsd) || 0));
  const rateN = Number(rate) || 0;
  const availCny = Math.max(0, Number(cashCny) || 0);
  const availCnyUsd = rateN > 0 ? availCny / rateN : 0;
  const cnyUsd = roundMoney(Math.min(need, availCnyUsd));
  const cnyAmount = rateN > 0 ? roundMoney(cnyUsd * rateN) : 0;
  const usdUsd = roundMoney(Math.max(0, need - cnyUsd));
  return { cnyUsd, usdUsd, cnyAmount, rate: rateN };
}

/** Reserve option USD first, then CNY-first equity on the remainder. */
export function planTierCurrencySpend({ equityUsd, optionUsd, cashUsd, cashCny, rate }) {
  const opt = roundMoney(Math.max(0, Number(optionUsd) || 0));
  const cashU = Math.max(0, Number(cashUsd) || 0);
  const cashC = Math.max(0, Number(cashCny) || 0);
  const rateN = Number(rate) || 0;
  const usdAfterOpt = roundMoney(Math.max(0, cashU - opt));
  const equity = planEquityCurrencySpend({
    equityUsd,
    cashUsd: usdAfterOpt,
    cashCny: cashC,
    rate: rateN
  });
  const useUsd = roundMoney(opt + equity.usdUsd);
  const useCny = equity.cnyAmount;
  return {
    optionUsd: opt,
    equity,
    useUsd,
    useCny,
    remainUsd: roundMoney(Math.max(0, cashU - useUsd)),
    remainCny: roundMoney(Math.max(0, cashC - useCny))
  };
}

export function bagCaps(B, variant = 'default') {
  const ratios = BAG_RATIOS[variant] || BAG_RATIOS.default;
  const ammo = Number(B) || 0;
  return {
    variant: BAG_RATIOS[variant] ? variant : 'default',
    ratios,
    left: roundMoney(ammo * ratios.left),
    crisis: roundMoney(ammo * ratios.crisis),
    right: roundMoney(ammo * ratios.right),
    B: roundMoney(ammo)
  };
}

/** Scale each tier's share of B with the active bag split (40/30/30 → 55/20/25). */
export function tierPctOfB(tierId, variant = 'default') {
  const def = TIER_DEFS[tierId];
  if (!def) return 0;
  const base = BAG_RATIOS.default;
  const ratios = BAG_RATIOS[variant] || base;
  const bagBase = base[def.bag];
  const bagTarget = ratios[def.bag];
  if (!bagBase || !Number.isFinite(bagTarget)) return def.pctB;
  return def.pctB * (bagTarget / bagBase);
}

export function formatPctB(pctB) {
  const pct = (Number(pctB) || 0) * 100;
  const rounded = Math.round(pct * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

/**
 * Trigger column text from 手册 §D「各档买什么」——与操作手册「触发」列对齐。
 * (配比 / 禁止 仍在 recommendation / 操作说明。)
 */
export function tierTriggerText(tierId) {
  const map = {
    T1: '−8%',
    T2: '−12% 且 VXN≥25',
    T3: '−18% 且 VXN≥32',
    T4: '收盘 −22% 或盘中 0.75H 限价',
    T5: '−30%',
    T6: '−40%',
    T7: '−50%',
    R1: '已出现过 −22%；收盘站上 20 日线且收盘创 5 日新高',
    R2: 'R1 后至少 15 个已完成交易日未破前低，或 −30% 后新上穿 20 日线'
  };
  return map[tierId] || '';
}

export function thirdFriday(year, monthIndex) {
  const first = new Date(Date.UTC(year, monthIndex, 1));
  const day = first.getUTCDay();
  const firstFri = ((5 - day + 7) % 7) + 1;
  return new Date(Date.UTC(year, monthIndex, firstFri + 14));
}

export function monthsBetween(from, to) {
  return (to.getTime() - from.getTime()) / (30.4375 * 86400000);
}

export function januaryLeapExpiries(from = new Date()) {
  const out = [];
  const y0 = from.getUTCFullYear();
  for (let y = y0; y <= y0 + 3; y++) {
    const expiry = thirdFriday(y, 0);
    const months = monthsBetween(from, expiry);
    if (months >= 12 && months <= 21) {
      out.push({
        year: y,
        expiry: expiry.toISOString().slice(0, 10),
        months: Math.round(months * 10) / 10
      });
    }
  }
  return out;
}

export function roundStrike(spot, mult, step = 5) {
  const raw = spot * mult;
  return Math.round(raw / step) * step;
}

export function strikeBand(spot, lowMult, highMult, step = 5) {
  if (!Number.isFinite(spot) || spot <= 0) return null;
  return {
    low: roundStrike(spot, lowMult, step),
    high: roundStrike(spot, highMult, step)
  };
}

export function mediumOtmBand(spot) {
  return strikeBand(spot, 1.25, 1.4);
}

export function deepOtmBand(spot) {
  return strikeBand(spot, 1.5, 1.65);
}

export function shallowOtmBand(spot) {
  return strikeBand(spot, 1.15, 1.25);
}

export function otmPct(strike, spot) {
  if (!Number.isFinite(strike) || !Number.isFinite(spot) || spot <= 0) return null;
  return ((strike - spot) / spot) * 100;
}

export function daysUntil(expiry, now = new Date()) {
  if (!expiry) return null;
  const t = new Date(expiry).getTime();
  if (!Number.isFinite(t)) return null;
  return Math.ceil((t - now.getTime()) / 86400000);
}

export function statsFromMarket(mkt, referenceHigh = null) {
  const candles = Array.isArray(mkt?.candles) ? mkt.candles : [];
  const closes = candles.map((c) => c.c).filter(Number.isFinite);
  const H = Number(referenceHigh) > 0 ? Number(referenceHigh) : computeH(candles, 60);
  const lastClose = closes.length ? closes[closes.length - 1] : (mkt?.close ?? mkt?.price ?? null);
  const price = Number.isFinite(mkt?.price) ? mkt.price : lastClose;
  const low = Number.isFinite(mkt?.low) ? mkt.low : price;
  const high = Number.isFinite(mkt?.high) ? mkt.high : price;
  return {
    symbol: mkt?.symbol || '',
    H,
    historyError: mkt?.historyError || null,
    triggers: triggerPrices(H),
    lastClose,
    price,
    low,
    high,
    changePercent: Number.isFinite(mkt?.changePercent) ? mkt.changePercent : null,
    sma20: sma(closes, 20),
    high5: maxClose(closes, 5),
    previousClose: closes.at(-2) ?? null,
    previousSma20: sma(closes.slice(0, -1), 20),
    sessionDates: [...new Set(candles.filter((c) => Number.isFinite(c.t))
      .map((c) => new Date(c.t * 1000).toISOString().slice(0, 10)))],
    priorSwingLow: candles.slice(-21, -1).reduce((low, c) => Math.min(low,
      Number.isFinite(c.l) ? c.l : Number.isFinite(c.c) ? c.c : Infinity), Infinity),
    datedLows: candles.filter((c) => Number.isFinite(c.t) && Number.isFinite(c.l))
      .map((c) => ({ date: new Date(c.t * 1000).toISOString().slice(0, 10), low: c.l })),
    drawdownClose: drawdownPct(lastClose, H),
    drawdownLive: drawdownPct(price, H)
  };
}

function hitClose(close, H, mult) {
  return Number.isFinite(close) && Number.isFinite(H) && close <= H * mult + 1e-9;
}

function hitLive(price, H, mult) {
  return Number.isFinite(price) && Number.isFinite(H) && price <= H * mult + 1e-9;
}

export function shouldReset(stats) {
  if (!stats?.H || !Number.isFinite(stats.lastClose) && !Number.isFinite(stats.price)) return false;
  const close = stats.lastClose;
  const price = stats.price;
  if (Number.isFinite(close) && close >= stats.H * 0.98 - 1e-9) return true;
  if (Number.isFinite(price) && price >= stats.H - 1e-9 && Number.isFinite(stats.lastClose) && stats.lastClose < stats.H * 0.98) {
    return price > stats.H;
  }
  if (Number.isFinite(price) && price >= stats.H * 0.98 - 1e-9 && Number.isFinite(close) && close >= stats.H * 0.98 - 1e-9) {
    return true;
  }
  return Number.isFinite(price) && price > stats.H;
}

function vxnPass(vxn, min) {
  if (min == null) return { ok: true, blocked: false };
  const v = Number(vxn);
  if (vxn == null || !Number.isFinite(v)) return { ok: false, blocked: true, missing: true, min };
  return { ok: v >= min, blocked: v < min, value: v, min };
}

export function emptyRound() {
  return {
    id: null,
    variant: 'default',
    startedAt: null,
    budgetBase: null,
    budgetLocked: false,
    referenceHighs: {},
    executionPlans: {},
    r1SessionDate: null,
    firstT1At: null,
    hasSeenMinus22: false,
    hasSeenMinus30: false,
    r1At: null,
    r1Sessions: 0,
    r1SwingLow: null,
    r2Frozen: false,
    fakeRight: false,
    triggered: {},
    executed: {},
    firedAlerts: {},
    lastResetAt: null
  };
}

function allocationText(tier, vxnGate, spot, B, usd, pctB, variant = 'default') {
  const bandM = mediumOtmBand(spot);
  const bandD = deepOtmBand(spot);
  const bandS = shallowOtmBand(spot);
  const leaps = januaryLeapExpiries();
  const leapHint = leaps.length ? leaps.map((x) => x.expiry).join(' / ') : '下一期有量 1 月 LEAP';
  // Percent of B only — dollar amounts belong in the masked「金额」column.
  const budgetPct = `动用 ${formatPctB(pctB)}%B。`;
  const rightPct = formatPctB((BAG_RATIOS[variant] || BAG_RATIOS.default).right);
  const vxnNote = vxnGate.blocked
    ? `VXN ${vxnGate.missing ? '未知' : vxnGate.value} 未达门槛 ${vxnGate.min}：本档全部改买正股，档位仍算触发。`
    : (vxnGate.value != null ? `VXN ${vxnGate.value}≥${vxnGate.min}，允许期权部分。` : '');

  const cnyFirst = `正股人民币按25%/10%溢价规则选择159509或513850/161128，不合格部分保留；美元买QQQ，期权仅美元。`;
  const map = {
    T1: `只买正股（${cnyFirst}最多 20% 可换成 SPY）。禁止任何期权、TQQQ、SOXL。`,
    T2: vxnGate.blocked
      ? `全部改买正股（${cnyFirst}）。`
      : `约 70–80% 正股 + 20–30% 中虚值 Call（12–21 个月、虚值 25–40%，行权价约 ${bandM?.low ?? '—'}–${bandM?.high ?? '—'}，到期 ${leapHint}）。${cnyFirst}禁止 50%+ 虚值、剩余不足 9 个月。`,
    T3: vxnGate.blocked
      ? `全部改买正股（${cnyFirst}）。`
      : `约 50–60% 正股 + 30–40% 中虚值（${bandM?.low ?? '—'}–${bandM?.high ?? '—'}）+ 约 10% 深虚值（${bandD?.low ?? '—'}–${bandD?.high ?? '—'}，累计深虚值 ≤8%B）。${cnyFirst}禁止 All-in SOXL。`,
    T4: `补左侧：仍以正股和中虚值为主，停止再加同一张深虚值。深虚值累计不超过 8%B。不是打满全部 B。${cnyFirst}禁止 75%+ 虚值、TQQQ Call。`,
    T5: `只加正股（${cnyFirst}）。禁止加旧的 65% 虚值。`,
    T6: `约 70% 正股 + 30% 按新现货的浅/中虚值（约 ${bandS?.low ?? '—'}–${bandM?.high ?? '—'}）。${cnyFirst}禁止摊薄同一张已废彩票。`,
    T7: `同 T6。3x 正股仅当 TQQQ 自己也到 −50%。杠杆不超过 10%B。`,
    R1: vxnGate.blocked || !vxnGate.ok
      ? `只用右侧袋的约 1/3：正股（${cnyFirst}）。禁止一次性打完 ${rightPct}% 右侧。`
      : `正股为主；VXN≥25 时可加不超过本档一半的中浅虚值 Call。${cnyFirst}禁止打完 ${rightPct}%B 右侧。`,
    R2: `只加正股（${cnyFirst}）。禁止追已经大涨、IV 已塌的深虚值彩票。`
  };
  return [budgetPct, map[tier], vxnNote].filter(Boolean).join(' ');
}

export function evaluateSleeves(tqqq, soxl, B, soxlEnabled) {
  const out = [];
  const cap3x = roundMoney((Number(B) || 0) * 0.1);
  if (tqqq?.H && Number.isFinite(tqqq.price)) {
    const dd = drawdownPct(tqqq.price, tqqq.H);
    const t35 = tqqq.H * 0.65;
    const t50 = tqqq.H * 0.5;
    let rec = '未到 TQQQ 自己的 −35%，不要用 QQQ 的 T1 去买 TQQQ。禁止 TQQQ Call。';
    let status = 'idle';
    if (dd != null && dd <= -50) {
      status = 'confirmed';
      rec = `TQQQ 相对自身 H 已 −50%：可打满 3x 袖仓（仍 ≤ $${cap3x.toFixed(2)} / 10%B）。只买正股。`;
    } else if (dd != null && dd <= -35) {
      status = 'confirmed';
      rec = `TQQQ 相对自身 H 已 −35%：最多给 3x 袖仓的 1/3（≤ $${roundMoney(cap3x / 3).toFixed(2)}）。只买正股。`;
    }
    out.push({
      symbol: 'TQQQ',
      H: tqqq.H,
      price: tqqq.price,
      drawdown: dd,
      trigger35: roundPrice(t35),
      trigger50: roundPrice(t50),
      status,
      event: status === 'confirmed' ? (dd <= -50 ? 'sleeveTqqq' : 'sleeveTqqq') : null,
      recommendation: rec
    });
  }
  if (soxl?.H && Number.isFinite(soxl.price)) {
    const dd = drawdownPct(soxl.price, soxl.H);
    let rec = soxlEnabled
      ? '必须另有芯片观点。SOXL 相对自己 H −70% 才开始，−90% 才接近上限。'
      : '未开启芯片观点：SOXL 权重为 0，忽略此梯子。';
    let status = 'idle';
    if (soxlEnabled && dd != null && dd <= -90) {
      status = 'confirmed';
      rec = 'SOXL 相对自身 H 已 −90%：接近袖仓上限（约 8–10% 净值，或改用更多 SOXX 正股）。';
    } else if (soxlEnabled && dd != null && dd <= -70) {
      status = 'confirmed';
      rec = 'SOXL 相对自身 H 已 −70%：可以开始袖仓。不要绑在 QQQ 的 T1 上。';
    }
    out.push({
      symbol: 'SOXL',
      H: soxl.H,
      price: soxl.price,
      drawdown: dd,
      trigger70: roundPrice(soxl.H * 0.3),
      trigger90: roundPrice(soxl.H * 0.1),
      alertKey: status === 'confirmed' ? `SOXL:drawdown${dd <= -90 ? 90 : 70}:v2` : null,
      status,
      event: status === 'confirmed' ? 'sleeveSoxl' : null,
      recommendation: rec,
      enabled: !!soxlEnabled
    });
  }
  return out;
}

export function evaluateLot(lot, ctx) {
  const now = ctx.now || new Date();
  const alerts = [];
  const prohibitions = [];
  const spot = ctx.spot;
  const price = lot.type === 'call' ? ctx.optionPrice : ctx.equityPrice;
  const cost = Number(lot.cost) || 0;
  const multiple = cost > 0 && Number.isFinite(price) ? price / cost : null;
  const holdingHigh = Math.max(Number(lot.holdingHigh) || 0, Number.isFinite(price) ? price : 0);
  const dte = lot.type === 'call' ? daysUntil(lot.expiry, now) : null;
  const otm = lot.type === 'call' ? otmPct(Number(lot.strike), spot) : null;
  const opened = lot.openedAt ? new Date(lot.openedAt) : null;
  const monthsHeld = opened && !Number.isNaN(opened.getTime()) ? monthsBetween(opened, now) : 0;
  const kind = lot.otmClass || (lot.type === 'equity' ? (lot.symbol === 'TQQQ' || lot.symbol === 'SOXL' ? 'levered' : 'equity') : 'medium');

  if (lot.type === 'call') {
    if (kind === 'deep') {
      if (multiple != null && multiple >= 3 && !lot.sold3x) {
        alerts.push({ code: 'deep-3x', event: 'takeProfit', action: '深虚值已 ≥3×：卖原数量 50% 换成 QQQ' });
      }
      if (multiple != null && multiple >= 5 && !lot.sold5x) {
        alerts.push({ code: 'deep-5x', event: 'takeProfit', action: '深虚值已 ≥5×：再卖原数量 25% 变现金，回到弹药 B' });
      }
      if ((lot.reached5x || lot.sold5x || (multiple != null && multiple >= 5)) && holdingHigh > 0 && price <= holdingHigh * 0.6) {
        alerts.push({ code: 'deep-5x-dd40', event: 'takeProfit', action: '5 倍后从持有期高点回 40%：余下清掉变现金' });
      }
      if (monthsHeld >= 6 && !lot.cleared) {
        alerts.push({ code: 'deep-6mo', event: 'takeProfit', action: '深虚值已满 6 个月：余下清掉变现金' });
      }
      if (dte != null && dte < 120 && otm != null && otm > 15) {
        alerts.push({ code: 'deep-dte120', event: 'takeProfit', action: '距到期 <120 天且仍虚值 >15%：清掉变现金' });
      }
      prohibitions.push('禁止：3 倍后从高点回 20% 全平深虚值');
    } else {
      if (multiple != null && multiple >= 3 && !lot.sold3x) {
        alerts.push({ code: 'mid-3x', event: 'takeProfit', action: '中虚值已 ≥3×：卖原数量约 1/3 换成 QQQ' });
      }
      if (multiple != null && multiple >= 5 && !lot.sold5x) {
        alerts.push({ code: 'mid-5x', event: 'takeProfit', action: '中虚值已 ≥5×：再卖约 1/3（一半正股、一半现金）' });
      }
      if ((lot.reached3x || (multiple != null && multiple >= 3)) && holdingHigh > 0 && price <= holdingHigh * 0.8 && price >= holdingHigh * 0.75) {
        alerts.push({ code: 'mid-trail', event: 'takeProfit', action: '已到过 3 倍后从持有期高点回 20–25%：余下换成 QQQ' });
      } else if ((lot.reached3x || (multiple != null && multiple >= 3)) && holdingHigh > 0 && price <= holdingHigh * 0.75) {
        alerts.push({ code: 'mid-trail', event: 'takeProfit', action: '已到过 3 倍后从持有期高点回超过 25%：余下换成 QQQ' });
      }
      if (monthsHeld >= 8 && multiple != null && multiple < 3) {
        alerts.push({ code: 'mid-8mo', event: 'takeProfit', action: '8 个月仍未到 3 倍：先减一半换成 QQQ' });
      }
      if (dte != null && dte < 120 && otm != null && otm > 15) {
        alerts.push({ code: 'opt-dte4mo', event: 'takeProfit', action: '距到期不足 4 个月且仍虚值 15%+：期权清掉' });
      }
    }
    if (dte != null && dte < 180 && otm != null && otm >= 30) {
      prohibitions.push('不要把剩余不足 6 个月且仍 30%+ 虚值的 Call 当中期仓');
    }
  } else if (kind === 'levered') {
    if (multiple != null && multiple >= 2 && !lot.sold2x) {
      alerts.push({ code: 'lev-2x', event: 'takeProfit', action: 'TQQQ/SOXL 已 2×：减 1/3 换成 QQQ' });
    }
    if (holdingHigh > 0 && Number.isFinite(price) && price <= holdingHigh * 0.8) {
      alerts.push({ code: 'lev-trail', event: 'takeProfit', action: '3x 正股从反弹高点回 20–25%：清剩余' });
    }
  } else {
    prohibitions.push('QQQ/SPY 正股：12 个月内不要用从高点回 8–12% 止损');
  }

  return {
    ...lot,
    mark: price,
    multiple,
    holdingHigh,
    dte,
    otm,
    monthsHeld,
    alerts,
    prohibitions
  };
}

function r1Confirmed(stats, round) {
  if (!round.hasSeenMinus22 && !hitClose(stats.lastClose, stats.H, 0.78) && !hitLive(stats.low, stats.H, 0.75)) {
    return false;
  }
  if (round.r2Frozen && round.fakeRight) return false;
  const close = stats.lastClose;
  return Number.isFinite(close) && Number.isFinite(stats.sma20) && Number.isFinite(stats.high5)
    && close > stats.sma20 && close >= stats.high5 - 1e-9;
}

function r2Confirmed(stats, round, rth) {
  if (!round.hasSeenMinus22 || round.r2Frozen) return false;
  if (!round.triggered?.R1 && !round.r1At) return false;
  const sessions = Number(round.r1Sessions) || 0;
  const noNewLow = sessions >= 15;
  const post30Break = round.hasSeenMinus30 && Number.isFinite(stats.lastClose) && Number.isFinite(stats.sma20)
    && Number.isFinite(stats.previousClose) && Number.isFinite(stats.previousSma20)
    && stats.sessionDates.at(-1) > (round.r1SessionDate || round.triggered?.R1?.sessionDate || '9999-12-31')
    && stats.previousClose <= stats.previousSma20 && stats.lastClose > stats.sma20;
  if (!rth && (noNewLow || post30Break)) return true;
  return noNewLow || post30Break;
}

function fakeRightHit(stats, round) {
  if (!round.r1At || round.r1SwingLow == null) return false;
  const floor = Number(round.r1SwingLow) * 0.99;
  const low = Math.min(
    Number.isFinite(stats.low) ? stats.low : Infinity,
    Number.isFinite(stats.lastClose) ? stats.lastClose : Infinity,
    ...(stats.datedLows || []).filter((row) => row.date > (round.r1SessionDate
      || round.triggered?.R1?.sessionDate || '9999-12-31')).map((row) => row.low)
  );
  return Number.isFinite(low) && low < floor;
}

export function hasBudgetCommitments(round = {}) {
  round ||= {};
  return !!(round.budgetLocked || Object.keys(round.triggered || {}).length
    || Object.keys(round.executed || {}).length || Object.keys(round.executionPlans || {}).length
    || round.firstT1At || round.r1At || round.hasSeenMinus22 || round.hasSeenMinus30);
}

export function evaluate(input) {
  const committed = hasBudgetCommitments(input.round);
  const selectedVariant = committed ? input.round.variant : input.variant;
  const variant = selectedVariant === 'vBoost' ? 'vBoost' : 'default';
  const round = { ...emptyRound(), ...(input.round || {}) };
  const availableCash = computeAmmoB(input.cashUsd, input.cashCny, input.usdCnyRate);
  const spent = Object.values(round.executed || {}).reduce((sum, row) => sum + Math.max(0, Number(row.usd) || 0), 0);
  // Legacy active rounds have no frozen base. Reconstruct once from cash + buys;
  // do not silently shrink all later tiers after each actual cash deduction.
  const B = committed && round.budgetBase != null && Number.isFinite(Number(round.budgetBase)) && Number(round.budgetBase) >= 0
    ? Number(round.budgetBase) : availableCash + spent;
  const bags = bagCaps(B, variant);
  round.variant = variant;
  const rth = !!input.rth;
  const qqqMarket = { ...(input.qqq || {}) };
  if (Array.isArray(qqqMarket.candles)) {
    qqqMarket.candles = qqqMarket.candles.filter((c) => {
      if (!Number.isFinite(c.t)) return !input.expectedCloseDate;
      const date = new Date(c.t * 1000).toISOString().slice(0, 10);
      if (input.expectedCloseDate) return date <= input.expectedCloseDate;
      return !rth || !input.sessionDate || date < input.sessionDate;
    });
  }
  const qqq = statsFromMarket(qqqMarket, round.referenceHighs?.QQQ);
  const now = input.now || new Date();
  const closeDataPending = !!input.expectedCloseDate && qqq.sessionDates.at(-1) !== input.expectedCloseDate;
  const selectedProxy = input.cnyFunds ? selectCnyFunds(input.cnyFunds, now).find((row) => !row.blocked) : null;
  const touchMarket = equityTouchMarket(qqqMarket, selectedProxy ? input.cnyFunds[selectedProxy.symbol] : input.cnyProxy, input.expectedCloseDate, now);
  const tqqq = statsFromMarket(input.tqqq || {}, round.referenceHighs?.TQQQ);
  const soxl = statsFromMarket(input.soxl || {}, round.referenceHighs?.SOXL);
  const spy = statsFromMarket(input.spy || {});
  const r1Date = round.r1SessionDate || round.triggered?.R1?.sessionDate;
  if (r1Date) round.r1Sessions = qqq.sessionDates.filter((date) => date > r1Date
    && (!input.sessionDate || date < input.sessionDate || (!rth && date === input.sessionDate))).length;
  const vxnStale = !!input.vxn && (input.vxn.stale
    || (!!input.expectedCloseDate && input.vxn.asOf !== expectedVxnSession(now)));
  const vxnPrice = vxnStale ? NaN : Number(input.vxn?.price);
  const vxn = Number.isFinite(vxnPrice) ? vxnPrice : null;

  const recovered = shouldReset(closeDataPending ? { ...qqq, lastClose: null } : qqq);
  const hadRound = !!(round.startedAt || round.hasSeenMinus22 || Object.keys(round.triggered || {}).length || spent);
  const reset = recovered && hadRound;
  const alerts = [];
  if (reset) {
    alerts.push({
      key: 'reset',
      event: 'reset',
      symbol: 'QQQ',
      message: `QQQ 收盘/现价回到 0.98H 或创新高（H=${qqq.H?.toFixed(3)}）。未触发档作废，已买仓位留下。停止加仓。`
    });
  }

  const closeMinus22 = !closeDataPending && hitClose(qqq.lastClose, qqq.H, 0.78);
  const intraT4 = hitLive(qqq.low, qqq.H, 0.75) || hitLive(qqq.price, qqq.H, 0.75);
  const closeMinus30 = !closeDataPending && hitClose(qqq.lastClose, qqq.H, 0.7);
  if (closeMinus22 || intraT4) round.hasSeenMinus22 = true;
  if (closeMinus30 || hitLive(qqq.price, qqq.H, 0.7)) round.hasSeenMinus30 = true;

  const fakeRight = !reset && !round.fakeRight && fakeRightHit(qqq, round);
  if (fakeRight) {
    round.fakeRight = true;
    round.r2Frozen = true;
    alerts.push({
      key: 'fakeRight',
      event: 'fakeRight',
      symbol: 'QQQ',
      message: `假右侧：跌破 R1 前低 ${Number(round.r1SwingLow).toFixed(3)}（1% 容差）。检查并处理 R1 期权，正股留；本轮右侧冻结，仅等待未执行的危机档。`
    });
  }

  const executed = round.executed || {};
  const used = { left: 0, crisis: 0, right: 0 };
  TIER_ORDER.forEach((id) => {
    const def = TIER_DEFS[id];
    const usd = Number(executed[id]?.usd) || 0;
    used[def.bag] += usd;
  });

  const tiers = [];
  TIER_ORDER.forEach((id) => {
    const def = TIER_DEFS[id];
    const pctB = tierPctOfB(id, variant);
    const usd = roundMoney(B * pctB);
    const vxnGate = vxnPass(vxn, def.vxnMin);
    let status = 'idle';
    let pendingClose = false;
    const closeConfirmed = id.startsWith('T')
      ? !closeDataPending && hitClose(qqq.lastClose, qqq.H, def.closeMult) : undefined;
    const liveHit = id.startsWith('T') && hitLive(qqqMarket.price, qqq.H, def.closeMult);
    const equityMarket = liveHit && (!CRISIS_TIERS.includes(id) || round.hasSeenMinus22) ? touchMarket : null;

    if (reset && !executed[id]) {
      status = 'void';
    } else if (executed[id] && executed[id].complete !== false) {
      status = 'executed';
    } else if (id === 'T4') {
      if (closeMinus22) status = 'confirmed';
      else if (intraT4) {
        status = 'confirmed';
        pendingClose = true;
        alerts.push({
          key: 'T4_intraday',
          event: 'T4_intraday',
          symbol: 'QQQ',
          message: `T4 盘中触及 0.75H 限价 ${qqq.triggers?.T4_intraday}（现价/低点 ${qqq.price}/${qqq.low}）。`
        });
      } else if ((rth || closeDataPending || equityMarket) && liveHit) {
        status = 'intraday';
        pendingClose = true;
      }
    } else if (id === 'R1') {
      if (!closeDataPending && r1Confirmed(qqq, round)) status = 'confirmed';
      else if (!round.hasSeenMinus22) status = 'locked';
      else if (round.r2Frozen && round.fakeRight) status = 'frozen';
    } else if (id === 'R2') {
      if (round.r2Frozen) status = 'frozen';
      else if (!round.hasSeenMinus22) status = 'locked';
      else if (!closeDataPending && r2Confirmed(qqq, round, rth)) status = 'confirmed';
      else if (!round.triggered?.R1 && !round.r1At) status = 'locked';
    } else {
      if (closeConfirmed) status = 'confirmed';
      else if ((rth || closeDataPending || equityMarket) && liveHit) {
        status = 'intraday';
        pendingClose = true;
      }
    }

    if (['T5', 'T6', 'T7'].includes(id) && !round.hasSeenMinus22 && status !== 'void' && status !== 'executed') {
      if (status === 'idle' || status === 'intraday') status = status === 'intraday' ? 'intraday' : 'locked';
    }

    const rec = allocationText(id, vxnGate, qqq.price, B, usd, pctB, variant);

    if (status === 'confirmed') {
      alerts.push({
        key: id,
        event: id,
        symbol: 'QQQ',
        message: `${id} 触发。${rec}`
      });
    }

    const savedPlan = round.executionPlans?.[id];
    tiers.push({
      id,
      planBalance: savedPlan ? remainingPlanBalance(savedPlan) : null,
      bag: def.bag,
      pctB,
      usd,
      triggerPrice: def.closeMult ? qqq.triggers?.[id] : null,
      intradayPrice: def.intradayMult ? qqq.triggers?.T4_intraday : null,
      triggerCondition: tierTriggerText(id),
      status,
      pendingClose,
      closeConfirmed,
      equityMarket,
      vxnGate,
      recommendation: rec,
      executedUsd: Number(executed[id]?.usd) || 0
    });
  });

  const leftLive = tiers.filter((t) => LEFT_TIERS.includes(t.id) && (t.status === 'confirmed' || t.status === 'intraday') && t.status !== 'executed');
  const deepestLeft = leftLive.length ? leftLive[leftLive.length - 1] : null;
  const sameDaySkip = new Set();
  if (deepestLeft && leftLive.length > 1) {
    leftLive.forEach((t) => {
      if (t.id !== deepestLeft.id && t.id !== 'T4') sameDaySkip.add(t.id);
    });
    if (deepestLeft.id !== 'T4') {
      const t4 = tiers.find((t) => t.id === 'T4');
      if (t4 && t4.status === 'intraday') sameDaySkip.add('T4');
    }
  }

  function partialExecutionText(id) {
    if (executed[id]?.complete !== false) return '';
    const plan = round.executionPlans?.[id];
    const legs = plan?.legs || [];
    const symbol = (leg) => leg.kind === 'call' ? `${leg.symbol} 期权` : leg.symbol;
    const labels = (rows) => [...new Set(rows.map(symbol))].join('、');
    const filled = labels(legs.filter((leg) => Number(leg.spent) > 0));
    const remaining = labels(legs.filter((leg) => !leg.complete && !leg.skipped && !leg.pendingOption
      && Number(leg.currency === 'CNY' ? leg.cny : leg.usd) > Number(leg.spent || 0)));
    const pending = labels(legs.filter((leg) => !leg.complete && leg.pendingOption));
    return [
      `${id} 已部分成交${filled ? `（${filled}）` : ''}`,
      ...(plan?.cancelled ? ['剩余计划已取消'] : [
        remaining && `原计划仍有未成交预算（${remaining}），请核对剩余计划`,
        pending && `${pending}待补买，须满足期权条件并取得预算内的有效卖价`
      ])
    ].filter(Boolean).join('；') + '。';
  }

  let primary = null;
  if (reset) {
    primary = {
      title: '高点重置，停止加仓',
      body: alerts.find((a) => a.event === 'reset')?.message || '',
      prohibitions: ['未触发档作废', '已实现仓位留下', '下一根 −8% 视为新轮']
    };
  } else if (fakeRight) {
    primary = {
      title: '假右侧',
      body: alerts.find((a) => a.event === 'fakeRight')?.message || '',
      prohibitions: ['禁止假突破后加仓 Call', 'R2 冻结']
    };
  } else {
    const actionable = tiers.filter((t) => (t.status === 'confirmed' || t.status === 'intraday') && !sameDaySkip.has(t.id));
    const pick = actionable.find((t) => t.status === 'confirmed') || actionable[0];
    if (pick) {
      const wait = pick.pendingClose ? (pick.equityMarket ? '正股已触价，期权待收盘确认。' : '最新报价已达阈值，等待收盘数据或对应市场开盘。') : '';
      const skipNote = sameDaySkip.size
        ? `同一天连跳多档：只执行最深左侧 ${deepestLeft.id}，T4 留到收盘或 0.75H 限价。`
        : '';
      const partial = partialExecutionText(pick.id);
      primary = {
        title: `${pick.id} ${partial ? '部分成交' : pick.status === 'confirmed' ? '操作推荐' : '盘中预警'}`,
        body: [partial, wait, partial ? '' : pick.recommendation, skipNote].filter(Boolean).join(' '),
        tier: pick.id,
        prohibitions: globalProhibitions(pick.id, round)
      };
    } else if (!round.hasSeenMinus22) {
      const left = tiers.filter((tier) => LEFT_TIERS.includes(tier.id));
      const completed = left.filter((tier) => tier.status === 'executed').map((tier) => tier.id);
      const next = left.find((tier) => tier.status !== 'executed');
      const t1 = left[0];
      let detail = '等待行情与 60 日高点。';
      const partial = next && partialExecutionText(next.id);
      if (completed.length || partial) {
        detail = [
          completed.length && `${completed.join('、')} 已执行。`,
          partial,
          next?.triggerPrice != null
            ? `等待 ${next.id} ${partial ? '剩余计划的' : ''}执行条件，触发价 ${next.triggerPrice.toFixed(3)}。` : '等待下一信号。'
        ].filter(Boolean).join('');
      } else if (t1.triggerPrice != null) {
        const reached = hitLive(qqqMarket.price, qqq.H, TIER_DEFS.T1.closeMult);
        const state = reached ? '当前报价已到 T1，等待执行条件。'
          : round.triggered?.T1 || round.executionPlans?.T1 ? 'T1 曾触发，等待当前价格重新达标。' : '尚未到 T1。';
        detail = `${state} QQQ H=${qqq.H.toFixed(3)}，T1 触发价 ${t1.triggerPrice.toFixed(3)}（−8%）。`;
      }
      primary = {
        title: '观察区',
        body: `${detail} 右侧袋锁定。`,
        prohibitions: globalProhibitions(null, round)
      };
    } else {
      primary = {
        title: '已见到 −22%，等待下一信号',
        body: '左侧停止加期权。危机袋按 T5/T6/T7 跌到再买。右侧必须等 R1（收盘上 20 日线且创 5 日新高），禁止「觉得到底了」提前打 R 袋。',
        prohibitions: globalProhibitions(null, round)
      };
    }
  }

  const lots = (input.lots || []).map((lot) => {
    const isCall = lot.type === 'call';
    const under = (lot.symbol || 'QQQ').replace(/\d.*/, '') || 'QQQ';
    const eq = CNY_FUNDS[lot.symbol] ? statsFromMarket(input.cnyFunds?.[lot.symbol] || (lot.symbol === CNY_EQUITY_PROXY ? input.cnyProxy : {}) || {})
      : under === 'TQQQ' ? tqqq : under === 'SOXL' ? soxl : under === 'SPY' ? spy : qqq;
    return evaluateLot(lot, {
      now: input.now || new Date(),
      spot: eq.price,
      equityPrice: eq.price,
      optionPrice: isCall ? lot.mark : eq.price
    });
  });
  lots.forEach((lot) => {
    const under = (lot.symbol || 'QQQ').replace(/\d.*/, '') || 'QQQ';
    lot.alerts.forEach((a) => {
      alerts.push({
        key: `${lot.id}:${a.code}`,
        event: a.event,
        symbol: under,
        message: `${lot.symbol || lot.id} ${a.action}`
      });
    });
  });

  const sleeves = evaluateSleeves(tqqq, soxl, B, !!input.soxlEnabled);
  sleeves.forEach((s) => {
    if (s.status === 'confirmed') {
      alerts.push({ key: s.alertKey || s.symbol, event: s.event, symbol: s.symbol, message: s.recommendation });
    }
  });

  const remaining = {
    left: roundMoney(Math.max(0, bags.left - used.left)),
    crisis: roundMoney(Math.max(0, bags.crisis - used.crisis)),
    right: roundMoney(Math.max(0, bags.right - used.right))
  };

  const cashUsd = Number(input.cashUsd) || 0;
  const cashCny = Number(input.cashCny) || 0;
  const usdCnyRate = Number(input.usdCnyRate) || 0;
  const cnyProxy = input.cnyProxy ? statsFromMarket(input.cnyProxy) : null;
  const leapsMeta = {
    expiries: januaryLeapExpiries(input.now || new Date()),
    medium: mediumOtmBand(qqq.price),
    deep: deepOtmBand(qqq.price),
    shallow: shallowOtmBand(qqq.price)
  };
  const evalBase = {
    B,
    availableCash,
    budgetLocked: committed || tiers.some((tier) => tier.status === 'confirmed'),
    budgetRemaining: roundMoney(remaining.left + remaining.crisis + remaining.right),
    fundingGap: roundMoney(Math.max(0, B - used.left - used.crisis - used.right - availableCash)),
    cnMarket: cnMarketStatus(input.now || new Date()),
    bags,
    remaining,
    used,
    variant,
    rth,
    vxn,
    vxnStale,
    vxnQuote: input.vxn ? { price: input.vxn.price, source: input.vxn.source, asOf: input.vxn.asOf } : null,
    sentiment: sentimentStatus(input.sentiment, now),
    cashUsd,
    cashCny,
    usdCnyRate,
    cnyProxy,
    cnyFunds: input.cnyFunds,
    ...(input.qqqOvernight !== undefined ? { qqqOvernight: input.qqqOvernight } : {}),
    cnyFundStats: input.cnyFunds ? Object.fromEntries(Object.entries(input.cnyFunds).map(([s, q]) => [s,
      { ...statsFromMarket(q || {}), premiumStatus: premiumStatus(q, now) }])) : null,
    now: input.now || new Date(),
    vxnGates: { t2: vxnPass(vxn, 25), t3: vxnPass(vxn, 32) },
    qqq,
    closeDataPending,
    tqqq,
    soxl,
    spy,
    reset,
    fakeRight,
    round,
    tiers,
    sameDaySkip: Array.from(sameDaySkip),
    primary,
    sleeves,
    lots,
    leaps: leapsMeta,
    alerts
  };
  return {
    ...evalBase,
    buyPreview: buildBuyPreview(evalBase, input.suggestedContracts || [])
  };
}

export function formatOccSymbol(underlying, expiry, strike, type = 'C') {
  const d = new Date(expiry);
  if (Number.isNaN(d.getTime())) return '';
  const yy = String(d.getUTCFullYear()).slice(-2);
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const strikeInt = Math.round(Number(strike) * 1000);
  return `${String(underlying).toUpperCase()}${yy}${mm}${dd}${type}${String(strikeInt).padStart(8, '0')}`;
}

function pickSuggestedContract(suggestedContracts, band) {
  if (!Array.isArray(suggestedContracts) || !suggestedContracts.length || !band) return null;
  const inBand = suggestedContracts.filter((c) => c.strike >= band.low && c.strike <= band.high);
  const list = inBand;
  const mid = (band.low + band.high) / 2;
  return list.reduce((best, c) => {
    if (!best) return c;
    return Math.abs(c.strike - mid) < Math.abs(best.strike - mid) ? c : best;
  }, null);
}

function equityLeg(symbol, usd, price, note, pct, extras = {}) {
  const px = Number(price);
  const budget = roundMoney(usd);
  const currency = extras.currency || 'USD';
  const cny = extras.cny != null ? roundMoney(extras.cny) : null;
  let shares = 0;
  if (currency === 'CNY' && cny != null && px > 0) shares = CNY_FUNDS[symbol]
    ? Math.floor(cny / px / 100) * 100 : Math.floor(cny / px);
  else if (px > 0) shares = Math.floor(budget / px);
  const estNotional = currency === 'CNY' && cny != null
    ? roundMoney(shares * px)
    : roundMoney(shares * px);
  return {
    kind: 'equity',
    symbol,
    side: 'buy',
    currency,
    usd: budget,
    cny,
    pct,
    price: Number.isFinite(px) ? px : null,
    shares,
    estUsd: currency === 'USD' ? estNotional : budget,
    estCny: currency === 'CNY' ? estNotional : null,
    note
  };
}

function callLeg({ underlying, expiry, strike, usd, spot, note, pct, otmClass, contract }) {
  const strikeNum = Number(strike);
  const expiryDate = contract?.expiry || expiry;
  const occ = contract?.ticker || formatOccSymbol(underlying, expiryDate, strikeNum, 'C');
  return {
    kind: 'call',
    symbol: underlying,
    side: 'buy',
    currency: 'USD',
    usd: roundMoney(usd),
    pct,
    expiry: expiryDate,
    strike: strikeNum,
    otmPct: otmPct(strikeNum, spot),
    contractsHint: '按期权报价重算张数',
    note,
    otmClass,
    occSymbol: occ
  };
}

function splitBudget(totalUsd, parts) {
  const total = roundMoney(totalUsd);
  const weights = parts.map((p) => p.pct);
  const sum = weights.reduce((a, b) => a + b, 0) || 1;
  let allocated = 0;
  return parts.map((part, i) => {
    const isLast = i === parts.length - 1;
    const usd = isLast ? roundMoney(total - allocated) : roundMoney(total * (part.pct / sum));
    allocated += usd;
    return { ...part, usd };
  });
}

function defaultLeapExpiry(ev) {
  const expiries = ev.leaps?.expiries || [];
  return expiries[0]?.expiry || null;
}

function strikeFromBand(band, spot) {
  if (!band) return roundStrike(spot, 1.32);
  return Math.round((band.low + band.high) / 2 / 5) * 5;
}

function makeCashWallet(ev) {
  return {
    usd: Math.max(0, Number(ev.cashUsd) || 0),
    cny: Math.max(0, Number(ev.cashCny) || 0),
    rate: Number(ev.usdCnyRate) || 0
  };
}

/** Reserve option USD from wallet (planning only). */
function reserveOptionUsd(wallet, optionUsd) {
  const opt = roundMoney(Math.max(0, Number(optionUsd) || 0));
  wallet.usd = roundMoney(Math.max(0, wallet.usd - opt));
  return opt;
}

function appendEquityFromWallet(legs, wallet, { equityUsd, pct, note, spot, proxyPrice, cnyFunds, now }) {
  const need = roundMoney(Math.max(0, Number(equityUsd) || 0));
  if (need <= 0) return { cnyUsd: 0, usdUsd: 0, cnyAmount: 0 };
  const plan = planEquityCurrencySpend({
    equityUsd: need,
    cashUsd: wallet.usd,
    cashCny: wallet.cny,
    rate: wallet.rate
  });
  wallet.cny = roundMoney(Math.max(0, wallet.cny - plan.cnyAmount));
  // Only deplete wallet USD by what we could cover from available cash after CNY;
  // budget remainder still appears as QQQ leg.
  const usdFromCash = roundMoney(Math.min(plan.usdUsd, wallet.usd));
  wallet.usd = roundMoney(Math.max(0, wallet.usd - usdFromCash));

  if (plan.cnyUsd > 0) {
    const subPct = need > 0 ? Math.max(1, Math.round((plan.cnyUsd / need) * pct)) : pct;
    if (cnyFunds) {
      for (const row of routeCnyBudget(plan.cnyAmount, plan.cnyUsd, cnyFunds, new Date(now))) {
        const leg = equityLeg(row.symbol, row.usd, row.price, `${note}；${row.note}`, subPct * row.weight,
          { currency: 'CNY', cny: row.cny });
        Object.assign(leg, { name: row.name || CNY_FUNDS[row.symbol].name,
          cnyPolicyVersion: 1, routeBlocked: row.blocked, routeInfo: row.note,
          skipped: row.blocked, reason: row.reason, selection: row.selection });
        if (row.blocked) leg.shares = 0;
        legs.push(leg);
      }
    } else legs.push(equityLeg(
      CNY_EQUITY_PROXY,
      plan.cnyUsd,
      proxyPrice,
      `${note}（人民币 ${CNY_EQUITY_PROXY}）`,
      subPct,
      { currency: 'CNY', cny: plan.cnyAmount }
    ));
  }
  if (plan.usdUsd > 0) {
    const subPct = need > 0 ? Math.max(1, Math.round((plan.usdUsd / need) * pct)) : pct;
    legs.push(equityLeg('QQQ', plan.usdUsd, spot, `${note}（美元 QQQ）`, subPct, { currency: 'USD' }));
  }
  return plan;
}

function summarizeCashPlan(legs, startWallet) {
  let useUsd = 0;
  let useCny = 0;
  for (const leg of legs) {
    if (leg.skipped) continue;
    if (leg.kind === 'call' || (leg.kind === 'equity' && leg.currency !== 'CNY')) {
      useUsd = roundMoney(useUsd + (Number(leg.usd) || 0));
    }
    if (leg.kind === 'equity' && leg.currency === 'CNY') {
      useCny = roundMoney(useCny + (Number(leg.cny) || 0));
      // CNY leg also counted in usd-eq for bag tracking via leg.usd
    }
  }
  return {
    useUsd,
    useCny,
    remainUsd: roundMoney(Math.max(0, startWallet.usd - useUsd)),
    remainCny: roundMoney(Math.max(0, startWallet.cny - useCny)),
    rate: startWallet.rate
  };
}

export function remainingPlanBalance(plan) {
  const balance = { remainingUsd: 0, remainingCny: 0 };
  if (plan.cancelled) return balance;
  for (const leg of plan.legs || []) {
    if (leg.complete) continue;
    const isCny = leg.currency === 'CNY';
    const key = isCny ? 'remainingCny' : 'remainingUsd';
    balance[key] += Math.max(0, (Number(isCny ? leg.cny : leg.usd) || 0) - (Number(leg.spent) || 0));
  }
  return { remainingUsd: roundMoney(balance.remainingUsd), remainingCny: roundMoney(balance.remainingCny) };
}

function previewRemainingPlan(ev, tier, plan, suggestedContracts) {
  const id = tier.id;
  const executed = ev.round.executed[id];
  const spot = ev.qqq?.price;
  const proxyPrice = ev.cnyProxy?.price ?? null;
  if (plan.cancelled) return { available: false, reason: '本档剩余计划已取消' };
  const notes = [];
  const routes = ev.cnyFunds ? selectCnyFunds(ev.cnyFunds, ev.now) : null;
  const legs = plan.legs.filter((leg) => !leg.complete && Number(leg.currency === 'CNY' ? leg.cny : leg.usd) > (leg.spent || 0))
    .map((leg) => {
      const spent = Number(leg.spent) || 0;
      const cny = leg.currency === 'CNY' ? roundMoney(leg.cny - spent) : null;
      const usd = cny == null ? roundMoney(leg.usd - spent) : roundMoney(leg.usd * cny / leg.cny);
      if (leg.kind === 'equity') {
        const route = routes?.find((row) => row.symbol === leg.symbol);
        const price = cny == null ? spot : ev.cnyFunds?.[leg.symbol]?.price ?? (leg.symbol === CNY_EQUITY_PROXY ? proxyPrice : null);
        const current = equityLeg(leg.symbol, usd, price, '', leg.pct ?? 0, { currency: leg.currency, cny });
        const reason = cny != null && routes && (!route || route.blocked)
          ? route?.reason || '标的已变化，请打开成交/计划同步'
          : current.shares === 0 ? '剩余预算不足最小交易单位，或缺少有效报价' : '';
        return { ...current, routeBlocked: !!reason, skipped: !!reason, note: reason || '按已保存计划的剩余预算估算' };
      }
      const quotes = leg.pendingOption ? suggestedContracts : suggestedContracts.filter((row) => row.ticker === leg.occSymbol);
      const band = leg.otmClass === 'deep' ? deepOtmBand(spot)
        : ['shallow', 'shallow-medium'].includes(leg.otmClass) ? shallowOtmBand(spot) : mediumOtmBand(spot);
      const reference = selectAffordableCall(quotes, {
        band, expiries: (ev.leaps?.expiries || []).map((row) => row.expiry), budget: 0
      });
      const reason = plan.inFlight ? '计划写入待核对' : tier.pendingClose ? '期权待收盘确认'
        : optionEntryBlock(tier, ev.qqq) || (leg.pendingOption ? '期权预算待用，等待计划更新' : '请在成交/计划核对最新卖价');
      return { ...leg, usd, skipped: true, shares: 0, reason,
        referenceContract: reference.referenceContract, minimumCost: reference.minimumCost };
    });
  if (!legs.length) return { available: false, reason: '本档计划没有可预览的未成交余额' };
  const carried = roundMoney(plan.legs.reduce((sum, leg) => sum + (leg.budgetCarryOut?.usd || 0), 0));
  if (carried) notes.push(`已有 $${carried.toFixed(2)} 期权预算顺延至后续档位。`);
  return { available: true, title: `${id} 剩余计划预览`, tier: id, status: tier.status, totalUsd: plan.totalUsd,
    savedRemainder: { executedUsd: executed.usd, ...remainingPlanBalance(plan) }, spot, proxyPrice,
    pendingClose: !!tier.pendingClose, equityMarket: tier.equityMarket, legs, notes,
    cashPlan: summarizeCashPlan(legs, makeCashWallet(ev)), prohibitions: ev.primary.prohibitions || [],
    recommendation: '以下金额为已保存计划的未成交余额。' };
}

export function buildBuyPreview(ev, suggestedContracts = []) {
  const primary = ev?.primary;
  if (ev?.reset || ev?.fakeRight) {
    return {
      available: false,
      title: primary?.title || '不可买入',
      reason: primary?.body || '当前为风控/重置状态，不加仓。'
    };
  }
  if (!primary?.tier) {
    return {
      available: false,
      title: primary?.title || '观察区',
      reason: primary?.body || '尚未到可操作档位。'
    };
  }
  const tier = (ev.tiers || []).find((t) => t.id === primary.tier);
  if (!tier || (tier.status !== 'confirmed' && tier.status !== 'intraday')) {
    return {
      available: false,
      title: primary.title,
      reason: '当前推荐不可生成买入清单。'
    };
  }
  const savedPlan = ev.round?.executionPlans?.[tier.id];
  if (savedPlan && ev.round?.executed?.[tier.id]) return previewRemainingPlan(ev, tier, savedPlan, suggestedContracts);
  if ((Number.isFinite(ev.availableCash) && ev.availableCash + 0.01 < tier.usd)
    || (Number.isFinite(ev.remaining?.[tier.bag]) && ev.remaining[tier.bag] + 0.01 < tier.usd)) {
    return { available: false, title: '可用资金不足',
      reason: '本轮预算不随现金缩水；当前现金或袋内余额不足本档预算，请先核对资金与实际成交，不自动借用其他袋。' };
  }

  const spot = Number(ev.qqq?.price);
  const proxyPrice = Number(ev.cnyProxy?.price);
  const totalUsd = roundMoney(tier.usd);
  const leaps = ev.leaps || {};
  const medium = leaps.medium || mediumOtmBand(spot);
  const deep = leaps.deep || deepOtmBand(spot);
  const shallow = leaps.shallow || shallowOtmBand(spot);
  const leapExpiry = defaultLeapExpiry(ev);
  const mediumContract = pickSuggestedContract(suggestedContracts, medium);
  const deepContract = pickSuggestedContract(
    suggestedContracts.filter((c) => c.strike >= deep.low && c.strike <= deep.high),
    deep
  ) || pickSuggestedContract(suggestedContracts, deep);

  const legs = [];
  const notes = [];
  if (suggestedContracts.some((row) => row.indicative)) {
    notes.push('期权参考价来自 Alpaca Indicative 指示行情，报价为衍生参考数据而非 OPRA 实际买卖盘；按卖价估算，下单前须核对券商实时报价和手续费。');
  }
  if (suggestedContracts.some((row) => row.delayed)) {
    notes.push('期权参考价来自 Cboe 延迟行情，按卖价估算；下单前须核对券商实时卖价和手续费。');
  }
  if (tier.pendingClose) notes.push(tier.equityMarket
    ? '正股已触价，可登记对应市场的真实成交。期权预算保留至收盘确认。'
    : '最新报价已达阈值，等待有效现价及对应市场开盘，或等待收盘确认。');
  if ((ev.sameDaySkip || []).length) {
    notes.push(`同一天只执行最深档 ${primary.tier}，其余已触发档跳过。`);
  }
  notes.push(`正股：159509参考溢价≤25%时买入；超过25%改为513850/161128各50%，替代标的上限10%，不合格部分保留；美元买QQQ，期权只用美元。`);

  const blocked = tier.vxnGate?.blocked && !tier.pendingClose;
  const id = tier.id;
  const startWallet = makeCashWallet(ev);
  const wallet = { ...startWallet };

  const pushCalls = (callSpecs) => {
    const optionUsd = callSpecs.reduce((s, c) => s + (Number(c.usd) || 0), 0);
    reserveOptionUsd(wallet, optionUsd);
    return callSpecs;
  };

  const finishEquityThenCalls = (equityParts, callSpecs = []) => {
    const deferredCalls = pushCalls(callSpecs);
    for (const part of equityParts) {
      appendEquityFromWallet(legs, wallet, {
        equityUsd: part.usd,
        pct: part.pct,
        note: part.note,
        spot,
        proxyPrice,
        cnyFunds: ev.cnyFunds, now: ev.now
      });
    }
    for (const c of deferredCalls) {
      legs.push(callLeg(c));
    }
  };

  if (id === 'T1') {
    finishEquityThenCalls([{ usd: totalUsd, pct: 100, note: 'T1 只买正股' }]);
    notes.push('最多 20% 可换成 SPY 降波（需自行调整比例）。');
  } else if (id === 'T2') {
    if (blocked) {
      finishEquityThenCalls([{ usd: totalUsd, pct: 100, note: 'VXN 未达标，全部改买正股' }]);
    } else {
      const parts = splitBudget(totalUsd, [
        { pct: 75, tag: 'equity', note: '约 75% 正股' },
        { pct: 25, tag: 'call-medium', note: '约 25% 中虚值 LEAP Call' }
      ]);
      finishEquityThenCalls(
        [{ usd: parts[0].usd, pct: 75, note: parts[0].note }],
        [{
          underlying: 'QQQ',
          expiry: mediumContract?.expiry || leapExpiry,
          strike: mediumContract?.strike || strikeFromBand(medium, spot),
          usd: parts[1].usd,
          spot,
          note: parts[1].note,
          pct: 25,
          otmClass: 'medium',
          contract: mediumContract
        }]
      );
    }
  } else if (id === 'T3') {
    if (blocked) {
      finishEquityThenCalls([{ usd: totalUsd, pct: 100, note: 'VXN 未达标，全部改买正股' }]);
    } else {
      const parts = splitBudget(totalUsd, [
        { pct: 55, tag: 'equity' },
        { pct: 35, tag: 'call-medium' },
        { pct: 10, tag: 'call-deep' }
      ]);
      finishEquityThenCalls(
        [{ usd: parts[0].usd, pct: 55, note: '约 55% 正股' }],
        [
          {
            underlying: 'QQQ',
            expiry: mediumContract?.expiry || leapExpiry,
            strike: mediumContract?.strike || strikeFromBand(medium, spot),
            usd: parts[1].usd,
            spot,
            note: '约 35% 中虚值 Call',
            pct: 35,
            otmClass: 'medium',
            contract: mediumContract
          },
          {
            underlying: 'QQQ',
            expiry: deepContract?.expiry || leapExpiry,
            strike: deepContract?.strike || strikeFromBand(deep, spot),
            usd: parts[2].usd,
            spot,
            note: '约 10% 深虚值（累计深虚值 ≤8%B）',
            pct: 10,
            otmClass: 'deep',
            contract: deepContract
          }
        ]
      );
    }
  } else if (id === 'T4') {
    const parts = splitBudget(totalUsd, [{ pct: 80 }, { pct: 20 }]);
    if (!blocked && leapExpiry) {
      finishEquityThenCalls(
        [{ usd: parts[0].usd, pct: 80, note: '补左侧：正股为主' }],
        [{
          underlying: 'QQQ',
          expiry: mediumContract?.expiry || leapExpiry,
          strike: mediumContract?.strike || strikeFromBand(medium, spot),
          usd: parts[1].usd,
          spot,
          note: '停止再加同一张深虚值；可加中虚值',
          pct: 20,
          otmClass: 'medium',
          contract: mediumContract
        }]
      );
    } else {
      finishEquityThenCalls([
        { usd: parts[0].usd, pct: 80, note: '补左侧：正股为主' },
        { usd: parts[1].usd, pct: 20, note: '余下预算继续正股' }
      ]);
    }
    if (tier.intradayPrice) {
      notes.push(`盘中限价参考 0.75H ≈ ${tier.intradayPrice.toFixed(3)}。T4 不是打满全部 B。`);
    }
  } else if (id === 'T5' || id === 'R2') {
    finishEquityThenCalls([{ usd: totalUsd, pct: 100, note: '只加正股' }]);
  } else if (id === 'T6' || id === 'T7') {
    const parts = splitBudget(totalUsd, [{ pct: 70 }, { pct: 30 }]);
    if (!blocked && leapExpiry) {
      finishEquityThenCalls(
        [{ usd: parts[0].usd, pct: 70, note: '约 70% 正股' }],
        [{
          underlying: 'QQQ',
          expiry: mediumContract?.expiry || leapExpiry,
          strike: mediumContract?.strike || strikeFromBand(shallow, spot),
          usd: parts[1].usd,
          spot,
          note: '约 30% 按新现货的浅/中虚值 Call',
          pct: 30,
          otmClass: 'shallow-medium',
          contract: mediumContract
        }]
      );
    } else {
      finishEquityThenCalls([
        { usd: parts[0].usd, pct: 70, note: '约 70% 正股' },
        { usd: parts[1].usd, pct: 30, note: '余下预算继续正股' }
      ]);
    }
    if (id === 'T7') notes.push('3x 正股仅当 TQQQ 自己也到 −50%，且 ≤10%B。');
  } else if (id === 'R1') {
    if (blocked || !tier.vxnGate?.ok) {
      finishEquityThenCalls([{ usd: totalUsd, pct: 100, note: '右侧袋 1/3：只买正股' }]);
    } else {
      const parts = splitBudget(totalUsd, [{ pct: 80 }, { pct: 20 }]);
      finishEquityThenCalls(
        [{ usd: parts[0].usd, pct: 80, note: '正股为主' }],
        [{
          underlying: 'QQQ',
          expiry: mediumContract?.expiry || leapExpiry,
          strike: mediumContract?.strike || strikeFromBand(shallow, spot),
          usd: parts[1].usd,
          spot,
          note: '不超过本档一半的中浅虚值 Call',
          pct: 20,
          otmClass: 'shallow',
          contract: mediumContract
        }]
      );
    }
    notes.push('禁止一次性打完 30% 右侧袋。');
  }

  let optionCash = startWallet.usd;
  const optionPriceBlock = optionEntryBlock(tier, ev.qqq);
  for (const leg of legs.filter((row) => row.kind === 'call')) {
    const band = leg.otmClass === 'deep' ? deep
      : ['shallow', 'shallow-medium'].includes(leg.otmClass) ? shallow : medium;
    const waitReason = tier.pendingClose ? '期权待收盘确认，保留预算' : optionPriceBlock;
    const selection = waitReason ? { skipped: true, shares: 0, reason: waitReason } : selectAffordableCall(suggestedContracts, {
      band, expiries: (leaps.expiries || []).map((e) => e.expiry), budget: Math.min(leg.usd, optionCash)
    });
    Object.assign(leg, selection);
    const plan = ev.round?.executionPlans?.[id];
    const saved = plan?.legs?.find((row) => row.kind === 'call' && row.otmClass === leg.otmClass);
    const carried = saved?.budgetCarryIns || [];
    const sources = carried.length ? carried : TIER_ORDER.slice(0, TIER_ORDER.indexOf(id)).flatMap((sourceId) => {
      const sourcePlan = ev.round?.executionPlans?.[sourceId];
      if (!sourcePlan || sourcePlan.cancelled || sourcePlan.inFlight || TIER_DEFS[sourceId].bag !== tier.bag) return [];
      return (sourcePlan.legs || []).filter((row) => row.kind === 'call' && row.currency === 'USD'
        && row.otmClass === leg.otmClass && row.pendingOption && !row.complete
        && !row.spent && row.usd > 0).map((row) => ({ tier: sourceId, usd: row.usd }));
    });
    if (sources.length && !plan?.cancelled && !saved?.complete && !saved?.spent) {
      const total = carried.length ? saved.usd : roundMoney((saved?.usd ?? leg.usd) + sources.reduce((sum, row) => sum + row.usd, 0));
      const sourceText = sources.map((row) => `${row.tier} $${row.usd.toFixed(2)}`).join('、');
      const gap = selection.minimumCost != null ? roundMoney(Math.max(0, selection.minimumCost - total)) : null;
      leg.carryInfo = `${carried.length ? '已顺延至本计划' : '待顺延（尚未划转）'}：${sourceText}；${carried.length ? '计划合计' : '含本档参考合计'} $${total.toFixed(2)}${gap > 0 ? `，距最低一张还差 $${gap.toFixed(2)}（未含费用）` : ''}。${carried.length ? '请以成交/计划中的合并预算为准。' : '满足同袋同类期权条件且合并能增加可买张数后，才正式划转；报价、信号及资金须重新校验。'}`;
      notes.push(leg.carryInfo);
    }
    if (selection.contract) {
      const c = selection.contract;
      Object.assign(leg, { occSymbol: c.ticker, expiry: c.expiry, strike: c.strike,
        otmPct: otmPct(c.strike, spot), price: c.ask, quoteAsOf: c.asOf,
        estUsd: roundMoney(selection.shares * selection.oneContractCost),
        contractsHint: `${selection.shares}张（未含手续费）` });
      optionCash -= leg.usd;
    } else {
      leg.occSymbol = '';
      leg.contractsHint = selection.reason;
      notes.push(`${selection.reason}；本腿预算 $${leg.usd.toFixed(2)}${selection.minimumCost != null ? `，最低一张约 $${selection.minimumCost.toFixed(2)}` : ''}。不挪用其他预算，不放宽期限或虚值范围。`);
    }
  }
  const cashPlan = summarizeCashPlan(legs, startWallet);
  if ('qqqOvernight' in ev && legs.some((leg) => leg.currency === 'CNY')) {
    const gate = cnyNightGate(tier, ev.qqqOvernight, ev.now);
    if (!gate.ok) notes.push(gate.reason);
  }
  for (const leg of legs.filter((row) => row.currency === 'CNY' && row.routeInfo)) notes.push(leg.routeInfo);
  const checklist = [
    `H = ${ev.qqq?.H != null ? ev.qqq.H.toFixed(3) : '—'}，${id} 触发价 ${tier.triggerPrice != null ? tier.triggerPrice.toFixed(3) : '—'}${tier.intradayPrice ? ` / 盘中 ${tier.intradayPrice.toFixed(3)}` : ''}`,
    `弹药 B = $${Number(ev.B || 0).toFixed(2)}，本档预算 $${totalUsd.toFixed(2)}（${formatPctB(tier.pctB)}%B）`,
    `币种：拟用 USD $${cashPlan.useUsd.toFixed(2)} / CNY ¥${cashPlan.useCny.toFixed(2)}（汇率 ${cashPlan.rate || '—'}）`,
    `袋内剩余：左 $${ev.remaining?.left ?? 0} / 危机 $${ev.remaining?.crisis ?? 0} / 右 $${ev.remaining?.right ?? 0}`,
    medium ? `T2 行权价区间参考：$${medium.low}–$${medium.high}` : null,
    ...legs.filter((l) => l.kind === 'call' && !l.skipped).map((l) => (
      `${l.occSymbol || 'Call'}：下单前记下成本、3×/5×目标价、6 个月清仓日、到期 ${l.expiry || '—'}`
    ))
  ].filter(Boolean);

  return {
    available: true,
    title: `${id} 买入预览`,
    tier: id,
    status: tier.status,
    totalUsd,
    spot,
    proxyPrice: Number.isFinite(proxyPrice) ? proxyPrice : null,
    proxySymbol: CNY_EQUITY_PROXY,
    pendingClose: !!tier.pendingClose,
    equityMarket: tier.equityMarket,
    legs,
    cashPlan,
    checklist,
    notes,
    prohibitions: primary.prohibitions || globalProhibitions(id, ev.round),
    recommendation: tier.recommendation || primary.body
  };
}

export function globalProhibitions(tier, round) {
  const list = [
    '不要用 VXN 套 BSM 给 50%+ 虚值定价，看买卖价',
    '禁止 TQQQ Call',
    '禁止在 −22% 把全部 B 打完',
    '未见到 −22% 不准动右侧袋',
    '正股禁止用 12% 从高点止损',
    '深虚值禁止 3 倍后回撤 20% 全平'
  ];
  if (tier === 'T1') list.unshift('T1 禁止期权和 3x');
  if (!round?.hasSeenMinus22) list.unshift('右侧两把锁：没到 −22%，R 袋锁定');
  return list;
}

export function resetRound(prev = {}, variant = prev.variant) {
  return { ...emptyRound(), variant: variant === 'vBoost' ? 'vBoost' : 'default',
    lastResetAt: new Date().toISOString(), firedAlerts: Object.fromEntries(
      Object.entries(prev.firedAlerts || {}).filter(([key]) => key.startsWith('openSummary:'))) };
}

export function applyRoundFromEval(prev, ev, { sessionDate } = {}) {
  const next = { ...emptyRound(), ...(prev || {}) };
  if (ev.reset) return resetRound(next, ev.variant);
  next.variant = ev.variant;
  next.budgetLocked = !!ev.budgetLocked;
  if (next.budgetLocked) next.budgetBase = ev.B;
  const active = next.startedAt || Object.keys(next.executed || {}).length
    || ev.tiers.some((tier) => tier.status === 'confirmed' || tier.status === 'intraday');
  if (active && ev.B > 0) {
    next.startedAt ||= new Date().toISOString();
    next.budgetBase = ev.B;
    next.referenceHighs = { ...next.referenceHighs };
    for (const symbol of ['QQQ', 'TQQQ', 'SOXL']) {
      const high = ev[symbol.toLowerCase()]?.H;
      if (!(next.referenceHighs[symbol] > 0) && high > 0) next.referenceHighs[symbol] = high;
    }
  }
  next.r1Sessions = ev.round.r1Sessions;
  next.hasSeenMinus22 = !!(next.hasSeenMinus22 || ev.round.hasSeenMinus22);
  next.hasSeenMinus30 = !!(next.hasSeenMinus30 || ev.round.hasSeenMinus30);
  if (ev.fakeRight) {
    next.fakeRight = true;
    next.r2Frozen = true;
  }
  ev.tiers.forEach((t) => {
    if (t.status === 'confirmed') {
      if (!next.triggered[t.id]) {
        next.triggered[t.id] = { at: new Date().toISOString(), sessionDate: sessionDate || null };
      }
      if (t.id === 'T1' && !next.firstT1At) next.firstT1At = new Date().toISOString();
      if (t.id === 'R1' && !next.r1At) {
        next.r1At = new Date().toISOString();
        next.r1SessionDate = ev.qqq.sessionDates.at(-1) || sessionDate || null;
        next.r1SwingLow = Number.isFinite(ev.qqq.priorSwingLow) ? ev.qqq.priorSwingLow : ev.qqq.low;
      }
    }
  });
  return next;
}

export function newAlertKeys(ev, firedAlerts) {
  const fired = firedAlerts || {};
  return ev.alerts.filter((a) => a.key && !fired[a.key]
    && !(a.key === 'SOXL:drawdown70:v2' && fired['SOXL:drawdown90:v2']));
}
