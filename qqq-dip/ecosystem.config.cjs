let stockQuotes = {};
try { stockQuotes = require('../stock-manage/config.json'); }
catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; }

const fallback = Object.fromEntries([
  ['ALPACA_API_KEY_ID', stockQuotes.alpacaApiKeyId],
  ['ALPACA_API_SECRET_KEY', stockQuotes.alpacaApiSecretKey],
  ['ALPACA_OVERNIGHT_FEED', stockQuotes.alpacaOvernightFeed]
].filter(([key, value]) => !process.env[key] && typeof value === 'string' && value));

const node = process.env.NAVIGATION_NODE || process.execPath;
const scoped = Boolean(process.env.NAVIGATION_QQQ_UID);

module.exports = {
  apps: [{
    name: 'qqq-dip', cwd: __dirname, script: 'src/server.js',
    interpreter: scoped ? require.resolve('../shared/navigation-market-node') : node,
    ...(scoped ? { uid: Number(process.env.NAVIGATION_QQQ_UID), gid: Number(process.env.NAVIGATION_QQQ_GID) } : {}),
    env: { ...fallback, ...require('../scripts/application-postgres-pm2.cjs'),
      ...(scoped ? { NAVIGATION_MARKET_NODE: node } : {}),
      NAVIGATION_QQQ_DIP_POSTGRES_ROLE: process.env.NAVIGATION_QQQ_DIP_POSTGRES_ROLE || '0',
      NAVIGATION_REQUIRE_PORTAL_PROXY: '1', TRUST_PROXY: '1' }
  }]
};
