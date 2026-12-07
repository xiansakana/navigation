import { STEMS, BRANCHES, RELATIONS } from '../public/mingli/filter-options.js';

const relationMap = new Map(RELATIONS.flatMap(([id, , field, values]) => values.map(value => [id + ':' + value, { field, value }])));
const allowed = new Set(['gender', 'location', 'solarFrom', 'solarTo', 'notes', 'pillars', 'characters', 'relations', 'relationMode', 'keywords', 'keywordMode']);
const literalLike = value => '%' + value.replace(/[!%_]/g, '!$&') + '%';

export function parseCaseFilters(raw) {
  if (!raw) return {};
  if (typeof raw === 'string') {
    if (raw.length > 6000) throw new Error('高级筛选条件过长');
    try { raw = JSON.parse(raw); } catch { throw new Error('高级筛选格式无效'); }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).some(k => !allowed.has(k))) throw new Error('高级筛选格式无效');
  const f = {};
  if (raw.keywords !== undefined) {
    if (!Array.isArray(raw.keywords) || raw.keywords.length > 20 || raw.keywords.some(v => typeof v !== 'string' || v.trim().length > 50)) throw new Error('关键词最多20个，每个不超过50字');
    const terms = [...new Set(raw.keywords.map(v => v.trim()).filter(Boolean))];
    if (terms.length) { f.keywords = terms; f.keywordMode = raw.keywordMode || 'all'; }
  }
  if (raw.keywordMode !== undefined && !['all', 'any'].includes(raw.keywordMode)) throw new Error('关键词匹配方式无效');
  if (raw.gender !== undefined && raw.gender !== '') {
    if (![0, 1, '0', '1'].includes(raw.gender)) throw new Error('性别筛选无效');
    f.gender = Number(raw.gender);
  }
  if (raw.location !== undefined) {
    if (typeof raw.location !== 'string' || raw.location.length > 100) throw new Error('出生地区筛选无效');
    if (raw.location.trim()) f.location = raw.location.trim();
  }
  for (const key of ['solarFrom', 'solarTo']) {
    if (!raw[key]) continue;
    if (typeof raw[key] !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw[key])) throw new Error('出生日期筛选无效');
    const date = new Date(raw[key] + 'T00:00:00Z');
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== raw[key] || raw[key] < '1901-01-01' || raw[key] > '2099-12-31') throw new Error('出生日期筛选无效');
    f[key] = raw[key];
  }
  if (f.solarFrom && f.solarTo && f.solarFrom > f.solarTo) throw new Error('出生日期起始不能晚于结束');
  if (raw.notes) {
    if (!['yes', 'no'].includes(raw.notes)) throw new Error('笔记筛选无效');
    f.notes = raw.notes;
  }
  if (raw.pillars !== undefined) {
    if (!Array.isArray(raw.pillars) || raw.pillars.length !== 4) throw new Error('四柱筛选需包含四组干支');
    f.pillars = raw.pillars.map(p => {
      if (!p || typeof p !== 'object' || Array.isArray(p) || Object.keys(p).some(k => !['gan', 'zhi'].includes(k))) throw new Error('四柱筛选无效');
      const pair = {};
      for (const [key, choices] of [['gan', STEMS], ['zhi', BRANCHES]]) {
        if (!p[key]) continue;
        if (typeof p[key] !== 'string' || p[key].length !== 1 || !choices.includes(p[key])) throw new Error('四柱干支筛选无效');
        pair[key] = p[key];
      }
      return pair;
    });
    if (!f.pillars.some(p => Object.keys(p).length)) delete f.pillars;
  }
  for (const [key, max, valid] of [['characters', 22, c => typeof c === 'string' && c.length === 1 && (STEMS + BRANCHES).includes(c)], ['relations', relationMap.size, c => relationMap.has(c)]]) {
    if (raw[key] === undefined) continue;
    if (!Array.isArray(raw[key]) || raw[key].length > max || raw[key].some(c => !valid(c))) throw new Error(key === 'characters' ? '任意干支筛选无效' : '干支关系筛选无效');
    if (raw[key].length) f[key] = [...new Set(raw[key])];
  }
  if (raw.relationMode !== undefined && !['all', 'any'].includes(raw.relationMode)) throw new Error('关系匹配方式无效');
  if (f.relations) f.relationMode = raw.relationMode || 'all';
  return f;
}

export function caseFilterSql(raw, { postgres = false, keywordColumns = ['name', 'notes', 'tags_json'] } = {}) {
  const filters = parseCaseFilters(raw), clauses = [], args = [];
  const add = (sql, ...values) => { clauses.push(sql); args.push(...values); };
  if (filters.keywords) {
    const terms = filters.keywords.map(term => '(' + keywordColumns.map(column => {
      args.push(literalLike(term));
      return postgres ? `lower(${column} COLLATE "C") LIKE lower(? COLLATE "C") ESCAPE '!'` : `${column} LIKE ? ESCAPE '!'`;
    }).join(' OR ') + ')');
    clauses.push('(' + terms.join(filters.keywordMode === 'any' ? ' OR ' : ' AND ') + ')');
  }
  const jsonText = (column, ...path) => postgres
    ? `jsonb_extract_path_text(${column}::jsonb, ${path.map(segment => "'" + segment + "'").join(', ')})`
    : `json_extract(${column}, '$${path.map(segment => Number.isInteger(segment) ? '[' + segment + ']' : '.' + segment).join('')}')`;
  if (filters.gender !== undefined) add(jsonText('birth_json', 'gender') + ' = ?', postgres ? String(filters.gender) : filters.gender);
  if (filters.location) {
    const location = jsonText('birth_json', 'location');
    add(postgres ? `lower(${location} COLLATE "C") LIKE lower(? COLLATE "C") ESCAPE '!'` : `${location} LIKE ? ESCAPE '!'`, literalLike(filters.location));
  }
  const solar = `substr(${jsonText('chart_json', 'solar')}, 1, 10)`;
  if (filters.solarFrom) add(solar + ' >= ?', filters.solarFrom);
  if (filters.solarTo) add(solar + ' <= ?', filters.solarTo);
  const noteLength = postgres ? "length(btrim(notes, chr(9)||chr(10)||chr(13)||' '))" : "length(trim(notes, char(9)||char(10)||char(13)||' '))";
  if (filters.notes) add(noteLength + (filters.notes === 'yes' ? ' > 0' : ' = 0'));
  filters.pillars?.forEach((p, i) => {
    for (const [key, value] of Object.entries(p)) add(jsonText('chart_json', 'pillars', i, key) + ' = ?', value);
  });
  // Counts make 辰辰 require two actual natal branches; a single 辰 cannot match itself.
  const pillars = postgres ? "jsonb_array_elements(chart_json::jsonb->'pillars') p(value)" : "json_each(chart_json, '$.pillars') p";
  const occurrence = (field, count) => `(SELECT count(*) FROM ${pillars} WHERE ${jsonText('p.value', field)} = ?) >= ${count}`;
  for (const char of filters.characters || []) add(occurrence(STEMS.includes(char) ? 'gan' : 'zhi', 1), char);
  if (filters.relations) {
    const groups = filters.relations.map(id => {
      const { field, value } = relationMap.get(id), counts = new Map();
      for (const char of value) counts.set(char, (counts.get(char) || 0) + 1);
      return '(' + [...counts].map(([char, count]) => { args.push(char); return occurrence(field, count); }).join(' AND ') + ')';
    });
    clauses.push('(' + groups.join(filters.relationMode === 'any' ? ' OR ' : ' AND ') + ')');
  }
  return { filters, clauses, args };
}
