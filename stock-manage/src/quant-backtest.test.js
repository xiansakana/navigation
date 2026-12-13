import test from 'node:test';
import assert from 'node:assert/strict';
import { DATA } from '../public/backtest/data.js';
import { backtest, stdArr, stats, calcHoldSegments, calcDrawdowns, mergeSeries } from '../public/backtest/engine.js';

// 与 Claw 原版对照：显式「开局满仓创业板」，用于验证数值计算与参考实现一致。
const CLAW_OPT = { cost: 10, shift: 1, init: 'cyb' };
// 策略正确默认：开局空仓，由阈值首次触发才建仓（不传 init 即走引擎默认）。
const DEFAULT_OPT = { cost: 10, shift: 1 };

test('内嵌历史数据完整且已对齐', () => {
  assert.equal(DATA.dates.length, 4013);
  assert.equal(DATA.cyb.length, DATA.dates.length);
  assert.equal(DATA.hl.length, DATA.dates.length);
  // 创业板指 2010-06 发布，两个指数的交集最早到 2010-06-02
  assert.equal(DATA.dates[0], '2010-06-02');
  assert.equal(DATA.dates[DATA.dates.length - 1], '2026-12-11');
  assert.ok(DATA.cyb.every((x) => Number.isFinite(x) && x > 0));
  assert.ok(DATA.hl.every((x) => Number.isFinite(x) && x > 0));
});

test('原始参数 0.19/0.34 在「开局满仓创业板」假设下的基准值', () => {
  const r = backtest(0.19, 0.34, CLAW_OPT);
  assert.deepEqual(r.stats.strategy, {
    total: 1348.35, cagr: 18.28, vol: 27.17, sharpe: 0.754,
    sortino: 1.037, mdd: -51.85, calmar: 0.352
  });
  assert.equal(r.stats.cyb.cagr, 5.44);
  assert.equal(r.stats.hl.cagr, 6.5);
  assert.equal(r.stats.f5050.cagr, 6.86);
  assert.equal(r.tradeIdx.length, 7);
  assert.equal(r.exposure, 60.6);
});

test('默认开局为现金：首个持仓段是空仓且收益为 0', () => {
  const r = backtest(0.16, 0.37, DEFAULT_OPT);
  assert.equal(r.pos[0], 'cash', '带内起步时应空仓，不能凭空满仓某个指数');
  assert.equal(r.holdSegments[0].asset, 'cash');
  assert.equal(r.holdSegments[0].ret, 0, '空仓段收益必须为 0');
  assert.equal(r.holdSegments[0].start, '2010-06-02');
  assert.equal(r.holdSegments[0].end, '2012-01-18', '首次触发在 2012-01-18（比值突破 0.37）');
  assert.equal(r.holdSegments[1].asset, 'cyb', '首次信号为转创业板');
});

test('空仓开局不吃起点区间涨跌：新数据下反而优于满仓创业板（2010-2012 创业板下跌）', () => {
  const cash = backtest(0.16, 0.37, DEFAULT_OPT);
  const fullCyb = backtest(0.16, 0.37, CLAW_OPT);
  assert.equal(cash.stats.strategy.cagr, 26.33);
  // 起点提前到 2010-06 后，空仓期覆盖了创业板的一段下跌，
  // 因此这里空仓反而收益更高 —— 说明「默认满仓」的偏差方向取决于起点区间行情。
  assert.ok(cash.stats.strategy.cagr > fullCyb.stats.strategy.cagr);
});

test('默认参数 0.16/0.37 相对原始 0.19/0.34 收益与风险都更优', () => {
  const best = backtest(0.16, 0.37, DEFAULT_OPT);
  const origin = backtest(0.19, 0.34, DEFAULT_OPT);
  assert.equal(best.stats.strategy.cagr, 26.33);
  assert.ok(best.stats.strategy.cagr > origin.stats.strategy.cagr);
  assert.ok(best.stats.strategy.mdd > origin.stats.strategy.mdd, '最大回撤应更小');
  assert.ok(best.stats.strategy.sharpe > origin.stats.strategy.sharpe, '夏普应更高');
  assert.ok(best.stats.strategy.calmar > origin.stats.strategy.calmar, '卡玛应更高');
});

test('细扫最优 0.16/0.38 的年化高于默认 0.16/0.37', () => {
  const tuned = backtest(0.16, 0.38, DEFAULT_OPT);
  const preset = backtest(0.16, 0.37, DEFAULT_OPT);
  assert.equal(tuned.stats.strategy.cagr, 26.65);
  assert.ok(tuned.stats.strategy.cagr > preset.stats.strategy.cagr);
  // 0.383 起参数断崖（回撤恶化到 -69.74%），验证 0.38 是最优边界
  assert.ok(backtest(0.16, 0.383, DEFAULT_OPT).stats.strategy.cagr < 21);
});

