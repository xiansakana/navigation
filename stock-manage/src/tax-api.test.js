import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

async function freePort() {
  const listener = net.createServer();
  await new Promise((resolve) => listener.listen(0, '127.0.0.1', resolve));
  const port = listener.address().port;
  await new Promise((resolve) => listener.close(resolve));
  return port;
}

test('tax report API requires tax permission and isolates each user account scope', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'stock-tax-api-'));
  const port = await freePort();
  const dbPath = path.join(directory, 'db.sqlite');
  fs.writeFileSync(path.join(directory, 'config.json'), JSON.stringify({
    server: { host: '127.0.0.1', port },
    dbPath,
    dataFile: path.join(directory, 'empty.json')
  }));
  const server = fileURLToPath(new URL('./server.js', import.meta.url));
  const child = spawn(process.execPath, [server], {
    cwd: directory,
    env: { ...process.env, NAVIGATION_DB_PATH: dbPath },
    stdio: 'ignore'
  });
  const base = `http://127.0.0.1:${port}/api`;
  const permissions = (userId, perms) => ({
    'x-portal-user-id': userId,
    'x-portal-permissions': Buffer.from(JSON.stringify(perms)).toString('base64url'),
    'Content-Type': 'application/json'
  });
  const call = (url, userId, perms, method = 'GET', body) => fetch(base + url, {
    method,
    headers: perms === null ? {} : permissions(userId, perms),
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  try {
    let ready = false;
    for (let i = 0; i < 100; i++) {
      try {
        if ((await fetch(base + '/health')).ok) { ready = true; break; }
      } catch { /* startup */ }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(ready);

    assert.equal((await call('/tax/report', '', null)).status, 401);
    assert.equal((await call('/tax/report', 'a', [])).status, 403);

    const created = await call('/accounts', 'a', ['*'], 'POST', { name: '美股券商', currency: 'USD', baselineCash: 1000 });
    assert.equal(created.status, 200);
    const accountId = (await created.json()).id;
    assert.ok(accountId);

    const tradeSpecs = [
      { type: 'buy', symbol: 'AAPL', name: 'Apple', shares: 10, price: 100, commission: 1, trade_date: '2026-01-05T15:00:00+08:00', account_id: accountId },
      { type: 'sell', symbol: 'AAPL', name: 'Apple', shares: 10, price: 120, commission: 1, trade_date: '2026-03-01T15:00:00+08:00', account_id: accountId },
      { type: 'other', symbol: 'AAPL', name: 'Apple', other_category: '股息', total_amount: 50, commission: 0, trade_date: '2026-04-01T15:00:00+08:00', account_id: accountId }
    ];
    for (const spec of tradeSpecs) {
      const response = await call('/trades', 'a', ['*'], 'POST', spec);
      assert.equal(response.status, 200);
    }

    const taxOnly = ['service:stock-manage:tax:view'];
    const reportResponse = await call('/tax/report?year=2026', 'a', taxOnly);
    assert.equal(reportResponse.status, 200);
    const report = await reportResponse.json();
    assert.equal(report.selection.year, '2026');
    assert.deepEqual(report.selection.accountIds, [accountId]);
    assert.equal(report.options.accounts.length, 1);
    assert.equal(report.regions.length, 1);
    assert.equal(report.regions[0].key, 'US');
    const us = report.regions[0];
    assert.equal(us.categories.find((item) => item.key === 'capitalGain').net, 1425.6);
    assert.equal(us.categories.find((item) => item.key === 'dividend').net, 360);
    assert.equal(us.totals.netAfterOffset, 1785.6);
    assert.equal(us.totals.estimatedTax, 357.12);
    assert.equal(us.totals.estimatedTaxPayable, 357.12);

    const dividendOnly = await (await call('/tax/report?year=2026&categories=dividend', 'a', taxOnly)).json();
    assert.deepEqual(dividendOnly.summary.byCategory.map((item) => item.key), ['dividend']);
    assert.equal(dividendOnly.summary.totals.netAfterOffset, 360);
    assert.equal(dividendOnly.summary.totals.estimatedTax, 72);

    const manual = await (await call('/tax/report?year=2026&rateMode=filing&filingMonth=2027-03&usdCnyRate=7.1&hkdCnyRate=0.9', 'a', taxOnly)).json();
    assert.equal(manual.options.rates.mode, 'filing');
    assert.equal(manual.options.rates.filingMonth, '2027-03');
    assert.equal(manual.options.rates.rateDate, '2027-02-28');
    assert.equal(manual.options.rates.usdCnyRate, 7.1);
    assert.equal(manual.options.rates.hkdCnyRate, 0.9);
    assert.equal(manual.options.rates.rateSource, 'manual');
    assert.equal(manual.summary.totals.netAfterOffset, 1760.8);

    assert.equal((await call('/tax/report?year=2026&rateMode=filing&filingMonth=bad', 'a', taxOnly)).status, 400);
    assert.equal((await call('/tax/report?year=2026&rateMode=filing&filingMonth=2099-03', 'a', taxOnly)).status, 400);
    assert.equal((await call('/tax/report?year=2026&rateMode=filing&filingMonth=2027-03&usdCnyRate=abc&hkdCnyRate=0.9', 'a', taxOnly)).status, 400);
    assert.equal((await call('/tax/report?year=2026&rateMode=unknown', 'a', taxOnly)).status, 400);

    assert.equal((await call('/tax/report?accounts=missing', 'a', taxOnly)).status, 400);
    assert.equal((await call('/tax/report?accounts=', 'a', taxOnly)).status, 400);
    assert.equal((await call('/tax/report?categories=unknown', 'a', taxOnly)).status, 400);
    assert.equal((await call('/tax/report?year=bad', 'a', taxOnly)).status, 400);

    const otherUser = await (await call('/tax/report', 'b', ['*'])).json();
    assert.equal(otherUser.options.accounts.length, 0);
    assert.equal(otherUser.regions.length, 0);
    const stolen = await call(`/tax/report?accounts=${accountId}`, 'b', ['*']);
    assert.equal(stolen.status, 400);
    assert.match((await stolen.json()).error, /账户不存在/);
  } finally {
    child.kill();
    await new Promise((resolve) => child.once('exit', resolve));
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
