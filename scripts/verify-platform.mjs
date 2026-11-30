import fs from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { loadConfig } from '../portal/src/config.js';
import { getDatabase, loadRbacBlob } from '../shared/db/index.js';
import { postgresUrlFor } from '../shared/db/postgres/config.js';
import { createSessionCookie } from '../portal/src/auth.js';
import { sessionSecret } from '../portal/src/login-security.js';

const config = loadConfig();
const base = `http://127.0.0.1:${process.env.NAVIGATION_PORTAL_VERIFY_PORT || config.server?.port || 8080}`;
const readiness = [base + '/healthz', base + '/readyz'];
if (config.runtime?.tornMonitorWorker) {
  const { tornWorkerPort } = await import('../portal/src/torn-worker-transport.js');
  readiness.push('http://127.0.0.1:' + tornWorkerPort(config) + '/readyz');
}
if (process.argv.includes('--all-pm2-services')) {
  for (const [service, fallback] of [['stock-manage', 5000], ['qqq-dip', 5001], ['qq-bot', 8787]]) {
    const { server } = JSON.parse(fs.readFileSync(new URL(`../${service}/config.json`, import.meta.url), 'utf8'));
    readiness.push(`http://127.0.0.1:${server?.port || fallback}/readyz`);
  }
}
let admin;
const identityUrl = postgresUrlFor('identity');
if (identityUrl) {
  const { portalIdentity } = await import('../portal/src/postgres-rbac.js');
  const { portalPostgresDatabase } = await import('../portal/src/postgres.js');
  try {
    const rbac = await portalIdentity.load(config);
    admin = rbac?.users?.find(user => user.enabled && user.roleIds?.includes('role_admin'));
  } finally {
    await portalPostgresDatabase(identityUrl).close();
  }
} else {
  admin = loadRbacBlob(getDatabase())?.users?.find(user => user.enabled && user.roleIds?.includes('role_admin'));
}
if (!admin) throw new Error('No active administrator');
const deadline = Date.now() + 15_000;
while (true) {
  try {
    for (const url of readiness) {
      const timeLeft = Math.max(1, deadline - Date.now());
      const response = await fetch(url, { signal: AbortSignal.timeout(Math.min(timeLeft, 2000)) });
      if (!response.ok || !(await response.json()).ok) throw new Error(`Unexpected response from ${url}`);
    }
    break;
  } catch (error) {
    if (Date.now() >= deadline) throw new Error('Platform readiness check failed', { cause: error });
    await delay(Math.min(250, deadline - Date.now()));
  }
}
const cookie = createSessionCookie(admin.id, sessionSecret(config)).split(';')[0];
const response = await fetch(base + '/api/resources/metrics', { headers: { Cookie: cookie } });
const result = await response.json();
if (!response.ok || !result.ok || result.snapshot.modules.length < 7) throw new Error('Module inventory check failed');
const anonymous = await fetch(base + '/api/resources/metrics', { redirect: 'manual' });
if (![401, 403, 302, 303].includes(anonymous.status)) throw new Error('Anonymous resource access must be denied');
const chain = await fetch(base + '/api/torn-chain/notifications', { headers: { Cookie: cookie } });
const chainData = await chain.json();
if (!chain.ok || !chainData.ok || !Array.isArray(chainData.settings?.targets) || !chainData.permissions?.save) throw new Error('Chain notification settings check failed');
const notifyPage = await fetch(base + '/notifications/', { headers: { Cookie: cookie } });
if (!notifyPage.ok || !(await notifyPage.text()).includes('chain-notifications.js')) throw new Error('Chain notification management page check failed');
if (process.argv.includes('--portal-account')) {
  const probe = path => fetch(base + path, { headers: { Cookie: cookie }, signal: AbortSignal.timeout(10000) });
  if (!(await probe('/login/')).ok) throw new Error('Portal login assets cannot be served');
  const knowledge = await probe('/api/knowledge/documents');
  if (!knowledge.ok || !(await knowledge.json()).ok) throw new Error('Knowledge list check failed');
  const bookkeeping = await probe('/api/bookkeeping/accounts');
  if (!bookkeeping.ok || !(await bookkeeping.json()).ok) throw new Error('Bookkeeping accounts check failed');
  const blog = await probe('/api/blog/posts');
  if (!blog.ok || !(await blog.json()).ok) throw new Error('Blog feed check failed');
  if (process.env.NAVIGATION_PORTAL_POSTGRES_ROLE === '1') {
    for (const path of ['/api/codex-cli/conversations', '/api/codex-cli/todos', '/api/mingli/cases']) {
      const result = await probe(path);
      if (!result.ok || !(await result.json()).ok) throw new Error(`Portal database check failed for ${path} (${result.status})`);
    }
  }
  const piclist = await probe('/api/piclist/status');
  const imageService = await piclist.json();
  if (!piclist.ok || !imageService.status?.config || !imageService.status.config.serverKeyConfigured || !imageService.status.container?.running) {
    throw new Error('PicList configuration or control check failed');
  }
}
console.log(JSON.stringify({ ok: true, modules: result.snapshot.modules.length, services: result.snapshot.processes.length, anonymousDenied: true, chainNotifications: true }));
