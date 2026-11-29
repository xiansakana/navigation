import { randomBytes } from 'node:crypto';
import { mkdirSync, chmodSync, writeFileSync, lstatSync } from 'node:fs';
import { portfolioProxyKeyPath, readPortfolioProxyKey } from '../shared/portfolio-user.js';

const directory = new URL('./', portfolioProxyKeyPath);
mkdirSync(directory, { recursive: true, mode: 0o700 });
try {
  writeFileSync(portfolioProxyKeyPath, randomBytes(32).toString('hex') + '\n', { flag: 'wx', mode: 0o600 });
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
}
const metadata = lstatSync(portfolioProxyKeyPath);
if (!metadata.isFile()) throw new Error('股票代理凭据必须是普通文件');
if (metadata.mode & 0o077) chmodSync(portfolioProxyKeyPath, 0o600);
if (!readPortfolioProxyKey()) throw new Error('股票代理凭据为空');
console.log('Portal 股票代理凭据已就绪');
