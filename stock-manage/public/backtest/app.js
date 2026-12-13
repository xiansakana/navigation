// 回测计算器渲染层：数据与引擎在 data.js / engine.js，图表用本地 ECharts。
// 逻辑与 Claw 的「回测计算器.html」保持一致，仅改为读取主题变量配色。
// data.js 带版本号：浏览器会缓存模块脚本，数据文件更新后必须 bump 才能生效
import { DATA } from './data.js?v=2010-history-20261213';
import { backtest, mergeSeries } from './engine.js';

const fmtPct = (x) => (x > 0 ? '+' : '') + x.toFixed(2) + '%';
const $ = (id) => document.getElementById(id);

const navChart = echarts.init($('navchart'));
const ratioChart = echarts.init($('ratiochart'));
const ddChart = echarts.init($('ddchart'));

const START = DATA.dates[0];
const END = DATA.dates[DATA.dates.length - 1];
const cur = { low: 0.16, high: 0.37, cost: 10, shift: 1, init: 'cash', start: START, end: END, data: null };

// 从 CSS 变量取当前主题颜色；red=涨 green=跌（A 股习惯），与股票管理主题一致。
function themeColors() {
  const cs = getComputedStyle(document.documentElement);
  const get = (name, fallback) => (cs.getPropertyValue(name) || '').trim() || fallback;
  return {
    red: get('--red', '#d64541'),
    green: get('--green', '#1a9c6b'),
    blue: get('--accent', '#2f6fed'),
    amber: '#c9922e',
    gray: get('--muted', '#9aa1ad'),
    border: get('--border', '#e6e8ec')
  };
}
function rgba(hex, alpha) {
  const m = /^#?([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(String(hex).trim());
  if (!m) return `rgba(120,120,120,${alpha})`;
  return `rgba(${parseInt(m[1], 16)},${parseInt(m[2], 16)},${parseInt(m[3], 16)},${alpha})`;
}

// 按约 90 个点降采样，避免全量画线过密
const step = (arr) => {
  const out = [];
  const k = Math.max(1, Math.floor(arr.length / 90));
  for (let i = 0; i < arr.length; i += k) out.push(i);
  if (out[out.length - 1] !== arr.length - 1) out.push(arr.length - 1);
  return out;
};
const downsample = (vals, idx) => idx.map((i) => vals[i]);
const setKpi = (id, value, positive) => {
  const el = $(id);
  el.textContent = value;
  el.classList.toggle('bt-pos', positive === true);
  el.classList.toggle('bt-neg', positive === false);
};

