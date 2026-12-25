import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const script = readFileSync(new URL('../public/navbar-dropdown.js', import.meta.url), 'utf8');

function setup(permissions = ['*']) {
  const dom = new JSDOM('<header class="navbar"><div class="navbar-inner"><a class="navbar-brand" href="/">服务导航</a><div class="navbar-actions"></div></div></header>', {
    url: 'https://saoyu.fun/', runScripts: 'outside-only'
  });
  const { window } = dom;
  window.matchMedia = () => ({ matches: false });
  window.portalPage = {
    services: async () => ({ ok: true, services: [
      { serviceId: 'stock-manage', title: '股票管理', path: '/stock-manage/' },
      { serviceId: 'torn-toolbox', title: 'Torn 工具箱', path: '/torn-toolbox/' },
      { serviceId: 'bookkeeping', title: '记账', path: '/bookkeeping/' }
    ] }),
    user: async () => ({ ok: true, permissions })
  };
  window.eval(script);
  return { dom, window };
}

const pointer = (window, type) => {
  const event = new window.Event(type, { bubbles: true });
  event.pointerType = 'mouse';
  return event;
};

const settle = () => new Promise(resolve => setTimeout(resolve, 20));

test('home dropdown reveals permission-filtered submenus on hover and keeps parent links', async () => {
  const { dom, window } = setup();
  await settle();
  const doc = window.document;
  const toggle = doc.querySelector('.portal-nav-toggle');
  assert.ok(toggle);
  toggle.dispatchEvent(pointer(window, 'pointerenter'));
  const panel = doc.querySelector('.portal-nav-menu');
  assert.ok(panel);
  const stockRow = doc.querySelector('.portal-nav-submenu-item');
  assert.ok(stockRow);
  assert.equal(stockRow.querySelector('a').textContent, '股票管理');
  assert.equal(stockRow.querySelector('a').getAttribute('href'), 'https://saoyu.fun/stock-manage/');
  const subToggle = stockRow.querySelector('.portal-nav-submenu-toggle');
  assert.ok(subToggle);
  stockRow.dispatchEvent(pointer(window, 'pointerenter'));
  const flyout = doc.querySelector('.portal-nav-submenu');
  assert.ok(flyout);
  assert.deepEqual([...flyout.querySelectorAll('a')].map(a => a.textContent), ['持仓', '抄底监控', '量化分析']);
  assert.equal(subToggle.getAttribute('aria-expanded'), 'true');

  const billingRow = [...doc.querySelectorAll('.portal-nav-submenu-item')].find(row => row.querySelector('a').textContent === '记账');
  assert.equal(billingRow, undefined);
  flyout.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(doc.querySelector('.portal-nav-submenu'), null);
  assert.ok(doc.querySelector('.portal-nav-menu'));
  dom.window.close();
});

test('submenu only exposes entries permitted for the current user', async () => {
  const { dom, window } = setup(['service:stock-manage:view', 'service:qqq-dip:view']);
  await settle();
  const doc = window.document;
  doc.querySelector('.portal-nav-toggle').dispatchEvent(pointer(window, 'pointerenter'));
  const stockRow = doc.querySelector('.portal-nav-submenu-item');
  stockRow.querySelector('.portal-nav-submenu-toggle').click();
  const flyout = doc.querySelector('.portal-nav-submenu');
  assert.deepEqual([...flyout.querySelectorAll('a')].map(a => a.textContent), ['持仓', '抄底监控']);
  dom.window.close();
});

test('slow pointer travel across the trigger-to-panel gap does not close the dropdown', async () => {
  const { dom, window } = setup();
  await settle();
  const doc = window.document;
  const toggle = doc.querySelector('.portal-nav-toggle');
  toggle.dispatchEvent(pointer(window, 'pointerenter'));
  assert.ok(doc.querySelector('.portal-nav-menu'));
  toggle.dispatchEvent(pointer(window, 'pointerleave'));
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.ok(doc.querySelector('.portal-nav-menu'), 'panel should survive a slow 250ms crossing');
  const panel = doc.querySelector('.portal-nav-menu');
  panel.dispatchEvent(pointer(window, 'pointerenter'));
  const stockRow = doc.querySelector('.portal-nav-submenu-item');
  stockRow.dispatchEvent(pointer(window, 'pointerenter'));
  assert.ok(doc.querySelector('.portal-nav-submenu'));
  panel.dispatchEvent(pointer(window, 'pointerleave'));
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.ok(doc.querySelector('.portal-nav-submenu'), 'flyout should survive a slow 250ms crossing');
  doc.querySelector('.portal-nav-submenu').dispatchEvent(pointer(window, 'pointerleave'));
  await new Promise(resolve => setTimeout(resolve, 550));
  assert.equal(doc.querySelector('.portal-nav-menu'), null);
  dom.window.close();
});

test('synthetic resize from skeleton finish repositions instead of closing the menu', async () => {
  const { dom, window } = setup();
  await settle();
  const doc = window.document;
  doc.querySelector('.portal-nav-toggle').dispatchEvent(pointer(window, 'pointerenter'));
  const stockRow = doc.querySelector('.portal-nav-submenu-item');
  stockRow.dispatchEvent(pointer(window, 'pointerenter'));
  assert.ok(doc.querySelector('.portal-nav-submenu'));
  window.dispatchEvent(new window.Event('resize'));
  assert.ok(doc.querySelector('.portal-nav-menu'), 'primary dropdown survives resize');
  assert.ok(doc.querySelector('.portal-nav-submenu'), 'flyout survives resize');
  dom.window.close();
});
