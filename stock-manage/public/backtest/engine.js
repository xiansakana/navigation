// 比值轮动回测引擎：与 Claw 的 backtest_engine.py 严格对齐
// 数据来自 data.js；策略为创业板指/红利低波100 比值阈值轮动
import { DATA } from './data.js?v=2010-history-20261213';


// 合并数据：以内嵌历史(base, 覆盖更早年份)为底，用接口数据(live)覆盖同日收盘价、
// 并追加 base 之后的新交易日。解决 930955 早于 2020 无数据导致接口序列更短的问题。
export function mergeSeries(base, live){
  if(!live || !Array.isArray(live.dates) || !live.dates.length) return base;
  if(!base || !Array.isArray(base.dates) || !base.dates.length) return live;
  const map=new Map();
  for(let i=0;i<base.dates.length;i++) map.set(base.dates[i],{cyb:base.cyb[i],hl:base.hl[i]});
  for(let i=0;i<live.dates.length;i++) map.set(live.dates[i],{cyb:live.cyb[i],hl:live.hl[i]});
  const dates=[...map.keys()].sort();
  const cyb=dates.map(d=>map.get(d).cyb), hl=dates.map(d=>map.get(d).hl);
  return {dates,cyb,hl};
}

export function stdArr(a, ddof){
  if(a.length<=ddof) return 0;
  const m=a.reduce((s,x)=>s+x,0)/a.length;
  let ss=0; for(let i=0;i<a.length;i++){const d=a[i]-m; ss+=d*d;}
  return Math.sqrt(ss/(a.length-ddof));
}
export function stats(rets, nav){
  const n=nav.length, years=n/252;
  const mean=rets.reduce((s,x)=>s+x,0)/rets.length;
  const sd=stdArr(rets,1);
  const neg=rets.filter(x=>x<0);
  const dsd=stdArr(neg,1);
  let peak=nav[0], mdd=0;
  for(let i=0;i<n;i++){ if(nav[i]>peak)peak=nav[i]; const dd=nav[i]/peak-1; if(dd<mdd)mdd=dd; }
  const total=nav[n-1]/nav[0]-1;
  const cagr=Math.pow(nav[n-1]/nav[0],1/years)-1;
  return {
    total:+(total*100).toFixed(2),
    cagr:+(cagr*100).toFixed(2),
    vol:+(sd*Math.sqrt(252)*100).toFixed(2),
    sharpe:+(mean/sd*Math.sqrt(252)).toFixed(3),
    sortino: neg.length>1? +(mean/dsd*Math.sqrt(252)).toFixed(3):null,
    mdd:+(mdd*100).toFixed(2),
    calmar: mdd<0? +(cagr/Math.abs(mdd)).toFixed(3):null
  };
}
export function backtest(LOW, HIGH, opt){
  opt=opt||{};
  // 开局默认空仓（现金）：起点若比值落在阈值带内，说明策略没有发出任何买入信号，
  // 此时应持币等待，而不是凭空假设满仓某个指数（那会白吃开局区间的涨跌，严重污染回测）。
  // 仍可传 'cyb' / 'hl' 做「假设开局满仓」的敏感性对照。
  const init=opt.init||'cash';
  const shift=(opt.shift==null)?1:opt.shift;
  const costBps=(opt.cost==null)?10:opt.cost;
  // 数据源：默认用内嵌历史数据，可用 opt.data 传入接口拉取的最新序列覆盖
  const SRC=(opt.data&&Array.isArray(opt.data.dates)&&opt.data.dates.length)?opt.data:DATA;
  // 按起止日期切片（字符串 YYYY-MM-DD 可直接比较）
  let i0=0, i1=SRC.dates.length-1;
  if(opt.start){const t=opt.start; i0=SRC.dates.findIndex(d=>d>=t); if(i0<0)i0=SRC.dates.length;}
  if(opt.end){const t=opt.end; let found=-1; for(let i=0;i<SRC.dates.length;i++){if(SRC.dates[i]<=t)found=i;} i1=found;}
  if(i0>i1){i0=0;i1=SRC.dates.length-1;} // 非法区间则回退全量
  const cyb=SRC.cyb.slice(i0,i1+1), hl=SRC.hl.slice(i0,i1+1), dates=SRC.dates.slice(i0,i1+1);
  const n=dates.length;
  const ratio=new Array(n);
  for(let i=0;i<n;i++) ratio[i]=cyb[i]/hl[i];
  // 目标信号：突破阈值才产生新目标，中间区维持
  const target=new Array(n).fill(null);
  for(let i=0;i<n;i++){ if(ratio[i]<LOW)target[i]='cyb'; else if(ratio[i]>HIGH)target[i]='hl'; }
  const sig=new Array(n); let cur=init;
  for(let i=0;i<n;i++){ if(target[i]!==null)cur=target[i]; sig[i]=cur; }
  // T日信号，T+shift日执行
  const pos=new Array(n);
  for(let i=0;i<n;i++) pos[i]=(i>=shift)?sig[i-shift]:init;
  const rcyb=new Array(n).fill(0), rhl=new Array(n).fill(0);
  for(let i=1;i<n;i++){ rcyb[i]=cyb[i]/cyb[i-1]-1; rhl[i]=hl[i]/hl[i-1]-1; }
  const cr=costBps/10000;
  const sret=[]; const navS=new Array(n),navC=new Array(n),navH=new Array(n),navF=new Array(n);
  let vS=1,vC=1,vH=1,vF=1,trades=0;
  const turnover=new Array(n).fill(0);
  for(let i=0;i<n;i++){
    const tr=(i===0)?true:(pos[i]!==pos[i-1]);
    if(tr && i>0) trades++;  // 首笔建仓不计入调仓次数以对齐Python turnover.sum()? Python首笔计入→下面单独处理
    turnover[i]=tr?1:0;
    const cost=(i===0||!tr)?0:cr;
    // 现金仓位当日收益为 0；只有 cyb/hl 参与涨跌
    const ar=(i===0)?0:(pos[i]==='cyb'?rcyb[i]:pos[i]==='hl'?rhl[i]:0);
    const sr=ar-cost;
    if(i>0) sret.push(sr);
    vS*=(1+sr); vC*=(1+rcyb[i]); vH*=(1+rhl[i]); vF*=(1+0.5*rcyb[i]+0.5*rhl[i]);
    navS[i]=vS; navC[i]=vC; navH[i]=vH; navF[i]=vF;
  }
  const bh5050=rcyb.slice(1).map((r,i)=>0.5*r+0.5*rhl[i+1]);
  return {
    dates,ratio,pos,turnover,navS,navC,navH,navF,rcyb,rhl,cyb,hl,
    tradeIdx:Array.from({length:n},(_,i)=>i).filter(i=>turnover[i]===1),
    stats:{
      strategy:stats(sret,navS),
      cyb:stats(rcyb.slice(1),navC),
      hl:stats(rhl.slice(1),navH),
      f5050:stats(bh5050,navF)
    },
    exposure:+(pos.filter(p=>p==='cyb').length/n*100).toFixed(2),
    holdSegments:calcHoldSegments(pos,dates,navS),
    drawdowns:calcDrawdowns(navS,dates,pos)
  };
}
// 连续持仓段
export function calcHoldSegments(pos,dates,nav){
  const segs=[]; let s=0;
  for(let i=1;i<=pos.length;i++){
    if(i===pos.length || pos[i]!==pos[s]){
      segs.push({
        start:dates[s], end:dates[i-1], si:s, ei:i-1,
        asset:pos[s], bars:i-s,
        ret:+((nav[i-1]/nav[s]-1)*100).toFixed(2)
      });
      s=i;
    }
  }
  return segs;
}
// 回撤区间：记录每一段"水下"过程(峰->谷->恢复新高或结束)，按跌幅排序
export function calcDrawdowns(nav,dates,pos){
  const eps=[]; let peak=nav[0], peakI=0, cur=null;
  for(let i=1;i<nav.length;i++){
    if(nav[i]>=peak){
      if(cur){cur.endI=i-1;cur.endDate=dates[i-1];cur.recovered=true;eps.push(cur);cur=null;}
      peak=nav[i]; peakI=i;
    } else {
      const dd=nav[i]/peak-1;
      if(!cur){
        cur={peakI,peakDate:dates[peakI],peakVal:peak,troughI:i,troughDate:dates[i],troughVal:nav[i],dd:dd,
             holdAtPeak:pos[peakI],holdAtTrough:pos[i]};
      } else if(dd<cur.dd){
        cur.troughI=i;cur.troughDate=dates[i];cur.troughVal=nav[i];cur.dd=dd;cur.holdAtTrough=pos[i];
      }
    }
  }
  if(cur){cur.endI=nav.length-1;cur.endDate=dates[nav.length-1];cur.recovered=false;eps.push(cur);}
  const F=(x)=>({...x,ddPct:+(x.dd*100).toFixed(2),peakVal:+x.peakVal.toFixed(3),troughVal:+x.troughVal.toFixed(3)});
  // 只保留跌幅超过 5% 的段，按跌幅从大到小
  return eps.filter(e=>e.dd<=-0.05).map(F).sort((a,b)=>a.dd-b.dd);
}
