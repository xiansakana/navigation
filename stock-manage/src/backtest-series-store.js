// 回测序列本地持久化：把创业板指/红利低波100 日线落到 data/ 目录的 JSON 文件。
// 目的：外部行情源会限流/封 IP/临时不可用，落库后接口读本地文件，稳定且快；
// 每日只做增量更新（补齐现有最后日期之后的新交易日），避免频繁全量拉取。
import fs from 'node:fs';
import path from 'node:path';

/** 按日期合并 base 与 incoming，incoming 覆盖同日，返回升序三数组。 */
export function mergeByDate(base, incoming) {
  const map = new Map();
  if (base) {
    for (let i = 0; i < base.dates.length; i++) map.set(base.dates[i], { cyb: base.cyb[i], hl: base.hl[i] });
  }
  if (incoming) {
    for (let i = 0; i < incoming.dates.length; i++) map.set(incoming.dates[i], { cyb: incoming.cyb[i], hl: incoming.hl[i] });
  }
  const dates = [...map.keys()].sort();
  return { dates, cyb: dates.map((d) => map.get(d).cyb), hl: dates.map((d) => map.get(d).hl) };
}

/** 只保留 date > afterDate 的切片。 */
export function tailSince(series, afterDate) {
  if (!series || !series.dates.length) return { dates: [], cyb: [], hl: [] };
  const idx = series.dates.findIndex((d) => d > afterDate);
  if (idx < 0) return { dates: [], cyb: [], hl: [] };
  return { dates: series.dates.slice(idx), cyb: series.cyb.slice(idx), hl: series.hl.slice(idx) };
}

/**
 * 文件型回测序列存储。
 * @param {string} filePath data/backtest-series.json 的绝对路径
 */
export function createBacktestSeriesStore(filePath) {
  function load() {
    try {
      const raw = fs.readFileSync(filePath, 'utf8');
      const data = JSON.parse(raw);
      if (Array.isArray(data?.dates) && data.dates.length && Array.isArray(data.cyb) && Array.isArray(data.hl)) {
        return data;
      }
    } catch { /* 文件不存在或损坏 -> 回退内存 */ }
    return memory;
  }

  // 内存兜底：目录不可写时至少在同一进程内保留数据，不阻断页面。
  let memory = null;

  function save(series, meta = {}) {
    const payload = {
      dates: series.dates,
      cyb: series.cyb,
      hl: series.hl,
      updatedAt: new Date().toISOString(),
      ...meta
    };
    memory = payload;
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      const tmp = filePath + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(payload), 'utf8');
      fs.renameSync(tmp, filePath); // 原子替换，避免读到半截文件
    } catch { /* 目录不可写时降级为内存缓存，不抛错 */ }
    return payload;
  }

  /** 用种子数据初始化（仅在还没有任何数据时）。 */
  function seedIfEmpty(seedSeries, meta = {}) {
    const existing = load();
    if (existing) return existing;
    return save(seedSeries, { seeded: true, ...meta });
  }

  /** 把新数据合并进已存序列并落盘。 */
  function mergeIn(incoming, meta = {}) {
    const existing = load();
    const merged = mergeByDate(existing, incoming);
    return save(merged, meta);
  }

  /**
   * 只刷新「最近一次检查时间」，不动数据与 source。
   * 用途：本轮增量没拉到新交易日（周末/盘中/数据源未发布）时也必须推进 TTL 基准，
   * 否则 age 永远超阈值，定时器每轮都真的发请求，容易触发数据源限流。
   */
  function markChecked(at = new Date().toISOString()) {
    const existing = load() || memory;
    if (!existing) return null;
    // 显式带回原 updatedAt：save() 默认会把它写成 now，那样 updatedAt 就变成了
    // 「检查时间」，再也看不出数据是哪天真正写入的。
    return save(existing, {
      source: existing.source,
      updatedAt: existing.updatedAt,
      lastCheckedAt: at
    });
  }

  function stat() {
    const data = load() || memory;
    if (!data) return null;
    return {
      rows: data.dates.length,
      first: data.dates[0],
      last: data.dates[data.dates.length - 1],
      updatedAt: data.updatedAt || null,
      source: data.source || null
    };
  }

  return { load, save, seedIfEmpty, mergeIn, markChecked, stat, filePath };
}
