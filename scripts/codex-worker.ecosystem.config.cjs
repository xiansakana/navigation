const path = require('node:path');

module.exports = {
  apps: [{
    name: 'codex-worker',
    cwd: path.resolve(__dirname, '../qq-bot'),
    script: path.join(__dirname, 'codex-worker.mjs'),
    interpreter: process.env.NAVIGATION_NODE || process.execPath,
    kill_timeout: 30000
  }]
};
