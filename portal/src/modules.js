function blogApi(pathname, method) {
    if (pathname === '/api/blog/posts' && (method === 'GET' || method === 'POST')) return true;
    if (pathname === '/api/blog/location' && method === 'GET') return true;
    if (/^\/api\/blog\/posts\/[a-f0-9]{32}\/video-uploads$/.test(pathname) && method === 'POST') return true;
    if (/^\/api\/blog\/video-uploads\/[a-f0-9]{32}$/.test(pathname) && ['GET', 'POST', 'DELETE'].includes(method)) return true;
    if (/^\/api\/blog\/posts\/[a-f0-9]{32}\/comments$/.test(pathname) && ['GET', 'POST'].includes(method)) return true;
    if (/^\/api\/blog\/comments\/[a-f0-9]{32}$/.test(pathname) && method === 'DELETE') return true;
    if (/^\/api\/blog\/video-uploads\/[a-f0-9]{32}\/parts\/[1-9]\d{0,4}$/.test(pathname) && method === 'PUT') return true;
    if (/^\/api\/blog\/media\/[a-f0-9]{32}$/.test(pathname) && method === 'GET') return true;
    if (/^\/api\/blog\/posts\/[a-f0-9]{32}$/.test(pathname) && (method === 'PUT' || method === 'DELETE')) return true;
    if (/^\/api\/blog\/posts\/[a-f0-9]{32}\/media$/.test(pathname) && method === 'POST') return true;
    if (/^\/api\/blog\/images\/[a-f0-9]{32}$/.test(pathname) && method === 'GET') return true;
    return false;
}

// Single catalog for built-in module entry points, API ownership, menus and observability.
export const PORTAL_MODULES = Object.freeze([
  { id: 'torn-company-alerts', title: '公司经营提醒', namespace: 'torn-company-alerts', runtime: 'torn-monitor-worker', tables: ['torn_company_alerts'], apiPrefix: '/api/torn-company-alerts/' },
  { id: 'torn-users', title: '用户监控', namespace: 'torn-users', runtime: 'torn-monitor-worker', tables: ['torn_user_monitors'], apiPrefix: '/api/torn-users/' },
  { id: 'torn-shopping', title: '扫货助手', namespace: 'torn-shopping', runtime: 'torn-monitor-worker', tables: ['torn_shopping'], apiPrefix: '/api/torn-shopping/' },
  { id: 'torn-factions', title: '帮派筛选', namespace: 'torn-factions', runtime: 'torn-monitor-worker', tables: ['torn_faction_scans', 'torn_faction_rows', 'torn_faction_networth'], apiPrefix: '/api/torn-factions/' },
  { id: 'torn-chain', title: '监控', namespace: 'torn-chain', runtime: 'torn-monitor-worker', tables: ['torn_chain_notifications', 'torn_destruction_monitors', 'torn_destruction_observations'], apiPrefix: '/api/torn-chain/' },
  { id: 'blog', title: '博客', namespace: 'blog', runtime: 'portal + portal-background', heartbeat: 'portal_background_heartbeat', tables: ['blog_posts'], apiPrefix: '/api/blog/', matches: blogApi },
  { id: 'codex-cli', title: 'Codex CLI', namespace: 'codex-cli', runtime: 'portal + codex-worker', heartbeat: 'codex_worker_heartbeat', tables: ['qq_codex_jobs'],
    path: '/codex-cli/', permission: 'codex-cli:view', icon: '⌘', sort: 9940, description: '会话工作台、任务进度、账户额度与服务器配置', apiPrefix: '/api/codex-cli/' },
  { id: 'knowledge', title: '知识库', namespace: 'knowledge', runtime: 'portal + knowledge-worker', tables: ['knowledge_documents'],
    path: '/knowledge/', permission: 'knowledge:view', icon: '📚', sort: 9950, description: '上传视频，积累可检索的完整学习笔记', apiPrefix: '/api/knowledge/' },
  { id: 'cloud-upload', title: '云盘上传', namespace: 'cloud-upload', runtime: 'portal', tables: [],
    path: '/cloud-upload/', permission: 'cloud-upload:view', icon: '☁️', sort: 9955, description: '把本地文件与B站视频上传到 115 / 百度网盘', apiPrefix: '/api/cloud-upload/' },
  { id: 'mingli', title: '命理', namespace: 'mingli', runtime: 'portal', tables: ['mingli_cases'],
    path: '/mingli/', permission: 'mingli:view', icon: '☯', sort: 9960, description: '八字排盘、大运流年与个人案例笔记', apiPrefix: '/api/mingli/' },
  { id: 'bookkeeping', title: '记账', namespace: 'bookkeeping', runtime: 'portal + portal-background', heartbeat: 'portal_background_heartbeat', tables: ['bookkeeping_entries'],
    path: '/bookkeeping/', permission: 'bookkeeping:view', icon: '📒', sort: 9970, description: 'iCost 账单、收支统计与多币种资产账户', apiPrefix: '/api/bookkeeping/' },
  { id: 'resources', title: '资源管理', namespace: 'resources', runtime: 'portal', tables: [],
    path: '/resources/', permission: 'service:resources:view', icon: '🖥️', sort: 9980, description: '服务器负载、服务状态与资源占用监控', apiPath: '/api/resources/metrics' },
  { id: 'qq-codex', title: 'QQ Codex 设置', namespace: 'qq-codex', runtime: 'qq-bot', tables: [], apiPrefix: '/api/qq-codex/' }
]);

