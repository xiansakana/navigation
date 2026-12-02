import test from 'node:test';
import assert from 'node:assert/strict';
import { createPostgresKnowledgeCaseStore } from './mingli-knowledge-postgres-store.js';

test('postgres knowledge case filters bind every selected character exactly once', async () => {
  const calls = [];
  const db = {
    async query(sql, params = []) {
      const max = [...sql.matchAll(/\$(\d+)/g)].reduce((value, match) => Math.max(value, Number(match[1])), 0);
      if (max !== params.length) throw Object.assign(new Error('bind message supplies the wrong number of parameters'), { code: '08P01' });
      calls.push({ sql, params });
      if (sql.includes('count(*) AS total')) return { rows: [{ total: '0', uniqueCharts: '0' }] };
      return { rows: [] };
    }
  };
  const store = createPostgresKnowledgeCaseStore(db);
  const result = await store.list('usr_admin', {
    filters: { characters: ['乙', '丁', '戊', '辛', '巳', '申', '酉'] }
  });
  assert.equal(result.total, 0);
  const filtered = calls.find(call => call.sql.includes('jsonb_array_elements'));
  assert.ok(filtered);
  assert.match(filtered.sql, /\$8/);
  assert.deepEqual(filtered.params, ['usr_admin', '乙', '丁', '戊', '辛', '巳', '申', '酉']);
});
