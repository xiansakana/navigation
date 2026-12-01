const node = process.env.STOCK_MANAGE_NODE || process.execPath;
const scoped = Boolean(process.env.NAVIGATION_STOCK_UID);

module.exports = {
  apps: [{
    name: 'stock-manage',
    cwd: __dirname,
    script: 'src/server.js',
    interpreter: scoped ? require.resolve('../shared/navigation-market-node') : node,
    ...(scoped ? { uid: Number(process.env.NAVIGATION_STOCK_UID), gid: Number(process.env.NAVIGATION_STOCK_GID) } : {}),
    env: { ...require('../scripts/application-postgres-pm2.cjs'),
      ...(scoped ? { NAVIGATION_MARKET_NODE: node } : {}),
      NAVIGATION_STOCK_POSTGRES_ROLE: process.env.NAVIGATION_STOCK_POSTGRES_ROLE || '0', TRUST_PROXY: '1' }
  }]
};
