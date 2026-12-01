import assert from 'node:assert/strict';
import { readFileSync, readlinkSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const [dumpPath, node, cli] = process.argv.slice(2);
const configured = JSON.parse(readFileSync(dumpPath, 'utf8'));
const response = execFileSync(node, [cli, 'jlist'], { encoding: 'utf8' });
const restored = JSON.parse(response.slice(response.indexOf('[{')));
assert.deepEqual(restored.map(item => item.name).sort(), configured.map(item => item.name).sort());
assert.equal(new Set(configured.map(item => item.name)).size, configured.length, 'PM2 process names must be unique');

for (const stored of configured) {
  const live = restored.find(item => item.name === stored.name);
  assert.equal(live.pm2_env.status, 'online', stored.name);
  for (const field of ['pm_exec_path', 'pm_cwd', 'exec_interpreter', 'args', 'uid', 'gid', 'kill_timeout']) {
    assert.deepEqual(live.pm2_env[field], stored[field], `${stored.name}: ${field}`);
  }
  assert.equal(readlinkSync('/proc/' + live.pid + '/exe'), node, stored.name);
  const status = readFileSync('/proc/' + live.pid + '/status', 'utf8');
  const savedEnv = key => stored.env?.[key] ?? stored[key];
  const expectedUid = stored.name === 'portal' && savedEnv('NAVIGATION_PORTAL_UID') || stored.uid || 0;
  const expectedGid = stored.name === 'portal' && savedEnv('NAVIGATION_PORTAL_GID') || stored.gid || 0;
  assert.equal(Number(/^Uid:\s+\d+\s+(\d+)/m.exec(status)?.[1]), Number(expectedUid), stored.name);
  assert.equal(Number(/^Gid:\s+\d+\s+(\d+)/m.exec(status)?.[1]), Number(expectedGid), stored.name);
  if (savedEnv('NAVIGATION_MARKET_NODE')) assert.match(status, /^NoNewPrivs:\s+1$/m, stored.name);
  const env = readFileSync('/proc/' + live.pid + '/environ', 'utf8').split('\0');
  for (const key of ['NAVIGATION_POSTGRES_URL', 'NAVIGATION_POSTGRES_APP_ROLE', 'NAVIGATION_TORN_POSTGRES_RESTRICTED',
    'NAVIGATION_PORTAL_BACKGROUND_POSTGRES_ROLE', 'NAVIGATION_PORTAL_POSTGRES_ROLE', 'NAVIGATION_BLOG_MEDIA_SANDBOX']) {
    const value = savedEnv(key);
    if (value !== undefined && !env.includes(key + '=' + value)) {
      throw new Error(`${stored.name}: the saved ${key} setting was not restored`);
    }
  }
}
console.log(`${restored.length} PM2 processes match their saved runtime and service identities`);
