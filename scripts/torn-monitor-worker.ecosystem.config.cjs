const path = require('node:path');

const uid = Number(process.env.NAVIGATION_TORN_UID);
const gid = Number(process.env.NAVIGATION_TORN_GID);
const databaseUrl = process.env.NAVIGATION_POSTGRES_URL;
if (!Number.isSafeInteger(uid) || !Number.isSafeInteger(gid) || uid <= 0 || gid <= 0) {
  throw new Error('Torn monitor worker requires a dedicated service account');
}
if (!databaseUrl || new URL(databaseUrl).username !== 'navigation_torn_worker' || !process.env.NAVIGATION_POSTGRES_DATABASE) {
  throw new Error('Torn monitor worker requires its scoped PostgreSQL connection');
}
const databaseAliases = Object.keys(process.env)
  .filter(name => /^NAVIGATION_.+_POSTGRES_URL$/.test(name))
  .map(name => [name, databaseUrl]);

module.exports = {
  apps: [{
    name: 'torn-monitor-worker',
    cwd: path.resolve(__dirname, '..'),
    script: path.join(__dirname, 'torn-monitor-worker.mjs'),
    interpreter: process.env.NAVIGATION_NODE || process.execPath,
    uid,
    gid,
    env: {
      ...Object.fromEntries(databaseAliases),
      NAVIGATION_DATABASE_ENGINE: 'postgres',
      NAVIGATION_POSTGRES_DATABASE: process.env.NAVIGATION_POSTGRES_DATABASE,
      NAVIGATION_POSTGRES_URL: databaseUrl,
      NAVIGATION_TORN_POSTGRES_RESTRICTED: '1',
      PORTAL_CONFIG_PATH: '/etc/navigation/torn-worker/portal.json',
      NAVIGATION_INTEGRATIONS_CONFIG: '/etc/navigation/torn-worker/integrations.json'
    },
    kill_timeout: 35000
  }]
};
