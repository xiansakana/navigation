import fs from 'node:fs';
import path from 'node:path';

export const FX_CACHE_COOLDOWN_MS = 10 * 60 * 1000;

const CNY_QUOTE = { rate: 1, source: 'fixed', asOf: null, fetchedAt: null, stale: false };

function beijingDay(ms) {
  return new Date(ms + 8 * 3600000).toISOString().slice(0, 10);
}

function validQuote(quote) {
  return Boolean(quote) && Number.isFinite(Number(quote.rate)) && Number(quote.rate) > 0;
}

/**
 * 按北京时间自然日缓存汇率，并在上游失败时回退到最近一次成功值。
 * 缓存文件写入失败时自动降级为进程内缓存，不影响主流程。
 */
export function createFxCache({
  filePath = null,
  clock = Date.now,
  day = beijingDay,
  cooldownMs = FX_CACHE_COOLDOWN_MS,
  logger = console
} = {}) {
  let state = { quotes: {}, lastFailureAt: 0 };
  let pending = null;

  function load() {
    if (!filePath) return;
    try {
      const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (raw && typeof raw === 'object' && raw.quotes && typeof raw.quotes === 'object') {
        state = { quotes: raw.quotes, lastFailureAt: Number(raw.lastFailureAt) || 0 };
      }
    } catch { /* 首次运行或缓存损坏时从空状态开始 */ }
  }

  function save() {
    if (!filePath) return;
    try {
      const tmp = `${filePath}.${process.pid}.tmp`;
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify(state), 'utf8');
      fs.renameSync(tmp, filePath);
    } catch (error) {
      logger?.warn?.(`汇率缓存写入失败，已降级内存缓存: ${error.message}`);
    }
  }

  function quoteFor(currency, today, allowOlder = false) {
    const quote = state.quotes[currency];
    if (!validQuote(quote) || (quote.date !== today && !allowOlder)) return null;
    return { ...quote, stale: false, cached: quote.date !== today };
  }

  function withCny(quotes) {
    return { CNY: { ...CNY_QUOTE }, ...quotes };
  }

  function cachedQuotes(wanted, today, allowOlder = false) {
    const quotes = {};
    for (const currency of wanted) {
      const quote = quoteFor(currency, today, allowOlder);
      if (quote) quotes[currency] = quote;
    }
    return quotes;
  }

  function inCooldown() {
    return state.lastFailureAt > 0 && clock() - state.lastFailureAt < cooldownMs;
  }

  function fallbackOrThrow(error, wanted, today) {
    state = { ...state, lastFailureAt: clock() };
    save();
    const quotes = cachedQuotes(wanted, today, true);
    if (!wanted.every(currency => quotes[currency])) throw error;
    logger?.warn?.(`汇率上游暂不可用，回退缓存值（${wanted.join(',')}）: ${error.message}`);
    return { quotes: withCny(quotes), fresh: false, cached: true };
  }

  async function getRates(currencies, fetcher) {
    const wanted = [...new Set(currencies)].filter(c => c !== 'CNY');
    if (!wanted.length) return { quotes: withCny({}), fresh: true, cached: false };
    if (pending) {
      await pending;
      const after = cachedQuotes(wanted, day(clock()));
      if (wanted.every(currency => after[currency])) return { quotes: withCny(after), fresh: true, cached: false };
    }
    const today = day(clock());
    const current = cachedQuotes(wanted, today);
    if (wanted.every(currency => current[currency])) return { quotes: withCny(current), fresh: true, cached: false };
    if (inCooldown()) {
      const fallback = cachedQuotes(wanted, today, true);
      if (wanted.every(currency => fallback[currency])) return { quotes: withCny(fallback), fresh: false, cached: true };
    }
    pending = (async () => {
      let result;
      try { result = await fetcher(); }
      catch (error) { return fallbackOrThrow(error, wanted, today); }
      const quotes = result?.quotes || {};
      const fresh = {};
      for (const currency of wanted) {
        const quote = quotes[currency];
        if (!validQuote(quote) || quote.stale) continue;
        fresh[currency] = {
          rate: Number(quote.rate),
          source: quote.source || 'unknown',
          asOf: quote.asOf || null,
          fetchedAt: quote.fetchedAt || new Date(clock()).toISOString(),
          date: today
        };
      }
      if (!wanted.every(currency => fresh[currency])) {
        return fallbackOrThrow(new Error(`${wanted.join('/')} 汇率不可用`), wanted, today);
      }
      state = { quotes: { ...state.quotes, ...fresh }, lastFailureAt: 0 };
      save();
      return { quotes: withCny(cachedQuotes(wanted, today)), fresh: true, cached: false };
    })();
    try { return await pending; }
    finally { pending = null; }
  }

  function hasFresh(currencies) {
    const today = day(clock());
    return [...new Set(currencies)].filter(c => c !== 'CNY')
      .every(currency => validQuote(state.quotes[currency]) && state.quotes[currency].date === today);
  }

  load();
  return { getRates, hasFresh };
}
