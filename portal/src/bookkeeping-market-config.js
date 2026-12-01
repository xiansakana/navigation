import fs from 'node:fs';

const stockConfig = new URL('../../stock-manage/config.json', import.meta.url);
const keys = ['finnhubApiKey', 'polygonApiKey', 'alpacaApiKeyId', 'alpacaApiSecretKey'];

export function readBookkeepingMarketConfig(file = process.env.NAVIGATION_BOOKKEEPING_MARKET_CONFIG || stockConfig) {
  let config;
  try {
    config = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Invalid stock market configuration');
  return Object.fromEntries(keys.filter(key => typeof config[key] === 'string').map(key => [key, config[key]]));
}

export function bookkeepingPolygonKey() {
  if (process.env.POLYGON_API_KEY) return process.env.POLYGON_API_KEY;
  try { return readBookkeepingMarketConfig().polygonApiKey || ''; } catch { return ''; }
}
