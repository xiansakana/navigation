const path = require('node:path');

const uid = Number(process.env.NAVIGATION_TORN_UID);
const gid = Number(process.env.NAVIGATION_TORN_GID);
if (!Number.isSafeInteger(uid) || !Number.isSafeInteger(gid) || uid <= 0 || gid <= 0) {
  throw new Error('Torn monitor worker requires a dedicated service account');
}

module.exports = {
  apps: [{
    name: 'torn-monitor-worker',
    cwd: path.resolve(__dirname, '..'),
    script: path.join(__dirname, 'torn-monitor-worker.mjs'),
    interpreter: process.execPath,
    uid,
    gid,
    env: {
      PORTAL_CONFIG_PATH: '/etc/navigation/torn-worker/portal.json',
      NAVIGATION_INTEGRATIONS_CONFIG: '/etc/navigation/torn-worker/integrations.json'
    },
    kill_timeout: 35000
  }]
};
