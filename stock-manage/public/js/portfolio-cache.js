export const PORTFOLIO_CACHE_PREFIX = 'stock-portfolio-cache:v1:';
export const PORTFOLIO_CACHE_TTL = 55_000;
export const PORTFOLIO_LOCK_TTL = 15_000;

export function portfolioCacheKey(userId) {
  return userId ? `${PORTFOLIO_CACHE_PREFIX}${userId}` : '';
}

// 同一登录账号切换数据范围后必须视为不同身份，否则旧的 self 缓存会被
// admin（只读）范围命中，明细要等 TTL + 定时同步才刷新。
export function portfolioCacheIdentity(userId, scope = '') {
  if (!userId) return '';
  return scope ? `${userId}:${scope}` : `${userId}:self`;
}

export function readPortfolioCache(storage, key, query) {
  if (!storage || !key) return null;
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const entry = JSON.parse(raw);
    if (!entry || typeof entry.at !== 'number' || !entry.data) return null;
    return entry.query === (query || 'default') ? entry : null;
  } catch {
    return null;
  }
}

export function isPortfolioCacheFresh(entry, now = Date.now()) {
  return !!entry && now - entry.at <= PORTFOLIO_CACHE_TTL;
}

export function writePortfolioCache(storage, key, data, query = '', now = Date.now()) {
  if (!storage || !key || !data) return false;
  try {
    storage.setItem(key, JSON.stringify({ at: now, query: query || 'default', data }));
    return true;
  } catch {
    return false;
  }
}

export function acquirePortfolioLock(storage, key, now = Date.now()) {
  if (!storage || !key) return true;
  try {
    const lockKey = key + ':lock';
    const at = Number(storage.getItem(lockKey)) || 0;
    if (at && now - at < PORTFOLIO_LOCK_TTL) return false;
    storage.setItem(lockKey, String(now));
    return true;
  } catch {
    return true;
  }
}

export function releasePortfolioLock(storage, key) {
  if (!storage || !key) return;
  try { storage.removeItem(key + ':lock'); } catch { /* ignore */ }
}

export function prunePortfolioCache(storage, now = Date.now(), maxAge = 10 * 60_000) {
  if (!storage) return;
  try {
    for (let index = storage.length - 1; index >= 0; index--) {
      const key = storage.key(index);
      if (!key?.startsWith(PORTFOLIO_CACHE_PREFIX)) continue;
      if (key.endsWith(':lock')) {
        const at = Number(storage.getItem(key)) || 0;
        if (!at || now - at > maxAge) storage.removeItem(key);
        continue;
      }
      let entry = null;
      try { entry = JSON.parse(storage.getItem(key) || ''); } catch { /* ignore */ }
      if (!entry?.at || now - entry.at > maxAge) storage.removeItem(key);
    }
  } catch { /* ignore */ }
}
