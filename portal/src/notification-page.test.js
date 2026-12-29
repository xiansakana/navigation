import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';

const read = name => fs.readFileSync(new URL('../../qq-bot/public/' + name, import.meta.url), 'utf8');
const until = async check => { for (let i = 0; i < 100 && !check(); i++) await new Promise(resolve => setTimeout(resolve, 5)); assert.ok(check()); };

test('business categories follow module hierarchy and legacy rendering preserves other notification hosts', () => {
  const dom=new JSDOM(read('index.html'),{runScripts:'outside-only',url:'https://test/notifications/'}),w=dom.window,d=w.document;
  try {
    w.byId=id=>d.getElementById(id);w.bizEscape=String;w.access={canBusinessSave:false,canBusinessTest:false};w.loadAccess=()=>new Promise(()=>{});
    w.eval(read('integrations.js'));
    const other=d.createElement('input');d.getElementById('shopping-notifications').append(other);
    w.bizRender();w.bizRender();
    for(const [id,label] of [['business-stock','抄底监控'],['business-undercut','压价助手'],['business-company','公司监听'],['chain-notifications','监控'],['users-notifications','监控'],['company-salary-notifications','公司监听'],['company-leaving-notifications','公司监听']]) assert.equal(d.getElementById(id).closest('.notification-subcategory').querySelector('h4').textContent,label);
    const ids=[...d.querySelectorAll('[id]')].map(e=>e.id);assert.equal(new Set(ids).size,ids.length);
    assert.equal(other.disabled,false);assert.equal(d.querySelectorAll('.business-card[data-source="company"]').length,1);
  } finally {w.close();}
});

test('notification channel status loads and saves when Chain controls arrive before channel config', async () => {
  const dom = new JSDOM(read('index.html'), { runScripts: 'outside-only', url: 'https://test/notifications/' });
  const w = dom.window, d = w.document; let releaseConfig; const writes = [];
  const config = {
    channels: { qq: { enabled: true }, email: { enabled: false, smtp: {} }, slack: { enabled: true } },
    napcat: { watchdog: { alertChannels: ['email'] } }, defaultTarget: {}, monitors: { tiboReset: { enabled: false, channels: ['qq'], qq: { useDefaultTarget: true, targets: [] } } }
  };
  const channels = [{ id: 'qq', enabled: true, ready: true }, { id: 'email', enabled: false, ready: false }, { id: 'slack', enabled: true, ready: false }];
  const response = data => ({ ok: true, status: 200, json: async () => data });
  w.fetch = async (url, options = {}) => {
    if (url === '/api/me') return response({ permissions: ['*'] });
    if (url === 'api/status') return response({ ok: true, channels, tiboEnabled: false });
    if (url === '/api/torn-chain/notifications') return response({ ok: true, settings: { qq: { enabled: true }, slack: { enabled: true }, targets: [] }, permissions: { save: true, test: true } });
    if (url === 'api/monitors/tibo-reset') return response({ ok: true, status: null });
    if (url === 'api/monitors/qq-login') return response({ ok: true, status: { online: false, lastCheckedAt: '2026-10-26T11:00:00Z', alertChannels: [{ id: 'email', ready: true }] }, bookkeeping: { connected: true } });
    if (url === 'api/config' && options.method === 'PUT') { writes.push(JSON.parse(options.body)); return response({ ok: true, config, channels }); }
    if (url === 'api/config') return new Promise(resolve => { releaseConfig = () => resolve(response({ ok: true, config, channels })); });
    throw new Error('Unexpected request: ' + url);
  };
  try {
    w.eval(read('qq-targets.js')); w.eval(read('app.js')); w.eval(read('chain-notifications.js'));
    await until(() => !d.getElementById('chain-notifications').hidden && typeof releaseConfig === 'function');
    releaseConfig();
    await until(() => d.getElementById('summary').textContent.includes('1 / 2'));
    await until(() => !d.getElementById('save').disabled);
    assert.equal(d.querySelector('.channel-card[data-channel="qq"] .status-text').textContent, '配置已就绪');
    assert.equal(d.querySelector('.channel-card[data-channel="email"] .status-text').textContent, '已停用');
    assert.equal(d.querySelector('.channel-card[data-channel="slack"] .status-text').textContent, '配置不完整');
    await until(() => d.getElementById('qq-login-status').textContent.includes('QQ 账号离线'));
    assert.match(d.getElementById('qq-login-status').textContent, /不代表 QQ 在线/);
    assert.match(d.getElementById('qq-alert-status').textContent, /邮件已接入/);
    assert.ok(!d.getElementById('qq-alert-status').textContent.includes('Slack'));
    assert.equal(d.getElementById('alert-channel-email').checked, true);
    assert.equal(d.getElementById('alert-channel-slack').checked, false);
    assert.ok(!d.getElementById('toast').textContent.includes('加载失败'));
    assert.ok(d.querySelector('#chain-notifications input[type="checkbox"]').checked);
    d.getElementById('save').click(); await until(() => d.getElementById('save-state').textContent === '渠道配置已保存');
    assert.equal(writes.length, 1);
    assert.deepEqual(writes[0].napcat.watchdog.alertChannels, ['email']);
    assert.ok(!d.getElementById('toast').textContent.includes('null'));
    assert.ok(d.querySelector('#chain-notifications input[type="checkbox"]').checked);
  } finally { w.close(); }
});

test('Vue shell template exposes QQ offline alert channel controls', () => {
  const template = fs.readFileSync(new URL('../../qq-bot/public/vue/App.vue', import.meta.url), 'utf8');
  assert.match(template, /id="alert-channel-email"/);
  assert.match(template, /id="alert-channel-slack"/);
});

test('notification viewers load status without requesting configuration', async () => {
  const dom = new JSDOM(read('index.html'), { runScripts: 'outside-only', url: 'https://test/notifications/' });
  const w = dom.window;
  const requested = [];
  w.fetch = async url => {
    requested.push(url);
    return { ok: true, json: async () => url === '/api/me'
      ? { permissions: ['service:notifications:view'] }
      : { ok: true, channels: [], tiboEnabled: true } };
  };
  try {
    w.eval(read('app.js'));
    w.eval(read('integrations.js'));
    await until(() => w.document.getElementById('notification-monitor-status').textContent.includes('已启用'));
    assert.ok(!requested.includes('api/config'));
    assert.ok(!requested.includes('api/integrations'));
    assert.ok([...w.document.querySelectorAll('[data-notification-config]')].every(section => section.classList.contains('hidden')));
  } finally { w.close(); }
});
