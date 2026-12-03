import assert from 'node:assert/strict';
import test from 'node:test';
import { parseCookies } from './auth.js';
import { parseCookies as parseDesktopCookies } from '../../torn-toolbox-desktop/src/server-common.js';

test('Portal and Torn desktop cookie maps do not interpret prototype property names', () => {
  const portalCookies = parseCookies({ headers: { cookie: '__proto__=polluted; constructor=ignored; portal_session=ok' } });
  const desktopCookies = parseDesktopCookies({ headers: { cookie: '__proto__=polluted; constructor=ignored; admin=ok; malformed=%ZZ' } });
  for (const cookies of [portalCookies, desktopCookies]) {
    assert.equal(Object.getPrototypeOf(cookies), Object.prototype);
    assert.equal(cookies.__proto__, 'polluted');
    assert.equal({}.polluted, undefined);
  }
  assert.equal(portalCookies.portal_session, 'ok');
  assert.equal(desktopCookies.admin, 'ok');
  assert.equal(desktopCookies.malformed, '%ZZ');
});
