import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCodexControl } from '../../scripts/portal-codex-control.mjs';
import { requestCodexControl } from './codex-control-socket.js';

test('Codex control rejects operations, credentials and RPC options supplied by its client', async () => {
  const options = { load() { throw new Error('Unexpected configuration access'); } };
  for (const request of [
    { operation: 'turn/start', input: {} },
    { operation: 'readSession', input: { id: '../project', cursor: '', archived: false } },
    { operation: 'listSessions', input: { cursor: '', archived: false, limit: 1000 } },
    { operation: 'usage', input: { binary: '/bin/other' } },
    { operation: 'writeDefaults', input: { version: 'v1', filePath: '/private/config.toml' } },
    { operation: 'catalog', input: {}, config: { proxyUrl: 'http://other.invalid' } }
  ]) {
    await assert.rejects(runCodexControl(request, options), /控制请求无效/);
  }
  const config = { binary: 'configured-codex' };
  const input = { model: 'model-a', effort: 'high', version: 'v1' };
  await runCodexControl({ operation: 'writeDefaults', input }, {
    load: () => config,
    writeDefaults(serverConfig, requested) {
      assert.equal(serverConfig, config);
      assert.deepEqual(requested, input);
    }
  });
});

test('the socket client reaches the one-shot process and rejects a denied operation over the wire', { timeout: 9000 }, async (t) => {
  const name = 'navigation-codex-' + randomUUID();
  const socket = process.platform === 'win32' ? '\\\\.\\pipe\\' + name : path.join(tmpdir(), name + '.sock');
  const server = createServer(connection => {
    const child = spawn(process.execPath, [fileURLToPath(new URL('../../scripts/portal-codex-control.mjs', import.meta.url))], { stdio: ['pipe', 'pipe', 'ignore'] });
    connection.pipe(child.stdin);
    child.stdout.pipe(connection);
  });
  server.listen(socket);
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  assert.deepEqual(await requestCodexControl(socket, 'health'), { ready: true });
  await assert.rejects(requestCodexControl(socket, 'turn/start'), /控制请求无效/);
});
