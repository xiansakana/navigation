import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const source = readFileSync(new URL('../public/portal-user-menu.js', import.meta.url), 'utf8');
const until = async (check) => {
  for (let i = 0; i < 100 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(check());
};

function domWithNav(legacy) {
  const legacyHtml = legacy ? '<span class="navbar-user">欢迎</span>' : '';
  return new JSDOM('<!doctype html><html><head></head><body><header class="navbar"><div class="navbar-inner">'
    + '<div class="navbar-actions">' + legacyHtml + '</div></div></header></body></html>',
  { url: 'https://test.notifications/', runScripts: 'outside-only' });
}

test('navbar shows the signed-in user and posts logout', async () => {
  const dom = domWithNav(true);
  const w = dom.window;
  const requests = [];
  const redirects = [];
  w.portalUserMenuRedirect = (url) => redirects.push(url);
  w.portalPage = { user: async () => ({ ok: true, username: '程杰', userId: 'usr_admin', canAdmin: true }) };
  w.fetch = async (url, options) => {
    requests.push({ url, options });
    return { ok: true, json: async () => ({ ok: true }) };
  };
  w.alert = () => assert.fail('unexpected alert');
  try {
    w.eval(source);
    await until(() => !!w.document.querySelector('[data-portal-user-menu]'));
    const menu = w.document.querySelector('[data-portal-user-menu]');
    assert.match(menu.textContent, /程杰/);
    assert.match(menu.textContent, /管理员/);
    assert.ok(menu.querySelector('.navbar-logout-btn'));
    assert.ok(w.document.querySelector('.navbar-user').classList.contains('portal-user-legacy'));
    menu.querySelector('.navbar-logout-btn').click();
    await until(() => redirects.length === 1);
    assert.equal(requests.find((request) => request.url === '/api/logout').options.method, 'POST');
    assert.equal(redirects[0], '/login/');
  } finally { w.close(); }
});

test('guest pages still show a user label and logout control', async () => {
  const dom = domWithNav(false);
  const w = dom.window;
  w.portalPage = { user: async () => ({ ok: true, isGuest: true, username: 'guest' }) };
  w.fetch = async () => ({ ok: true, json: async () => ({ ok: true }) });
  try {
    w.eval(source);
    await until(() => !!w.document.querySelector('[data-portal-user-menu]'));
    const menu = w.document.querySelector('[data-portal-user-menu]');
    assert.match(menu.textContent, /访客/);
    assert.ok(menu.querySelector('.navbar-logout-btn'));
    assert.ok(w.document.getElementById('portal-user-menu-style'));
  } finally { w.close(); }
});

test('a failed user lookup does not leave a broken navbar control', async () => {
  const dom = domWithNav(false);
  const w = dom.window;
  w.portalPage = { user: async () => { throw new Error('请先登录'); } };
  try {
    w.eval(source);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(w.document.querySelector('[data-portal-user-menu]'), null);
  } finally { w.close(); }
});
