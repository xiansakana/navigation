import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const read = file => readFileSync(new URL(file, root), 'utf8');

test('public notification examples leave service credentials unset', () => {
  const bot = JSON.parse(read('qq-bot/config.example.json'));
  const torn = JSON.parse(read('torn-toolbox-desktop/config.example.json'));
  assert.ok(bot.server.notifyToken === '', 'QQ Bot notification token must be blank in the example');
  assert.ok(bot.napcat.accessToken === '', 'NapCat token must be blank in the example');
  assert.ok(torn.notify.qq.token === '', 'Torn notification token must be blank in the example');
  assert.ok(torn.server.adminToken === '', 'Torn admin token must be blank in the example');

  const headers = [...read('qq-bot/README.md').matchAll(/Authorization:\s*Bearer\s+([^"\s]+)/gi)];
  assert.ok(headers.length > 0 && headers.every(match => match[1] === '%QQ_NOTIFY_TOKEN%'),
    'QQ Bot authorization examples must reference the local environment variable');
});
