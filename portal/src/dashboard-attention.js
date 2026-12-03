import { hasPermission } from './rbac.js';

const tasks = [
  { module: 'knowledge', permissions: ['knowledge:view', 'knowledge:notes:view'],
    sql: "SELECT count(*) AS count FROM knowledge_documents WHERE user_id = ? AND status = 'failed'",
    label: count => `知识库有 ${count} 项处理失败` },
  { module: 'codex-cli', permissions: ['codex-cli:view', 'codex-cli:sessions:view'],
    sql: "SELECT count(*) AS count FROM qq_codex_jobs WHERE user_id = ? AND origin = 'web' AND state = 'queued'",
    label: count => `Codex 有 ${count} 项排队任务` }
];

export async function dashboardAttention({ services, accessFor, databaseFor }) {
  const result = await Promise.allSettled(tasks.map(async task => {
    if (!services.some(service => service.serviceId === task.module)) return null;
    const access = accessFor(task.module);
    if (!access.ownerId || access.binding || !task.permissions.every(permission => hasPermission(access.permissions, permission))) return null;
    const db = databaseFor(task.module);
    const row = db.query
      ? (await db.query(task.sql.replace('FROM ', 'FROM navigation.').replace('?', '$1'), [access.ownerId])).rows[0]
      : db.prepare(task.sql).get(access.ownerId);
    const count = Number(row?.count || 0);
    return count > 0 ? [task.module, task.label(count)] : null;
  }));
  return Object.fromEntries(result.flatMap(entry => entry.status === 'fulfilled' && entry.value ? [entry.value] : []));
}
