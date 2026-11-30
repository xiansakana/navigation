module.exports = {
  apps: [{
    name: 'portal',
    cwd: __dirname,
    script: 'src/server.js',
    interpreter: process.env.NAVIGATION_NODE || process.execPath
  }]
};
