import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  triggerPrices,
  drawdownPct,
  computeAmmoB,
  bagCaps,
  evaluate,
  shouldReset,
  evaluateLot,
  mediumOtmBand,
  buildBuyPreview,
  tierTriggerText,
  planEquityCurrencySpend,
  planTierCurrencySpend,
  CNY_EQUITY_PROXY
} from './playbook.js';
import { applyRoundFromEval, emptyRound } from './playbook.js';
import { createDocService } from './docs.js';
import { fileURLToPath } from 'node:url';

test('both manuals render current execution guidance and internal document links', () => {
  const docs = createDocService(fileURLToPath(new URL('../public', import.meta.url)));
  for (const id of ['manual', 'cheatsheet']) {
    const doc = docs.getDoc(id);
    assert.match(doc.version, /^2026-12-12/);
    assert.match(doc.markdown, /^#/m);
    assert.equal(doc.fileName, id === 'manual' ? '抄底分析报告与操作手册.md' : '抄底手册速查.md');
    assert.match(doc.html, /B₀/);
    assert.match(doc.html, /本轮右侧冻结/);
    assert.match(doc.html, /doc:/);
    assert.match(doc.html, /预填/);
    assert.match(doc.html, /独立去重|分别去重/);
  }
});

test('an incomplete current-session candle cannot confirm a close trigger', () => {
  const ev = evaluate(roundInput({ rth: true, sessionDate: '2026-10-16',
    qqq: { price: 88, low: 88, candles: [
      { t: Date.UTC(2026, 9, 15) / 1000, h: 100, c: 99 },
      { t: Date.UTC(2026, 9, 16) / 1000, h: 99, c: 88 }
    ] } }));
  assert.equal(ev.qqq.lastClose, 99);
  assert.equal(ev.tiers.find((t) => t.id === 'T2').status, 'intraday');
});

function roundInput(overrides = {}) {
  return { cashUsd: 100000, cashCny: 0, usdCnyRate: 7, vxn: { price: 30 },
    qqq: { price: 88, low: 88, candles: [{ h: 100, c: 88 }] }, ...overrides };
}

test('observation after T1 execution shows the next tier instead of an unreached T1', () => {
  const ev = evaluate(roundInput({ round: { executed: { T1: { usd: 100, complete: true } } },
    qqq: { price: 90, candles: [{ h: 100, c: 91 }] } }));
  assert.equal(ev.primary.title, '观察区');
  assert.match(ev.primary.body, /T1 已执行。等待 T2 执行条件，触发价 88\.000/);
  assert.equal(ev.buyPreview.available, false);
});

test('a return to the T2 threshold describes recorded fills and the remaining plan', () => {
  const round = {
    executed: { T1: { usd: 600 }, T2: { usd: 400, complete: false } },
    executionPlans: { T2: { legs: [
      { kind: 'equity', symbol: '159509', currency: 'CNY', cny: 4000, spent: 2800 },
      { kind: 'call', symbol: 'QQQ', currency: 'USD', usd: 200, pendingOption: true, skipped: true }
    ] } }
  };
  for (const scenario of [
    { price: 87, close: 87, rth: true, status: 'confirmed' },
    { price: 87, close: 90, rth: true, status: 'intraday' },
    { price: 90, close: 90, rth: false, status: 'idle' }
  ]) {
    const { price, close, rth, status } = scenario;
    const ev = evaluate(roundInput({ round, rth, qqq: { price, candles: [{ h: 100, c: close }] } }));
    assert.equal(ev.tiers.find((tier) => tier.id === 'T2').status, status);
    assert.equal(ev.primary.title, status === 'idle' ? '观察区' : 'T2 部分成交');
    assert.match(ev.primary.body, /T2 已部分成交（159509）.*计划仍有未成交预算（159509）.*QQQ 期权待补买/);
    assert.doesNotMatch(ev.primary.body, /动用 8%B/);
  }
});

test('legacy pre-trigger round rebases to dedicated cash without resetting reference highs or dates', () => {
  const round = { ...emptyRound(), startedAt: '2026-10-23T13:36:50Z', budgetBase: 23926.87,
    referenceHighs: { QQQ: 100 }, firedAlerts: { 'openSummary:2026-10-23': 'sent' } };
  const ev = evaluate(roundInput({ round, cashUsd: 11000, cashCny: 50000, usdCnyRate: 6.6702,
    qqq: { price: 96, low: 95, candles: [{ h: 97, c: 96 }] } }));
  assert.equal(ev.B, 18496.03);
  assert.equal(ev.budgetLocked, false);
  assert.equal(ev.fundingGap, 0);
  assert.equal(ev.bags.left, 7398.41);
  assert.equal(ev.qqq.H, 100);
  const next = applyRoundFromEval(round, ev);
  assert.equal(next.budgetBase, 18496.03);
  assert.deepEqual(next.referenceHighs, round.referenceHighs);
  assert.equal(next.startedAt, round.startedAt);
  assert.deepEqual(next.firedAlerts, round.firedAlerts);
  assert.equal(round.budgetBase, 23926.87);
});

test('before confirmation reserve changes including release to zero update all budget amounts', () => {
  const input = roundInput({ round: { startedAt: '2026-10-01', budgetBase: 10000 },
    qqq: { price: 95, low: 94, candles: [{ h: 100, c: 95 }] } });
  assert.equal(evaluate({ ...input, cashUsd: 5000 }).B, 5000);
  const zero = evaluate({ ...input, cashUsd: 0 });
  assert.equal(zero.B, 0); assert.equal(zero.remaining.left, 0); assert.equal(zero.budgetLocked, false);
});

test('an intraday warning alone does not freeze budget or allocation variant', () => {
  const input = roundInput({ rth: true, cashUsd: 10000,
    qqq: { price: 88, low: 88, candles: [{ h: 100, c: 95 }] } });
  const ev = evaluate(input);
  const round = applyRoundFromEval({}, ev);
  assert.equal(round.budgetLocked, false);
  const next = evaluate({ ...input, cashUsd: 5000, variant: 'vBoost', round });
  assert.equal(next.B, 5000); assert.equal(next.variant, 'vBoost');
});

test('confirmed signals and saved plans freeze the budget while reporting actual funding shortage', () => {
  for (const commitment of [{ triggered: { T1: {} } }, { executionPlans: { T1: { cancelled: true } } }]) {
    const ev = evaluate(roundInput({ cashUsd: 6000, round: { budgetBase: 10000, ...commitment } }));
    assert.equal(ev.B, 10000); assert.equal(ev.budgetLocked, true); assert.equal(ev.fundingGap, 4000);
  }
});

test('strategy executions reduce both remaining budget and funds without falsely shrinking B0', () => {
  const ev = evaluate(roundInput({ cashUsd: 9400, round: { budgetBase: 10000, executed: { T1: { usd: 600 } } } }));
  assert.equal(ev.B, 10000); assert.equal(ev.budgetRemaining, 9400); assert.equal(ev.fundingGap, 0);
});

test('zero budget remains frozen even if new cash arrives mid-round', () => {
  const ev = evaluate(roundInput({ round: { triggered: { T1: {} }, startedAt: '2026-10-01', budgetBase: 0, referenceHighs: { QQQ: 100 } } }));
  assert.equal(ev.B, 0);
});

test('missed historical low freezes right-side signals after reconnect', () => {
  const ev = evaluate(roundInput({ round: { hasSeenMinus22: true, r1At: '2026-10-01', r1SessionDate: '2026-10-01', r1SwingLow: 75 },
    qqq: { price: 88, low: 87, candles: [
      { t: Date.UTC(2026, 9, 2) / 1000, h: 100, l: 70, c: 80 },
      { t: Date.UTC(2026, 9, 5) / 1000, h: 89, l: 87, c: 88 }
    ] } }));
  assert.equal(ev.fakeRight, true);
  assert.equal(ev.tiers.find((t) => t.id === 'R2').status, 'frozen');
  const next = applyRoundFromEval(ev.round, ev);
  const again = evaluate(roundInput({ round: next, qqq: { price: 60, low: 60, candles: [{ h: 100, c: 60 }] } }));
  assert.equal(again.fakeRight, false);
  assert.equal(again.round.r2Frozen, true);
  assert.equal(again.buyPreview.available, true);
});

test('R1 records the signal candle date rather than the later polling date', () => {
  const candles = Array.from({ length: 25 }, (_, i) => ({ t: Date.UTC(2026, 8, i + 1) / 1000, h: 100, l: 69, c: 70 + i / 10 }));
  const round = { hasSeenMinus22: true, referenceHighs: { QQQ: 100 } };
  const ev = evaluate(roundInput({ round, qqq: { price: 72.4, low: 72, candles } }));
  const next = applyRoundFromEval(round, ev, { sessionDate: '2026-09-28' });
  assert.equal(next.r1SessionDate, '2026-09-25');
  assert.equal(next.r1SwingLow, 69);
});

test('round base, reference highs and allocation variant stay fixed after execution', () => {
  const ev = evaluate(roundInput());
  const round = applyRoundFromEval({}, ev);
  assert.equal(round.budgetBase, 100000);
  assert.equal(round.referenceHighs.QQQ, 100);
  round.executed = { T1: { usd: 6000 } };
  const next = evaluate(roundInput({ cashUsd: 94000, variant: 'vBoost', round,
    qqq: { price: 75, low: 75, candles: [{ h: 80, c: 75 }] } }));
  assert.equal(next.B, 100000);
  assert.equal(next.availableCash, 94000);
  assert.equal(next.qqq.H, 100);
  assert.equal(next.variant, 'default');
  assert.equal(next.tiers.find((t) => t.id === 'T2').usd, 8000);
});

test('legacy round base is reconstructed without double shrinking tier amounts', () => {
  const ev = evaluate(roundInput({ cashUsd: 94000, round: { executed: { T1: { usd: 6000 } } } }));
  assert.equal(ev.B, 100000);
  assert.equal(applyRoundFromEval(ev.round, ev).budgetBase, 100000);
});

test('reset clears executions but keeps daily summary deduplication', () => {
  const ev = evaluate(roundInput({ round: { ...emptyRound(), startedAt: '2026-10-01', budgetBase: 100000,
    referenceHighs: { QQQ: 100 }, executed: { T1: { usd: 6000 } }, firedAlerts: { T1: 'x', 'openSummary:2026-10-01': 'x' } },
    qqq: { price: 99, candles: [{ h: 99, c: 99 }] } }));
  assert.equal(ev.reset, true);
  const next = applyRoundFromEval(ev.round, ev);
  assert.deepEqual(next.executed, {});
  assert.equal(next.budgetBase, null);
  assert.deepEqual(next.referenceHighs, {});
  assert.deepEqual(next.firedAlerts, { 'openSummary:2026-10-01': 'x' });
});

test('R2 counts distinct completed candle dates, not polling ticks', () => {
  const candles = Array.from({ length: 25 }, (_, i) => ({ t: Date.UTC(2026, 8, i + 1) / 1000, h: 81, l: 79, c: 80 }));
  const input = roundInput({ sessionDate: '2026-09-25', rth: true,
    round: { budgetBase: 100000, referenceHighs: { QQQ: 100 }, hasSeenMinus22: true,
      r1At: '2026-09-09', r1SessionDate: '2026-09-09', r1SwingLow: 70 },
    qqq: { candles, price: 80, low: 79 } });
  const first = evaluate(input);
  assert.equal(first.round.r1Sessions, 15);
  assert.equal(first.tiers.find((t) => t.id === 'R2').status, 'confirmed');
  assert.equal(evaluate({ ...input, round: first.round }).round.r1Sessions, 15);
});

test('standing above SMA20 is not a new post-crisis breakout', () => {
  const ev = evaluate(roundInput({ round: { hasSeenMinus22: true, hasSeenMinus30: true, r1At: '2026-09-01', r1SwingLow: 60 },
    qqq: { candles: Array.from({ length: 25 }, (_, i) => ({ h: 100, c: 70 + i })), price: 94, low: 93 } }));
  assert.notEqual(ev.tiers.find((t) => t.id === 'R2').status, 'confirmed');
});

test('insufficient cash does not borrow other bags or shrink the frozen base', () => {
  const ev = evaluate(roundInput({ cashUsd: 10, round: { budgetLocked: true, budgetBase: 100000, referenceHighs: { QQQ: 100 } } }));
  assert.equal(ev.B, 100000);
  assert.equal(ev.buyPreview.available, false);
  assert.match(ev.buyPreview.reason, /不足/);
});

test('observed five-times peak activates trailing exit without claiming a filled sale', () => {
  const lot = evaluateLot({ type: 'call', otmClass: 'deep', cost: 1, holdingHigh: 6, reached5x: true },
    { optionPrice: 3, spot: 100 });
  assert.ok(lot.alerts.some((a) => a.code === 'deep-5x-dd40'));
  assert.equal(lot.sold5x, undefined);
});

const H = 540.81;

test('tier trigger text matches 手册 §D 触发列', () => {
  assert.equal(tierTriggerText('T1'), '−8%');
  assert.equal(tierTriggerText('T2'), '−12% 且 VXN≥25');
  assert.equal(tierTriggerText('T3'), '−18% 且 VXN≥32');
  assert.equal(tierTriggerText('T4'), '收盘 −22% 或盘中 0.75H 限价');
  assert.equal(tierTriggerText('T5'), '−30%');
  assert.equal(tierTriggerText('T6'), '−40%');
  assert.equal(tierTriggerText('T7'), '−50%');
  assert.equal(tierTriggerText('R1'), '已出现过 −22%；收盘站上 20 日线且收盘创 5 日新高');
  assert.equal(tierTriggerText('R2'), 'R1 后至少 15 个已完成交易日未破前低，或 −30% 后新上穿 20 日线');
});

test('T1–T4 trigger prices from 2025-02-19 high', () => {
  const t = triggerPrices(H);
  assert.equal(t.T1, 497.545);
  assert.equal(t.T2, 475.913);
  assert.equal(t.T3, 443.464);
  assert.equal(t.T4, 421.832);
  assert.equal(t.T4_intraday, 405.608);
  assert.equal(t.T5, 378.567);
  assert.equal(t.T6, 324.486);
  assert.equal(t.T7, 270.405);
  assert.equal(t.reset, 529.994);
});

test('drawdown from H', () => {
  assert.ok(Math.abs(drawdownPct(423.69, H) - (-21.66)) < 0.02);
});

test('ammo B = USD + CNY/rate', () => {
  assert.equal(computeAmmoB(70000, 140000, 7), 90000);
  assert.equal(computeAmmoB(100000, 0, 7.2), 100000);
});

test('planEquityCurrencySpend uses CNY first', () => {
  const full = planEquityCurrencySpend({ equityUsd: 6000, cashUsd: 1000, cashCny: 70000, rate: 7 });
  assert.equal(full.cnyUsd, 6000);
  assert.equal(full.usdUsd, 0);
  assert.equal(full.cnyAmount, 42000);

  const split = planEquityCurrencySpend({ equityUsd: 6000, cashUsd: 8000, cashCny: 7000, rate: 7 });
  assert.equal(split.cnyUsd, 1000);
  assert.equal(split.usdUsd, 5000);
  assert.equal(split.cnyAmount, 7000);

  const usdOnly = planEquityCurrencySpend({ equityUsd: 6000, cashUsd: 8000, cashCny: 0, rate: 7 });
  assert.equal(usdOnly.cnyUsd, 0);
  assert.equal(usdOnly.usdUsd, 6000);
});

test('planTierCurrencySpend reserves option USD before equity', () => {
  const plan = planTierCurrencySpend({
    equityUsd: 7500,
    optionUsd: 2500,
    cashUsd: 3000,
    cashCny: 70000,
    rate: 7
  });
  assert.equal(plan.optionUsd, 2500);
  assert.equal(plan.equity.cnyUsd, 7500);
  assert.equal(plan.equity.usdUsd, 0);
  assert.equal(plan.useUsd, 2500);
  assert.equal(plan.useCny, 52500);
});

test('default bags 40/30/30', () => {
  const b = bagCaps(100000, 'default');
  assert.equal(b.left, 40000);
  assert.equal(b.crisis, 30000);
  assert.equal(b.right, 30000);
});

test('V-boost bags 55/20/25', () => {
  const b = bagCaps(100000, 'vBoost');
  assert.equal(b.left, 55000);
  assert.equal(b.crisis, 20000);
  assert.equal(b.right, 25000);
});

test('V-boost scales tier pctB and usd', () => {
  const base = evaluate({
    cashUsd: 100000,
    cashCny: 0,
    usdCnyRate: 7,
    variant: 'default',
    qqq: { candles: candlesFromHighClose(H, 530), price: 530, close: 530, low: 529 }
  });
  const boost = evaluate({
    cashUsd: 100000,
    cashCny: 0,
    usdCnyRate: 7,
    variant: 'vBoost',
    qqq: { candles: candlesFromHighClose(H, 530), price: 530, close: 530, low: 529 }
  });
  const t1 = boost.tiers.find((t) => t.id === 'T1');
  const t1Base = base.tiers.find((t) => t.id === 'T1');
  assert.equal(t1Base.pctB, 0.06);
  assert.equal(t1Base.usd, 6000);
  assert.equal(t1.pctB, 0.06 * (0.55 / 0.4));
  assert.equal(t1.usd, 8250);
  const leftSum = boost.tiers.filter((t) => t.bag === 'left').reduce((s, t) => s + t.pctB, 0);
  const crisisSum = boost.tiers.filter((t) => t.bag === 'crisis').reduce((s, t) => s + t.pctB, 0);
  const rightSum = boost.tiers.filter((t) => t.bag === 'right').reduce((s, t) => s + t.pctB, 0);
  assert.ok(Math.abs(leftSum - 0.55) < 1e-9);
  assert.ok(Math.abs(crisisSum - 0.2) < 1e-9);
  assert.ok(Math.abs(rightSum - 0.25) < 1e-9);
});

test('0.98H reset', () => {
  const stats = { H, lastClose: 530, price: 530 };
  assert.equal(shouldReset(stats), true);
  assert.equal(shouldReset({ H, lastClose: 500, price: 500 }), false);
});

function candlesFromHighClose(high, close, n = 60) {
  const rows = [];
  for (let i = 0; i < n; i++) {
    const c = i === n - 1 ? close : high - 1;
    const h = i === 0 ? high : c + 0.5;
    rows.push({ t: i, o: c, h, l: c - 1, c });
  }
  return rows;
}

test('T1 confirmed on close −8%', () => {
  const ev = evaluate({
    cashUsd: 100000,
    cashCny: 0,
    usdCnyRate: 7,
    qqq: { candles: candlesFromHighClose(H, 497), price: 497, close: 497, low: 496 },
    vxn: { price: 20 }
  });
  const t1 = ev.tiers.find((t) => t.id === 'T1');
  assert.equal(t1.status, 'confirmed');
  assert.match(t1.recommendation, /只买正股/);
  const t2 = ev.tiers.find((t) => t.id === 'T2');
  assert.equal(t2.status, 'idle');
  const r1 = ev.tiers.find((t) => t.id === 'R1');
  assert.equal(r1.status, 'locked');
});

test('T2 fires with VXN gate: options blocked below 25', () => {
  const ev = evaluate({
    cashUsd: 100000,
    cashCny: 0,
    usdCnyRate: 7,
    qqq: { candles: candlesFromHighClose(H, 470), price: 470, close: 470, low: 468 },
    vxn: { price: 20 }
  });
  const t2 = ev.tiers.find((t) => t.id === 'T2');
  assert.equal(t2.status, 'confirmed');
  assert.equal(t2.vxnGate.blocked, true);
  assert.match(t2.recommendation, /全部改买/);
});

test('T2 allows medium OTM when VXN≥25', () => {
  const ev = evaluate({
    cashUsd: 100000,
    cashCny: 0,
    usdCnyRate: 7,
    qqq: { candles: candlesFromHighClose(H, 470), price: 470, close: 470, low: 468 },
    vxn: { price: 28 }
  });
  const t2 = ev.tiers.find((t) => t.id === 'T2');
  assert.equal(t2.vxnGate.ok, true);
  assert.match(t2.recommendation, /中虚值/);
});

test('T4 intraday 0.75H using 2025-04-07 low 402.39', () => {
  const ev = evaluate({
    cashUsd: 100000,
    cashCny: 0,
    usdCnyRate: 7,
    rth: true,
    qqq: { candles: candlesFromHighClose(H, 423.69), price: 423.69, close: 423.69, low: 402.39 },
    vxn: { price: 40 }
  });
  const t4 = ev.tiers.find((t) => t.id === 'T4');
  assert.equal(t4.status, 'confirmed');
  assert.ok(ev.alerts.some((a) => a.event === 'T4_intraday'));
  assert.equal(ev.round.hasSeenMinus22, true);
});

test('right bag locked before −22%', () => {
  const ev = evaluate({
    cashUsd: 100000,
    cashCny: 0,
    usdCnyRate: 7,
    qqq: { candles: candlesFromHighClose(H, 510), price: 510, close: 510, low: 509 },
    vxn: { price: 30 }
  });
  assert.equal(ev.tiers.find((t) => t.id === 'R1').status, 'locked');
  assert.equal(ev.tiers.find((t) => t.id === 'R2').status, 'locked');
  assert.ok((ev.primary.prohibitions || []).some((p) => /右侧/.test(p)) || /观察|T1/.test(ev.primary.title + ev.primary.body));
});

test('fake right: break R1 swing low with 1% tolerance', () => {
  const ev = evaluate({
    cashUsd: 100000,
    cashCny: 0,
    usdCnyRate: 7,
    round: {
      hasSeenMinus22: true,
      r1At: '2026-01-01T00:00:00.000Z',
      r1SwingLow: 400,
      triggered: { R1: { at: '2026-01-01T00:00:00.000Z' } }
    },
    qqq: { candles: candlesFromHighClose(H, 430), price: 395, close: 395, low: 394 },
    vxn: { price: 30 }
  });
  assert.equal(ev.fakeRight, true);
  assert.equal(ev.round.r2Frozen, true);
  assert.equal(ev.tiers.find((t) => t.id === 'R2').status, 'frozen');
});

test('deep OTM 3x / 5x take-profit', () => {
  const lot3 = evaluateLot({
    id: 'a',
    type: 'call',
    otmClass: 'deep',
    symbol: 'QQQ270115C00700000',
    strike: 700,
    expiry: '2027-01-15',
    cost: 2.35,
    openedAt: '2025-04-07'
  }, { spot: 540, optionPrice: 7.1, now: new Date('2025-05-08') });
  assert.ok(lot3.alerts.some((a) => a.code === 'deep-3x'));

  const lot5 = evaluateLot({
    id: 'b',
    type: 'call',
    otmClass: 'deep',
    cost: 2.35,
    strike: 700,
    expiry: '2027-01-15',
    openedAt: '2025-04-07'
  }, { spot: 540, optionPrice: 12, now: new Date('2025-06-10') });
  assert.ok(lot5.alerts.some((a) => a.code === 'deep-5x'));
});

test('medium OTM strike band is 1.25S–1.40S', () => {
  const band = mediumOtmBand(470);
  assert.equal(band.low, 590);
  assert.equal(band.high, 660);
});

test('buy preview T1 is all QQQ equity when no CNY', () => {
  const ev = evaluate({
    cashUsd: 100000,
    cashCny: 0,
    usdCnyRate: 7,
    qqq: { candles: candlesFromHighClose(H, 497), price: 497, close: 497, low: 496 },
    vxn: { price: 20 }
  });
  const preview = ev.buyPreview;
  assert.equal(preview.available, true);
  assert.equal(preview.tier, 'T1');
  assert.equal(preview.legs.length, 1);
  assert.equal(preview.legs[0].kind, 'equity');
  assert.equal(preview.legs[0].symbol, 'QQQ');
  assert.equal(preview.legs[0].currency, 'USD');
});

test('buy preview T1 prefers 159509 when CNY covers', () => {
  const ev = evaluate({
    cashUsd: 1000,
    cashCny: 700000,
    usdCnyRate: 7,
    qqq: { candles: candlesFromHighClose(H, 497), price: 497, close: 497, low: 496 },
    cnyProxy: { price: 1.25 },
    vxn: { price: 20 }
  });
  const preview = ev.buyPreview;
  assert.equal(preview.tier, 'T1');
  assert.equal(preview.legs.length, 1);
  assert.equal(preview.legs[0].symbol, CNY_EQUITY_PROXY);
  assert.equal(preview.legs[0].currency, 'CNY');
  assert.ok(preview.cashPlan.useCny > 0);
  assert.equal(preview.cashPlan.useUsd, 0);
});

test('buy preview T1 splits CNY then USD when CNY short', () => {
  const ev = evaluate({
    cashUsd: 50000,
    cashCny: 7000,
    usdCnyRate: 7,
    qqq: { candles: candlesFromHighClose(H, 497), price: 497, close: 497, low: 496 },
    cnyProxy: { price: 1.25 },
    vxn: { price: 20 }
  });
  const preview = ev.buyPreview;
  assert.equal(preview.tier, 'T1');
  assert.equal(preview.legs.length, 2);
  assert.equal(preview.legs[0].symbol, CNY_EQUITY_PROXY);
  assert.equal(preview.legs[1].symbol, 'QQQ');
  assert.equal(preview.legs[0].usd, 1000);
});

test('buy preview T2 blocked is equity only', () => {
  const ev = evaluate({
    cashUsd: 100000,
    cashCny: 0,
    usdCnyRate: 7,
    qqq: { candles: candlesFromHighClose(H, 470), price: 470, close: 470, low: 468 },
    vxn: { price: 20 }
  });
  const preview = ev.buyPreview;
  assert.equal(preview.tier, 'T2');
  assert.equal(preview.legs.length, 1);
  assert.equal(preview.legs[0].kind, 'equity');
});

test('buy preview T2 with VXN splits equity and call', () => {
  const ev = evaluate({
    cashUsd: 100000,
    cashCny: 0,
    usdCnyRate: 7,
    qqq: { candles: candlesFromHighClose(H, 470), price: 470, close: 470, low: 468 },
    vxn: { price: 28 }
  });
  const preview = ev.buyPreview;
  assert.equal(preview.legs.length, 2);
  assert.equal(preview.legs[0].kind, 'equity');
  assert.equal(preview.legs[1].kind, 'call');
  assert.ok(preview.legs[1].strike >= 585);
});

test('buy preview T2 with VXN keeps calls USD and equity CNY-first', () => {
  const ev = evaluate({
    cashUsd: 3000,
    cashCny: 700000,
    usdCnyRate: 7,
    qqq: { candles: candlesFromHighClose(H, 470), price: 470, close: 470, low: 468 },
    cnyProxy: { price: 1.25 },
    vxn: { price: 28 }
  });
  const preview = ev.buyPreview;
  assert.equal(preview.tier, 'T2');
  assert.ok(preview.legs.some((l) => l.kind === 'call' && l.currency === 'USD'));
  assert.ok(preview.legs.some((l) => l.kind === 'equity' && l.symbol === CNY_EQUITY_PROXY));
  assert.ok(!preview.legs.some((l) => l.kind === 'equity' && l.symbol === 'QQQ'));
});
