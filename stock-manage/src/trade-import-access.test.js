import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import { registerTradeImportRoutes } from './trade-import-routes.js';

test('both import endpoints require import permission before processing the upload', async t => {
  const app = express();
  registerTradeImportRoutes(app, {
    requireStockPermission(req, res, feature, action) {
      assert.equal(feature, 'import');
      assert.equal(action, 'edit');
      if (req.get('x-fixture-permission') === 'import') return true;
      res.sendStatus(403);
      return false;
    }
  });
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  for (const route of ['/api/trades/import/preview', '/api/trades/import']) {
    for (const [type, body] of [['application/pdf', '%PDF-'], ['application/octet-stream', 'csv'], ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'xlsx']]) {
      const response = await fetch(base + route, {
        method: 'POST', headers: { 'content-type': type, 'x-fixture-permission': 'holding-note' }, body
      });
      assert.equal(response.status, 403);
      await response.text();
    }
    const authorized = await fetch(base + route, { method: 'POST', headers: { 'x-fixture-permission': 'import' } });
    assert.equal(authorized.status, 400);
    assert.equal((await authorized.json()).error, '空文件');
  }

  for (const route of ['/api/trades/import/preview', '/api/trades/import']) {
    const response = await fetch(base + route + '?accountId=owned&accountId=foreign', {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream', 'x-fixture-permission': 'import' },
      body: 'non-empty fixture'
    });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error, '请求参数格式无效');
  }
});