function render() {
  updateRuleNote();
  const r = backtest(cur.low, cur.high, cur);
  const s = r.stats.strategy;
  const C = themeColors();

  setKpi('kCagr', s.cagr + '%', s.cagr >= 0);
  setKpi('kTot', s.total + '%', s.total >= 0);
  setKpi('kMdd', s.mdd + '%', false);
  $('kSharpe').textContent = s.sharpe;
  $('kCalmar').textContent = s.calmar == null ? '—' : s.calmar;
  $('kTrade').textContent = r.tradeIdx.length;
  // 空仓时间占比：策略躺到场外的比例，比"创业板暴露度"更能说明轮动特性
  $('kExpo').textContent = (r.pos.filter((p) => p === 'cash').length / r.pos.length * 100).toFixed(1) + '%';

  const idx = step(r.dates);
  const dts = idx.map((i) => r.dates[i]);
  const dt2cat = {};
  dts.forEach((d, k) => { dt2cat[d] = k; });
  $('dateRangeNote').textContent = `${r.dates[0]} ~ ${r.dates[r.dates.length - 1]}（${r.dates.length}个交易日）`;

  // 净值图的持仓背景色带（把持仓段起止映射到降采样后的类目索引）
  const holdAreas = [];
  r.holdSegments.forEach((seg) => {
    let a = dt2cat[seg.start];
    let b = dt2cat[seg.end];
    if (a == null) a = idx.reduce((best, v, k) => Math.abs(v - seg.si) < Math.abs(idx[best] - seg.si) ? k : best, 0);
    if (b == null) b = idx.reduce((best, v, k) => Math.abs(v - seg.ei) < Math.abs(idx[best] - seg.ei) ? k : best, 0);
    const col = seg.asset === 'cyb' ? rgba(C.red, 0.13)
      : seg.asset === 'hl' ? rgba(C.green, 0.13)
      : rgba('#787878', 0.06); // 空仓段极浅中性灰，避免与两个指数混淆
    holdAreas.push([{ xAxis: dts[a], itemStyle: { color: col }, label: { show: false } }, { xAxis: dts[b] }]);
  });
  navChart.setOption({
    animation: false,
    tooltip: { trigger: 'axis', valueFormatter: (v) => Number(v).toFixed(3) },
    legend: { data: ['策略', '创业板', '红利低波', '50/50'], top: 0, textStyle: { color: C.gray } },
    grid: { left: 52, right: 18, top: 38, bottom: 36 },
    xAxis: { type: 'category', data: dts, axisLabel: { interval: Math.floor(dts.length / 7), color: C.gray } },
    yAxis: { type: 'value', scale: true, name: '净值', nameTextStyle: { color: C.gray },
      axisLabel: { color: C.gray }, splitLine: { lineStyle: { color: rgba(C.border, 0.6) } } },
    series: [
      { name: '策略', type: 'line', data: downsample(r.navS, idx), showSymbol: false,
        lineStyle: { width: 2.6, color: C.red }, itemStyle: { color: C.red }, markArea: { silent: true, data: holdAreas } },
      { name: '创业板', type: 'line', data: downsample(r.navC, idx), showSymbol: false,
        lineStyle: { width: 1.3, color: C.gray }, itemStyle: { color: C.gray } },
      { name: '红利低波', type: 'line', data: downsample(r.navH, idx), showSymbol: false,
        lineStyle: { width: 1.3, color: C.green }, itemStyle: { color: C.green } },
      { name: '50/50', type: 'line', data: downsample(r.navF, idx), showSymbol: false,
        lineStyle: { width: 1.2, color: C.blue, type: 'dashed' }, itemStyle: { color: C.blue } }
    ]
  }, true);
  $('navNote').textContent =
    `策略累计 ${s.total}%，同期买入持有创业板 ${r.stats.cyb.total}%、红利低波 ${r.stats.hl.total}%、50/50 ${r.stats.f5050.total}%。背景色带显示每一段实际持仓。`;

  // 回撤水下曲线
  const ddSeries = idx.map((i) => {
    let pk = -Infinity;
    for (let k = 0; k <= i; k++) if (r.navS[k] > pk) pk = r.navS[k];
    return +((r.navS[i] / pk - 1) * 100).toFixed(2);
  });
  const ddAreas = [];
  r.drawdowns.slice(0, 8).forEach((d) => {
    let a = dt2cat[d.peakDate];
    let b = dt2cat[d.troughDate];
    if (a == null) a = idx.reduce((best, v, k) => Math.abs(v - d.peakI) < Math.abs(idx[best] - d.peakI) ? k : best, 0);
    if (b == null) b = idx.reduce((best, v, k) => Math.abs(v - d.troughI) < Math.abs(idx[best] - d.troughI) ? k : best, 0);
    ddAreas.push([{ xAxis: dts[a], itemStyle: { color: rgba(C.red, 0.10) } }, { xAxis: dts[b] }]);
  });
  ddChart.setOption({
    animation: false,
    tooltip: { trigger: 'axis', valueFormatter: (v) => Number(v).toFixed(2) + '%' },
    grid: { left: 52, right: 18, top: 20, bottom: 36 },
    xAxis: { type: 'category', data: dts, axisLabel: { interval: Math.floor(dts.length / 7), color: C.gray } },
    yAxis: { type: 'value', name: '回撤%', max: 0, nameTextStyle: { color: C.gray },
      axisLabel: { color: C.gray }, splitLine: { lineStyle: { color: rgba(C.border, 0.6) } } },
    series: [{ name: '回撤', type: 'line', data: ddSeries, showSymbol: false,
      lineStyle: { width: 1.2, color: C.red }, areaStyle: { color: rgba(C.red, 0.22) },
      itemStyle: { color: C.red }, markArea: { silent: true, data: ddAreas } }]
  }, true);
  $('ddNote').textContent =
    `区间最深回撤 ${s.mdd}%。共 ${r.drawdowns.length} 段跌幅≥5%的回撤，下表按幅度列出前段。`;

  // 持仓段表
  let ht = '<tr><th>#</th><th>起</th><th>止</th><th>持仓</th><th>交易日</th><th>区间收益%</th></tr>';
  r.holdSegments.forEach((g, i) => {
    const pl = g.asset === 'cyb' ? '<span class="bt-pill cyb">创业板</span>'
      : g.asset === 'hl' ? '<span class="bt-pill hl">红利低波</span>'
      : '<span class="bt-pill cash">空仓</span>';
    // 空仓段收益恒为 0，用中性色，不要误标成"下跌"色
    const retCls = g.ret > 0 ? 'bt-up' : g.ret < 0 ? 'bt-down' : '';
    ht += `<tr><td>${i + 1}</td><td>${g.start}</td><td>${g.end}</td><td>${pl}</td><td>${g.bars}</td><td class="${retCls}">${fmtPct(g.ret)}</td></tr>`;
  });
  $('holdTable').innerHTML = ht;

  // 回撤表
  let dt = '<tr><th>#</th><th>高点日</th><th>谷底日</th><th>回撤%</th><th>交易日</th><th>高点持仓</th><th>谷底持仓</th><th>恢复新高?</th></tr>';
  r.drawdowns.forEach((d, i) => {
    const days = d.troughI - d.peakI + 1;
    const label = (a) => a === 'cyb' ? '创业板' : a === 'hl' ? '红利低波' : '空仓';
    const pa = label(d.holdAtPeak);
    const pb = label(d.holdAtTrough);
    dt += `<tr><td>${i + 1}</td><td>${d.peakDate}</td><td>${d.troughDate}</td><td class="bt-down"><b>${d.ddPct}%</b></td><td>${days}</td><td>${pa}</td><td>${pb}</td><td>${d.recovered ? '是' : '否'}</td></tr>`;
  });
  $('ddTable').innerHTML = dt;

  // 比值图：切换标记点取信号日(T)的比值
  const trigPts = r.tradeIdx.map((i) => {
    const sr = i > 0 ? r.ratio[i - 1] : null;
    return { value: [r.dates[i], sr == null ? null : +sr.toFixed(4)], asset: r.pos[i] };
  }).filter((p) => p.value[1] != null);
  ratioChart.setOption({
    animation: false,
    tooltip: { trigger: 'axis', valueFormatter: (v) => Number(v).toFixed(4) },
    legend: { data: ['比值', '切换点'], top: 0, textStyle: { color: C.gray } },
    grid: { left: 52, right: 18, top: 34, bottom: 36 },
    xAxis: { type: 'category', data: r.dates, axisLabel: { interval: Math.floor(r.dates.length / 7), color: C.gray } },
    yAxis: { type: 'value', scale: true, name: '比值', nameTextStyle: { color: C.gray },
      axisLabel: { color: C.gray }, splitLine: { lineStyle: { color: rgba(C.border, 0.6) } } },
    series: [
      { name: '比值', type: 'line', data: r.ratio, showSymbol: false,
        lineStyle: { width: 1, color: C.amber }, itemStyle: { color: C.amber },
        markArea: { silent: true, itemStyle: { color: rgba(C.blue, 0.10) }, data: [[{ yAxis: cur.low }, { yAxis: cur.high }]] },
        markLine: { symbol: 'none', lineStyle: { type: 'dashed', color: [C.red, C.green] }, data: [
          { yAxis: cur.low, label: { formatter: '下沿 ' + cur.low, color: C.red } },
          { yAxis: cur.high, label: { formatter: '上沿 ' + cur.high, color: C.green } }
        ] } },
      { name: '切换点', type: 'scatter', data: trigPts, symbolSize: 9, z: 10,
        itemStyle: { color: (p) => p.data.asset === 'cyb' ? C.red : p.data.asset === 'hl' ? C.green : '#787878', borderColor: '#fff', borderWidth: 1.5 },
        tooltip: { formatter: (p) => `${p.data.value[0]}<br/>信号日比值 ${p.data.value[1]}<br/>→ 切换至 ${p.data.asset === 'cyb' ? '创业板' : p.data.asset === 'hl' ? '红利低波' : '空仓'}` } }
    ]
  }, true);

  // 绩效表
  const perf = [['策略', s], ['买入持有创业板', r.stats.cyb], ['买入持有红利低波', r.stats.hl], ['50/50平衡', r.stats.f5050]];
  let h = '<tr><th>组合</th><th>总收益%</th><th>年化%</th><th>波动%</th><th>夏普</th><th>最大回撤%</th><th>卡玛</th></tr>';
  perf.forEach(([k, m]) => {
    h += `<tr><td><b>${k}</b></td><td class="${m.total > 0 ? 'bt-up' : 'bt-down'}">${m.total}</td><td>${m.cagr}</td><td>${m.vol}</td><td>${m.sharpe}</td><td class="bt-down">${m.mdd}</td><td>${m.calmar == null ? '—' : m.calmar}</td></tr>`;
  });
  $('perfTable').innerHTML = h;

  // 分年度
  let y = '<tr><th>年份</th><th>策略%</th><th>创业板%</th><th>红利低波%</th><th>50/50%</th><th>年末比值</th></tr>';
  const years = [...new Set(r.dates.map((d) => d.slice(0, 4)))];
  years.forEach((yr) => {
    const ii = r.dates.map((d, i) => d.startsWith(yr) ? i : -1).filter((i) => i >= 0);
    const a = ii[0];
    const b = ii[ii.length - 1];
    const g = (nav) => +(nav[b] / nav[a] * 100 - 100).toFixed(2);
    y += `<tr><td>${yr}</td><td class="${g(r.navS) > 0 ? 'bt-up' : 'bt-down'}"><b>${fmtPct(g(r.navS))}</b></td>` +
      `<td class="${g(r.navC) > 0 ? 'bt-up' : 'bt-down'}">${fmtPct(g(r.navC))}</td>` +
      `<td class="${g(r.navH) > 0 ? 'bt-up' : 'bt-down'}">${fmtPct(g(r.navH))}</td>` +
      `<td class="${g(r.navF) > 0 ? 'bt-up' : 'bt-down'}">${fmtPct(g(r.navF))}</td>` +
      `<td>${r.ratio[b].toFixed(4)}</td></tr>`;
  });
  $('yearTable').innerHTML = y;

  // 交易明细
  let t = '<tr><th>执行日</th><th>触发比值(信号日)</th><th>切换后持仓</th><th>创业板点位</th><th>红利低波点位</th></tr>';
  r.tradeIdx.forEach((i) => {
    const sigRatio = i > 0 ? r.ratio[i - 1] : null;
    const pillOf = (a) => a === 'cyb' ? '<span class="bt-pill cyb">创业板</span>'
      : a === 'hl' ? '<span class="bt-pill hl">红利低波</span>'
      : '<span class="bt-pill cash">空仓</span>';
    const pill = pillOf(r.pos[i]);
    t += `<tr><td>${r.dates[i]}</td><td>${sigRatio == null ? '—' : sigRatio.toFixed(4)}</td><td>${pill}</td><td>${r.cyb[i].toFixed(1)}</td><td>${r.hl[i].toFixed(1)}</td></tr>`;
  });
  $('tradeTable').innerHTML = t;

  renderHeat();
}

