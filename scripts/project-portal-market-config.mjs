import { closeSync, fchownSync, fchmodSync, mkdtempSync, openSync, renameSync, rmSync, rmdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readBookkeepingMarketConfig } from '../portal/src/bookkeeping-market-config.js';

const destination = '/etc/navigation/portal-market';
const { gid } = statSync(destination);
let config;
try {
  config = readBookkeepingMarketConfig('/opt/navigation/stock-manage/config.json');
} catch {
  // Preserve the existing provider fallback without copying malformed source data.
  console.error('Stock market configuration is unreadable or invalid.');
  config = null;
}
const stage = mkdtempSync(join(destination, '.stage-'));
const temporary = join(stage, 'market.json');
try {
  const fd = openSync(temporary, 'wx', 0o600);
  try {
    writeFileSync(fd, JSON.stringify(config) + '\n');
    fchownSync(fd, 0, gid);
    fchmodSync(fd, 0o640);
  } finally { closeSync(fd); }
  renameSync(temporary, join(destination, 'market.json'));
} finally {
  rmSync(temporary, { force: true });
  rmdirSync(stage);
}
