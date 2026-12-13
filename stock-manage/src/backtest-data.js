// 回测计算器行情数据：创业板指(399006) 与 红利低波100(930955) 的完整日线。
// 数据源：
//   399006（创业板指，深交所）-> 腾讯 web.ifzq.gtimg.cn 日线（一次可取全区间）
//   930955（红利低波100，中证指数）-> 中证指数官网 csindex index-perf（分年拉取，单次跨度约 2 年上限）
// 带内存缓存与每日刷新；任一源失败时回退上次成功结果，全部失败才抛错。

import { mergeByDate } from './backtest-series-store.js';

export const BACKTEST_SERIES = [
  { key: 'cyb', name: '创业板指', code: '399006', source: 'tencent' },
  { key: 'hl', name: '红利低波100', code: '930955', source: 'csindex' }
];

const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const TENCENT_URL = 'https://web.ifzq.gtimg.cn/appstock/app/fqkline/get';
const CSINDEX_URL = 'https://www.csindex.com.cn/csindex-home/perf/index-perf';
const UA = { 'User-Agent': 'Mozilla/5.0' };

/** 把 `YYYYMMDD` 规范成 `YYYY-MM-DD`。 */
function ymdDot(raw) {
  const s = String(raw || '');
  return /^\d{8}$/.test(s) ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : '';
}

/** 解析腾讯 day 数组：["日期",开,收,高,低,量]，取收盘价 index 2。 */
export function parseTencentDays(days) {
  if (!Array.isArray(days)) return [];
  const out = [];
  for (const row of days) {
    if (!Array.isArray(row) || row.length < 3) continue;
    const date = ymdDot(String(row[0] || '').replace(/-/g, ''));
    const close = Number(row[2]);
    if (!date || !Number.isFinite(close) || close <= 0) continue;
    out.push({ date, close });
  }
  return dedupeSort(out);
}

/** 解析中证官网 index-perf 的 data 数组：{tradeDate:"20261201", close}。 */
export function parseCsindexRows(rows) {
  if (!Array.isArray(rows)) return [];
  const out = [];
  for (const item of rows) {
    if (!item || typeof item !== 'object') continue;
    const date = ymdDot(item.tradeDate);
    const close = Number(item.close);
    if (!date || !Number.isFinite(close) || close <= 0) continue;
    out.push({ date, close });
  }
  return dedupeSort(out);
}

function dedupeSort(rows) {
  const map = new Map();
  for (const r of rows) map.set(r.date, r.close);
  return [...map.keys()].sort().map((date) => ({ date, close: map.get(date) }));
}

/** 两条序列按日期取交集对齐，返回 { dates, cyb, hl }，收盘价保留两位小数。 */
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

// 腾讯：一次拉全区间。实测 lmt=2000 可用、3000 起返回空；2019 至今约 1900 个交易日，取 2000 足够。
// 注意：param 的逗号不能被编码成 %2C，腾讯不接受，必须原样拼接。
function tencentQuery(code, start, end) {
  return `${TENCENT_URL}?param=sz${code},day,${start},${end},2000,qfq`;
}

// 中证官网：按年分段，规避单次跨度上限（约 2 年）
function csindexYearQueries(code, fromYear, toYear) {
  const urls = [];
  for (let y = fromYear; y <= toYear; y++) {
    const params = new URLSearchParams({
      indexCode: code, startDate: `${y}0101`, endDate: `${y}1231`, pageNum: '1', pageSize: '1000'
    });
    urls.push(`${CSINDEX_URL}?${params.toString()}`);
  }
  return urls;
}

async function fetchCyb(fetchJson, start, end) {
  const data = await fetchJson(tencentQuery('399006', start, end), UA);
  const days = data?.data?.sz399006?.day || data?.data?.sz399006?.qfqday || [];
  const rows = parseTencentDays(days);
  if (!rows.length) throw new Error('创业板指无历史数据');
  return rows;
}

// 中证官网有频率限制，连续快速请求会 403：按年串行 + 间隔，单年失败重试一次。
async function fetchHl(fetchJson, fromYear, toYear, sleep = (ms) => new Promise((r) => setTimeout(r, ms))) {
  const headers = { ...UA, Referer: 'https://www.csindex.com.cn/', Accept: 'application/json' };
  let rows = [];
  for (const url of csindexYearQueries('930955', fromYear, toYear)) {
    let got = null;
    for (let attempt = 0; attempt < 2 && !got; attempt++) {
      try { got = await fetchJson(url, headers); }
      catch { await sleep(800); }
    }
    if (got?.data?.length) rows = rows.concat(parseCsindexRows(got.data));
    await sleep(350); // 每年之间留间隔，规避 403
  }
  if (!rows.length) throw new Error('红利低波100无历史数据');
  return dedupeSort(rows);
}