test('回测结果带出切片后的点位序列，供交易明细表使用', () => {
  const r = backtest(0.15, 0.37, DEFAULT_OPT);
  assert.equal(r.cyb.length, r.dates.length);
  assert.equal(r.hl.length, r.dates.length);
  assert.ok(r.cyb.every((x) => Number.isFinite(x)));
  assert.ok(r.hl.every((x) => Number.isFinite(x)));
  const sliced = backtest(0.15, 0.37, { ...DEFAULT_OPT, start: '2020-01-01', end: '2023-12-31' });
  assert.equal(sliced.cyb.length, sliced.dates.length);
  assert.ok(sliced.tradeIdx.every((i) => Number.isFinite(sliced.cyb[i]) && Number.isFinite(sliced.hl[i])));
});

test('持仓段连续、首尾覆盖全区间，且切换次数与交易数一致', () => {
  const r = backtest(0.15, 0.37, DEFAULT_OPT);
  assert.equal(r.holdSegments.length, r.tradeIdx.length);
  assert.equal(r.holdSegments[0].si, 0);
  assert.equal(r.holdSegments[r.holdSegments.length - 1].ei, r.dates.length - 1);
  for (let i = 1; i < r.holdSegments.length; i++) {
    assert.equal(r.holdSegments[i].si, r.holdSegments[i - 1].ei + 1);
    assert.notEqual(r.holdSegments[i].asset, r.holdSegments[i - 1].asset);
  }
  assert.ok(r.holdSegments.every((s) => ['cyb', 'hl', 'cash'].includes(s.asset) && s.bars > 0));
});

test('回撤区间均为真实水下段，按跌幅降序且跌幅不超过 5%', () => {
  const r = backtest(0.19, 0.34, DEFAULT_OPT);
  assert.ok(r.drawdowns.length > 0);
  assert.ok(r.drawdowns.every((d) => d.ddPct <= -5));
  for (let i = 1; i < r.drawdowns.length; i++) {
    assert.ok(r.drawdowns[i - 1].dd <= r.drawdowns[i].dd);
  }
  assert.ok(r.drawdowns.every((d) => d.troughI >= d.peakI));
  assert.equal(r.drawdowns[0].ddPct, Number((r.stats.strategy.mdd).toFixed(2)));
});

test('回测区间切片只使用起止日期之间的交易日', () => {
  const r = backtest(0.15, 0.37, { ...DEFAULT_OPT, start: '2020-01-01', end: '2023-12-31' });
  assert.equal(r.dates[0], '2020-01-02');
  assert.equal(r.dates[r.dates.length - 1], '2023-12-29');
  assert.ok(r.dates.every((d) => d >= '2020-01-01' && d <= '2023-12-31'));
});

test('非法区间回退到全量数据', () => {
  const r = backtest(0.15, 0.37, { ...DEFAULT_OPT, start: '2030-01-01', end: '2020-01-01' });
  assert.equal(r.dates.length, DATA.dates.length);
});

test('同等执行时机下，交易成本越高策略收益越低', () => {
  const cheap = backtest(0.15, 0.37, { ...DEFAULT_OPT, cost: 0, shift: 1 });
  const costly = backtest(0.15, 0.37, { ...DEFAULT_OPT, cost: 40, shift: 1 });
  assert.ok(costly.stats.strategy.cagr < cheap.stats.strategy.cagr);
  assert.ok(costly.stats.strategy.total < cheap.stats.strategy.total);
});

test('执行延迟改变信号时机，进而改变调仓结果', () => {
  const immediate = backtest(0.15, 0.37, { ...DEFAULT_OPT, shift: 0 });
  const delayed = backtest(0.15, 0.37, { ...DEFAULT_OPT, shift: 2 });
  assert.notEqual(immediate.stats.strategy.cagr, delayed.stats.strategy.cagr);
  assert.notDeepEqual(immediate.tradeIdx, delayed.tradeIdx);
});

