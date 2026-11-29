import { AsyncLocalStorage } from 'node:async_hooks';
import { timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';

const context = new AsyncLocalStorage();
export function requirePortfolioUserId(userId) {
  if (typeof userId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(userId)) throw new Error('股票数据需要明确的用户身份');
  return userId;
}
export const currentPortfolioUserId = () => context.getStore();
export const runWithPortfolioUser = (userId, operation) => context.run(requirePortfolioUserId(userId), operation);
export function portfolioCliUserId(argv = process.argv) {
  const index = argv.indexOf('--user-id');
  if (index < 0) throw new Error('必须显式指定 --user-id');
  return requirePortfolioUserId(argv[index + 1]);
}

export const portfolioProxyHeader = 'x-navigation-portfolio-key';
export const portfolioProxyKeyPath = new URL('../data/portal-portfolio.key', import.meta.url);

export function readPortfolioProxyKey() {
  let key = '';
  try { key = readFileSync(portfolioProxyKeyPath, 'utf8').trim(); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  if ((key || process.env.NAVIGATION_REQUIRE_PORTAL_PROXY === '1') && !/^[a-f0-9]{64}$/.test(key)) {
    throw new Error('Portal 股票代理凭据未配置或格式无效');
  }
  return key;
}

export function createPortfolioIdentityMiddleware(key = readPortfolioProxyKey()) {
  const expected = Buffer.from(key);
  return (req, res, next) => {
    if (!req.path.startsWith('/api/') || req.path === '/api/health') return next();
    const deny = () => res.status(401).json({ error: '请通过导航门户登录后访问股票数据' });
    if (expected.length) {
      const provided = Buffer.from(String(req.headers[portfolioProxyHeader] || ''));
      if (provided.length !== expected.length || !timingSafeEqual(provided, expected) || !req.headers['x-portal-permissions']) return deny();
    }
    const userId = req.headers['x-portal-user-id'];
    try { requirePortfolioUserId(userId); } catch { return deny(); }
    res.setHeader('Cache-Control', 'private, no-store');
    return runWithPortfolioUser(userId, next);
  };
}
