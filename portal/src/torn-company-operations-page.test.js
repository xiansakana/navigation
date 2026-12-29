import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';

const html = `<!doctype html><div id="company-app">
  <nav id="company-tabs">
    <button type="button" data-company-tab="application">申请</button>
    <button type="button" data-company-tab="details">公司详情</button>
    <button type="button" data-company-tab="salary">扣工资</button>
    <button type="button" data-company-tab="training">员工训练</button>
    <button type="button" data-company-tab="stock">库存</button>
    <button type="button" data-company-tab="leaving">员工离职</button>
  </nav>
  <section id="company-application"></section>
  <section id="company-details" hidden></section>
  <section id="company-operations" hidden>
    <h2 id="ops-title"></h2><p id="ops-explanation"></p>
    <form id="ops-form">
      <div id="ops-watchers"></div>
      <input id="ops-enabled" type="checkbox">
      <div id="ops-thresholds"></div>
      <input id="ops-interval" type="number">
      <button id="ops-save" type="submit"></button><button id="ops-start" type="button"></button><button id="ops-stop" type="button"></button>
    </form>
    <p id="ops-status"></p><div id="ops-rows"></div><a id="ops-notification-link"></a>
    <div id="ops-history"></div>
  </section>
</div>`;

const alertRows = (kind, count) => Array.from({ length: count }, (_, index) => ({
  kind, detectedAt: 1700000000 + index, watcherLabel: 'Director',
  message: kind + ' alert ' + index, link: 'https://example.test/' + kind + '/' + index
}));

test('company operation tabs paginate their alert history independently', async () => {
  const fixture = {
    ok: true,
    config: { rules: { salary: { enabled: true, days: 3 }, training: { enabled: true, hours: 2 }, stock: { enabled: true, low: 5, high: 95 }, leaving: { enabled: true } }, intervalSeconds: 60, watcherIds: ['w'] },
    roster: [{ id: 'w', label: 'Director' }],
    state: { running: false, busy: false, rounds: 0, rows: [], error: '' },
    history: [...alertRows('salary', 23), ...alertRows('training', 12), ...alertRows('stock', 4), ...alertRows('leaving', 2)],
    permissions: { accounts: true, control: true, configure: true, kinds: { salary: { view: true, edit: true }, training: { view: true, edit: true }, stock: { view: true, edit: true }, leaving: { view: true, edit: true } } }
  };
  const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'https://test/company/#salary' });
  const w = dom.window, d = w.document;
  const until = async check => { for (let i = 0; i < 100 && !check(); i++) await new Promise(r => setTimeout(r, 10)); assert.ok(check()); };
  w.fetch = async () => ({ ok: true, json: async () => structuredClone(fixture) });
  try {
    w.eval(fs.readFileSync(new URL('../../torn-toolbox-desktop/public/company/operations.js', import.meta.url), 'utf8'));
    const history = () => d.getElementById('ops-history');
    const info = () => history().querySelector('.ops-pager-info')?.textContent;
    const articles = () => [...history().querySelectorAll('.ops-history-item')];
    const buttons = () => [...history().querySelectorAll('.ops-pager button')];
    await until(() => articles().length === 10 && d.getElementById('ops-title').textContent === '扣工资');
    assert.equal(info(), '共 23 条 · 第 1/3 页');
    assert.match(articles()[0].textContent, /salary alert 0/);
    assert.equal(buttons()[0].disabled, true); assert.equal(buttons()[1].disabled, false);
    buttons()[1].click();
    await until(() => /第 2\/3 页/.test(info() || ''));
    assert.equal(articles().length, 10); assert.match(articles()[0].textContent, /salary alert 10/);
    buttons()[1].click();
    await until(() => /第 3\/3 页/.test(info() || ''));
    assert.equal(articles().length, 3); assert.equal(buttons()[1].disabled, true);
    buttons()[0].click();
    await until(() => /第 2\/3 页/.test(info() || ''));

    d.querySelector('[data-company-tab="training"]').click();
    await until(() => d.getElementById('ops-title').textContent === '员工训练' && articles().length === 10);
    assert.equal(info(), '共 12 条 · 第 1/2 页');
    d.querySelector('[data-company-tab="stock"]').click();
    await until(() => d.getElementById('ops-title').textContent === '库存' && articles().length === 4);
    assert.equal(info(), '共 4 条 · 第 1/1 页');
    assert.equal(buttons()[0].disabled, true); assert.equal(buttons()[1].disabled, true);

    d.querySelector('[data-company-tab="salary"]').click();
    await until(() => d.getElementById('ops-title').textContent === '扣工资' && /第 2\/3 页/.test(info() || ''));
    const size = history().querySelector('.ops-pager-size select');
    size.value = '20'; size.dispatchEvent(new w.Event('change', { bubbles: true }));
    await until(() => articles().length === 20);
    assert.equal(info(), '共 23 条 · 第 1/2 页');

    d.querySelector('[data-company-tab="training"]').click();
    await until(() => d.getElementById('ops-title').textContent === '员工训练' && articles().length === 12);
    assert.equal(info(), '共 12 条 · 第 1/1 页');
    assert.equal(history().querySelector('.ops-pager-size select').value, '20');

    d.querySelector('[data-company-tab="leaving"]').click();
    await until(() => d.getElementById('ops-title').textContent === '员工离职' && articles().length === 2);
    assert.equal(d.getElementById('ops-thresholds').querySelectorAll('input').length, 0);
    assert.match(d.getElementById('ops-explanation').textContent, /has left the company/);
    assert.equal(d.getElementById('ops-notification-link').getAttribute('href'), '/notifications/#company-leaving-notifications');
    assert.equal(history().querySelector('.ops-pager-size select').value, '20');
  } finally { w.close(); }
});
