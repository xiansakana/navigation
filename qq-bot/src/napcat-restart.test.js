import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { requestNapcatRestartSocket } from './napcat-restart.js';

test('NapCat recovery sends only the requested fixed operation and verifies the reply', async () => {
  const name = 'nav-napcat-' + randomUUID();
  const address = process.platform === 'win32' ? '\\\\.\\pipe\\' + name : path.join(tmpdir(), name + '.sock');
  const observed = [];
  const server = createServer({ allowHalfOpen: true }, socket => {
    socket.setEncoding('utf8');
    let request = '';
    socket.on('data', chunk => {
      request += chunk;
      if (!request.endsWith('\n')) return;
      observed.push(request);
      socket.end(request === 'status\n' ? 'OK\n' : 'ERROR\n');
    });
  });
  server.listen(address);
  await once(server, 'listening');
  try {
    assert.throws(() => requestNapcatRestartSocket(address, 'stop'), /Invalid/);
    await requestNapcatRestartSocket(address, 'status');
    await assert.rejects(requestNapcatRestartSocket(address, 'restart'), /failed/);
    assert.deepEqual(observed, ['status\n', 'restart\n']);
  } finally {
    const closed = once(server, 'close');
    server.close();
    await closed;
  }
});
