import { fetchQuoteResource } from '../../shared/quote-network.js';
import { finnhubRequestOptions } from '../../shared/finnhub-auth.js';
import { massiveRequestOptions } from '../../shared/massive-auth.js';
import { createAlpacaRegularQuote } from '../../shared/alpaca-regular-quote.js';
import { createCnyHistoryLoader } from './cny-history.js';
import { latestCompletedSession, nyParts } from './market-hours.js';
import { expectedVxnSession, parseVxnClose, parseVxnDailyClose, vxnCloseMinutes } from './vxn-session.js';
import { createSentimentLoader } from './market-sentiment.js';
import { createAlpacaChainLoader, createCboeChainLoader } from './option-chain.js';
import { createCnyFundLoader } from './cny-fund-quotes.js';
import { fetchQqqOvernight, currentQqqOvernight } from './overnight.js';
import { cnMarketStatus } from './cn-market-hours.js';
import { createAlpacaQqqClose } from './alpaca-qqq-close.js';
const CANDLE_CACHE = new Map();
const QUOTE_CACHE = new Map();
const QUOTE_CACHE_MS = 30000;
const CNY_EQUITY_PROXY_SYMBOL = '159509';

function parseOptionSymbol(symbol) {
  const m = String(symbol).toUpperCase().replace(/^O:/, '').match(/^([A-Z]+)(\d{6})([CP])(\d+(?:\.\d+)?)$/);
  if (!m) return null;
  return { underlying: m[1], expiration: m[2], type: m[3], strike: /^\d{8}$/.test(m[4]) ? String(Number(m[4]) / 1000) : m[4] };
}

function toPolygonOptionSymbol(symbol) {
  const p = parseOptionSymbol(symbol);
  if (!p) return '';
  const strikeInt = Math.round(parseFloat(p.strike) * 1000);
  return `O:${p.underlying}${p.expiration}${p.type}${String(strikeInt).padStart(8, '0')}`;
}

function hasRecentOptionAsk(row, now = Date.now()) {
  const age = now - Date.parse(row?.asOf);
  return Number.isFinite(Number(row?.ask)) && Number(row.ask) > 0
    && Number.isFinite(age) && age >= -5 * 60000 && age <= 24 * 60 * 60 * 1000;
}

async function fetchJson(url, headers = {}) {
  return fetchQuoteResource(url, { headers, rateLimitDelayMs: 2000 });
}

async function fetchText(url, headers = {}, encoding = 'utf-8') {
  // FRED's edge currently stalls Node/browser user agents from ECS, while its
  // CSV endpoint consistently serves curl-style clients. Limit this workaround
  // to FRED; keep the shared hard deadline and retries in place.
  const fredHeaders = new URL(url).hostname === 'fred.stlouisfed.org'
    ? { 'User-Agent': 'curl/8.5.0' } : {};
  return fetchQuoteResource(url, { headers: { ...fredHeaders, ...headers }, encoding, json: false });
}

function mapQuote(sym, q) {
  return {
    symbol: sym,
    source: 'finnhub',
    asOf: q.t > 0 ? new Date(q.t * 1000).toISOString() : null,
    price: q.c,
    change: q.d ?? 0,
    changePercent: q.dp ?? 0,
    high: q.h ?? q.c,
    low: q.l ?? q.c,
    open: q.o ?? q.c,
    prevClose: q.pc ?? q.c,
    close: q.c
  };
}