/**
 * 创建回测数据加载器：优先读本地持久化文件（store），缺失或过期时拉取并落库。
 * @param {Function} fetchJson 注入的 JSON 请求函数 (url, headers) => data
 * @param {Function} now 注入时钟，便于测试
 * @param {Object} deps store（可选，createBacktestSeriesStore 实例）、seedSeries（可选，内嵌兜底数据）、range
 */
export function createBacktestDataLoader(fetchJson, now = Date.now, deps = {}) {
  const {
    // 创业板指 2010-06 发布，两个指数的交集最早到 2010-06-02
    store = null, seedSeries = null, range = { fromYear: 2010, start: '2010-06-02' },
    sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
    logger = null
  } = deps;
  let inflight = null;

  async function fullFetch() {
    const toYear = new Date(now()).getUTCFullYear();
    const end = `${toYear}-12-31`;
    const [cybRows, hlRows] = await Promise.all([
      fetchCyb(fetchJson, range.start, end),
      fetchHl(fetchJson, range.fromYear, toYear, sleep)
    ]);
    const data = alignSeries(cybRows, hlRows);
    if (!data.dates.length) throw new Error('两序列无重叠交易日');
    return data;
  }

  // 增量：只拉现有最后日期之后的交易日（从最后日期所在年份开始，省请求）
  async function incrementalFetch(afterDate) {
    const toYear = new Date(now()).getUTCFullYear();
    const startYear = Number(String(afterDate).slice(0, 4)) || range.fromYear;
    const [cybRows, hlRows] = await Promise.all([
      fetchCyb(fetchJson, afterDate, `${toYear}-12-31`),
      fetchHl(fetchJson, startYear, toYear, sleep)
    ]);
    const data = alignSeries(cybRows, hlRows);
    return { dates: data.dates.filter((d) => d > afterDate), cyb: [], hl: [], _full: data };
  }

  async function getData() {
    // 1) 优先读本地持久化
    const local = store?.load?.();
    if (local && local.dates.length) {
      // TTL 基准取「最近一次检查时间」，其次才是数据写入时间：
      // 否则周末/盘中没新数据时 updatedAt 不变，age 永远超阈值，每轮检查都会真发请求。
      const age = now() - Date.parse(local.lastCheckedAt || local.updatedAt || 0);
      if (age < CACHE_TTL_MS) {
        return { dates: local.dates, cyb: local.cyb, hl: local.hl, source: local.source || 'local-cache', updatedAt: local.updatedAt, cached: true };
      }
      // 过期：在后台尝试增量更新，失败不影响本次返回
      if (!inflight) {
        inflight = (async () => {
          const last = local.dates[local.dates.length - 1];
          const part = (await incrementalFetch(last))._full;
          const merged = mergeByDate(local, part);
          if (merged.dates.length > local.dates.length) {
            store.mergeIn(merged, { source: 'incremental' });
            logger?.info?.(`[backtest] 增量更新成功：新增 ${merged.dates.length - local.dates.length} 个交易日，最新 ${merged.dates[merged.dates.length - 1]}`);
          } else {
            store.markChecked?.();
            logger?.info?.(`[backtest] 增量检查完成：无新交易日（最新仍为 ${last}）`);
          }
        })()
          .catch((error) => {
            // 失败也要推进检查时间，避免每轮都重试把数据源打到限流
            store.markChecked?.();
            logger?.warn?.(`[backtest] 增量更新失败：${error?.message || error}（继续使用本地数据，最新 ${local.dates[local.dates.length - 1]}）`);
          })
          .finally(() => { inflight = null; });
      }
      return { dates: local.dates, cyb: local.cyb, hl: local.hl, source: local.source || 'local-cache', updatedAt: local.updatedAt, cached: true };
    }

    // 2) 本地无数据：全量拉取并落库；失败回退内嵌种子
    if (!inflight) {
      inflight = (async () => {
        const data = await fullFetch();
        if (store) store.mergeIn(data, { source: 'full-fetch' });
        return data;
      })().finally(() => { inflight = null; });
    }
    try {
      const data = await inflight;
      return { ...data, source: 'full-fetch', cached: false };
    } catch (error) {
      if (seedSeries && seedSeries.dates?.length) {
        if (store) store.seedIfEmpty(seedSeries, { source: 'embedded-seed' });
        return { ...seedSeries, source: 'embedded-seed', cached: true, stale: true };
      }
      throw error;
    }
  }

  async function refresh() {
    const data = await fullFetch();
    if (store) store.mergeIn(data, { source: 'manual-refresh' });
    return data;
  }

  function stats() {
    return store?.stat?.() || null;
  }

  return { getData, refresh, stats, fullFetch };
}