function renderHeat() {
  // 网格覆盖默认 0.16/0.37、细扫最优 0.15/0.38 与 0.39 断崖，便于判断参数稳健性。
  const lows = [0.15, 0.16, 0.17, 0.19, 0.21];
  const highs = [0.34, 0.37, 0.38, 0.39, 0.40];
  const vals = [];
  const map = {};
  lows.forEach((lo) => highs.forEach((hi) => {
    const cagr = backtest(lo, hi, cur).stats.strategy.cagr;
    map[lo + '|' + hi] = cagr;
    vals.push(cagr);
  }));
  const mn = Math.min(...vals);
  const mx = Math.max(...vals);
  let h = '<tr><th>下沿＼上沿</th>' + highs.map((x) => `<th>${x}</th>`).join('') + '</tr>';
  lows.forEach((lo) => {
    h += `<tr><th>${lo}</th>`;
    highs.forEach((hi) => {
      const v = map[lo + '|' + hi];
      const p = (v - mn) / (mx - mn || 1);
      const bg = `rgba(214,69,65,${(0.15 + 0.85 * p).toFixed(3)})`;
      const isCur = (Math.abs(lo - cur.low) < 1e-6 && Math.abs(hi - cur.high) < 1e-6) ? ' bt-heat-cur' : '';
      h += `<td class="bt-heat-cell${isCur}" style="background:${bg}">${v}</td>`;
    });
    h += '</tr>';
  });
  $('heatmap').innerHTML = `<table class="bt-table bt-heat">${h}</table>`;
}

