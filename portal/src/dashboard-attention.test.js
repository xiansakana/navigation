import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { dashboardAttention } from './dashboard-attention.js';

test('dashboard summaries use catalog service IDs, scoped owners and underlying permissions', async t => {
  const db = new Database(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE knowledge_documents (user_id TEXT, status TEXT);
    CREATE TABLE qq_codex_jobs (user_id TEXT, origin TEXT, state TEXT);
    INSERT INTO knowledge_documents VALUES ('other', 'failed'), ('owner', 'ready'), ('owner', 'failed');
    INSERT INTO qq_codex_jobs VALUES ('other', 'web', 'queued'), ('owner', 'web', 'queued'), ('owner', 'qq', 'queued');`);
  const services = [{ id: 'menu_builtin_knowledge', serviceId: 'knowledge' }, { id: 'menu_builtin_codex', serviceId: 'codex-cli' }];
  const scope = permissions => ({ ownerId: 'owner', permissions });
  const base = { services, databaseFor: () => db };
  assert.deepEqual(await dashboardAttention({ ...base, accessFor: () => scope(['*']) }), {
    knowledge: '知识库有 1 项处理失败', 'codex-cli': 'Codex 有 1 项排队任务'
  });
  assert.deepEqual(await dashboardAttention({ ...base, accessFor: module => module === 'knowledge' ?
    scope(['knowledge:view']) : { ...scope(['*']), binding: {} } }), {});
});