export function findModuleApi(pathname, method) {
  return PORTAL_MODULES.find(module => method && module.matches ? module.matches(pathname, method) : module.apiPath ? pathname === module.apiPath : pathname.startsWith(module.apiPrefix));
}

export function moduleMenu(module, overrides = {}) {
  return { id: 'menu_' + module.id, title: module.title, description: module.description, icon: module.icon,
    type: 'hub', sort: module.sort, enabled: true, ...overrides,
    path: module.path, permission: module.permission, serviceId: module.id };
}

export function moduleInventory(db, services = []) {
  const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name));
  const tasks = (table, field) => tables.has(table)
    ? Object.fromEntries(db.prepare(`SELECT ${field} AS state, COUNT(*) AS count FROM ${table} GROUP BY ${field}`).all().map(row => [row.state, row.count])) : {};
  const heartbeat = key => tables.has('meta') ? Number(db.prepare('SELECT value FROM meta WHERE key=?').get(key)?.value || 0) : 0;
  const worker = module => {
    if (module.id === 'knowledge' && tables.has('knowledge_worker_instances')) {
      return { online: db.prepare('SELECT COUNT(*) AS count FROM knowledge_worker_instances WHERE last_seen > ?').get(new Date(Date.now() - 120000).toISOString()).count, remote: true };
    }
    const key = module.heartbeat || (module.runtime === 'torn-monitor-worker' ? 'torn_monitor_worker_heartbeat' : '');
    const at = key ? heartbeat(key) : 0;
    return at ? { online: Date.now() - at < 45000 ? 1 : 0, at, remote: false } : null;
  };
  return describeInventory(services, worker, tasks,
    table => tables.has(table) ? db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count : 0);
}

function describeInventory(services, worker, tasks, count) {
  const builtin = PORTAL_MODULES.map(module => ({ id: module.id, title: module.title, path: module.path || '/',
    runtime: module.runtime, type: 'builtin', status: 'registered',
    worker: worker(module),
    // Counts and states only; never send amounts, prompts, personal rows or settings.
    tasks: module.id === 'knowledge' ? tasks('knowledge_documents', 'status') : module.id === 'codex-cli' ? tasks('qq_codex_jobs', 'state') : {},
    records: module.tables.reduce((sum, table) => sum + count(table), 0) }));
  return builtin.concat(services.filter(service => !PORTAL_MODULES.some(module => module.id === service.id)).map(service => ({
    id: service.id, title: service.title || service.id, path: service.path || '', type: service.type,
    runtime: ['torn-company', 'torn-undercut'].includes(service.id) ? 'torn-monitor-worker' : service.type === 'external' ? 'external' : service.id, status: service.enabled === false ? 'disabled' : 'registered', tasks: {}, records: null
  })));
}

export function moduleInventoryPostgres(db, services = []) {
  return db.transaction(async client => {
    const { rows } = await client.query("SELECT tablename FROM pg_catalog.pg_tables WHERE schemaname='navigation'");
    const tables = new Set(rows.map(row => row.tablename));
    const counted = [...new Set(PORTAL_MODULES.flatMap(module => module.tables))].filter(table => tables.has(table));
    const counts = new Map();
    const qualified = table => {
      if (!/^[a-z_][a-z0-9_]*$/.test(table)) throw new Error('Invalid module table name');
      return 'navigation.' + table;
    };
    if (counted.length) {
      const selects = counted.map((table, i) => `SELECT $${i + 1}::text AS table_name,COUNT(*) AS count FROM ${qualified(table)}`);
      const results = await client.query(selects.join(' UNION ALL '), counted);
      for (const item of results.rows) counts.set(item.table_name, Number(item.count));
    }
    const heartbeatKeys = ['portal_background_heartbeat', 'codex_worker_heartbeat', 'torn_monitor_worker_heartbeat'];
    const heartbeatRows = tables.has('meta')
      ? (await client.query('SELECT key,value FROM navigation.meta WHERE key=ANY($1::text[])', [heartbeatKeys])).rows : [];
    const heartbeat = new Map(heartbeatRows.map(row => [row.key, Number(row.value)]));
    const knowledge = tables.has('knowledge_worker_instances')
      ? (await client.query('SELECT COUNT(*) AS count FROM navigation.knowledge_worker_instances WHERE last_seen > $1',
        [new Date(Date.now() - 120000).toISOString()])).rows[0] : null;
    const taskCounts = new Map();
    for (const [table, field] of [['knowledge_documents', 'status'], ['qq_codex_jobs', 'state']]) {
      if (!tables.has(table)) continue;
      const states = await client.query(`SELECT ${field} AS state,COUNT(*) AS count FROM ${qualified(table)} GROUP BY ${field}`);
      taskCounts.set(table, Object.fromEntries(states.rows.map(row => [row.state, Number(row.count)])));
    }
    const worker = module => {
      if (module.id === 'knowledge' && knowledge) return { online: Number(knowledge.count), remote: true };
      const at = heartbeat.get(module.heartbeat || (module.runtime === 'torn-monitor-worker' ? 'torn_monitor_worker_heartbeat' : ''));
      return at ? { online: Date.now() - at < 45000 ? 1 : 0, at, remote: false } : null;
    };
    return describeInventory(services, worker, table => taskCounts.get(table) || {}, table => counts.get(table) || 0);
  }, { readOnly: true });
}

// Native monitor page assets must bypass the toolbox proxy as one allowlisted bundle.
export const TORN_MONITOR_ASSETS = Object.freeze(['index.html', 'app.js', 'factions.js', 'users.js', 'style.css']);
