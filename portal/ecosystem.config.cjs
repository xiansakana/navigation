const path = require('node:path');
const uid = process.env.NAVIGATION_PORTAL_UID;
const gid = process.env.NAVIGATION_PORTAL_GID;
const scoped = /^[1-9]\d*$/.test(uid) && /^[1-9]\d*$/.test(gid);
const node = process.env.NAVIGATION_NODE || process.execPath;

module.exports = {
  apps: [{
    name: 'portal',
    cwd: __dirname,
    ...(scoped ? {
      script: '/usr/bin/bash',
      interpreter: 'none',
      args: [path.join(__dirname, '../scripts/launch-portal-account.sh')]
    } : { script: 'src/server.js', interpreter: node })
  }]
};
