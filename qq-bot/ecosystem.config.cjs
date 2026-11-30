const path = require('node:path');
const uid = Number(process.env.NAVIGATION_QQ_BOT_UID);
const gid = Number(process.env.NAVIGATION_QQ_BOT_GID);
const scoped = uid > 0 && gid > 0;
const node = process.env.NAVIGATION_NODE || process.execPath;

module.exports = {
  apps: [{
    name: 'qq-bot',
    cwd: __dirname,
    ...(scoped ? {
      script: '/usr/bin/setpriv',
      args: ['--no-new-privs', '--', node, path.join(__dirname, 'src/server.js')],
      interpreter: 'none',
      uid,
      gid,
      env: {
        NAVIGATION_INTEGRATIONS_CONFIG: '/etc/navigation/qq-bot/integrations.json',
        NAVIGATION_CODEX_CONFIG: '/etc/navigation/qq-bot/codex.json'
      }
    } : { script: 'src/server.js', interpreter: node })
  }]
};
