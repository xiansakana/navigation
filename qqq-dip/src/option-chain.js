export function parseCboeCalls(data) {
  const raw = String(data?.timestamp || '');
  const asOf = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(raw)
    ? raw.replace(' ', 'T') + 'Z' : raw;
  if (!Number.isFinite(Date.parse(asOf))) throw new Error('Cboe 期权链缺少报价时间');
  return (data?.data?.options || []).flatMap((row) => {
    const match = /^QQQ(\d{2})(\d{2})(\d{2})C(\d{8})$/.exec(row.option || '');
    const bid = row.bid == null ? NaN : Number(row.bid);
    const ask = row.ask == null ? NaN : Number(row.ask);
    if (!match || !Number.isFinite(bid) || !Number.isFinite(ask) || bid < 0 || ask <= 0 || ask < bid) return [];
    return [{ ticker: 'O:' + row.option, underlying: 'QQQ',
      expiry: `20${match[1]}-${match[2]}-${match[3]}`, strike: Number(match[4]) / 1000,
      sharesPerContract: 100, bid, ask, asOf,
      volume: Number.isFinite(Number(row.volume)) ? Number(row.volume) : null,
      openInterest: Number.isFinite(Number(row.open_interest)) ? Number(row.open_interest) : null,
      source: 'cboe-delayed', delayed: true }];
  });
}

export function createCboeChainLoader(fetchJson) {
  let cache;
  let pending;
  let retryAt = 0;
  let failure;
  return async () => {
    if (cache && Date.now() - cache.at < 60000) return cache.rows;
    if (Date.now() < retryAt) throw failure;
    if (!pending) pending = (async () => {
      try {
        const rows = parseCboeCalls(await fetchJson(
          'https://cdn.cboe.com/api/global/delayed_quotes/options/QQQ.json',
          { 'User-Agent': 'Mozilla/5.0', Referer: 'https://www.cboe.com/' }));
        cache = { at: Date.now(), rows };
        return rows;
      } catch (error) {
        failure = error;
        retryAt = Date.now() + 60000;
        throw error;
      } finally { pending = null; }
    })();
    return pending;
  };
}

export function parseAlpacaOptions(data) {
  const snapshots = data?.snapshots;
  if (!snapshots || typeof snapshots !== 'object' || Array.isArray(snapshots)) {
    throw new Error('Alpaca 期权链响应格式无效');
  }
  return Object.entries(snapshots).flatMap(([rawTicker, snapshot]) => {
    const ticker = String(rawTicker).toUpperCase().replace(/^O:/, '');
    const match = /^([A-Z]+)(\d{2})(\d{2})(\d{2})([CP])(\d{8})$/.exec(ticker);
    if (!match) return [];
    const bid = Number(snapshot?.latestQuote?.bp);
    const ask = Number(snapshot?.latestQuote?.ap);
    const asOf = String(snapshot?.latestQuote?.t || '');
    if (!Number.isFinite(bid) || bid < 0 || !Number.isFinite(ask) || ask <= 0 || ask < bid
      || !Number.isFinite(Date.parse(asOf))) return [];
    return [{
      ticker: `O:${ticker}`,
      underlying: match[1],
      expiry: `20${match[2]}-${match[3]}-${match[4]}`,
      type: match[5],
      strike: Number(match[6]) / 1000,
      sharesPerContract: 100,
      bid,
      ask,
      asOf,
      volume: Number.isFinite(Number(snapshot?.dailyBar?.v)) ? Number(snapshot.dailyBar.v) : null,
      openInterest: Number.isFinite(Number(snapshot?.openInterest ?? snapshot?.open_interest))
        ? Number(snapshot.openInterest ?? snapshot.open_interest) : null,
      source: 'alpaca-indicative',
      indicative: true
    }];
  });
}

export function createAlpacaChainLoader(fetchJson) {
  const cache = new Map();
  const pending = new Map();
  return async function loadAlpacaChain({ underlying, type = 'call', strikeLow, strikeHigh, expiryGte, expiryLte }) {
    const symbol = String(underlying || '').toUpperCase();
    const contractType = type === 'put' ? 'put' : 'call';
    if (!/^[A-Z][A-Z0-9.]{0,9}$/.test(symbol)) throw new Error('Alpaca 期权标的代码无效');
    const low = Number.isFinite(Number(strikeLow)) ? Number(strikeLow) : undefined;
    const high = Number.isFinite(Number(strikeHigh)) ? Number(strikeHigh) : undefined;
    const startDate = /^\d{4}-\d{2}-\d{2}$/.test(String(expiryGte || '')) ? String(expiryGte) : undefined;
    const endDate = /^\d{4}-\d{2}-\d{2}$/.test(String(expiryLte || '')) ? String(expiryLte) : undefined;
    if ((low !== undefined && high !== undefined && low > high)
      || (startDate && endDate && startDate > endDate)) throw new Error('Alpaca 期权链筛选范围无效');
    const key = JSON.stringify([symbol, contractType, low, high, startDate, endDate]);
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < 60000) return hit.rows;
    if (pending.has(key)) return pending.get(key);
    const request = (async () => {
      const params = new URLSearchParams({ feed: 'indicative', limit: '1000', type: contractType });
      if (low !== undefined) params.set('strike_price_gte', String(low));
      if (high !== undefined) params.set('strike_price_lte', String(high));
      if (startDate) params.set('expiration_date_gte', startDate);
      if (endDate) params.set('expiration_date_lte', endDate);
      const rows = [];
      const seenTokens = new Set();
      let pageToken = '';
      for (let page = 0; page < 5; page += 1) {
        if (pageToken) params.set('page_token', pageToken);
        const url = `https://data.alpaca.markets/v1beta1/options/snapshots/${encodeURIComponent(symbol)}?${params}`;
        const data = await fetchJson(url);
        rows.push(...parseAlpacaOptions(data));
        const nextToken = String(data?.next_page_token || '');
        if (!nextToken) break;
        if (seenTokens.has(nextToken)) throw new Error('Alpaca 期权链分页令牌重复');
        seenTokens.add(nextToken);
        pageToken = nextToken;
        if (page === 4) throw new Error('Alpaca 期权链超过分页安全上限');
      }
      for (const [oldKey, value] of cache) {
        if (Date.now() - value.at >= 60000) cache.delete(oldKey);
      }
      cache.set(key, { at: Date.now(), rows });
      return rows;
    })().finally(() => pending.delete(key));
    pending.set(key, request);
    return request;
  };
}
