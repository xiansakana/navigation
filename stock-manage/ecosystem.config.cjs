module.exports = {
  apps: [{
    name: 'stock-manage',
    cwd: __dirname,
    script: 'src/server.js',
    interpreter: process.env.STOCK_MANAGE_NODE || process.execPath,
    ...(process.env.NAVIGATION_STOCK_UID ? { uid: Number(process.env.NAVIGATION_STOCK_UID), gid: Number(process.env.NAVIGATION_STOCK_GID) } : {}),
    env: { ...require('../scripts/application-postgres-pm2.cjs'),
      NAVIGATION_STOCK_POSTGRES_ROLE: process.env.NAVIGATION_STOCK_POSTGRES_ROLE || '0', TRUST_PROXY: '1' }
  }]
};