export function createQuoteService(config) {
  const getCnyFundQuote = createCnyFundLoader(fetchJson, fetchText, getCnyProxyQuote);
  const getCboeChain = createCboeChainLoader(fetchJson);
  let polygonOptionsRetryAt = 0;
  let polygonOptionsError = 'Polygon 期权接口暂不可用';
  const getSentiment = createSentimentLoader();
  const getCnyHistory = createCnyHistoryLoader(fetchJson);
  const finnhubKey = config.finnhubApiKey;
  const requestFinnhub = url => fetchQuoteResource(url, { ...finnhubRequestOptions(finnhubKey), rateLimitDelayMs: 2000 });
  const polygonKey = config.polygonApiKey;
  const requestMassive = url => fetchQuoteResource(url, { ...massiveRequestOptions(polygonKey), rateLimitDelayMs: 2000 });
  const alpacaOptionsConfigured = Boolean(config.alpacaApiKeyId && config.alpacaApiSecretKey);
  const getAlpacaChain = alpacaOptionsConfigured
    ? createAlpacaChainLoader(url => fetchQuoteResource(url, {
      headers: {
        'APCA-API-KEY-ID': config.alpacaApiKeyId,
        'APCA-API-SECRET-KEY': config.alpacaApiSecretKey
      },
      rateLimitDelayMs: 2000
    }))
    : null;
  let alpacaOptionsRetryAt = 0;
  let alpacaOptionsError = alpacaOptionsConfigured ? 'Alpaca Indicative 期权行情暂不可用' : '未配置 Alpaca API Key ID/Secret';
  async function loadAlpacaOptions(query) {
    if (!getAlpacaChain) throw new Error('未配置 Alpaca API Key ID/Secret');
    if (Date.now() < alpacaOptionsRetryAt) throw new Error(alpacaOptionsError);
    try {
      const rows = await getAlpacaChain(query);
      const current = rows.filter((row) => hasRecentOptionAsk(row));
      if (!current.length) throw new Error('Alpaca Indicative 未返回24小时内有效卖价');
      alpacaOptionsError = '';
      return current;
    } catch (error) {
      alpacaOptionsError = `Alpaca Indicative：${error.message}`;
      alpacaOptionsRetryAt = Date.now() + (/HTTP 403/.test(error.message) ? 15 : 1) * 60000;
      throw new Error(alpacaOptionsError);
    }
  }
  const getAlpacaRegularQuote = createAlpacaRegularQuote(config);
  const getAlpacaQqqClose = createAlpacaQqqClose(config);

  async function getStockFromFinnhub(sym) {
    if (!finnhubKey) throw new Error('未配置 Finnhub API Key');
    const url = `https://finnhub.io/api/v1/quote?symbol=${encodeURIComponent(sym)}`;
    let q;
    try {
      q = await requestFinnhub(url);
    } catch (e) {
      throw new Error(e.message);
    }
    if (q.error) throw new Error(String(q.error));
    if (!q.c && q.c !== 0) throw new Error('无效代码或无行情');
    if (q.c === 0 && q.pc === 0) throw new Error('无效代码或无行情');
    return mapQuote(sym, q);
  }

  async function getStockFromPolygon(sym) {
    if (!polygonKey) throw new Error('未配置 Polygon API Key');
    const url = `https://api.polygon.io/v2/aggs/ticker/${encodeURIComponent(sym)}/prev?adjusted=true`;
    let data;
    try {
      data = await requestMassive(url);
    } catch (e) {
      throw new Error(`Polygon ${e.message}`);
    }
    const r = data?.results?.[0];
    if (!r?.c) throw new Error(`无行情 ${sym}`);
    const price = r.c;
    const prev = r.o ?? price;
    return {
      symbol: sym,
      source: 'polygon-previous-close',
      previousCloseOnly: true,
      price,
      close: price,
      change: price - prev,
      changePercent: prev ? ((price - prev) / prev) * 100 : 0,
      high: r.h ?? price,
      low: r.l ?? price,
      open: r.o ?? price,
      prevClose: prev
    };
  }

  async function getStock(symbol) {
    const sym = String(symbol).toUpperCase();
    const cached = QUOTE_CACHE.get(sym);
    if (cached && Date.now() - cached.at < QUOTE_CACHE_MS) return cached.quote;

    const providers = [
      ['Finnhub', finnhubKey && getStockFromFinnhub],
      ['Alpaca IEX', getAlpacaRegularQuote],
      ['Alpaca SIP', sym === 'QQQ' && getAlpacaQqqClose && cnMarketStatus(new Date()).open && (() => getAlpacaQqqClose())],
      ['Polygon', polygonKey && getStockFromPolygon],
    ];
    const errors = [];
    for (const [name, fetchQuote] of providers) {
      if (!fetchQuote) continue;
      try {
        const quote = await fetchQuote(sym);
        QUOTE_CACHE.set(sym, { at: Date.now(), quote });
        return quote;
      } catch (error) {
        errors.push(`${name} ${error.message}`);
      }
    }
    throw new Error(errors.join('; ') || '未配置行情 API Key');
  }

  async function getCandlesFromPolygon(symbol, days = 90) {
    if (!polygonKey) throw new Error('未配置 Polygon API Key');
    const sym = String(symbol).toUpperCase();
    const to = new Date();
    const from = new Date(to.getTime() - days * 86400000);
    const fmt = (d) => d.toISOString().slice(0, 10);
    const url = `https://api.polygon.io/v2/aggs/ticker/${encodeURIComponent(sym)}/range/1/day/${fmt(from)}/${fmt(to)}?adjusted=true&sort=asc&limit=${days}`;
    let data;
    try {
      data = await requestMassive(url);
    } catch (e) {
      throw new Error(`Polygon K线 ${e.message}`);
    }
    const rows = data?.results;
    if (!Array.isArray(rows) || !rows.length) {
      throw new Error(`无日线 ${sym}`);
    }
    return rows.map((r) => ({
      t: Math.floor(r.t / 1000),
      o: r.o,
      h: r.h,
      l: r.l,
      c: r.c,
      v: r.v
    }));
  }

  async function getCandlesFromFinnhub(symbol, days = 90) {
    if (!finnhubKey) throw new Error('未配置 Finnhub API Key');
    const sym = String(symbol).toUpperCase();
    const to = Math.floor(Date.now() / 1000);
    const from = to - days * 86400;
    const url = `https://finnhub.io/api/v1/stock/candle?symbol=${encodeURIComponent(sym)}&resolution=D&from=${from}&to=${to}`;
    let data;
    try {
      data = await requestFinnhub(url);
    } catch (e) {
      throw new Error(`Finnhub K线 ${e.message}`);
    }
    if (data.s !== 'ok' || !Array.isArray(data.t)) {
      throw new Error(`无日线 ${sym}`);
    }
    return data.t.map((t, i) => ({
      t,
      o: data.o[i],
      h: data.h[i],
      l: data.l[i],
      c: data.c[i],
      v: data.v?.[i]
    }));
  }

  async function getCandles(symbol, days = 90) {
    const sym = String(symbol).toUpperCase();
    const session = latestCompletedSession();
    const cacheKey = `${sym}:${days}`;
    const cached = CANDLE_CACHE.get(cacheKey);
    if (cached?.session === session && (cached.complete || Date.now() - cached.at < 120000)) return cached.candles;

    let candles;
    if (polygonKey) {
      candles = await getCandlesFromPolygon(sym, days);
    } else {
      candles = await getCandlesFromFinnhub(sym, days);
    }
    const lastDate = candles.length ? new Date(candles.at(-1).t * 1000).toISOString().slice(0, 10) : null;
    CANDLE_CACHE.set(cacheKey, { session, at: Date.now(), complete: lastDate === session, candles });
    return candles;
  }

  async function getYahooQuote(yahooSymbol) {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooSymbol)}?interval=1d&range=5d`;
    const data = await fetchJson(url, { 'User-Agent': 'Mozilla/5.0' });
    const result = data?.chart?.result?.[0];
    const meta = result?.meta;
    if (!meta?.regularMarketPrice) throw new Error('Yahoo 无行情');
    const closes = result.indicators?.quote?.[0]?.close || [];
    const last = closes.filter((x) => x != null).pop();
    const price = meta.regularMarketPrice;
    const prev = meta.chartPreviousClose || last;
    return {
      symbol: yahooSymbol,
      asOf: Number(meta.regularMarketTime) > 0 ? new Date(meta.regularMarketTime * 1000).toISOString() : null,
      price,
      close: price,
      prevClose: prev,
      change: price - prev,
      changePercent: prev ? ((price - prev) / prev) * 100 : 0,
      high: meta.regularMarketDayHigh || price,
      low: meta.regularMarketDayLow || price
    };
  }

  async function getVxnFromFred() {
    const from = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
    const text = await fetchText(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=VXNCLS&cosd=${from}`);
    const lines = text.trim().split(/\r?\n/);
    for (let i = lines.length - 1; i >= 1; i--) {
      const [date, raw] = lines[i].split(',');
      const price = Number(raw);
      if (/^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(price) && price > 0) {
        return {
          symbol: 'VXN',
          price,
          close: price,
          prevClose: price,
          change: 0,
          changePercent: 0,
          high: price,
          low: price,
          source: 'fred',
          asOf: date
        };
      }
    }
    throw new Error('无有效收盘数据');
  }

  let vxnCache = null;
  let vxnRetryAt = 0;
  let vxnFailure = '';

  async function getVxn(previous = null) {
    const now = Date.now();
    const expected = expectedVxnSession(new Date(now));
    const candidates = [vxnCache?.quote, previous].filter(Boolean);
    const latestReference = () => candidates.filter((q) => Number(q.price) > 0
      && Date.parse(q.asOf) <= now && now - Date.parse(q.asOf) <= 7 * 86400000)
      .sort((a, b) => Date.parse(b.asOf) - Date.parse(a.asOf))[0];
    const recoverClose = () => {
      const verified = candidates.find((q) => q.asOf === expected && Number.isFinite(q.price) && q.price > 0
        && ['cboe', 'fred', 'yahoo'].includes(q.source) && Date.parse(q.fetchedAt) <= now);
      if (verified) {
        const { warning, ...value } = verified;
        return { ...value, stale: false };
      }
      const fallback = latestReference();
      if (fallback) return { ...fallback, stale: true, warning: vxnFailure };
      throw new Error(vxnFailure);
    };
    if (vxnCache?.quote.asOf === expected && !vxnCache.quote.stale && now - vxnCache.at < 3600000) return vxnCache.quote;
    if (now < vxnRetryAt) return recoverClose();
    const errors = [];
    const providers = [
      ['Cboe', async () => parseVxnClose(await fetchQuoteResource('https://cdn.cboe.com/api/global/delayed_quotes/quotes/_VXN.json', {
        headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://www.cboe.com/' }, retries: 1, timeoutMs: 8000
      }), new Date(now))],
      ['Cboe 日线', async () => parseVxnDailyClose(await fetchQuoteResource(
        'https://cdn.cboe.com/api/global/us_indices/daily_prices/VXN_History.csv',
        { json: false, retries: 1, timeoutMs: 8000 }
      ), expected)],
      ['FRED', getVxnFromFred],
      ['Yahoo', async () => {
        const q = await getYahooQuote('^VXN');
        const at = Date.parse(q.asOf);
        if (!Number.isFinite(at) || at > now) throw new Error('未取得带时间的收盘报价');
        const market = nyParts(new Date(at));
        if (market.minutes < vxnCloseMinutes(market.ymd)) throw new Error('未取得带时间的收盘报价');
        return { ...q, symbol: 'VXN', source: 'yahoo', asOf: market.ymd, quoteAt: q.asOf };
      }]
    ];
    for (const [label, fetchClose] of providers) {
      try {
        const quote = await fetchClose();
        candidates.push(quote);
        if (quote.asOf !== expected) throw new Error(`返回 ${quote.asOf}，等待 ${expected} 收盘`);
        const value = { ...quote, fetchedAt: new Date().toISOString(), stale: false };
        vxnCache = { at: Date.now(), quote: value };
        vxnRetryAt = 0;
        vxnFailure = '';
        return value;
      } catch (e) { errors.push(`${label}: ${e.message}`); }
    }
    vxnFailure = `VXN ${expected} 收盘不可用（${errors.join('; ')}）`;
    vxnRetryAt = Date.now() + 60000;
    const value = recoverClose();
    vxnCache = { at: Date.now(), quote: value };
    return value;
  }

  async function getUsdCnyFromFred() {
    const text = await fetchText('https://fred.stlouisfed.org/graph/fredgraph.csv?id=DEXCHUS');
    const lines = text.trim().split(/\r?\n/);
    for (let i = lines.length - 1; i >= 1; i--) {
      const [date, raw] = lines[i].split(',');
      const rate = Number(raw);
      if (date && Number.isFinite(rate) && rate > 0) {
        return { rate, source: 'fred', asOf: date };
      }
    }
    throw new Error('无有效收盘数据');
  }

  let usdCnyCache = { rate: null, source: null, at: 0 };
  const USD_CNY_CACHE_MS = 60 * 1000;

  async function getUsdCny() {
    if (usdCnyCache.rate && Date.now() - usdCnyCache.at < USD_CNY_CACHE_MS) {
      return { rate: usdCnyCache.rate, source: usdCnyCache.source };
    }
    const errors = [];
    if (finnhubKey) {
      try {
        const data = await requestFinnhub('https://finnhub.io/api/v1/forex/rates?base=USD');
        const rate = data?.quote?.CNY || data?.quote?.CNH;
        if (rate) {
          const out = { rate: Number(rate), source: 'finnhub' };
          usdCnyCache = { rate: out.rate, source: out.source, at: Date.now() };
          return out;
        }
      } catch (e) {
        errors.push(`Finnhub: ${e.message}`);
      }
    }
    try {
      const fx = await getUsdCnyFromFred();
      usdCnyCache = { rate: fx.rate, source: fx.source, at: Date.now() };
      return fx;
    } catch (e) {
      errors.push(`FRED: ${e.message}`);
    }
    try {
      const q = await getYahooQuote('USDCNY=X');
      const out = { rate: q.price, source: 'yahoo' };
      usdCnyCache = { rate: out.rate, source: out.source, at: Date.now() };
      return out;
    } catch (e) {
      errors.push(`Yahoo: ${e.message}`);
      throw new Error(`USD/CNY 不可用（${errors.join('; ')}）`);
    }
  }

  async function getPolygonOptionSnapshot(symbol) {
    if (!polygonKey) throw new Error('未配置 Polygon API Key');
    const upper = String(symbol).toUpperCase();
    const parsed = parseOptionSymbol(upper);
    if (!parsed) throw new Error('期权代码格式错误');
    const polygonSymbol = toPolygonOptionSymbol(upper);
    const url = `https://api.polygon.io/v3/snapshot/options/${encodeURIComponent(parsed.underlying)}/${encodeURIComponent(polygonSymbol)}`;
    let data;
    try {
      data = await requestMassive(url);
    } catch (e) {
      throw new Error(`Polygon snapshot ${e.message}`);
    }
    const r = data?.results;
    if (!r) throw new Error('期权无快照');
    const day = r.day || {};
    const price = Number(r.last_quote?.ask) || 0;
    const prev = day.close || price;
    return {
      symbol: upper,
      source: 'polygon-option',
      previousCloseOnly: !(price > 0),
      asOf: Number(r.last_quote?.last_updated) > 0
        ? new Date(Number(r.last_quote.last_updated) / 1e6).toISOString() : null,
      name: `${parsed.underlying} ${r.details?.expiration_date || parsed.expiration} ${parsed.type} $${parsed.strike}`,
      price,
      change: day.change || 0,
      changePercent: day.change_percent || 0,
      prevClose: prev,
      strike: r.details?.strike_price || Number(parsed.strike),
      expiry: r.details?.expiration_date,
      openInterest: r.open_interest,
      volume: day.volume
    };
  }

  async function getOptionSnapshot(symbol) {
    const upper = String(symbol).toUpperCase();
    const parsed = parseOptionSymbol(upper);
    if (!parsed) throw new Error('期权代码格式错误');
    const ticker = toPolygonOptionSymbol(upper);
    if (polygonKey && Date.now() >= polygonOptionsRetryAt) {
      try {
        const quote = await getPolygonOptionSnapshot(upper);
        if (!quote.previousCloseOnly && hasRecentOptionAsk({ ask: quote.price, asOf: quote.asOf })) return quote;
        polygonOptionsError = 'Polygon 未返回24小时内有效卖价';
        polygonOptionsRetryAt = Date.now() + 15 * 60000;
      } catch (error) {
        polygonOptionsError = /403/.test(error.message) ? 'Polygon 期权数据权限不足（HTTP 403）' : error.message;
        polygonOptionsRetryAt = Date.now() + 15 * 60000;
      }
    }
    let alpacaError = getAlpacaChain ? alpacaOptionsError : '未配置 Alpaca API Key ID/Secret';
    if (getAlpacaChain && Date.now() >= alpacaOptionsRetryAt) {
      const date = `20${parsed.expiration.slice(0, 2)}-${parsed.expiration.slice(2, 4)}-${parsed.expiration.slice(4, 6)}`;
      try {
        const rows = await loadAlpacaOptions({
          underlying: parsed.underlying,
          type: parsed.type === 'P' ? 'put' : 'call',
          strikeLow: Number(parsed.strike),
          strikeHigh: Number(parsed.strike),
          expiryGte: date,
          expiryLte: date
        });
        const row = rows.find((entry) => entry.ticker === ticker);
        if (row) return { ...row, symbol: upper, price: row.ask, previousCloseOnly: false };
        alpacaError = 'Alpaca Indicative 未找到该合约的有效卖价';
      } catch (error) { alpacaError = error.message; }
    }
    let cboeError = 'Cboe 未找到有效 QQQ 标准看涨合约报价';
    try {
      const row = (await getCboeChain()).find((entry) => entry.ticker === ticker && hasRecentOptionAsk(entry));
      if (row) return { ...row, symbol: upper, price: row.ask, previousCloseOnly: false };
    } catch (error) { cboeError = error.message; }
    throw new Error(`${polygonKey ? polygonOptionsError : '未配置 Polygon'}；${alpacaError}；Cboe 备用期权链：${cboeError}`);
  }

  async function searchPolygonCalls(underlying, strikeLow, strikeHigh, expiryGte, expiryLte) {
    if (!polygonKey) return [];
    const u = String(underlying).toUpperCase();
    const params = new URLSearchParams({
      contract_type: 'call',
      limit: '250',
      sort: 'strike_price',
      order: 'asc',
      'strike_price.gte': String(strikeLow),
      'strike_price.lte': String(strikeHigh),
      'expiration_date.gte': expiryGte,
      'expiration_date.lte': expiryLte
    });
    const url = `https://api.polygon.io/v3/snapshot/options/${encodeURIComponent(u)}?${params}`;
    try {
      const rows = [];
      let next = url;
      for (let page = 0; next && page < 12; page++) {
        const data = await requestMassive(next);
        rows.push(...(data.results || []));
        if (!data.next_url) break;
        const more = new URL(data.next_url);
        if (more.origin !== 'https://api.polygon.io' || more.username || more.password) throw new Error('期权链分页地址无效');
        more.searchParams.delete('apiKey');
        next = more.href;
        if (page === 11) throw new Error('Polygon 期权链超过分页安全上限');
      }
      return rows.map((r) => {
        const c = r.details || {};
        const timestamp = Number(r.last_quote?.last_updated);
        return { ticker: c.ticker, strike: c.strike_price, expiry: c.expiration_date, source: 'polygon-option',
          underlying: u, sharesPerContract: c.shares_per_contract,
          bid: Number(r.last_quote?.bid),
          ask: Number(r.last_quote?.ask),
          volume: Number(r.day?.volume),
          openInterest: Number(r.open_interest),
          asOf: timestamp > 0 && Number.isFinite(timestamp) ? new Date(timestamp / 1e6).toISOString() : null };
      });
    } catch (error) { throw error; }
  }

  async function searchLeapCalls(underlying, strikeLow, strikeHigh, expiryGte, expiryLte) {
    let rows = [];
    if (polygonKey && Date.now() >= polygonOptionsRetryAt) {
      try {
        rows = await searchPolygonCalls(underlying, strikeLow, strikeHigh, expiryGte, expiryLte);
        if (rows.some((row) => hasRecentOptionAsk(row))) return rows;
        polygonOptionsError = 'Polygon 未返回24小时内有效卖价';
      } catch (error) {
        polygonOptionsError = /403/.test(error.message) ? 'Polygon 期权数据权限不足（HTTP 403）' : error.message;
      }
      polygonOptionsRetryAt = Date.now() + 15 * 60000;
    }
    if (getAlpacaChain && Date.now() >= alpacaOptionsRetryAt) {
      try {
        const alpacaRows = await loadAlpacaOptions({
          underlying,
          type: 'call',
          strikeLow,
          strikeHigh,
          expiryGte,
          expiryLte
        });
        if (alpacaRows.length) return alpacaRows;
      } catch (error) { alpacaOptionsError = error.message; }
    }
    if (String(underlying).toUpperCase() !== 'QQQ') return rows.filter((row) => hasRecentOptionAsk(row));
    try {
      return (await getCboeChain()).filter((row) => row.strike >= strikeLow && row.strike <= strikeHigh
        && row.expiry >= expiryGte && row.expiry <= expiryLte && hasRecentOptionAsk(row));
    } catch (error) {
      throw new Error(`${polygonKey ? polygonOptionsError : '未配置 Polygon'}；${alpacaOptionsConfigured ? alpacaOptionsError : '未配置 Alpaca API Key ID/Secret'}；Cboe 备用期权链：${error.message}`);
    }
  }

  async function getCnyProxyFromEastMoney() {
    // Shenzhen ETF: secid=0.XXXXXX; fltt=2 returns yuan prices directly.
    const url = 'https://push2.eastmoney.com/api/qt/stock/get?invt=2&fltt=2&fields=f43,f44,f45,f46,f57,f58,f60,f169,f170&secid=0.159509';
    const data = await fetchJson(url, {
      'User-Agent': 'Mozilla/5.0',
      Referer: 'https://quote.eastmoney.com/'
    });
    const d = data?.data;
    const price = Number(d?.f43);
    if (!Number.isFinite(price) || price <= 0) throw new Error('东方财富无行情');
    const prev = Number(d?.f60) || price;
    const change = Number.isFinite(Number(d?.f169)) ? Number(d.f169) : price - prev;
    const changePercent = Number.isFinite(Number(d?.f170))
      ? Number(d.f170)
      : (prev ? ((price - prev) / prev) * 100 : 0);
    return {
      symbol: CNY_EQUITY_PROXY_SYMBOL,
      name: d?.f58 || '纳指科技ETF景顺',
      price,
      close: price,
      prevClose: prev,
      change,
      changePercent,
      high: Number(d?.f44) || price,
      low: Number(d?.f45) || price,
      source: 'eastmoney',
      candles: []
    };
  }

  async function getCnyProxyFromTencent() {
    const text = await fetchText('https://qt.gtimg.cn/q=sz159509', {
      'User-Agent': 'Mozilla/5.0'
    }, 'gbk');
    const m = text.match(/="([^"]*)"/);
    if (!m) throw new Error('腾讯无行情');
    const parts = m[1].split('~');
    // 1 name, 2 code, 3 price, 4 prevClose, 5 open, 33 high, 34 low (approx common layout)
    const price = Number(parts[3]);
    const prev = Number(parts[4]) || price;
    if (!Number.isFinite(price) || price <= 0) throw new Error('腾讯无有效价');
    return {
      symbol: CNY_EQUITY_PROXY_SYMBOL,
      name: parts[1] || '纳指科技ETF景顺',
      price,
      close: price,
      prevClose: prev,
      change: price - prev,
      changePercent: prev ? ((price - prev) / prev) * 100 : 0,
      high: Number(parts[33]) || price,
      low: Number(parts[34]) || price,
      source: 'tencent',
      asOf: /^\d{14}$/.test(parts[30] || '') ? parts[30].replace(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/, '$1-$2-$3T$4:$5:$6+08:00') : null,
      candles: []
    };
  }

  async function getCnyProxyFromSina() {
    const text = await fetchText('https://hq.sinajs.cn/list=sz159509', {
      'User-Agent': 'Mozilla/5.0',
      Referer: 'https://finance.sina.com.cn'
    }, 'gbk');
    const m = text.match(/="([^"]*)"/);
    if (!m || !m[1]) throw new Error('新浪无行情');
    const parts = m[1].split(',');
    // 1 open, 2 prevClose, 3 price, 4 high, 5 low
    const price = Number(parts[3]);
    const prev = Number(parts[2]) || price;
    if (!Number.isFinite(price) || price <= 0) throw new Error('新浪无有效价');
    return {
      symbol: CNY_EQUITY_PROXY_SYMBOL,
      name: parts[0] || '纳指科技ETF景顺',
      price,
      close: price,
      prevClose: prev,
      change: price - prev,
      changePercent: prev ? ((price - prev) / prev) * 100 : 0,
      high: Number(parts[4]) || price,
      low: Number(parts[5]) || price,
      source: 'sina',
      asOf: /^\d{4}-\d{2}-\d{2}$/.test(parts[30] || '') && /^\d{2}:\d{2}:\d{2}$/.test(parts[31] || '')
        ? `${parts[30]}T${parts[31]}+08:00` : null,
      candles: []
    };
  }

  async function getCnyProxyQuote() {
    // Prefer Tencent/Sina on CN cloud hosts; East Money push2 often empty there.
    const errors = [];
    for (const [label, fn] of [
      ['腾讯', getCnyProxyFromTencent],
      ['新浪', getCnyProxyFromSina],
      ['东方财富', getCnyProxyFromEastMoney]
    ]) {
      try {
        return await fn();
      } catch (e) {
        errors.push(`${label}: ${e.message}`);
      }
    }
    try {
      const q = await getYahooQuote('159509.SZ');
      return {
        symbol: CNY_EQUITY_PROXY_SYMBOL,
        price: q.price,
        close: q.close ?? q.price,
        prevClose: q.prevClose,
        change: q.change,
        changePercent: q.changePercent,
        high: q.high,
        low: q.low,
        source: 'yahoo',
        candles: []
      };
    } catch (e) {
      errors.push(`Yahoo: ${e.message}`);
      throw new Error(`159509 不可用（${errors.join('; ')}）`);
    }
  }

  async function getMarketBundle(symbols, { previousVxn = null, previousMarkets = {} } = {}) {
    const out = {};
    const errors = {};
    const sentiment = getSentiment(previousMarkets.sentiment);
    for (const symbol of symbols) {
      try {
        const quote = await getStock(symbol);
        out[symbol] = { ...quote, candles: previousMarkets[symbol]?.candles || [] };
        try {
          out[symbol].candles = await getCandles(symbol, 90);
        } catch (e) { errors[symbol] = e.message; }
      } catch (e) {
        errors[symbol] = e.message;
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    try {
      out.VXN = await getVxn(previousVxn);
      if (out.VXN.stale) errors.VXN = `${out.VXN.warning}；保留最近有效值，仅供参考`;
    } catch (e) {
      errors.VXN = e.message;
    }
    await Promise.all(['159509', '513850', '161128'].map(async (symbol) => {
    try {
      out[symbol] = await getCnyFundQuote(symbol);
      try {
        out[symbol].candles = await getCnyHistory(symbol);
      } catch (e) {
        out[symbol].historyError = '历史行情不可用';
        errors[symbol] = `历史行情不可用（${e.message}）`;
      }
    } catch (e) {
      errors[symbol] = e.message;
    }
    }));
    out.sentiment = await sentiment;
    if (cnMarketStatus().open) {
      try {
        out.qqqOvernight = currentQqqOvernight(await fetchQqqOvernight(config));
        if (!out.qqqOvernight) errors.qqqOvernight = 'Alpaca 暂无有效 QQQ 夜盘报价';
      } catch (error) { errors.qqqOvernight = error.message; }
    }
    return { markets: out, errors };
  }

  return {
    getStock,
    getCandles,
    getVxn,
    getUsdCny,
    getCnyProxyQuote,
    getCnyFundQuote,
    getOptionSnapshot,
    searchLeapCalls,
    getMarketBundle,
    parseOptionSymbol,
    toPolygonOptionSymbol
  };
}
