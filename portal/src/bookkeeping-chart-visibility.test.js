import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';

function fixture({ canEdit = true } = {}) {
  const dom=new JSDOM(fs.readFileSync(new URL('../public/bookkeeping/index.html',import.meta.url),'utf8'),{runScripts:'outside-only'}),w=dom.window;
  const $=id=>w.document.getElementById(id),drills=[];
  const state={analysis:{billing:{missingCurrencies:[],granularity:'day',points:[
    {date:'2026-10-01',currency:'CNY',income:1000,expense:20,cumulative:980},
    {date:'2026-10-02',currency:'CNY',income:0,expense:30,cumulative:950}
  ]},weekday:{days:[
    {weekday:1,label:'周一',expense:23,count:3,share:0.23},{weekday:2,label:'周二',expense:18,count:2,share:0.18},
    {weekday:3,label:'周三',expense:5,count:1,share:0.05},{weekday:4,label:'周四',expense:4,count:1,share:0.04},
    {weekday:5,label:'周五',expense:11,count:2,share:0.11},{weekday:6,label:'周六',expense:20,count:2,share:0.2},
    {weekday:7,label:'周日',expense:18,count:2,share:0.18}
  ],total:99,peak:{weekday:1,label:'周一',share:0.23},workdayDays:9,weekendDays:4,workdayAvg:12.2,weekendAvg:19,threshold:0,ignored:0},depreciation:{count:2,activeCount:1,disposedCount:1,assetTotal:300,residualTotal:0,rangeStart:'2026-09-01',rangeEnd:'2026-10-02',calendarDays:32,activeDays:32,total:300,dailyAverage:9.38,activeDailyAverage:9.38,missingCurrencies:[],items:[
    {id:'e1',date:'2026-10-01',note:'键盘',currency:'CNY',amount:200,residual:0,daily:10,days:20,endDate:null,rangeAmount:200,active:true},
    {id:'e2',date:'2026-10-02',note:'耳机',currency:'CNY',amount:100,residual:0,daily:5,days:20,endDate:'2026-10-21',rangeAmount:100,active:false}
  ],note:'独立折旧统计'},insights:[],comparisonNote:'',asset:{points:[{date:'2026-09-30',currency:'CNY',balance:500},{date:'2026-10-02',currency:'CNY',balance:600}],historyMode:'hybrid',missingCurrencies:[],note:''}}};
  w.HTMLElement.prototype.scrollIntoView=function(){};
  w.eval(fs.readFileSync(new URL('../public/bookkeeping/candles.js',import.meta.url),'utf8'));
  w.__chartCalls=[];
  // ECharts cannot render in jsdom; record the wiring instead of the pixels.
  w.createBookkeepingTrendChart=()=>({
    render:payload=>w.__chartCalls.push({
      count:payload.points.length,
      unit:payload.unit,
      mode:payload.mode,
      series:payload.series.map(item=>item.key)
    }),
    dispose(){}
  });
  w.eval(fs.readFileSync(new URL('../public/bookkeeping/analysis.js',import.meta.url),'utf8'));
  const money=(amount,currency)=>currency+' '+amount.toFixed(2);
  const esc=s=>String(s).replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;').replaceAll('>','&gt;');
  const loads=[], savedWeekdays=[], edited=[];
  const controller=w.createBookkeepingAnalysis({$,esc,money,m:(a,c)=>'<span data-money>'+money(a,c)+'</span>',can:p=>p==='entries:edit'?canEdit:true,load(){loads.push('load');},tab:name=>drills.push(name),getState:()=>state,periods:{focusDate:data=>drills.push(data),restore(){}},saveWeekday:value=>savedWeekdays.push({...value}),openDepreciationEditor:id=>edited.push(id)});
  controller.render();
  // The page now defaults to candlesticks; these cases cover the line view, so
  // switch once here and keep every later render in that mode.
  w.document.querySelector('[data-chart-mode="line"]').click();
  const button=key=>$('billing-charts').querySelector('[data-billing-series="'+key+'"]');
  const toggle=key=>button(key).click();
  return {dom,w,$,state,controller,button,toggle,drills,loads,savedWeekdays,edited};
}

