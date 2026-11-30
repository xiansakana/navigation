const path = require('node:path');
const uid = Number(process.env.NAVIGATION_CODEX_WORKER_UID);
const gid = Number(process.env.NAVIGATION_CODEX_WORKER_GID);
const node = process.env.NAVIGATION_NODE || process.execPath;
const entry = path.join(__dirname, 'codex-worker.mjs');

module.exports = {
  apps: [{
    name: 'codex-worker',
    cwd: path.resolve(__dirname, '../qq-bot'),
    ...(uid > 0 && gid > 0 ? {
      script: '/usr/bin/setpriv', args: ['--no-new-privs', '--', node, entry], interpreter: 'none', uid, gid,
      env: {
        HOME: '/var/lib/qq-codex/home', CODEX_HOME: '/var/lib/qq-codex/home/.codex',
        NAVIGATION_CODEX_CONFIG: '/etc/navigation/codex-worker/codex.json',
        NAVIGATION_CODEX_WORKER_CONFIG: '/etc/navigation/codex-worker/worker.json'
      }
    } : { script: entry, interpreter: node }),
    kill_timeout: 30000
  }]
};
