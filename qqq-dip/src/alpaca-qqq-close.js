import { fetchQuoteResource } from '../../shared/quote-network.js';
import { cnMarketStatus } from './cn-market-hours.js';
import { latestCompletedSession, nyParts } from './market-hours.js';

const origin = 'https://data.alpaca.markets/v2/stocks/QQQ';

export function createAlpacaQqqClose({ alpacaApiKeyId, alpacaApiSecretKey }) {
  if (!alpacaApiKeyId || !alpacaApiSecretKey) return null;
  const headers = { 'APCA-API-KEY-ID': alpacaApiKeyId, 'APCA-API-SECRET-KEY': alpacaApiSecretKey };
  const request = (route, params) => fetchQuoteResource(`${origin}/${route}?${new URLSearchParams(params)}`, {
    headers, retries: 0, timeoutMs: 5000,
    fetchImpl: (url, options) => fetch(url, { ...options, redirect: 'error' }),
  });

  return async function getAlpacaQqqClose(now = new Date()) {
    if (!cnMarketStatus(now).open) throw new Error('当前不使用 QQQ 收盘竞价');
    const expected = latestCompletedSession(now);
    const previous = latestCompletedSession(new Date(`${expected}T00:00:00Z`));
    const end = new Date(Date.parse(`${expected}T00:00:00Z`) + 86400000).toISOString();
    const [auctionData, barData] = await Promise.all([
      request('auctions', { feed: 'sip', start: `${expected}T00:00:00Z`, end }),
      request('bars', { feed: 'sip', start: `${previous}T00:00:00Z`, end, timeframe: '1Day', adjustment: 'raw' }),
    ]);
    const auctions = auctionData?.auctions?.find(row => row.d === expected)?.c || [];
    // SIP exchange Q is Nasdaq. Condition M is its official closing price.
    const auction = auctions.find(row => row.x === 'Q' && row.c === 'M');
    const at = Date.parse(auction?.t);
    const age = now.getTime() - at;
    if (!(age >= 0 && age <= 18 * 3600000)) throw new Error('QQQ 收盘竞价缺失或过旧');
    const closeTime = nyParts(new Date(at));
    // Match the existing CN equity-touch gate, including its 16:00 rule.
    if (closeTime.ymd !== expected || closeTime.minutes !== 960 || closeTime.second !== 0) {
      throw new Error('QQQ 收盘竞价时间不符合提醒规则');
    }
    const bars = barData?.bars || [];
    const findBar = date => bars.find(row => Number.isFinite(Date.parse(row.t)) && nyParts(new Date(row.t)).ymd === date);
    const bar = findBar(expected);
    const price = auction.p;
    const prevClose = findBar(previous)?.c;
    const { o: open, h: high, l: low } = bar || {};
    if (bar?.c !== price || ![price, open, high, low, prevClose].every(value => Number.isFinite(value) && value > 0)) {
      throw new Error('QQQ 收盘竞价与 SIP 日线不一致或日线不完整');
    }
    return { symbol: 'QQQ', source: 'alpaca-sip-official-close', asOf: new Date(at).toISOString(), price,
      close: price, open, high, low, prevClose, change: price - prevClose, changePercent: (price / prevClose - 1) * 100 };
  };
}
