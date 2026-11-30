import assert from 'node:assert/strict';
import { test } from 'node:test';
import { projectQqWorkerConfig } from './project-worker-config.js';
import { projectConfig } from '../../shared/codex/codex-runner.js';
import path from 'node:path';

test('QQ Bot configuration view omits execution, Git and market credentials', () => {
  const directory = path.resolve('fixture');
  const integrations = { notifyToken: 'notify-fixture', finnhubApiKey: 'market-secret' };
  const execution = {
    enabled: true, externalExecutor: true, binary: 'root-only', proxyUrl: 'proxy-secret',
    allowedUsers: [{ userId: 'owner', qqId: '123', projects: ['fixture'], extra: 'secret' }],
    projects: { fixture: { directory, remote: 'https://secret@example.test/project', branch: 'main' } }
  };
  const config = projectQqWorkerConfig(integrations, execution);
  assert.deepEqual(config.integrations, { notifyToken: 'notify-fixture' });
  assert.deepEqual(config.codex.allowedUsers, [{ userId: 'owner', qqId: '123', projects: ['fixture'] }]);
  assert.deepEqual(projectConfig(config.codex, 'fixture'), { directory, remote: 'configured', branch: 'main' });
  assert.doesNotMatch(JSON.stringify(config), /secret|root-only/);
  assert.throws(() => projectQqWorkerConfig(integrations, { enabled: true }), /independent/);
});
