import { normalizeHoldingTag } from './holding-tags.js';

export const allocationKey = 'asset-allocation-plan';
export const defaultAllocationPlan = [
  ['大宗另类', '黄金', 6, '大宗另类'],
  ['大宗另类', 'BTC', 2, '大宗另类'],
  ['美股', '美股其他', 12, '美股其他'],
  ['美股', '美股科技', 30, '科技'],
  ['A股/港股/亚太', 'A港科技', 10, '科技'],
  ['A股/港股/亚太', '亚太其他', 10, '亚太其他'],
  ['A股/港股/亚太', 'A港红利', 10, '红利及现金债券'],
  ['现金/债券', '现金债券', 20, '红利及现金债券', true]
].map(([category, name, target, bucket, cash]) => ({ category, name, target, bucket, cash: cash === true, note: '' }));

export function normalizeAllocationPlan(rows) {
  if (!Array.isArray(rows) || !rows.length || rows.length > 40 || rows.filter(row => row?.cash === true).length !== 1) {
    throw new Error('方案需要一项现金配置，最多可保存 40 项');
  }
  const names = new Set();
  return rows.map(row => {
    const category = normalizeHoldingTag(row?.category);
    const name = normalizeHoldingTag(row?.name);
    const bucket = normalizeHoldingTag(row?.bucket ?? '');
    const target = row?.target;
    const note = row?.note;
    const key = name.toLowerCase();
    if (!category || !name || names.has(key)) throw new Error('请填写分类和标的标签，每个标签只能使用一次');
    if (typeof target !== 'number' || !Number.isFinite(target) || target < 0 || target > 100) throw new Error('目标比例须为 0% 至 100%');
    if (typeof note !== 'string' || note.length > 300) throw new Error('备注最多 300 字');
    names.add(key);
    return { category, name, target: Math.round(target * 100) / 100, bucket, cash: row.cash === true, note: note.trim() };
  });
}
