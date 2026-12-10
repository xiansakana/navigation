import http from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { getDatabase, closeDatabase } from '../shared/db/connection.js';
import { loadConfig } from '../portal/src/config.js';
import { resolveSessionUser } from '../portal/src/auth.js';
import { findModuleApi } from '../portal/src/modules.js';
import { tornModuleApiHandler } from '../portal/src/torn-module-api.js';
import { verifyWorkerMessage, tornWorkerPort } from '../portal/src/torn-worker-transport.js';
import { createTornRunStore } from '../portal/src/torn-worker-runs.js';
import { createTornWorkerRuntime, tickTornWorker } from '../portal/src/torn-worker-runtime.js';
import { userJobs } from '../portal/src/torn-users.js';
import { companyAlertJobs } from '../portal/src/torn-company-alerts.js';
import { shoppingJobs } from '../portal/src/torn-shopping.js';
import { destructionJobs } from '../portal/src/torn-chain.js';
import { factionJobs } from '../portal/src/torn-factions.js';
import { portalTornRequest } from '../portal/src/torn-chain-monitor.js';
import { bazaarListings } from '../portal/src/torn-shopping-monitor.js';
import { installWorkerApi } from '../torn-toolbox-desktop/src/torn-api.js';
import { portalPostgresDatabase } from '../portal/src/postgres.js';
import { verifyConfiguredPostgres } from '../shared/db/postgres/readiness.js';
import { postgresUrlFor } from '../shared/db/postgres/config.js';
import { portalIdentity } from '../portal/src/postgres-rbac.js';

process.env.NAVIGATION_PROCESS_ROLE = 'torn-monitor-worker';
const config = loadConfig(), controller = new AbortController();
const postgresUrl = postgresUrlFor('tornUsers');
const runDb = postgresUrl ? portalPostgresDatabase(postgresUrl) : getDatabase();
if (postgresUrl) {
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      await verifyConfiguredPostgres(runDb);
      break;
    } catch (error) {
      if (error.code !== 'POSTGRES_NOT_READY' || Date.now() >= deadline) {
        console.error('Torn monitor worker database startup failed:', error.code || 'unknown');
        process.exit(1);
      }
      await delay(1_000);
    }
  }
}
const startedAt = Date.now(), seen = new Map();
let stopping = false, ready = false;
installWorkerApi(portalTornRequest, bazaarListings, controller.signal);
const runtime = createTornWorkerRuntime({ runs: createTornRunStore(runDb), config,
  jobs: () => ({ 'torn-company-alerts': companyAlertJobs(), 'torn-shopping': shoppingJobs(), 'torn-chain': destructionJobs(), 'torn-factions': factionJobs(), 'torn-users': userJobs() }),
  sessionFor: async uid => {
    const current = resolveSessionUser({ userId: uid }, config, await portalIdentity.load(config));
    return current && { userId: current.user.id, permissions: current.permissions, isGuest: current.user.username === (config.auth?.guestUsername || 'guest') };
  },
  dispatch: (req, res, url, session, deps) => tornModuleApiHandler(findModuleApi(url.pathname)?.id)(req, res, url, session, deps)
});
const json = (res, status, body) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };
const server = http.createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/readyz') {
    if (!ready || stopping) return json(res, 503, { ok: false });
    try {
      if (postgresUrl) await verifyConfiguredPostgres(runDb);
      else runDb.prepare('SELECT 1').get();
      await portalIdentity.ready();
      return json(res, 200, { ok: true });
    } catch { return json(res, 503, { ok: false }); }
  }
  if (req.method === 'GET' && req.url === '/healthz') return json(res, ready && !stopping ? 200 : 503, { ok: ready && !stopping, startedAt, pid: process.pid });
  if (req.method !== 'POST' || req.url !== '/dispatch') return json(res, 404, { ok: false });
  if (stopping || !ready) return json(res, 503, { ok: false, error: '监控进程正在启动或停止' });
  let message;
  try {
    const chunks = []; let bytes = 0;
    for await (const chunk of req) { bytes += chunk.length; if (bytes > 262144) { json(res, 413, { ok: false }); req.resume(); return; } chunks.push(chunk); }
    message = verifyWorkerMessage(Buffer.concat(chunks).toString('utf8'), req.headers['x-torn-signature'], config, seen);
  } catch { return json(res, 403, { ok: false, error: 'Unauthorized' }); }
  try { const result = await runtime.dispatch(message); json(res, result.status, result.body); }
  catch { json(res, 500, { ok: false, error: '监控请求处理失败' }); }
});
await new Promise((resolve, reject) => { server.once('error', reject); server.listen(tornWorkerPort(config), '127.0.0.1', resolve); });
const company = await import('../torn-toolbox-desktop/src/server-company.js');
const undercut = await import('../torn-toolbox-desktop/src/server-undercut.js');
await runtime.resume();
ready = true;
let ticking = false;
const timer = setInterval(async () => {
  if (ticking) return;
  ticking = true;
  try { await tickTornWorker(runtime, runDb); }
  finally { ticking = false; }
}, 5000);
console.log('Torn monitor worker ready (six monitors; control on loopback :' + tornWorkerPort(config) + ')');
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => {
  if (stopping) return;
  stopping = true; clearInterval(timer);
  const deadline = setTimeout(() => process.exit(1), 30000); deadline.unref();
  server.close(); company.server.close(); undercut.server.close();
  company.stopHistoryScheduler?.(); company.monitor.stop(); undercut.monitor.stop(); controller.abort();
  await runtime.close();
  while (ticking || company.monitor.checking || undercut.monitor.checking) await delay(50);
  closeDatabase(); process.exit(0);
});