test('legend toggles drive the shared chart payload', () => {
  const f = fixture();
  try {
    assert.equal(f.w.__chartCalls.at(-1).series.join(','), 'income,expense,cumulative');
    f.toggle('income');
    assert.equal(f.button('income').getAttribute('aria-pressed'), 'false');
    assert.equal(f.w.__chartCalls.at(-1).series.join(','), 'expense,cumulative');
    assert.equal(f.$('billing-charts').querySelector('.bk-chart-legend').textContent, f.$('billing-charts').querySelector('.bk-chart-legend').textContent.trim());
  } finally { f.dom.window.close(); }
});

test('weekday panel shows seven bars, the peak day and workday/weekend averages', () => {
  const f = fixture();
  try {
    const host = f.$('weekday-chart');
    assert.equal(host.querySelectorAll('.bk-weekday-col').length, 7);
    assert.equal(host.querySelectorAll('.bk-weekday-col.is-weekend').length, 2);
    assert.match(host.querySelector('.bk-weekday-peak').textContent, /峰值：周一（23%）/);
    assert.ok(host.querySelector('.bk-weekday-col.is-peak'));
    assert.match(host.textContent, /工作日日均: CNY 12\.20（9 天）/);
    assert.match(host.textContent, /周末日均: CNY 19\.00（4 天）/);
    assert.match(host.querySelector('.bk-weekday-bars').getAttribute('aria-label'), /周一 23%.*周日 18%/);
    f.state.analysis.weekday = null;
    f.controller.render();
    assert.match(host.textContent, /缺少历史汇率/);
    f.state.analysis.weekday = { days: [], total: 0, peak: null, workdayAvg: 0, weekendAvg: 0 };
    f.controller.render();
    assert.match(host.textContent, /暂无消费记录/);
  } finally { f.dom.window.close(); }
});

test('the weekday large-expense toggle and threshold drive the query and render ignored count', () => {
  const f = fixture();
  try {
    const ignore = f.$('weekday-ignore-large');
    const threshold = f.$('weekday-threshold');
    assert.equal(threshold.disabled, true);
    ignore.checked = true;
    ignore.dispatchEvent(new f.w.Event('change'));
    assert.equal(threshold.disabled, false);
    assert.equal(threshold.value, '1000');
    assert.equal(f.loads.length, 1);
    assert.equal(f.controller.query().weekdayThreshold, '1000');
    assert.match(f.$('weekday-threshold-hint').textContent, /1,000/);

    f.state.analysis.weekday = { ...f.state.analysis.weekday, threshold: 1000, ignored: 2, total: 62 };
    f.controller.render();
    assert.match(f.$('weekday-chart').textContent, /已忽略 2 笔单笔 ≥ CNY 1000\.00 的支出/);
    assert.match(f.$('weekday-chart').querySelector('.bk-weekday-bars').getAttribute('aria-label'), /已忽略 2 笔/);

    threshold.value = '2000';
    threshold.dispatchEvent(new f.w.Event('change'));
    assert.equal(f.loads.length, 2);
    assert.equal(f.controller.query().weekdayThreshold, '2000');

    // Pending threshold is cleared after the next state arrives; unchanged edits do not reload.
    f.state.analysis.weekday = { ...f.state.analysis.weekday, threshold: 2000, ignored: 0 };
    f.controller.render();
    threshold.dispatchEvent(new f.w.Event('change'));
    assert.equal(f.loads.length, 2);
    assert.match(f.$('weekday-chart').textContent, /阈值 CNY 2000\.00 下没有需要忽略的大额支出/);

    ignore.checked = false;
    ignore.dispatchEvent(new f.w.Event('change'));
    assert.equal(f.loads.length, 3);
    assert.equal(f.controller.query().weekdayThreshold, undefined);
    assert.equal(threshold.disabled, true);
  } finally { f.dom.window.close(); }
});

