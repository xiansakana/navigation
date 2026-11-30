module.exports = {
  apps: [{
    name: 'qq-bot',
    cwd: __dirname,
    script: 'src/server.js',
    interpreter: process.env.NAVIGATION_NODE || process.execPath
  }]
};
