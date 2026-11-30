const path = require('node:path');
const uid = Number(process.env.NAVIGATION_PORTAL_BACKGROUND_UID);
const gid = Number(process.env.NAVIGATION_PORTAL_BACKGROUND_GID);
const url = process.env.NAVIGATION_POSTGRES_URL;
if (!Number.isSafeInteger(uid) || !Number.isSafeInteger(gid) || uid <= 0 || gid <= 0 ||
    !url || new URL(url).username !== 'navigation_portal_background') {
  throw new Error('Portal background requires dedicated system and database accounts');
}

const directory = path.resolve(__dirname, '../portal');
const config = '/etc/navigation/portal-background';
module.exports = {
  apps: [{
    name: 'portal-background',
    cwd: directory,
    script: '/usr/bin/setpriv',
    args: ['--no-new-privs', '--', process.env.NAVIGATION_NODE || process.execPath, path.join(directory, 'src/background.js')],
    interpreter: 'none',
    uid,
    gid,
    env: {
      PORTAL_CONFIG_PATH: config + '/portal.json',
      PICLIST_CONFIG_PATH: config + '/piclist.json',
      NAVIGATION_EXTERNAL_WORKERS: '1'
    },
    kill_timeout: 3600000
  }]
};