test('weekday large-expense toggle and threshold persist and hydrate from preferences', () => {
  const f = fixture();
  try {
    const ignore = f.$('weekday-ignore-large'), threshold = f.$('weekday-threshold');
    ignore.checked = true;
    ignore.dispatchEvent(new f.w.Event('change'));
    assert.deepEqual(f.savedWeekdays.at(-1), { ignore: true, threshold: 1000 });
    threshold.value = '2500';
    threshold.dispatchEvent(new f.w.Event('change'));
    assert.deepEqual(f.savedWeekdays.at(-1), { ignore: true, threshold: 2500 });
    ignore.checked = false;
    ignore.dispatchEvent(new f.w.Event('change'));
    assert.deepEqual(f.savedWeekdays.at(-1), { ignore: false, threshold: null });

    f.controller.hydrateWeekday({ ignore: true, threshold: 1800 });
    assert.equal(ignore.checked, true);
    assert.equal(threshold.value, '1800');
    assert.equal(threshold.disabled, false);
    assert.equal(f.controller.query().weekdayThreshold, '1800');
    assert.match(f.$('weekday-threshold-hint').textContent, /1,800/);

    f.controller.hydrateWeekday({ ignore: false, threshold: null });
    assert.equal(ignore.checked, false);
    assert.equal(threshold.value, '');
    assert.equal(threshold.disabled, true);
    assert.equal(f.controller.query().weekdayThreshold, undefined);

    f.controller.resetWeekdayFilter();
    assert.equal(ignore.checked, false);
    assert.equal(threshold.value, '1000');
    assert.deepEqual(f.savedWeekdays.at(-1), { ignore: false, threshold: null });
  } finally { f.dom.window.close(); }
});

test('depreciation detail rows expose direct edit and keep the details panel open', () => {
  const f = fixture();
  try {
    const host = f.$('depreciation-chart');
    assert.equal(host.querySelectorAll('[data-depreciation-edit]').length, 2);
    assert.match(host.textContent, /点击明细行的「编辑」可直接修改该笔折旧设置/);
    host.querySelector('.bk-depreciation-details').open = true;
    host.querySelector('[data-depreciation-edit="e2"]').click();
    assert.deepEqual(f.edited, ['e2']);
    f.controller.render();
    assert.equal(f.$('depreciation-chart').querySelector('.bk-depreciation-details').open, true);
  } finally { f.dom.window.close(); }
});

test('read-only users do not see the depreciation edit buttons', () => {
  const f = fixture({ canEdit: false });
  try {
    assert.equal(f.$('depreciation-chart').querySelectorAll('[data-depreciation-edit]').length, 0);
    assert.doesNotMatch(f.$('depreciation-chart').textContent, /点击明细行的「编辑」/);
  } finally { f.dom.window.close(); }
});

test('the billing card switches mode and period through the same chart', () => {
  const f = fixture();
  try {
    const host = f.$('billing-charts');
    host.querySelector('[data-chart-mode="line"]').click();
    assert.equal(f.w.__chartCalls.at(-1).mode, 'line');
    assert.equal(host.querySelector('[data-chart-mode="line"]').getAttribute('aria-pressed'), 'true');
    host.querySelector('[data-candle-unit="month"]').click();
    assert.equal(f.w.__chartCalls.at(-1).unit, 'month');
    assert.match(host.textContent, /每根 K 线按「月」聚合|折线为逐日观测值/);
  } finally { f.dom.window.close(); }
});

test('the accounts tab renders one balance chart with mode and period controls', () => {
  const f = fixture();
  try {
    const host = f.$('asset-overview-charts');
    assert.ok(host.querySelector('.bk-chart-card'));
    assert.equal(host.querySelectorAll('[data-asset-mode]').length, 2);
    assert.equal(host.querySelectorAll('[data-asset-unit]').length, 5);
    assert.equal(host.querySelector('[data-asset-mode="candle"]').getAttribute('aria-pressed'), 'true');
    assert.equal(host.querySelector('[data-asset-unit="day"]').getAttribute('aria-pressed'), 'true');
    const assetCall = f.w.__chartCalls.filter(call => call.series.includes('balance')).at(-1);
    assert.equal(assetCall.unit, 'day');
    host.querySelector('[data-asset-unit="month"]').click();
    assert.equal(f.w.__chartCalls.filter(call => call.series.includes('balance')).at(-1).unit, 'month');
    host.querySelector('[data-asset-mode="line"]').click();
    assert.equal(f.w.__chartCalls.filter(call => call.series.includes('balance')).at(-1).mode, 'line');
  } finally { f.dom.window.close(); }
});

test('no-data and missing-FX states keep their messages', () => {
  const f = fixture();
  try {
    f.state.analysis.billing.points = [];
    f.controller.render();
    assert.match(f.$('billing-charts').textContent, /暂无记录/);
    f.state.analysis.billing.missingCurrencies = ['USD'];
    f.controller.render();
    assert.match(f.$('billing-charts').textContent, /缺少 USD 汇率/);
    assert.doesNotMatch(f.$('asset-overview-charts').innerHTML, /NaN|Infinity/);
  } finally { f.dom.window.close(); }
});
