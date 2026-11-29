import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import test from 'node:test';
import { startAccessPortal } from './test-fixtures/access-portal.js';

test('logout revokes the browser session without ending another login', { timeout: 20000 }, async t => {
  const fixture = await startAccessPortal();
  t.after(fixture.cleanup);
  const login = async password => {
    const response = await fixture.request('/api/login', {
      method: 'POST', body: { username: fixture.a.username, password }, headers: { Cookie: '' }
    });
    assert.equal(response.status, 200);
    return response.headers.get('set-cookie').split(';')[0];
  };
  const requestWithCookie = (pathname, cookie, method = 'GET') =>
    fixture.request(pathname, { method, headers: { Cookie: cookie } });
  const first = await login('local-fixture-password');
  const second = await login('local-fixture-password');
  assert.notEqual(first, second);
  assert.equal((await requestWithCookie('/api/me', first)).data.userId, fixture.a.id);

  const logout = await requestWithCookie('/api/logout', first, 'POST');
  assert.equal(logout.status, 200);
  assert.match(logout.headers.get('set-cookie'), /Max-Age=0/);
  assert.equal((await requestWithCookie('/api/me', first)).data.isGuest, true);
  const loginPage = await requestWithCookie('/login/', first);
  assert.equal(loginPage.status, 200);
  assert.match(loginPage.headers.get('content-security-policy'), /frame-ancestors 'self'/);
  assert.equal(loginPage.headers.get('x-frame-options'), 'SAMEORIGIN');
  assert.equal((await requestWithCookie('/api/me', second)).data.userId, fixture.a.id);
  assert.equal((await requestWithCookie('/api/logout', first, 'POST')).status, 200);

  const oldPayload = fixture.a.id + ':' + (Date.now() + 30 * 86400000);
  const signature = createHmac('sha256', fixture.config.auth.sessionSecret).update(oldPayload).digest('hex');
  const legacy = 'portal_session=' + encodeURIComponent(oldPayload + '.' + signature);
  assert.equal((await requestWithCookie('/api/me', legacy)).data.userId, fixture.a.id);
  assert.equal((await requestWithCookie('/api/logout', legacy, 'POST')).status, 200);
  assert.equal((await requestWithCookie('/api/me', legacy)).data.isGuest, true);

  const reset = await fixture.request('/api/admin/users', { uid: 'usr_admin', method: 'POST', body: {
    id: fixture.a.id, username: fixture.a.username, roleIds: fixture.a.roleIds, password: 'new-local-fixture-password'
  } });
  assert.equal(reset.status, 200);
  assert.equal((await requestWithCookie('/api/me', second)).data.isGuest, true);
  const newSession = await login('new-local-fixture-password');
  assert.equal((await requestWithCookie('/api/me', newSession)).data.userId, fixture.a.id);
});
