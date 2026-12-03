import { isSessionDay, latestCompletedSession, nyParts, usEquityCloseMinutes } from '../../qqq-dip/src/market-hours.js';

const MINUTE = 60_000;
const RISK_SESSIONS = 30;
const ANALOG_WINDOW = 20;
const HORIZONS = [5, 14, 30];

export function candleSession(timestamp) {
  const at = Number(timestamp);
  return at > 0 && at <= 8.64e15 ? new Date(at).toISOString().slice(0, 10) : null;
}

export function completedDailyCandles(candles, now, fetchedAt) {
  const received = Number.isFinite(fetchedAt) ? new Date(Math.min(+now, fetchedAt)) : now;
  const session = latestCompletedSession(received, usEquityCloseMinutes);
  return candles.filter(bar => {
    const day = candleSession(bar.timestamp);
    return day && day <= session;
  });
}

export function quoteNeedsRefresh(quote, now) {
  if (!(quote?.price > 0) || quote.stale) return true;
  const state = quantPrice({ live: quote, candles: [], now });
  const market = nyParts(now);
  if (isSessionDay(market) && market.minutes >= 570 && market.minutes < usEquityCloseMinutes(market.ymd)) {
    return !state.executable;
  }
  const day = quote.regularSessionDate || String(quote.asOf || quote.quoteAt || '').slice(0, 10);
  return !day || day < latestCompletedSession(now, usEquityCloseMinutes);
}

export function quantPrice({ live, stored, candles, historySource, historyFetchedAt, now }) {
  const market = nyParts(now);
  const close = usEquityCloseMinutes(market.ymd);
  const trading = isSessionDay(market) && market.minutes >= 570 && market.minutes < close;
  const session = latestCompletedSession(now, usEquityCloseMinutes);
  const latestClose = candles.at(-1);
  const closeDay = candleSession(latestClose?.timestamp);
  const fetched = Number(historyFetchedAt) > 0 ? nyParts(new Date(historyFetchedAt)) : null;
  const published = fetched && (fetched.ymd > session ||
    (fetched.ymd === session && fetched.minutes >= usEquityCloseMinutes(session) + 15));
  if (!trading && closeDay === session && published && latestClose.close > 0) {
    return { price: latestClose.close, source: historySource, asOf: closeDay, state: 'close', executable: true };
  }

  const quote = Number(live?.price) > 0 ? live : stored;
  if (Number(quote?.price) > 0) {
    const at = Date.parse(quote.quoteAt || quote.asOf);
    const age = now.getTime() - at;
    const tick = Number.isFinite(at) ? nyParts(new Date(at)) : null;
    const fresh = tick && age >= 0 && age <= (quote.delayed ? 25 : 10) * MINUTE &&
      tick.ymd === market.ymd && tick.minutes >= 570 && tick.minutes < close;
    let state = quote === stored ? 'cached' : 'stale';
    if (quote === live && fresh && !quote.stale) state = quote.delayed ? 'delayed' : 'live';
    return {
      price: Number(quote.price), changePercent: quote.changePercent, source: quote.source || null,
      asOf: quote.quoteAt || quote.asOf || null, state,
      executable: trading && (state === 'live' || state === 'delayed')
    };
  }
  return { price: latestClose?.close || null, source: historySource || null, asOf: closeDay,
    state: closeDay ? 'historical' : 'missing', executable: false };
}

function dailyCloses(candles) {
  const rows = new Map();
  for (const candle of candles) {
    const day = candleSession(candle.timestamp);
    const close = Number(candle.close);
    if (day && Number.isFinite(close) && close > 0) rows.set(day, close);
  }
  return [...rows].map(([day, close]) => ({ day, close })).sort((a, b) => a.day.localeCompare(b.day));
}

