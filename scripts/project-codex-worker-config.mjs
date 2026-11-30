import { openSync, closeSync, writeFileSync, renameSync, rmSync, fchownSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { loadConfig } from '../qq-bot/src/config.js';

const directory = '/etc/navigation/codex-worker';
const gid = Number(execFileSync('/usr/bin/id', ['-g', 'navigation-codex-worker'], { encoding: 'utf8' }).trim());
if (!Number.isInteger(gid) || gid <= 0) throw new Error('Invalid Codex service group');
const { codex, channels, napcat } = loadConfig();
for (const [name, value] of Object.entries({
  'codex.json': codex,
  'worker.json': { napcat, channels: { qq: { enabled: channels.qq.enabled }, email: channels.email } }
})) {
  const file = `${directory}/${name}`;
  const temporary = file + '.' + randomUUID();
  const fd = openSync(temporary, 'wx', 0o640);
  try {
    try { fchownSync(fd, 0, gid); writeFileSync(fd, JSON.stringify(value) + '\n', 'utf8'); }
    finally { closeSync(fd); }
    renameSync(temporary, file);
  } finally { rmSync(temporary, { force:true }); }
}
