import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import Database from 'better-sqlite3';
import { JSDOM } from 'jsdom';
import { parseCaseFilters } from './mingli-filters.js';
import { createMingliStore } from './mingli-store.js';
import { createKnowledgeStore } from './knowledge-store.js';
import { createKnowledgeCaseStore } from './mingli-knowledge-store.js';
import { createPostgresKnowledgeCaseStore } from './mingli-knowledge-postgres-store.js';
import { createMingliPostgresStore } from './mingli-postgres.js';
import { createCaseFilters } from '../public/mingli/case-filters.js';

const birth = { year: 2005, month: 12, day: 23, hour: 8, minute: 37, gender: 1 };
test('multi-keyword matching intersects other filters, matches across fields and treats wildcard characters literally', () => {
  const db = new Database(':memory:');
  try {
    const store = createMingliStore(db), group = store.categories.save('a', { name: '学习' });
    const save = (uid, name, notes, tags = []) => store.save(uid, { name, notes, tags, birth, categoryId: uid === 'a' ? group.id : undefined });
    save('a', '婚姻', '事业 abc 100%_!', ['再婚']); save('a', '事业', '升职'); save('b', '婚姻', '事业');
    assert.equal(store.list('a', { filters: { keywords: ['婚姻', '事业'] } }).total, 1);
    assert.equal(store.list('a', { filters: { keywords: ['婚姻', '事业'], keywordMode: 'any' } }).total, 2);
    assert.equal(store.list('a', { filters: { keywords: ['再婚', 'ABC', '100%_!'] }, categoryId: group.id }).total, 1);
    assert.equal(store.list('a', { filters: { keywords: ['100%_!x'] } }).total, 0);
    assert.equal(store.list('a', { filters: { keywords: ['再婚'], gender: 0 } }).total, 0);
    assert.equal(store.list('a', { search: '升职', filters: { keywords: ['婚姻'] } }).total, 0);
    assert.equal(store.list('b', { filters: { keywords: ['再婚'], keywordMode: 'any' } }).total, 0);
    const page = store.list('a', { filters: { keywords: ['事业'] }, limit: 1, offset: 1 });
    assert.equal(page.total, 2); assert.equal(page.cases.length, 1);
  } finally { db.close(); }
});

test('knowledge keywords search source titles, tags and case context without ambiguous note columns', () => {
  const db = new Database(':memory:');
  try {
    const knowledge = createKnowledgeStore(db), cases = createKnowledgeCaseStore(db);
    const doc = knowledge.create('a', { title: '婚姻课程', topic: '', tags: ['学习'], bytes: 24, originalName: 'test.mp4', mimeType: 'video/mp4', backend: 'codex' });
    db.prepare("UPDATE knowledge_documents SET status='ready',notes=?,revision=1 WHERE id=?").run('## 案例一\n男命四柱：甲子、戊辰、己丑、癸酉。\n事业 ABC 100%_!。', doc.id);
    assert.equal(cases.list('a', { filters: { keywords: ['婚姻', '事业', '学习', 'abc', '100%_!'] } }).total, 1);
    assert.equal(cases.list('a', { filters: { keywords: ['不存在', '事业'], keywordMode: 'any', notes: 'yes' } }).total, 1);
    assert.equal(cases.list('a', { filters: { keywords: ['不存在', '事业'] } }).total, 0);
    assert.equal(cases.list('b', { filters: { keywords: ['事业'], keywordMode: 'any' } }).total, 0);
  } finally { db.close(); }
});

test('keyword normalization rejects unbounded input and invalid matching modes', () => {
  assert.deepEqual(parseCaseFilters({ keywords: [' 婚姻 ', '婚姻', '', '事业'] }).keywords, ['婚姻', '事业']);
  assert.deepEqual(parseCaseFilters({ keywords: [], keywordMode: 'any' }), {});
  for (const raw of [{ keywords: '婚姻' }, { keywords: [1] }, { keywords: Array(21).fill('a') }, { keywords: ['a'.repeat(51)] }, { keywords: ['a'], keywordMode: 'sql' }]) assert.throws(() => parseCaseFilters(raw));
});