function pairedReturns(left, right) {
  const rightCloses = new Map(right.map(row => [row.day, row.close]));
  const common = left.filter(row => rightCloses.has(row.day)).slice(-RISK_SESSIONS - 1);
  const x = [], y = [];
  for (let i = 1; i < common.length; i++) {
    const day = common[i].day;
    const previous = common[i - 1];
    x.push(Math.log(common[i].close / previous.close));
    y.push(Math.log(rightCloses.get(day) / rightCloses.get(previous.day)));
  }
  return { x, y, through: common.at(-1)?.day || null };
}

function correlation(x, y) {
  const meanX = x.reduce((sum, value) => sum + value, 0) / x.length;
  const meanY = y.reduce((sum, value) => sum + value, 0) / y.length;
  let covariance = 0, varianceX = 0, varianceY = 0;
  for (let i = 0; i < x.length; i++) {
    const dx = x[i] - meanX;
    const dy = y[i] - meanY;
    covariance += dx * dy;
    varianceX += dx * dx;
    varianceY += dy * dy;
  }
  return varianceX > 0 && varianceY > 0
    ? Math.max(-1, Math.min(1, covariance / Math.sqrt(varianceX * varianceY))) : null;
}

export function watchlistRisk(series) {
  const assets = series.map(({ symbol, candles }) => ({ symbol, rows: dailyCloses(candles) }));
  const pairs = [];
  for (const [i, left] of assets.entries()) {
    for (const right of assets.slice(i + 1)) {
      const { x, y, through } = pairedReturns(left.rows, right.rows);
      const value = x.length === RISK_SESSIONS ? correlation(x, y) : null;
      pairs.push({ left: left.symbol, right: right.symbol, samples: x.length, through,
        correlation: value, crowded: value !== null && value >= 0.7 });
    }
  }
  pairs.sort((a, b) => (b.correlation ?? -2) - (a.correlation ?? -2));
  return { sessions: RISK_SESSIONS, assets: assets.map(item => ({ symbol: item.symbol, bars: item.rows.length })), pairs };
}

function returnsFromStart(rows) {
  return rows.map(row => row.close / rows[0].close - 1);
}

function quantile(sorted, p) {
  const i = (sorted.length - 1) * p;
  const lo = Math.floor(i);
  return sorted[lo] + (sorted[Math.ceil(i)] - sorted[lo]) * (i - lo);
}

export function historicalAnalogs(candles, asOf) {
  const horizon = HORIZONS.at(-1);
  const rows = dailyCloses(candles).filter(row => row.day <= asOf);
  const targetStart = rows.length - ANALOG_WINDOW;
  const target = targetStart >= 0 ? returnsFromStart(rows.slice(targetStart)) : [];
  const candidates = [];
  for (let end = ANALOG_WINDOW - 1; end + horizon < targetStart; end++) {
    const start = end - ANALOG_WINDOW + 1;
    const curve = returnsFromStart(rows.slice(start, end + 1));
    const similarity = correlation(target, curve);
    if (similarity === null || similarity < 0.7) continue;
    candidates.push({ start, end, similarity, curve });
  }
  candidates.sort((a, b) => b.similarity - a.similarity || b.end - a.end);
  const selected = [];
  for (const sample of candidates) {
    if (selected.some(item => sample.start <= item.end + horizon && item.start <= sample.end + horizon)) continue;
    selected.push(sample);
    if (selected.length === 10) break;
  }
  const samples = selected.map(({ start, end, similarity, curve }) => ({
    start: rows[start].day, end: rows[end].day, similarity, curve,
    forward: HORIZONS.map(days => rows[end + days].close / rows[end].close - 1)
  }));
  const outcomes = samples.length ? HORIZONS.map((days, i) => {
    const sorted = samples.map(sample => sample.forward[i]).sort((a, b) => a - b);
    return { days, p25: quantile(sorted, 0.25), median: quantile(sorted, 0.5), p75: quantile(sorted, 0.75) };
  }) : [];
  return { asOf: rows.at(-1)?.day || null, window: ANALOG_WINDOW, target, samples, outcomes };
}