// 事件绑定
function bindPair(numId, rngId, key) {
  const num = $(numId);
  const rng = $(rngId);
  num.addEventListener('input', () => {
    const v = parseFloat(num.value);
    if (Number.isNaN(v)) return;
    rng.value = v;
    cur[key] = v;
    validate();
    render();
  });
  rng.addEventListener('input', () => {
    const v = parseFloat(rng.value);
    num.value = v;
    cur[key] = v;
    validate();
    render();
  });
}
bindPair('lowNum', 'lowRng', 'low');
bindPair('highNum', 'highRng', 'high');
bindPair('costNum', 'costRng', 'cost');

function bindSeg(id, key, cast) {
  $(id).addEventListener('click', (e) => {
    if (e.target.tagName !== 'BUTTON') return;
    [...e.currentTarget.children].forEach((b) => b.classList.toggle('on', b === e.target));
    cur[key] = cast(e.target.dataset.v);
    render();
  });
}
bindSeg('shiftSeg', 'shift', Number);
bindSeg('initSeg', 'init', String);

const sd = $('startDate');
const ed = $('endDate');
[sd, ed].forEach((el) => { el.min = START; el.max = END; });
sd.value = START;
ed.value = END;
function onDate() {
  cur.start = sd.value;
  cur.end = ed.value;
  validate();
  render();
}
sd.addEventListener('change', () => { if (sd.value > ed.value) sd.value = ed.value; onDate(); });
ed.addEventListener('change', () => { if (ed.value < sd.value) ed.value = sd.value; onDate(); });

