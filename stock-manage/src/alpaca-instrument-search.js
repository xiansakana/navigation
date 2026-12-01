import { fetchQuoteResource } from '../../shared/quote-network.js';

const ASSET_PATH = '/v2/assets?status=active&asset_class=us_equity';
const CACHE_MS = 6 * 60 * 60 * 1000;
const RETRY_MS = 60 * 1000;

const nameKey = (value) => value.toUpperCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const symbolKey = (value) => value.toUpperCase().replace(/-/g, '.');

function score(asset, symbol, name) {
  if (asset.searchSymbol === symbol) return 0;
  if (name && asset.searchName === name) return 1;
  if (asset.searchSymbol.startsWith(symbol)) return 2;
  if (name && asset.searchName.startsWith(name)) return 3;
  if (name && asset.searchName.includes(name)) return 4;
  return Infinity;
}

export function createAlpacaInstrumentSearch({ alpacaApiKeyId, alpacaApiSecretKey }) {
  if (!alpacaApiKeyId || !alpacaApiSecretKey) return async () => [];

  const options = {
    headers: { 'APCA-API-KEY-ID': alpacaApiKeyId, 'APCA-API-SECRET-KEY': alpacaApiSecretKey },
    retries: 0,
    timeoutMs: 8000,
    fetchImpl: (url, options) => fetch(url, { ...options, redirect: 'error' }),
  };
  let assets = [];
  let refreshAfter = 0;
  let pending;

  async function fetchAssets() {
    try {
      return await fetchQuoteResource('https://paper-api.alpaca.markets' + ASSET_PATH, options);
    } catch (error) {
      if (!/HTTP (401|403)\b/.test(error.message)) throw error;
      return fetchQuoteResource('https://api.alpaca.markets' + ASSET_PATH, options);
    }
  }

  async function refreshAssets() {
    try {
      const data = await fetchAssets();
      const catalog = data.filter((item) => item?.status === 'active' && item.class === 'us_equity'
        && typeof item.symbol === 'string' && item.symbol && typeof item.name === 'string' && item.name)
        .map((item) => ({ symbol: item.symbol, name: item.name,
          searchSymbol: symbolKey(item.symbol), searchName: nameKey(item.name) }));
      if (!catalog.length) throw new Error('Alpaca returned an empty equities catalog');
      assets = catalog;
      refreshAfter = Date.now() + CACHE_MS;
    } catch {
      refreshAfter = Date.now() + RETRY_MS;
    } finally {
      pending = null;
    }
  }

  return async function searchAlpaca(query) {
    if (Date.now() >= refreshAfter) await (pending ||= refreshAssets());
    const symbol = symbolKey(query);
    const name = nameKey(query);
    return assets.map((asset) => ({ asset, score: score(asset, symbol, name) }))
      .filter((entry) => Number.isFinite(entry.score))
      .sort((a, b) => a.score - b.score || a.asset.symbol.localeCompare(b.asset.symbol))
      .slice(0, 12)
      .map(({ asset }) => ({ symbol: asset.symbol, name: asset.name }));
  };
}
