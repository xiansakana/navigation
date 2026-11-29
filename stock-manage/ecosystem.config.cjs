module.exports = {
  apps: [{
    name: 'stock-manage',
    cwd: __dirname,
    script: 'src/server.js',
    interpreter: process.env.STOCK_MANAGE_NODE || process.execPath,
    env: { TRUST_PROXY: '1' }
  }]
};
