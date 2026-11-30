import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { requestPiclistControl } from './piclist-control.js';
import { requestPiclistConfig } from './piclist-config-client.js';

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

test('PicList configuration socket saves only the configured file and redacts credentials', { timeout: 12000 }, async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'piclist-config-test-'));
  const config = path.join(directory, 'config.json');
  const address = process.platform === 'win32' ? '\\\\.\\pipe\\nav-piclist-' + randomUUID() : path.join(directory, 'cfg.sock');
  const settings = { bucketName: 'bucket-a', region: 'region-a', endpoint: 'https://storage.invalid', urlPrefix: 'https://images.invalid' };
  await writeFile(config, JSON.stringify({ picBed: { current: 's3', s3: { ...settings, accessKeyID: 'id', secretAccessKey: 'stored-secret' } } }));
  const script = fileURLToPath(new URL('../../scripts/piclist-config-service.mjs', import.meta.url));
  const server = createServer(socket => {
    const child = spawn(process.execPath, [script], { env: { ...process.env, PICLIST_CONFIG_PATH: config, PICLIST_ENV_PATH: path.join(directory, '.env') }, stdio: ['pipe', 'pipe', 'ignore'] });
    socket.pipe(child.stdin);
    child.stdout.pipe(socket);
  });
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  server.listen(address);
  await once(server, 'listening');
  const before = await readFile(config, 'utf8');
  await assert.rejects(requestPiclistConfig(address, 'save', { ...settings, path: '/other/config.json' }), /请求无效/);
  await assert.rejects(requestPiclistConfig(address, 'save', { ...settings, endpoint: 'file:///private' }), /仅支持 HTTP\/HTTPS/);
  assert.equal(await readFile(config, 'utf8'), before);
  const changed = await requestPiclistConfig(address, 'save', { ...settings, bucketName: 'bucket-b' });
  assert.equal(changed.bucketName, 'bucket-b');
  assert.equal(changed.secretKeyConfigured, true);
  assert.equal(Object.hasOwn(changed, 'secretAccessKey'), false);
  const current = JSON.parse(await readFile(config, 'utf8')).picBed.s3;
  assert.equal(current.bucketName, 'bucket-b');
  assert.equal(current.secretAccessKey, 'stored-secret');
});