document.querySelectorAll('.bt-presets button').forEach((b) => b.addEventListener('click', () => {
  cur.low = parseFloat(b.dataset.low);
  cur.high = parseFloat(b.dataset.high);
  $('lowNum').value = cur.low;
  $('lowRng').value = cur.low;
  $('highNum').value = cur.high;
  $('highRng').value = cur.high;
  validate();
  render();
}));

function validate() {
  const bad = cur.low >= cur.high;
  $('warn').style.display = bad ? 'block' : 'none';
  return !bad;
}
function updateRuleNote() {
  $('ruleNote').innerHTML =
    `<b>持仓规则</b>：比值 &lt; ${cur.low.toFixed(3)} → 全仓创业板；比值 &gt; ${cur.high.toFixed(3)} → 全仓红利低波；` +
    '介于两者之间 → <b>维持上次持仓不变（不触发交易就不动）</b>。' +
    '开局若比值落在带内、策略尚未发出任何信号，则<b>空仓等待</b>，直到首次触发阈值才建仓。';
}

// 图表尺寸跟随容器：全宽布局、窗口缩放、骨架屏收起都会改变容器宽度。
// 仅监听 window resize 不够——layout.js 切全宽只发 portal-layout-change，不触发 resize。
const chartMap = new Map([
  [$('navchart'), navChart],
  [$('ratiochart'), ratioChart],
  [$('ddchart'), ddChart]
]);
function resizeCharts() {
  chartMap.forEach((chart) => chart.resize());
}
if (window.ResizeObserver) {
  const ro = new ResizeObserver((entries) => {
    for (const entry of entries) {
      const chart = chartMap.get(entry.target);
      if (chart) chart.resize();
    }
  });
  chartMap.forEach((_, el) => el && ro.observe(el));
} else {
  window.addEventListener('resize', resizeCharts);
}
window.addEventListener('portal-layout-change', resizeCharts);
// 主题切换后重绘，使图表配色跟随明/暗主题
if (window.MutationObserver) {
  new MutationObserver(() => render()).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
}

