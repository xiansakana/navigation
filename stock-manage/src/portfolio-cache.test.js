import test from 'node:test';
import assert from 'node:assert/strict';
import {
  acquirePortfolioLock, isPortfolioCacheFresh, PORTFOLIO_CACHE_PREFIX,
  portfolioCacheIdentity, portfolioCacheKey, prunePortfolioCache, readPortfolioCache,
  releasePortfolioLock, writePortfolioCache
} from '../public/js/portfolio-cache.js';

class MemoryStorage {
  constructor() { this.entries = new Map(); }
  get length() { return this.entries.size; }
  key(index) { return [...this.entries.keys()][index] ?? null; }
  getItem(key) { return this.entries.has(key) ? this.entries.get(key) : null; }
  setItem(key, value) { this.entries.set(key, String(value)); }
  removeItem(key) { this.entries.delete(key); }
}

test('portfolio cache is scoped to user and query and expires after 55 seconds', () => {
  const storage = new MemoryStorage();
  const key = portfolioCacheKey('usr_admin');
  assert.ok(key.startsWith(PORTFOLIO_CACHE_PREFIX));
  assert.notEqual(key, portfolioCacheKey('usr_other'));
  assert.equal(portfolioCacheKey(''), '');
  writePortfolioCache(storage, key, { ok: true }, '?accountId=a', 1000);
  const entry = readPortfolioCache(storage, key, '?accountId=a');
  assert.deepEqual(entry.data, { ok: true });
  assert.equal(readPortfolioCache(storage, key, ''), null);
  assert.equal(isPortfolioCacheFresh(entry, 56_000), true);
  assert.equal(isPortfolioCacheFresh(entry, 56_001), false);
  storage.setItem(key, '{broken');
  assert.equal(readPortfolioCache(storage, key, '?accountId=a'), null);
});

test('portfolio cache identity separates data scopes of the same login user', () => {
  const self = portfolioCacheIdentity('usr_guest', 'self');
  const admin = portfolioCacheIdentity('usr_guest', 'user:admin');
  assert.equal(self, 'usr_guest:self');
  assert.notEqual(self, admin);
  const storage = new MemoryStorage();
  writePortfolioCache(storage, portfolioCacheKey(self), { owner: 'guest' }, '', 1000);
  assert.equal(readPortfolioCache(storage, portfolioCacheKey(admin), ''), null);
  assert.deepEqual(readPortfolioCache(storage, portfolioCacheKey(self), '')?.data, { owner: 'guest' });
  assert.equal(portfolioCacheIdentity('', 'user:admin'), '');
  assert.equal(portfolioCacheKey(portfolioCacheIdentity('', 'user:admin')), '');
});

test('portfolio fetch lock dedupes tabs and expires so a crashed tab cannot block forever', () => {
  const storage = new MemoryStorage();
  const key = portfolioCacheKey('usr_admin');
  assert.equal(acquirePortfolioLock(storage, key, 1000), true);
  assert.equal(acquirePortfolioLock(storage, key, 11_000), false);
  assert.equal(acquirePortfolioLock(storage, key, 17_000), true);
  releasePortfolioLock(storage, key);
  assert.equal(acquirePortfolioLock(storage, key, 18_000), true);
});

test('pruning removes stale portfolio caches and locks without touching unrelated storage', () => {
  const storage = new MemoryStorage();
  const fresh = portfolioCacheKey('u1');
  const stale = portfolioCacheKey('u2');
  writePortfolioCache(storage, fresh, { n: 1 }, '', 180_000);
  writePortfolioCache(storage, stale, { n: 2 }, '', 1000);
  acquirePortfolioLock(storage, stale, 1000);
  storage.setItem('unrelated', 'keep');
  prunePortfolioCache(storage, 200_000, 60_000);
  assert.notEqual(storage.getItem(fresh), null);
  assert.equal(storage.getItem(stale), null);
  assert.equal(storage.getItem(stale + ':lock'), null);
  assert.equal(storage.getItem('unrelated'), 'keep');
});
