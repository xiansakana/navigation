let stockQuotes = {};
try { stockQuotes = require('../stock-manage/config.json'); }
catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; }

const fallback = Object.fromEntries([
  ['ALPACA_API_KEY_ID', stockQuotes.alpacaApiKeyId],
  ['ALPACA_API_SECRET_KEY', stockQuotes.alpacaApiSecretKey],
  ['ALPACA_OVERNIGHT_FEED', stockQuotes.alpacaOvernightFeed]
].filter(([key, value]) => !process.env[key] && typeof value === 'string' && value));

module.exports = {
  apps: [{
    name: 'qqq-dip', cwd: __dirname, script: 'src/server.js',
    interpreter: process.env.NAVIGATION_NODE || process.execPath,
    uid: Number(process.env.NAVIGATION_QQQ_UID), gid: Number(process.env.NAVIGATION_QQQ_GID),
    env: { ...fallback, ...require('../scripts/application-postgres-pm2.cjs'),
      NAVIGATION_QQQ_DIP_POSTGRES_ROLE: process.env.NAVIGATION_QQQ_DIP_POSTGRES_ROLE || '0',
      NAVIGATION_REQUIRE_PORTAL_PROXY: '1', TRUST_PROXY: '1' }
  }]
};
