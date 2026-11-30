import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { readCodexCatalogSocket } from './codex-catalog-socket.js';

test('QQ model catalog socket reads model options without sending a command', async () => {
  const name = 'nav-qq-catalog-' + randomUUID();
  const address = process.platform === 'win32' ? '\\\\.\\pipe\\' + name : path.join(tmpdir(), name + '.sock');
  const catalog = { models: [{ id: 'fixture', efforts: ['medium'] }], defaults: { model: 'fixture', effort: 'medium' } };
  let response = JSON.stringify({ ...catalog, version: 'private' });
  let requests = 0;
  const server = createServer(socket => {
    socket.on('data', () => { requests++; });
    socket.end(response);
  });
  server.listen(address);
  await once(server, 'listening');
  try {
    assert.deepEqual(await readCodexCatalogSocket(address), catalog);
    response = '{"models":[]}';
    await assert.rejects(readCodexCatalogSocket(address), /模型列表/);
    assert.equal(requests, 0);
  } finally {
    const closed = once(server, 'close');
    server.close();
    await closed;
  }
});
