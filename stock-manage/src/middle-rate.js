const CFETS_HISTORY_URL = 'https://www.chinamoney.com.cn/ags/ms/cm-u-bk-ccpr/CcprHisNew';
const CACHE_TTL_MS = 12 * 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 10 * 1000;
const FETCH_ATTEMPTS = 2;
const cache = new Map();

function parseFilingMonth(filingMonth) {
  const raw = String(filingMonth || '').trim();
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(raw)) throw new Error('请选择有效的申报月份');
  const [yearPart, monthPart] = raw.split('-').map(Number);
  if (yearPart < 2019 || yearPart > 2200) throw new Error('请选择有效的申报月份');
  const previousMonth = new Date(Date.UTC(yearPart, monthPart - 2, 1));
  const previousYear = previousMonth.getUTCFullYear();
  const previousMonthNumber = previousMonth.getUTCMonth() + 1;
  const lastDay = new Date(Date.UTC(previousYear, previousMonthNumber, 0)).getUTCDate();
  const prefix = `${previousYear}-${String(previousMonthNumber).padStart(2, '0')}`;
  return {
    filingMonth: raw,
    startDate: `${prefix}-01`,
    endDate: `${prefix}-${String(lastDay).padStart(2, '0')}`
  };
}

export function filingMonthRateRange(filingMonth) {
  return parseFilingMonth(filingMonth);
}

function shanghaiToday(now = new Date()) {
  const shifted = new Date(now.getTime() + 8 * 60 * 60 * 1000);
  return shifted.toISOString().slice(0, 10);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function pickValue(record, currency, headerIndex) {
  const values = Array.isArray(record?.values) ? record.values : [];
  const raw = values.length === 1 ? values[0] : headerIndex >= 0 ? values[headerIndex] : values[0];
  const value = Number(String(raw ?? '').replace(/,/g, '').trim());
  return Number.isFinite(value) && value > 0 ? value : null;
}

async function fetchCurrencyRate(currency, startDate, endDate, fetchImpl) {
  const url = new URL(CFETS_HISTORY_URL);
  url.searchParams.set('startDate', startDate);
  url.searchParams.set('endDate', endDate);
  url.searchParams.set('currency', currency);
  url.searchParams.set('pageNum', '1');
  url.searchParams.set('pageSize', '50');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetchImpl(url.toString(), {
      method: 'GET',
      headers: {
        Accept: 'application/json, text/plain, */*',
        Referer: 'https://www.chinamoney.com.cn/chinese/bkccpr/',
        Origin: 'https://www.chinamoney.com.cn',
        'X-Requested-With': 'XMLHttpRequest',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36'
      },
      signal: controller.signal
    });
    if (!response.ok) throw new Error(`外汇交易中心接口返回 HTTP ${response.status}`);
    const payload = await response.json();
    const records = Array.isArray(payload?.records) ? payload.records : [];
    const headerIndex = Array.isArray(payload?.data?.head) ? payload.data.head.indexOf(currency) : -1;
    const candidates = records
      .filter((record) => typeof record?.date === 'string' && record.date >= startDate && record.date <= endDate)
      .map((record) => ({ date: record.date, rate: pickValue(record, currency, headerIndex) }))
      .filter((record) => record.rate != null)
      .sort((a, b) => b.date.localeCompare(a.date));
    if (!candidates.length) throw new Error(`未获取到 ${currency} 在 ${startDate} 至 ${endDate} 的中间价`);
    return candidates[0];
  } finally {
    clearTimeout(timer);
  }
}

async function fetchCurrencyRateWithRetry(currency, startDate, endDate, fetchImpl) {
  let lastError = null;
  for (let attempt = 1; attempt <= FETCH_ATTEMPTS; attempt += 1) {
    try {
      return await fetchCurrencyRate(currency, startDate, endDate, fetchImpl);
    } catch (error) {
      lastError = error;
      if (attempt < FETCH_ATTEMPTS) await sleep(300 * attempt);
    }
  }
  throw lastError || new Error('请求失败');
}

export function clearMiddleRateCache() {
  cache.clear();
}

export async function fetchFilingMonthMiddleRates(filingMonth, options = {}) {
  const { fetchImpl = globalThis.fetch, now = new Date(), useCache = true } = options;
  const range = parseFilingMonth(filingMonth);
  const today = shanghaiToday(now);
  if (range.endDate > today) {
    throw new Error(`所选申报月份 ${range.filingMonth} 的上一月尚未结束，暂时无法获取完整的人民币汇率中间价`);
  }
  if (useCache) {
    const cached = cache.get(range.filingMonth);
    if (cached && cached.expiresAt > Date.now()) return cached.value;
  }
  if (typeof fetchImpl !== 'function') throw new Error('当前运行环境不支持自动获取汇率中间价');
  let usdRate;
  let hkdRate;
  try {
    [usdRate, hkdRate] = await Promise.all([
      fetchCurrencyRateWithRetry('USD/CNY', range.startDate, range.endDate, fetchImpl),
      fetchCurrencyRateWithRetry('HKD/CNY', range.startDate, range.endDate, fetchImpl)
    ]);
  } catch (error) {
    const wrapped = new Error(`自动获取 ${range.filingMonth} 申报对应的上一月人民币汇率中间价失败：${error?.message || '网络异常'}`);
    wrapped.code = 'MIDDLE_RATE_FETCH_FAILED';
    throw wrapped;
  }
  const value = {
    usdCnyRate: usdRate.rate,
    hkdCnyRate: hkdRate.rate,
    rateDate: usdRate.date >= hkdRate.date ? usdRate.date : hkdRate.date,
    requestedDate: range.endDate,
    source: 'cfets'
  };
  if (useCache) cache.set(range.filingMonth, { expiresAt: Date.now() + CACHE_TTL_MS, value });
  return value;
}