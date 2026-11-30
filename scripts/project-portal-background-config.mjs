import { closeSync, fchownSync, fchmodSync, mkdtempSync, openSync, renameSync, rmSync, rmdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig } from '../portal/src/config.js';
import { readPiclistConfig } from '../portal/src/piclist-admin.js';
import { projectPortalBackgroundConfig } from '../portal/src/portal-background-config.js';

const destination = '/etc/navigation/portal-background';
const { gid } = statSync(destination);
const config = projectPortalBackgroundConfig(loadConfig(), readPiclistConfig());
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
