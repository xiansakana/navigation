import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fingerprint } from './company-monitor-store.js';

const DEFAULT_HISTORY_FILE = process.env.TORN_COMPANY_HISTORY_FILE
  || fileURLToPath(new URL('../data/company-details-history.json', import.meta.url));
const POSTGRES_ID = 'company-details-history';

export function historyDate(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(date);
}

export function historyTime(date = new Date()) {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
  }).format(date);
}

function normalizeHistory(value) {
  if (!value || value.version !== 1 || !value.history || typeof value.history !== 'object') return {};
  return value.history;
}

export function buildHistoryRecord(details, previous, date = historyDate(), time = historyTime()) {
  const summary = details.summary || {};
  const previousStock = previous && Number.isFinite(Number(previous.Stock)) ? Number(previous.Stock) : summary.inStock;
  return {
    Date: date,
    Income: Math.round(details.dailyIncome || 0),
    Wages: Math.round(summary.wages || 0),
    Ad: Math.round(details.advertisingBudget || 0),
    Profit: Math.round(summary.estimatedProfit || 0),
    Effectiveness: Math.round(summary.totalEffectiveness || 0),
    Produced: Math.round((summary.inStock || 0) + (summary.soldAmount || 0) - (previousStock || 0)),
    Sold: Math.round(summary.soldAmount || 0),
    Stock: Math.round(summary.inStock || 0),
    Price: Math.round(summary.averagePrice || 0),
    Cost: Math.round(summary.stockCost || 0),
    RecordTime: time
  };
}

function sortedRecords(byDate) {
  return Object.keys(byDate).sort().map(date => byDate[date]);
}

export function recordCompanyHistory(history, watcherId, details, now = new Date()) {
  const key = fingerprint(watcherId);
  const byDate = { ...(history[key] || {}) };
  const date = historyDate(now);
  // Torn 公司日报在 UTC 18:03 左右（北京时间次日 02:03 之后）才生成；
  // 当天日报未发布前抓到的 daily_income 仍是前一天的结算值，不能写入当天。
  const reportTimes = details?.reportTimes;
  const reportTime = reportTimes && typeof reportTimes === 'object' ? reportTimes[date] : null;
  if (reportTimes && !reportTime) return { history, added: false, records: sortedRecords(byDate) };
  const existing = byDate[date];
  if (existing && (!reportTime || String(existing.RecordTime || '') >= reportTime)) {
    return { history, added: false, records: sortedRecords(byDate) };
  }
  const previous = Object.keys(byDate)
    .filter(item => item < date)
    .sort()
    .map(item => byDate[item])
    .pop();
  byDate[date] = buildHistoryRecord(details, previous, date, historyTime(now));
  return { history: { ...history, [key]: byDate }, added: true, records: sortedRecords(byDate) };
}

export function loadCompanyHistoryFile(filePath = DEFAULT_HISTORY_FILE) {
  try {
    return normalizeHistory(JSON.parse(fs.readFileSync(filePath, 'utf8')));
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw new Error('读取公司 History 失败：' + error.message);
  }
}

export function saveCompanyHistoryFile(history, filePath = DEFAULT_HISTORY_FILE) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temporaryPath = filePath + '.' + process.pid + '.tmp';
  fs.writeFileSync(temporaryPath, JSON.stringify({ version: 1, history: history || {} }, null, 2) + '\n', {
    encoding: 'utf8', mode: 0o600
  });
  fs.renameSync(temporaryPath, filePath);
}

export async function loadPostgresCompanyHistory(db) {
  const { rows: [row] } = await db.query(
    'SELECT data FROM navigation.torn_company_monitor_state WHERE id=$1', [POSTGRES_ID]
  );
  return row ? normalizeHistory(JSON.parse(row.data)) : {};
}

export async function savePostgresCompanyHistory(db, history) {
  await db.query(
    `INSERT INTO navigation.torn_company_monitor_state(id,data,updated_at) VALUES($1,$2,$3)
     ON CONFLICT(id) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at`,
    [POSTGRES_ID, JSON.stringify({ version: 1, history: history || {} }), new Date().toISOString()]
  );
}

export function createCompanyDetailsHistoryStore(db, filePath = DEFAULT_HISTORY_FILE) {
  return db
    ? { load: () => loadPostgresCompanyHistory(db), save: history => savePostgresCompanyHistory(db, history) }
    : { load: async () => loadCompanyHistoryFile(filePath), save: async history => saveCompanyHistoryFile(history, filePath) };
}

export { DEFAULT_HISTORY_FILE };
