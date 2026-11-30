import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { requestPiclistControl } from './piclist-control.js';

test('PicList control sends only the fixed operation and rejects an unsuccessful reply', async () => {
  const name = 'nav-piclist-' + randomUUID();
  const address = process.platform === 'win32' ? '\\\\.\\pipe\\' + name : path.join(tmpdir(), name + '.sock');
  const observed = [];
  const state = { Status: 'running', Running: true, Health: null };
  const server = createServer(socket => {
    socket.setEncoding('utf8');
    let request = '';
    socket.on('data', chunk => {
      request += chunk;
      if (!request.endsWith('\n')) return;
      observed.push(request);
      socket.end(JSON.stringify(request === 'inspect\n' ? state : { ok: false }));
    });
  });
  server.listen(address);
  await once(server, 'listening');
  try {
    assert.throws(() => requestPiclistControl(address, 'unrecognized'), /Invalid/);
    assert.deepEqual(await requestPiclistControl(address, 'inspect'), state);
    await assert.rejects(requestPiclistControl(address, 'restart'), /失败/);
    assert.deepEqual(observed, ['inspect\n', 'restart\n']);
  } finally {
    const closed = once(server, 'close');
    server.close();
    await closed;
  }
});