test('PostgreSQL case stores bind every multi-keyword occurrence and preserve any/all grouping', async () => {
  for (const knowledge of [false, true]) {
    const calls = [];
    const db = { async query(sql, params = []) {
      calls.push({ sql, params });
      const positions = [...sql.matchAll(/\$(\d+)/g)].map(m => Number(m[1]));
      assert.equal(Math.max(0, ...positions), params.length);
      assert.doesNotMatch(sql, /c\.c\.notes|不存在|婚姻/);
      if (sql.includes('count(*) AS total')) return { rows: [{ total: '0', uniqueCharts: '0' }] };
      if (sql.includes('count(*) AS count')) return { rows: [{ count: '0' }] };
      return { rows: [] };
    }, transaction: fn => fn(db) };
    const store = knowledge ? createPostgresKnowledgeCaseStore(db) : createMingliPostgresStore(db);
    for (const keywordMode of ['all', 'any']) {
      calls.length = 0;
      await store.list('owner', { filters: { keywords: ['婚姻', '不存在%_!'], keywordMode, notes: 'yes' } });
      const count = calls.find(c => c.sql.includes('count(*) AS'));
      assert.equal(count.params.filter(v => v === '%婚姻%').length, knowledge ? 4 : 3);
      assert.ok(count.params.includes('%不存在!%!_!!%'));
      assert.match(count.sql, keywordMode === 'all' ? /\) AND \(/ : /\) OR \(/);
    }
  }
});

test('advanced keyword form serializes multiple terms, preserves drafts, resets and restores on failure', async () => {
  const dom = new JSDOM(fs.readFileSync(new URL('../public/mingli/index.html', import.meta.url), 'utf8'));
  const previous = globalThis.document; globalThis.document = dom.window.document;
  const $ = id => document.getElementById(id); let pending, fail = false, sent;
  try {
    const filters = createCaseFilters(action => { pending = action(async () => { if (fail) throw new Error('network'); sent = filters.value(); }).catch(() => {}); });
    const submit = async () => { $('advanced-form').dispatchEvent(new dom.window.Event('submit', { cancelable: true })); await pending; };
    $('filter-keywords').value = '婚姻 事业，婚姻\n再婚;学习、财运'; $('filter-keywordMode').value = 'any';
    await submit(); assert.deepEqual(sent.keywords, ['婚姻', '事业', '再婚', '学习', '财运']); assert.equal(sent.keywordMode, 'any');
    $('filter-keywords').value = '未应用'; assert.equal(filters.value().keywords[0], '婚姻');
    fail = true; await submit(); assert.equal(filters.value().keywords[0], '婚姻');
    fail = false; $('reset-advanced').click(); await pending; assert.deepEqual(filters.value(), {}); assert.equal($('filter-keywords').value, '');
    $('filter-keywords').value = Array.from({ length: 21 }, (_, i) => '词' + i).join(' '); await submit(); assert.ok($('filter-keywords').validationMessage);
  } finally { globalThis.document = previous; dom.window.close(); }
});

test('typed natal characters synchronize selections, reject invalid input and remain independent between case tabs', async () => {
  const dom = new JSDOM(fs.readFileSync(new URL('../public/mingli/index.html', import.meta.url), 'utf8'));
  const previous = globalThis.document; globalThis.document = dom.window.document;
  const $ = id => document.getElementById(id); let pending, sent, calls = 0;
  try {
    const filters = createCaseFilters(action => { pending = action(async () => { sent = filters.value(); calls++; }); });
    createCaseFilters(() => {}, { prefix: 'kc-', anchor: 'kc-search-form', search: 'kc-search', category: 'kc-document', basicFields: ['gender'] });
    const input = value => { $('filter-characters').value = value; $('filter-characters').dispatchEvent(new dom.window.Event('input')); };
    const submit = async () => { $('advanced-form').dispatchEvent(new dom.window.Event('submit', { cancelable: true })); await pending; };
    input('甲子 乙丑，甲/乙；子、丑');
    assert.equal(document.querySelectorAll('#advanced-form input[name="characters"]:checked').length, 4);
    assert.equal(document.querySelectorAll('#kc-advanced-form input[name="characters"]:checked').length, 0);
    await submit(); assert.deepEqual(sent.characters, ['甲', '乙', '子', '丑']);
    document.querySelector('#advanced-form input[name="characters"][value="丙"]').click();
    assert.equal($('filter-characters').value, '甲 乙 丙 子 丑');
    document.querySelector('#advanced-form input[name="characters"][value="甲"]').click();
    assert.equal($('filter-characters').value, '乙 丙 子 丑');
    input('壬亥'); assert.deepEqual(filters.value().characters, ['甲', '乙', '子', '丑']);
    await submit(); assert.deepEqual(sent.characters, ['壬', '亥']);
    const before = calls; input('甲木 foo'); await submit(); assert.equal(calls, before); assert.match($('filter-characters').validationMessage, /只能输入/);
    input(''); await submit(); assert.equal(sent.characters, undefined);
    input('甲'); $('reset-advanced').click(); await pending; assert.equal($('filter-characters').value, '');
    assert.equal(document.querySelectorAll('#advanced-form input[name="characters"]:checked').length, 0);
  } finally { globalThis.document = previous; dom.window.close(); }
});