test('初始持仓决定首段，且切换后序列仍连续完整', () => {
  const fromCash = backtest(0.15, 0.37, { ...DEFAULT_OPT, init: 'cash' });
  const fromCyb = backtest(0.15, 0.37, { ...DEFAULT_OPT, init: 'cyb' });
  const fromHl = backtest(0.15, 0.37, { ...DEFAULT_OPT, init: 'hl' });
  assert.equal(fromCash.holdSegments[0].asset, 'cash');
  assert.equal(fromCyb.holdSegments[0].asset, 'cyb');
  assert.equal(fromHl.holdSegments[0].asset, 'hl');
  assert.equal(fromCash.holdSegments[0].ret, 0, '空仓首段收益为 0');
  for (const r of [fromCash, fromCyb, fromHl]) {
    assert.equal(r.holdSegments[0].si, 0);
    assert.equal(r.holdSegments[r.holdSegments.length - 1].ei, r.dates.length - 1);
    for (let i = 1; i < r.holdSegments.length; i++) {
      assert.equal(r.holdSegments[i].si, r.holdSegments[i - 1].ei + 1);
    }
  }
});

test('空仓期间净值不变，建仓后才开始跟随所选指数', () => {
  const r = backtest(0.16, 0.37, DEFAULT_OPT);
  const firstNonCash = r.pos.findIndex((p) => p !== 'cash');
  assert.ok(firstNonCash > 0, '应存在一段空仓期');
  // 空仓期到 pos[firstNonCash-1] 为止；pos[firstNonCash] 已是建仓首日（T 日信号、T+1 执行）
  for (let i = 0; i < firstNonCash; i++) {
    assert.equal(r.navS[i], 1, `第 ${i} 个交易日仍空仓，净值应保持 1`);
  }
  // 建仓后净值开始变动
  assert.notEqual(r.navS[firstNonCash + 2], r.navS[firstNonCash]);
});

test('参数网格在每个组合上都产出有限年化收益', () => {
  for (const lo of [0.15, 0.17, 0.19, 0.21, 0.23]) {
    for (const hi of [0.28, 0.31, 0.34, 0.37, 0.40]) {
      const cagr = backtest(lo, hi, DEFAULT_OPT).stats.strategy.cagr;
      assert.ok(Number.isFinite(cagr), `${lo}/${hi} 年化应为有限数`);
    }
  }
});

test('统计基元：样本标准差、夏普与净值序列一致', () => {
  assert.equal(stdArr([1, 2, 3, 4], 1), Math.sqrt(5 / 3));
  const nav = [1, 1.1, 1.05, 1.2];
  const rets = [0.1, -0.0454545, 0.1428571];
  const s = stats(rets, nav);
  assert.equal(s.total, 20);
  assert.ok(s.mdd < 0);
  assert.ok(Number.isFinite(s.sharpe));
  assert.ok(Number.isFinite(s.vol));
});

test('持仓段与回撤基元可独立调用', () => {
  const pos = ['cyb', 'cyb', 'hl', 'hl'];
  const dates = ['2020-01-01', '2020-01-02', '2020-01-03', '2020-01-06'];
  const nav = [1, 1.02, 1.01, 1.04];
  const segs = calcHoldSegments(pos, dates, nav);
  assert.equal(segs.length, 2);
  assert.equal(segs[0].asset, 'cyb');
  assert.equal(segs[1].asset, 'hl');
  assert.deepEqual(calcDrawdowns(nav, dates, pos), [], '浅回撤不应进入主要回撤列表');
});

test('mergeSeries 保留内嵌早期历史、接口覆盖同日并追加新日期', () => {
  const base = {
    dates: ['2013-01-04', '2020-02-10', '2026-12-11'],
    cyb: [705.34, 2042.18, 3000],
    hl: [0, 8265.17, 12000]
  };
  const live = {
    dates: ['2020-02-10', '2026-12-11', '2026-12-14'],
    cyb: [2042.5, 3001, 3010],
    hl: [8266, 12001, 12100]
  };
  const m = mergeSeries(base, live);
  assert.deepEqual(m.dates, ['2013-01-04', '2020-02-10', '2026-12-11', '2026-12-14']);
  assert.equal(m.cyb[0], 705.34, '早于接口的日期保留内嵌值');
  assert.equal(m.cyb[1], 2042.5, '同日被接口覆盖');
  assert.equal(m.hl[2], 12001, '同日被接口覆盖');
  assert.equal(m.cyb[3], 3010, '追加接口新增日期');
  assert.equal(m.dates.length, m.cyb.length);
  assert.equal(m.dates.length, m.hl.length);
});

test('mergeSeries 对空输入回退到另一端', () => {
  const base = { dates: ['2020-01-02'], cyb: [1], hl: [2] };
  assert.equal(mergeSeries(base, { dates: [] }), base);
  assert.equal(mergeSeries(base, null), base);
  const live = { dates: ['2020-01-02'], cyb: [1], hl: [2] };
  assert.equal(mergeSeries(null, live), live);
});
