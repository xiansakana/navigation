import { randomBytes } from 'node:crypto';
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdirSync, chmodSync, writeFileSync, lstatSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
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
if (!readPortfolioProxyKey()) throw new Error('股票代理凭据为空');
const readers = ['navigation-stock', 'navigation-qqq'].filter(name => spawnSync('id', ['-u', name], { stdio: 'ignore' }).status === 0);
if (readers.length) {
  const acl = ['u::rw-', ...readers.map(name => `u:${name}:r--`), 'g::---', 'o::---'];
  execFileSync('setfacl', ['--set', acl.join(','), fileURLToPath(portfolioProxyKeyPath)]);
} else if (metadata.mode & 0o077) chmodSync(portfolioProxyKeyPath, 0o600);
console.log('Portal 股票代理凭据已就绪');