// 先用内嵌历史数据立即渲染，保证秒开、且接口不可达时可正常使用。
render();
window.navigationSkeleton?.finish('page');

// 异步拉取服务端最新日线（东财，带服务端缓存与每日刷新）；成功则合并重算，失败回退内嵌数据。
async function loadLiveSeries() {
  try {
    const res = await fetch('../api/backtest/series', { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error('接口返回 ' + res.status);
    const live = await res.json();
    if (!live || !Array.isArray(live.dates) || live.dates.length < 60) throw new Error('数据不足');
    // 合并：内嵌数据补 2010-06 起的早期历史，接口数据覆盖同日并补齐最新交易日
    const merged = mergeSeries(DATA, live);
    cur.data = merged;
    cur.start = merged.dates[0];
    cur.end = merged.dates[merged.dates.length - 1];
    sd.min = cur.start; sd.max = cur.end;
    ed.min = cur.start; ed.max = cur.end;
    sd.value = cur.start; ed.value = cur.end;
    render();
    updateDataNote(live, merged);
  } catch {
    // 接口不可达时不阻塞：继续用内嵌数据，并明确告知数据截止日
    const note = document.getElementById('dataNote');
    if (note) note.textContent = `数据源：内嵌历史日线 · ${DATA.dates[0]} ~ ${DATA.dates[DATA.dates.length - 1]}（实时接口暂不可用，可稍后刷新页面重试）`;
  }
}

const SOURCE_LABEL = {
  'embedded-seed': '本地持久化（首次由内嵌历史初始化）',
  'local-cache': '本地持久化缓存',
  'full-fetch': '实时行情（腾讯+中证指数官网）',
  'incremental': '实时行情增量',
  'manual-refresh': '手动刷新',
  'csindex+tencent': '实时行情（腾讯+中证指数官网）'
};

function updateDataNote(live, merged) {
  const note = document.getElementById('dataNote');
  if (!note) return;
  const stale = live.stale ? '（服务端刷新失败，使用上次缓存）' : '';
  const src = SOURCE_LABEL[live.source] || live.source || '接口';
  note.textContent = `数据源：${src} · ${merged.dates[0]} ~ ${merged.dates[merged.dates.length - 1]}（${merged.dates.length}个交易日）${stale}`;
}

void loadLiveSeries();
