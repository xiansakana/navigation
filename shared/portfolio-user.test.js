import assert from 'node:assert/strict';
import test from 'node:test';
import { createPortfolioIdentityMiddleware, currentPortfolioUserId, portfolioProxyHeader } from './portfolio-user.js';

test('internal portfolio middleware requires the configured proxy key and explicit permissions', () => {
  const key = 'a'.repeat(64);
  const middleware = createPortfolioIdentityMiddleware(key);
  const identity = { 'x-portal-user-id': 'fixture-user', 'x-portal-permissions': 'W10' };
  function request(headers) {
    let result;
    const res = { status(code) { result = code; return this; }, json() {}, setHeader() {} };
    middleware({ path: '/api/portfolio', headers }, res, () => { result = currentPortfolioUserId(); });
    return result;
  }
  assert.equal(request(identity), 401);
  assert.equal(request({ ...identity, [portfolioProxyHeader]: 'b'.repeat(64) }), 401);
  assert.equal(request({ 'x-portal-user-id': 'fixture-user', [portfolioProxyHeader]: key }), 401);
  assert.equal(request({ ...identity, [portfolioProxyHeader]: key }), 'fixture-user');
  assert.equal(currentPortfolioUserId(), undefined);
});
