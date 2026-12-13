// 回测计算器行情数据：创业板指(399006) 与 红利低波100(930955) 的完整日线。
// 数据源为东方财富 push2his 指数日线，带内存缓存与每日刷新，失败时回退上次成功结果。
// 东财 secid：深市指数 399006 -> 0.399006；中证指数 930955 -> 2.930955。

export const BACKTEST_SERIES = [
  { key: 'cyb', name: '创业板指', code: '399006', secid: '0.399006' },
  { key: 'hl', name: '红利低波100', code: '930955', secid: '2.930955' }
];

const KLINE_URL = 'https://push2his.eastmoney.com/api/qt/stock/kline/get';
const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 小时内直接复用，避免频繁打东财

/**
 * 解析东财 klines 字符串数组。格式：`日期,开盘,收盘,最高,最低,...`
 * 回测用的是收盘价，取第 3 个字段（index 2）。
 */
export function parseKlines(klines) {
  if (!Array.isArray(klines)) return [];
  const out = [];
  for (const line of klines) {
    if (typeof line !== 'string') continue;
    const parts = line.split(',');
    if (parts.length < 3) continue;
    const date = parts[0];
    const close = Number(parts[2]);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(close) || close <= 0) continue;
    out.push({ date, close });
  }
  // 日期升序，保证前端对齐时的顺序稳定
  out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return out;
}

/** 把两条序列按日期取交集对齐，返回 { dates, cyb, hl }。 */
export function alignSeries(cybRows, hlRows) {
  const hlMap = new Map(hlRows.map((r) => [r.date, r.close]));
  const dates = [];
  const cyb = [];
  const hl = [];
  for (const row of cybRows) {
    if (!hlMap.has(row.date)) continue;
    dates.push(row.date);
    cyb.push(Math.round(row.close * 100) / 100);
    hl.push(Math.round(hlMap.get(row.date) * 100) / 100);
  }
  return { dates, cyb, hl };
}

function klineQuery(secid, beg = '20050101') {
  const fields1 = 'f1,f2,f3,f4,f5,f6';
  const fields2 = 'f51,f52,f53,f54,f55,f56,f57';
  const params = new URLSearchParams({
    secid, fields1, fields2, klt: '101', fqt: '0', beg, end: '20500101', lmt: '100000'
  });
  return `${KLINE_URL}?${params.toString()}`;
}

async function fetchSeries(fetchJson, series) {
  const data = await fetchJson(klineQuery(series.secid), {
    'User-Agent': 'Mozilla/5.0',
    Referer: 'https://quote.eastmoney.com/'
  });
  const klines = data?.data?.klines;
  const rows = parseKlines(klines);
  if (!rows.length) throw new Error(`${series.name} 无历史数据`);
  return rows;
}

/**
 * 创建一个带缓存的回测数据加载器。
 * @param {Function} fetchJson 注入的 JSON 请求函数，便于测试替换
 * @param {Function} now 注入的时钟，便于测试
 */
export function createBacktestDataLoader(fetchJson, now = Date.now) {
  let cache = null; // { data, fetchedAt, source }
  let inflight = null;

  async function refresh() {
    const [cybRows, hlRows] = await Promise.all([
      fetchSeries(fetchJson, BACKTEST_SERIES[0]),
      fetchSeries(fetchJson, BACKTEST_SERIES[1])
    ]);
    const data = alignSeries(cybRows, hlRows);
    if (!data.dates.length) throw new Error('两序列无重叠交易日');
    cache = { data, fetchedAt: now(), source: 'eastmoney' };
    return cache.data;
  }

  /** 读取数据：缓存新鲜则直接用，否则尝试刷新；刷新失败回退旧缓存。 */
  async function getData() {
    const fresh = cache && now() - cache.fetchedAt < CACHE_TTL_MS;
    if (fresh) return { ...cache.data, fetchedAt: cache.fetchedAt, source: cache.source, cached: true };
    if (!inflight) inflight = refresh().finally(() => { inflight = null; });
    try {
      const data = await inflight;
      return { ...data, fetchedAt: cache.fetchedAt, source: cache.source, cached: false };
    } catch (error) {
      if (cache) return { ...cache.data, fetchedAt: cache.fetchedAt, source: cache.source, cached: true, stale: true };
      throw error;
    }
  }

  function stats() {
    return cache
      ? { fetchedAt: cache.fetchedAt, rows: cache.data.dates.length, first: cache.data.dates[0], last: cache.data.dates[cache.data.dates.length - 1] }
      : null;
  }

  return { getData, refresh, stats };
}
