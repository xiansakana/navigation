import assert from 'node:assert/strict';
import test from 'node:test';
import { startAccessPortal } from './test-fixtures/access-portal.js';
import { acceptMfaChallenge, beginEnrollment, finishEnrollment, mfaChallengeCookie, readMfaChallenge, totpCode } from './portal-mfa.js';

function decodeSeed(seed) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits = [...seed].map(char => alphabet.indexOf(char).toString(2).padStart(5, '0')).join('');
  return Buffer.from(bits.match(/.{8}/g).map(byte => parseInt(byte, 2)));
}

test('TOTP matches the standard vector and an OAuth challenge is single-use', () => {
  assert.equal(totpCode(Buffer.from('12345678901234567890'), 1, 8), '94287082');
  const user = { id: 'alice' };
  const now = 1_800_000;
  const secret = 'fixture-secret';
  const seed = decodeSeed(beginEnrollment(user, 'session', secret, now));
  assert.equal(finishEnrollment(user, 'other-session', totpCode(seed, 60), secret, now), null);
  const codes = finishEnrollment(user, 'session', totpCode(seed, 60), secret, now);
  const cookie = mfaChallengeCookie(user, secret, {}, now + 1).split(';')[0].slice('portal_mfa='.length);
  const challenge = readMfaChallenge(cookie, secret, now + 2);
  assert.equal(readMfaChallenge(cookie + 'x', secret, now + 2), null);
  assert.equal(readMfaChallenge(cookie, secret, now + 300_002), null);
  assert.equal(acceptMfaChallenge(user, challenge, totpCode(seed, 60), secret, now + 2), null);
  assert.equal(acceptMfaChallenge(user, challenge, codes[0], secret, now + 2), 'recovery');
  assert.equal(acceptMfaChallenge(user, challenge, codes[1], secret, now + 2), null);
});

test('administrator enrollment revokes older cookies, requires MFA, and consumes recovery codes atomically', { timeout: 20000 }, async t => {
  const fixture = await startAccessPortal();
  t.after(fixture.cleanup);
  const admin = fixture.cookie('usr_admin');
  const security = (body, cookie = admin) => fixture.request('/api/admin/security', {
    method: body ? 'POST' : 'GET', body, headers: { Cookie: cookie }
  });
  assert.equal((await fixture.request('/api/admin/security')).status, 403);
  const start = await security({ action: 'begin', password: fixture.config.auth.password });
  assert.equal(start.status, 200);
  const seed = decodeSeed(start.data.seed);
  const code = totpCode(seed, Math.floor(Date.now() / 30_000));
  assert.equal((await security({ action: 'enable', code }, fixture.cookie('usr_admin'))).status, 401);
  const enabled = await security({ action: 'enable', code });
  assert.equal(enabled.status, 200);
  assert.equal(enabled.data.recovery.length, 8);
  assert.equal((await fixture.request('/api/me', { headers: { Cookie: admin } })).data.isGuest, true);

  const login = code => fixture.request('/api/login', { method: 'POST', headers: { Cookie: '' }, body: {
    username: fixture.config.auth.username, password: fixture.config.auth.password, code
  } });
  assert.equal((await login()).data.factorRequired, true);
  const simultaneous = await Promise.all([login(enabled.data.recovery[0]), login(enabled.data.recovery[0])]);
  assert.deepEqual(simultaneous.map(reply => reply.status).sort(), [200, 401]);
  const fresh = simultaneous.find(reply => reply.status === 200).headers.getSetCookie()[0].split(';')[0];
  const status = await security(undefined, fresh);
  assert.equal(status.data.remaining, 7);
  assert.ok(status.data.events.some(event => event.action === 'login-recovery'));
  assert.equal(JSON.stringify(status.data).includes(enabled.data.recovery[0]), false);
  assert.equal((await security({ action: 'disable', code: enabled.data.recovery[1] }, fresh)).status, 200);
  assert.equal((await fixture.request('/api/me', { headers: { Cookie: fresh } })).data.isGuest, true);
  assert.equal((await login()).status, 200);
});
