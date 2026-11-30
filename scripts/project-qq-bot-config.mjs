import { closeSync, fchownSync, fchmodSync, mkdtempSync, openSync, renameSync, rmSync, rmdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { codexConfig, integrationConfig } from '../shared/runtime-config.js';
import { projectQqWorkerConfig } from '../qq-bot/src/project-worker-config.js';

const destination = '/etc/navigation/qq-bot';
const { gid } = statSync(destination);
const config = projectQqWorkerConfig(integrationConfig(), codexConfig());
const stage = mkdtempSync(join(destination, '.stage-'));
try {
  for (const [name, data] of Object.entries(config)) {
    const temporary = join(stage, name + '.json');
    const fd = openSync(temporary, 'wx', 0o600);
    try {
      writeFileSync(fd, JSON.stringify(data) + '\n');
      fchownSync(fd, 0, gid);
      fchmodSync(fd, 0o640);
    } finally { closeSync(fd); }
    renameSync(temporary, join(destination, name + '.json'));
  }
} finally {
  for (const name of Object.keys(config)) rmSync(join(stage, name + '.json'), { force: true });
  rmdirSync(stage);
}
