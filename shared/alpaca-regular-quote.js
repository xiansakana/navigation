import { fetchQuoteResource } from './quote-network.js';

const easternTime = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

function sessionTime(date) {
  const parts = Object.fromEntries(easternTime.formatToParts(date).map(({ type, value }) => [type, value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, minute: Number(parts.hour) * 60 + Number(parts.minute) };
}

export function createAlpacaRegularQuote({ alpacaApiKeyId, alpacaApiSecretKey }) {
  if (!alpacaApiKeyId || !alpacaApiSecretKey) return null;
  const headers = { 'APCA-API-KEY-ID': alpacaApiKeyId, 'APCA-API-SECRET-KEY': alpacaApiSecretKey };
  return async function getAlpacaRegularQuote(symbol, now = new Date()) {
    const session = sessionTime(now);
    if (session.minute < 570 || session.minute >= 960) throw new Error('Alpaca 常规时段报价不可用');
    const url = `https://data.alpaca.markets/v2/stocks/${encodeURIComponent(symbol)}/snapshot?feed=iex`;
    const snapshot = await fetchQuoteResource(url, { headers, retries: 0, timeoutMs: 5000,
      fetchImpl: (url, options) => fetch(url, { ...options, redirect: 'error' }) });
    const { latestTrade, dailyBar, prevDailyBar } = snapshot || {};
    const at = Date.parse(latestTrade?.t);
    const dailyAt = Date.parse(dailyBar?.t);
    const age = now.getTime() - at;
    if (!(age >= 0 && age <= 120000) || !Number.isFinite(dailyAt)) throw new Error('Alpaca 报价缺失或过旧');
    const trade = sessionTime(new Date(at));
    if (trade.date !== session.date || trade.minute < 570 || trade.minute >= 960
      || sessionTime(new Date(dailyAt)).date !== session.date) throw new Error('Alpaca 报价不属于当前交易时段');
    const { p: price } = latestTrade;
    const { o: open, h: high, l: low } = dailyBar;
    const prevClose = prevDailyBar?.c;
    if (![price, open, high, low, prevClose].every(value => Number.isFinite(value) && value > 0)) {
      throw new Error('Alpaca 报价或前收盘价无效');
    }
    return { symbol, name: symbol, currency: 'USD', source: 'alpaca-iex', asOf: new Date(at).toISOString(),
      regularSessionDate: session.date, price, close: price, open, high, low, prevClose,
      change: price - prevClose, changePercent: (price / prevClose - 1) * 100 };
  };
}
