import crypto from 'node:crypto';
import { SOCIAL_ACCOUNT_GROUP, RECHARGE_ACCOUNT_GROUP, SALARY_CATEGORIES, isSalaryOnly } from './bookkeeping-scope.js';
import { decorateInvestmentBalances, assertUnboundLedgerAccount, investmentRows } from '../../shared/investment-accounts.js';
import { createBookkeepingCatalog, categoryKind } from './bookkeeping-catalog.js';
import { normalizeDepreciation } from './bookkeeping-depreciation.js';
import { connectionStore } from './connection-store.js';

export const ENTRY_TYPES = ['支出', '收入', '转账', '还款', '借出', '收回', '退款入账', '已报销', '报销入账', '余额调整'];
export const HISTORICAL_BALANCE_BASELINE = '历史余额基准';
export const isBalanceOnlyEntry = entry => entry.type === '余额调整' || entry.type === HISTORICAL_BALANCE_BASELINE;
export const TRANSFER_TYPES = ['转账', '还款', '借出', '收回'];
export const CURRENCIES = ['CNY', 'USD', 'HKD', 'JPY', 'MYR', 'EUR', 'GBP', 'SGD'];
const id = () => crypto.randomBytes(16).toString('hex');
function fail(message) { throw new Error(message); }
function text(value, max = 200) { return String(value ?? '').trim().slice(0, max); }
export function cents(value, signed = false) {
  if (value === '' || value == null || !Number.isFinite(Number(value))) fail('金额必须是有效数字');
  const n = Math.round(Number(value) * 100);
  if (!Number.isSafeInteger(n) || Math.abs(n) > 1e14 || (!signed && n <= 0)) fail('金额超出范围或不大于零');
  return n;
}
export function entryDate(value) {
  const date = String(value ?? '').replaceAll('/', '-').replace(' ', 'T');
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(date)) fail('日期格式应为 YYYY-MM-DD HH:mm:ss');
  const full = date.length === 16 ? date + ':00' : date;
  const parsed = new Date(full + 'Z');
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 19) !== full) fail('日期无效');
  return full;
}
function currency(value) {
  const c = text(value || 'CNY').toUpperCase();
  if (!CURRENCIES.includes(c)) fail('不支持该货币');
  return c;
}
function screenshotCheckpoint(raw) {
  if(!raw)return {};
  const data=JSON.parse(raw);
  return data.kind==='icost-screenshot-adjustment-v1' && data.checkpoint?{balanceCheckpoint:data.checkpoint}:{};
}

export const createBookkeepingStore = connectionStore(initializeBookkeepingStore);

function initializeBookkeepingStore(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS bookkeeping_accounts (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL, name TEXT NOT NULL, group_name TEXT NOT NULL,
      currency TEXT NOT NULL, opening INTEGER NOT NULL DEFAULT 0, included INTEGER NOT NULL DEFAULT 1,
      credit_limit INTEGER NOT NULL DEFAULT 0, bill_day INTEGER NOT NULL DEFAULT 0,
      due_day INTEGER NOT NULL DEFAULT 0, note TEXT NOT NULL DEFAULT '', snapshot_at TEXT NOT NULL DEFAULT '',
      UNIQUE(user_id, name)
    );
    CREATE TABLE IF NOT EXISTS bookkeeping_entries (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL, date TEXT NOT NULL, type TEXT NOT NULL,
      amount INTEGER NOT NULL, currency TEXT NOT NULL, category TEXT NOT NULL, subcategory TEXT NOT NULL DEFAULT '',
      account_id TEXT, to_account_id TEXT, to_amount INTEGER, note TEXT NOT NULL DEFAULT '',
      book TEXT NOT NULL DEFAULT '个人账本', tags TEXT NOT NULL DEFAULT '', location TEXT NOT NULL DEFAULT '',
      refund INTEGER NOT NULL DEFAULT 0, discount INTEGER NOT NULL DEFAULT 0, fee INTEGER NOT NULL DEFAULT 0,
      affects_balance INTEGER NOT NULL DEFAULT 1, source_key TEXT, raw TEXT,
      created_at TEXT NOT NULL, UNIQUE(user_id, source_key)
    );
    CREATE INDEX IF NOT EXISTS bookkeeping_user_date ON bookkeeping_entries(user_id, date);
    CREATE TABLE IF NOT EXISTS bookkeeping_settings (user_id TEXT PRIMARY KEY, data TEXT NOT NULL);
  `);
  const columns = new Set(db.prepare('PRAGMA table_info(bookkeeping_accounts)').all().map(c => c.name));
  for (const [column, definition] of [['archived', 'INTEGER NOT NULL DEFAULT 0'], ['sort_order', 'INTEGER NOT NULL DEFAULT 0'], ['icon', "TEXT NOT NULL DEFAULT '◈'"], ['account_type', "TEXT NOT NULL DEFAULT '其他资产'"]]) {
    if (!columns.has(column)) db.exec('ALTER TABLE bookkeeping_accounts ADD COLUMN ' + column + ' ' + definition);
  }
  if (!columns.has('account_type')) db.prepare("UPDATE bookkeeping_accounts SET account_type='信用卡' WHERE group_name LIKE '%信用%'").run();
  const entryColumns = new Set(db.prepare('PRAGMA table_info(bookkeeping_entries)').all().map(c => c.name));
  for (const [column, definition] of [['depreciable', 'INTEGER NOT NULL DEFAULT 0'], ['depreciation_days', 'INTEGER'], ['depreciation_end_date', 'TEXT'], ['depreciation_residual', 'INTEGER']]) {
    if (!entryColumns.has(column)) db.exec('ALTER TABLE bookkeeping_entries ADD COLUMN ' + column + ' ' + definition);
  }
  const catalog = createBookkeepingCatalog(db);
  const selectBalanceEntries = db.prepare(`SELECT type,account_id,to_account_id,amount,to_amount,fee
    FROM bookkeeping_entries WHERE user_id = ? AND affects_balance = 1`);
  function accounts(userId) {
    catalog.seed(userId);
    const list = db.prepare(`SELECT a.* FROM bookkeeping_accounts a LEFT JOIN bookkeeping_groups g ON g.user_id=a.user_id AND g.name=a.group_name
      WHERE a.user_id = ? ORDER BY g.sort_order,a.sort_order,a.rowid`).all(userId);
    const adjustmentDates = new Map(db.prepare(`SELECT account_id,max(date) AS date
      FROM bookkeeping_entries WHERE user_id=? AND type='余额调整' GROUP BY account_id`).all(userId)
      .map(row => [row.account_id, String(row.date || '').slice(0, 10)]));
    const cutoffOf = a => {
      const values = [String(a.snapshot_at || '').slice(0, 10), adjustmentDates.get(a.id)]
        .filter(value => /^\d{4}-\d{2}-\d{2}$/.test(value));
      return values.sort().at(-1) || '';
    };
    const delta = new Map();
    for (const e of selectBalanceEntries.iterate(userId)) {
      const add = (accountId, amount) => { if (accountId) delta.set(accountId, (delta.get(accountId) || 0) + amount); };
      if (TRANSFER_TYPES.includes(e.type)) { add(e.account_id, -e.amount - e.fee); add(e.to_account_id, e.to_amount ?? e.amount); }
      else if (['支出', '已报销'].includes(e.type)) add(e.account_id, -e.amount - e.fee);
      else add(e.account_id, e.amount - e.fee);
    }
    return decorateInvestmentBalances(db, userId, list.map(a => ({ id: a.id, name: a.name, group: a.group_name, currency: a.currency,
      opening: a.opening / 100, balance: (a.opening + (delta.get(a.id) || 0)) / 100,
      included: !!a.included, creditLimit: a.credit_limit / 100, billDay: a.bill_day, dueDay: a.due_day,
      note: a.note, snapshotAt: a.snapshot_at, balanceCutoff: cutoffOf(a), archived: !!a.archived, sortOrder:a.sort_order, icon:a.icon, accountType:a.account_type })));
  }
  function saveAccount(userId, input, accountId) {
    return db.transaction(() => saveAccountData(userId,input,accountId))();
  }
  function saveAccountData(userId, input, accountId) {
    const existing = accountId && accounts(userId).find(a => a.id === accountId);
    if (accountId && !existing) fail('账户不存在');
    input = { ...existing, ...input };
    const name = text(input.name, 100); if (!name) fail('账户名称不能为空');
    const c = currency(input.currency);
    if (existing && existing.currency !== c) assertUnboundLedgerAccount(db, userId, accountId);
    if (existing && existing.currency !== c && db.prepare('SELECT 1 FROM bookkeeping_entries WHERE user_id=? AND (account_id=? OR to_account_id=?)').get(userId, accountId, accountId)) fail('有账单的账户不能更改货币');
    const day = value => { const n = Number(value || 0); if (!Number.isInteger(n) || n < 0 || n > 31) fail('账单日或还款日应为 0 至 31'); return n; };
    const opening = existing ? cents(existing.opening, true) : cents(input.balance ?? 0, true);
    const credit = cents(input.creditLimit ?? 0, true); if (credit < 0) fail('信用额度不能为负数');
    const aid = existing?.id || id();
    catalog.ensureGroup(userId, input.group || '资金账户');
    try {
      db.prepare(`INSERT INTO bookkeeping_accounts (id,user_id,name,group_name,currency,opening,included,credit_limit,bill_day,due_day,note,snapshot_at,archived,sort_order,icon,account_type)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,group_name=excluded.group_name,currency=excluded.currency,
        included=excluded.included,credit_limit=excluded.credit_limit,bill_day=excluded.bill_day,due_day=excluded.due_day,note=excluded.note,
        archived=excluded.archived,icon=excluded.icon,account_type=excluded.account_type`).run(
        aid, userId, name, text(input.group || '资金账户', 100), c, opening, input.included === false ? 0 : 1,
        credit, day(input.billDay), day(input.dueDay), text(input.note, 1000), existing ? existing.snapshotAt : text(input.snapshotAt || new Date(Date.now()+8*60*60*1000).toISOString().slice(0,19), 100),
        input.archived === true ? 1 : 0, existing?.sortOrder ?? db.prepare('SELECT COALESCE(MAX(sort_order),-1)+1 AS n FROM bookkeeping_accounts WHERE user_id=?').get(userId).n,
        text(input.icon || '◈',20), text(input.accountType || (input.group?.includes('信用') ? '信用卡' : '其他资产'),100));
    } catch (error) { if (error.code?.startsWith('SQLITE_CONSTRAINT')) fail('账户名称已存在'); throw error; }
    return aid;
  }
  function normalizeEntry(userId, input, historical = false, allowedArchived = [], previous) {
    const type = text(input.type); if (!ENTRY_TYPES.includes(type)) fail('账单类型无效');
    let amount = cents(input.amount, type === '余额调整' || historical);
    if (amount < 0 && type !== '余额调整') fail('收支与转账金额不能为负数');
    const c = currency(input.currency);
    const find = aid => { if (!aid) return null; const a = db.prepare('SELECT id,currency,archived FROM bookkeeping_accounts WHERE user_id=? AND id=?').get(userId, aid); if (!a) fail('账户不存在或不属于当前用户'); if (a.archived && !allowedArchived.includes(aid)) fail('账户已归档，请先恢复账户'); return a; };
    const from = find(input.accountId), to = find(input.toAccountId);
    const linkedIds = new Set(investmentRows(db, userId).map((a) => a.bookkeeping_id));
    if (type === '余额调整' && linkedIds.has(input.accountId)) throw new Error('已绑定证券账户，请在股票管理中核对可用现金');
    const transfer = TRANSFER_TYPES.includes(type);
    if (!transfer && input.toAccountId) fail('只有转账类账单可填写到账账户');
    if (from && from.currency !== c && !historical) fail('账单货币须与付款/收款账户一致');
    if (from && to && from.id === to.id) fail('转出和转入账户不能相同');
    if (transfer && !historical && (!from || !to)) fail('请选择转出和转入账户');
    const nonnegative = v => { const n = cents(v ?? 0, true); if (n < 0) fail('退款、优惠和手续费不能为负数'); return n; };
    const fee = nonnegative(input.fee);
    let toAmount = null;
    if (transfer && to) {
      const receipt = input.toAmount != null && input.toAmount !== '' ? cents(input.toAmount) : null;
      if (to.currency === c) {
        // For a same-currency transfer, the stored principal is the net receipt.
        const feeOnly = previous && previous.type === type && previous.currency === c &&
          previous.account_id === from?.id && previous.to_account_id === to.id &&
          (previous.to_amount ?? previous.amount) === previous.amount &&
          amount === previous.amount && (receipt ?? previous.amount) === previous.amount &&
          fee !== previous.fee;
        const onlyPrincipalChanged = previous && receipt === previous.to_amount && amount !== previous.amount;
        if (feeOnly) {
          amount = previous.amount + previous.fee - fee;
          if (amount <= 0) fail('手续费必须小于原转出总额');
        } else if (receipt !== null && !onlyPrincipalChanged) amount = receipt;
        toAmount = amount;
      } else if (receipt !== null) toAmount = receipt;
      else if (!historical) fail('跨币种转账须填写到账金额');
    }
    const date = entryDate(input.date);
    const refund = nonnegative(input.refund);
    return { date, type, amount, currency: c, category: text(input.category || (transfer ? type : '其他')),
      subcategory: text(input.subcategory), accountId: from?.id || null, toAccountId: to?.id || null, toAmount,
      note: text(input.note, 5000), book: text(input.book || '个人账本'), tags: text(input.tags, 1000), location: text(input.location, 1000),
      refund, discount: nonnegative(input.discount), fee,
      ...normalizeDepreciation(input, date, type, amount - refund) };
  }
  function insertEntry(userId, e, opts = {}) {
    const eid = opts.id || id();
    db.prepare(`INSERT INTO bookkeeping_entries (id,user_id,date,type,amount,currency,category,subcategory,account_id,to_account_id,to_amount,
      note,book,tags,location,refund,discount,fee,affects_balance,source_key,raw,created_at,depreciable,depreciation_days,depreciation_end_date,depreciation_residual)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      eid, userId, e.date, e.type, e.amount, e.currency, e.category, e.subcategory, e.accountId, e.toAccountId, e.toAmount,
      e.note, e.book, e.tags, e.location, e.refund, e.discount, e.fee, opts.historical ? 0 : 1, opts.sourceKey || null,
      opts.raw ? JSON.stringify(opts.raw) : null, new Date().toISOString(), e.depreciable ? 1 : 0, e.depreciationDays ?? null, e.depreciationEndDate ?? null, e.depreciationResidual == null ? null : Math.round(e.depreciationResidual * 100));
    catalog.ensureCategory(userId, categoryKind(e.type), e.category, e.subcategory);
    return eid;
  }
  const refundSource = eid => 'linked-refund:v1:' + eid;
  const entryFinancialsChanged = (entry, old) => entry.type !== old.type || entry.date !== old.date ||
    entry.amount !== Number(old.amount) || entry.currency !== old.currency || entry.accountId !== old.account_id ||
    entry.toAccountId !== old.to_account_id || (entry.toAmount ?? null) !== (old.to_amount == null ? null : Number(old.to_amount)) ||
    entry.fee !== Number(old.fee);
  const affectsBalanceChoice = value => value === 'post' || value === true ? true :
    value === 'history' || value === false ? false : null;
  function balanceCutoff(userId, accountId, toAccountId, eid) {
    const ids = [...new Set([accountId, toAccountId].filter(Boolean))];
    if (!ids.length) return '';
    let cutoff = '';
    for (const id of ids) {
      const account = db.prepare('SELECT snapshot_at FROM bookkeeping_accounts WHERE user_id=? AND id=?').get(userId, id);
      const adjustment = db.prepare(`SELECT max(date) AS date FROM bookkeeping_entries
        WHERE user_id=? AND account_id=? AND type='余额调整' AND id<>?`).get(userId, id, eid);
      const value = [account?.snapshot_at, adjustment?.date].filter(Boolean)
        .map(item => String(item).slice(0, 10)).filter(item => /^\d{4}-\d{2}-\d{2}$/.test(item)).sort().at(-1);
      if (!value) return '';
      cutoff = cutoff && cutoff < value ? cutoff : value;
    }
    return cutoff;
  }
  function saveEntry(userId, input, eid) {
    return db.transaction(() => {
      const old = eid && db.prepare('SELECT * FROM bookkeeping_entries WHERE user_id=? AND id=?').get(userId, eid);
      if (eid && !old) fail('账单不存在');
      let historical = old?.affects_balance === 0;
      let normalized = normalizeEntry(userId, input, historical, old ? [old.account_id,old.to_account_id] : [], old);
      if (historical && old && normalized.type !== '余额调整') {
        const cutoff = balanceCutoff(userId, normalized.accountId, normalized.toAccountId, eid);
        const eligible = !!cutoff && normalized.date.slice(0, 10) > cutoff;
        const choice = affectsBalanceChoice(input.affectsBalance);
        if (!eligible && choice === true) fail('该记录发生在余额基准或最近一次余额核对之前，不能计入账户余额');
        if (eligible && (choice === true || (choice === null && entryFinancialsChanged(normalized, old)))) {
          historical = false;
          normalized = normalizeEntry(userId, input, false, old ? [old.account_id,old.to_account_id] : [], old);
        }
      }
      catalog.validateEntry(userId, normalized, old);
      if (old?.source_key?.startsWith('linked-refund:v1:') &&
        (normalized.type !== old.type || normalized.amount !== old.amount || normalized.date !== old.date ||
          normalized.accountId !== old.account_id || normalized.currency !== old.currency)) fail('请在原支出中修改已关联的退款');
      const linked = old && db.prepare('SELECT * FROM bookkeeping_entries WHERE user_id=? AND source_key=?').get(userId, refundSource(eid));
      if (linked && (!['支出', '已报销'].includes(normalized.type) || !input.refundDate &&
        (normalized.amount < linked.amount || normalized.refund !== linked.amount))) {
        fail('请先核对这笔账单关联的退款');
      }
      let refund;
      if (input.refundDate) {
        if (!old || !['支出', '已报销'].includes(normalized.type) || !normalized.accountId) fail('请为原支出选择账户后再记录退款');
        if (normalized.refund <= 0 || normalized.refund > normalized.amount) fail('退款金额必须大于零且不超过原支出');
        const date = entryDate(input.refundDate);
        if (date < normalized.date) fail('退款到账时间不能早于原支出');
        refund = normalizeEntry(userId, {
          type: '退款入账', date, amount: normalized.refund / 100, currency: normalized.currency,
          accountId: normalized.accountId, category: normalized.category, subcategory: normalized.subcategory,
          book: normalized.book, note: text('退款 · ' + (normalized.note || normalized.category), 5000)
        }, false, [normalized.accountId]);
      }
      let raw=old?.raw?JSON.parse(old.raw):null;
      if(raw?.kind==='icost-screenshot-adjustment-v1' && (normalized.type!==old.type || normalized.date!==old.date || normalized.amount!==old.amount || normalized.currency!==old.currency || normalized.accountId!==old.account_id || normalized.fee!==old.fee))raw={...raw,checkpoint:null};
      if(!historical && raw?.reviewedBalance)raw={...raw,reviewedBalance:'posted'};
      if (old) db.prepare('DELETE FROM bookkeeping_entries WHERE user_id=? AND id=?').run(userId, eid);
      const saved = insertEntry(userId, normalized, { id: eid, historical, sourceKey: old?.source_key, raw });
      if (refund) {
        if (linked) db.prepare('DELETE FROM bookkeeping_entries WHERE user_id=? AND id=?').run(userId, linked.id);
        insertEntry(userId, refund, { id: linked?.id, sourceKey: refundSource(saved) });
      }
      return saved;
    })();
  }
  function entries(userId, filter = {}) {
    const clauses = ['e.user_id = ?'], args = [userId];
    if (filter.month) { if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(filter.month)) fail('月份无效'); clauses.push('substr(e.date,1,7)=?'); args.push(filter.month); }
    for (const [key, column] of [['type', 'e.type'], ['currency', 'e.currency'], ['book', 'e.book'], ['category', 'e.category'], ['subcategory', 'e.subcategory']]) {
      if (filter[key]) { clauses.push(column + '=?'); args.push(filter[key]); }
    }
    if (isSalaryOnly(filter.salaryOnly)) {
      clauses.push('e.category IN (' + SALARY_CATEGORIES.map(() => '?').join(',') + ')');
      args.push(...SALARY_CATEGORIES);
    }
    for(const [key,op] of [['start','>='],['end','<=']])if(filter[key]){entryDate(filter[key]+'T00:00:00');clauses.push('substr(e.date,1,10)'+op+'?');args.push(filter[key]);}
    if(filter.start && filter.end && filter.start>filter.end)fail('开始日期不能晚于结束日期');
    if (filter.through) { if (!/^\d{4}-\d{2}-\d{2}$/.test(filter.through)) fail('截止日期无效'); clauses.push('substr(e.date,1,10)<=?'); args.push(filter.through); }
    if (filter.day) { if (!/^\d{4}-\d{2}-\d{2}$/.test(filter.day)) fail('日期无效'); clauses.push('substr(e.date,1,10)=?'); args.push(filter.day); }
    if (filter.flow) {
      const expense = "(e.type IN ('支出','已报销','退款入账','报销入账') OR (e.type!='余额调整' AND e.fee!=0))";
      if (!['expense','income','net'].includes(filter.flow)) fail('收支范围无效');
      clauses.push(filter.flow==='expense'?expense:filter.flow==='income'?"e.type='收入'":"(e.type='收入' OR "+expense+")");
    }
    if (filter.accountId) { clauses.push('(e.account_id=? OR e.to_account_id=?)'); args.push(filter.accountId, filter.accountId); }
    if (filter.q) {
      const fields = ['e.note', 'e.category', 'e.subcategory', 'e.tags', 'e.location'];
      if (!filter.hideAccountSearch) fields.push('a.name', 'b.name');
      clauses.push('(' + fields.map(field => field + ' LIKE ?').join(' OR ') + ')');
      args.push(...fields.map(() => '%' + text(filter.q) + '%'));
    }
    return db.prepare(`SELECT e.*,a.name AS account_name,b.name AS to_account_name,r.date AS refund_posted_at FROM bookkeeping_entries e
      LEFT JOIN bookkeeping_accounts a ON a.id=e.account_id AND a.user_id=e.user_id
      LEFT JOIN bookkeeping_accounts b ON b.id=e.to_account_id AND b.user_id=e.user_id
      LEFT JOIN bookkeeping_entries r ON r.user_id=e.user_id AND r.source_key=('linked-refund:v1:' || e.id) AND r.type='退款入账'
      WHERE ${clauses.join(' AND ')} ORDER BY e.date DESC,e.rowid DESC`).all(...args).map(e => ({
      id: e.id, date: e.date, type: e.type, amount: e.amount / 100, currency: e.currency, category: e.category, subcategory: e.subcategory,
      accountId: e.account_id, toAccountId: e.to_account_id, toAmount: e.to_amount == null ? null : e.to_amount / 100,
      accountName: e.account_name, toAccountName: e.to_account_name, note: e.note, book: e.book, tags: e.tags, location: e.location,
      refund: e.refund / 100, discount: e.discount / 100, fee: e.fee / 100, historical: !e.affects_balance,
      depreciable: Number(e.depreciable) === 1, depreciationDays: e.depreciation_days == null ? null : Number(e.depreciation_days),
      depreciationEndDate: e.depreciation_end_date || null,
      depreciationResidual: e.depreciation_residual == null ? null : Number(e.depreciation_residual) / 100,
      ...(e.refund_posted_at ? {refundPostedAt: e.refund_posted_at} : {}),
      ...(e.source_key && e.raw && JSON.parse(e.raw).reviewedBalance === 'history' ? { reviewedHistory: true } : {}),
      ...(e.type==='余额调整'?screenshotCheckpoint(e.raw):{})
    }));
  }
  function settings(userId) {
    const row = db.prepare('SELECT data FROM bookkeeping_settings WHERE user_id=?').get(userId);
    return row ? JSON.parse(row.data) : { rates: { CNY: 1 }, budgets: {} };
  }
  function saveSettings(userId, input) {
    const next = settings(userId);
    if (input.rates) {
      next.rates = { CNY: 1 };
      for (const [c, v] of Object.entries(input.rates)) {
        currency(c); if (!Number.isFinite(Number(v)) || Number(v) <= 0 || Number(v) > 1e6) fail('汇率必须大于零');
        if (c !== 'CNY') next.rates[c] = Number(v);
      }
    }
    if (input.budgets) {
      next.budgets = {};
      for (const [m, v] of Object.entries(input.budgets)) { if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(m)) fail('预算月份无效'); const n = cents(v, true); if (n < 0) fail('预算不能为负数'); next.budgets[m] = n / 100; }
    }
    db.prepare('INSERT INTO bookkeeping_settings VALUES (?,?) ON CONFLICT(user_id) DO UPDATE SET data=excluded.data').run(userId, JSON.stringify(next));
    return next;
  }
  function savePeriodPreferences(userId, input) {
    if (!['week','month','year','all','range'].includes(input.kind)) fail('日期范围模式无效');
    const date = value => value ? entryDate(value + 'T12:00:00').slice(0,10) : '';
    const period = { kind:input.kind, anchor:date(input.anchor), rangeStart:date(input.rangeStart), rangeEnd:date(input.rangeEnd) };
    if (period.rangeStart && period.rangeEnd && period.rangeStart > period.rangeEnd) fail('开始日期不能晚于结束日期');
    const next = settings(userId); next.period = period;
    db.prepare('INSERT INTO bookkeeping_settings VALUES (?,?) ON CONFLICT(user_id) DO UPDATE SET data=excluded.data').run(userId, JSON.stringify(next));
    return period;
  }
  function saveWeekdayPreferences(userId, input) {
    if (!input || typeof input !== 'object' || typeof input.ignore !== 'boolean') fail('星期消费筛选设置无效');
    const raw = input.threshold;
    let threshold = null;
    if (raw !== null && raw !== undefined && raw !== '') {
      const n = Number(raw);
      if (!Number.isFinite(n) || n <= 0 || n > 1e9) fail('大额支出阈值必须大于 0');
      threshold = n;
    }
    const value = { ignore: input.ignore, threshold };
    const next = settings(userId); next.weekday = value;
    db.prepare('INSERT INTO bookkeeping_settings VALUES (?,?) ON CONFLICT(user_id) DO UPDATE SET data=excluded.data').run(userId, JSON.stringify(next));
    return value;
  }
  function saveAnalysisScope(userId, input) {
    if(typeof input.enabled!=='boolean')fail('排除开关必须为布尔值');
    const owned=accounts(userId),current=settings(userId).analysisScope||{};
    const validate=(group,ids,message)=>{
      if(ids==null)return;
      if(!Array.isArray(ids)||ids.length>200)fail('排除账户列表无效');
      const allowed=new Set(owned.filter(a=>a.group===group).map(a=>a.id));
      if(ids.some(id=>!allowed.has(id)))fail(message);
    };
    validate(SOCIAL_ACCOUNT_GROUP,input.accountIds,'只能选择当前用户社保公积金等分组的账户');
    if(input.rechargeEnabled!==undefined&&typeof input.rechargeEnabled!=='boolean')fail('充值账户排除开关必须为布尔值');
    validate(RECHARGE_ACCOUNT_GROUP,input.rechargeAccountIds,'只能选择当前用户充值账户分组的账户');
    const value={
      enabled:input.enabled,
      accountIds:input.accountIds==null?null:[...new Set(input.accountIds)],
      rechargeEnabled:input.rechargeEnabled===undefined?current.rechargeEnabled===true:input.rechargeEnabled,
      rechargeAccountIds:input.rechargeAccountIds===undefined?(current.rechargeAccountIds??null):(input.rechargeAccountIds==null?null:[...new Set(input.rechargeAccountIds)])
    };
    const next=settings(userId);next.analysisScope=value;
    db.prepare('INSERT INTO bookkeeping_settings VALUES (?,?) ON CONFLICT(user_id) DO UPDATE SET data=excluded.data').run(userId,JSON.stringify(next));
    return value;
  }
  function saveAutoRates(userId, quotes) {
    const next = settings(userId); next.autoRates ||= {};
    for (const [c, quote] of Object.entries(quotes)) {
      currency(c);
      if (c === 'CNY' || !Number.isFinite(quote.rate) || quote.rate <= 0 || !Number.isFinite(Date.parse(quote.fetchedAt))) continue;
      next.autoRates[c] = { rate: quote.rate, source: text(quote.source, 40), asOf: text(quote.asOf, 40) || null,
        fetchedAt: quote.fetchedAt, stale: quote.stale === true };
    }
    db.prepare('INSERT INTO bookkeeping_settings VALUES (?,?) ON CONFLICT(user_id) DO UPDATE SET data=excluded.data').run(userId, JSON.stringify(next));
  }
  function removeEntry(userId, eid) { if (!db.prepare('DELETE FROM bookkeeping_entries WHERE user_id=? AND id=?').run(userId, eid).changes) fail('账单不存在'); }
  function removeAccount(userId, aid) {
    assertUnboundLedgerAccount(db, userId, aid);
    if (db.prepare('SELECT 1 FROM bookkeeping_entries WHERE user_id=? AND (account_id=? OR to_account_id=?)').get(userId, aid, aid)) fail('账户存在账单，请先处理关联账单');
    if (!db.prepare('DELETE FROM bookkeeping_accounts WHERE user_id=? AND id=?').run(userId, aid).changes) fail('账户不存在');
  }
  function reorderAccounts(userId, ids) {
    const actual = accounts(userId).map(a => a.id);
    if (!Array.isArray(ids) || new Set(ids).size !== ids.length || ids.length !== actual.length || ids.some(aid => !actual.includes(aid))) fail('排序列表与当前用户账户不一致，请刷新');
    db.transaction(() => ids.forEach((aid,i) => db.prepare('UPDATE bookkeeping_accounts SET sort_order=? WHERE user_id=? AND id=?').run(i,userId,aid)))();
  }
  function archiveAccount(userId, aid, archived) {
    if (archived) assertUnboundLedgerAccount(db, userId, aid);
    if (typeof archived !== 'boolean') fail('归档状态无效');
    if (!db.prepare('UPDATE bookkeeping_accounts SET archived=? WHERE user_id=? AND id=?').run(archived?1:0,userId,aid).changes) fail('账户不存在');
  }
  function adjust(userId, aid, input) {
    assertUnboundLedgerAccount(db, userId, aid);
    return db.transaction(() => {
      const a = accounts(userId).find(a => a.id === aid); if (!a) fail('账户不存在');
      const delta = cents(input.balance, true) - cents(a.balance, true);
      return saveEntry(userId, { type: '余额调整', amount: delta / 100, currency: a.currency, accountId: aid,
        date: input.date, category: '余额调整', note: input.note || '手动核对余额' });
    })();
  }
  function importRows(userId, rows, accountSnapshots = [], decisions = null) {
    if (!Array.isArray(rows) || rows.length > 50000) fail('导入记录超出限制');
    if (!Array.isArray(accountSnapshots) || accountSnapshots.length > 500) fail('账户快照无效');
    return db.transaction(() => {
      let createdAccounts = 0, inserted = 0, duplicates = 0;
      const accountMap = new Map(accounts(userId).map(a => [a.name, a]));
      for (const a of accountSnapshots) {
        if (!accountMap.has(a.name)) { const aid = saveAccount(userId, a); accountMap.set(a.name, { id: aid, currency: a.currency }); createdAccounts++; }
      }
      const resolve = (name, c) => {
        if (!name) return null;
        let a = accountMap.get(name);
        if (!a) { const aid = saveAccount(userId, { name, currency: c, group: '待核对账户', balance: 0 }); a = { id: aid }; accountMap.set(name, a); createdAccounts++; }
        return a.id;
      };
      for (const [index,row] of rows.entries()) {
        if (!row.sourceKey) fail('导入记录缺少来源标识');
        if (db.prepare('SELECT 1 FROM bookkeeping_entries WHERE user_id=? AND source_key=?').get(userId, row.sourceKey)) { duplicates++; continue; }
        const decision=decisions?.[index];
        if (decision==='skip') continue;
        const accountId = resolve(row.accountName, row.currency), toAccountId = resolve(row.toAccountName, row.currency);
        const historical=decision!=='post';
        const e = normalizeEntry(userId, { ...row, accountId, toAccountId }, historical, historical?[accountId,toAccountId]:[]);
        if (historical && TRANSFER_TYPES.includes(e.type)) e.toAmount = null;
        const raw=decisions?{...row.raw,reviewedBalance:historical?'history':'posted'}:row.raw;
        insertEntry(userId, e, { historical, sourceKey: row.sourceKey, raw }); inserted++;
      }
      return { inserted, duplicates, createdAccounts };
    })();
  }
  function importBalanceAdjustments(userId, rows, {apply=false}={}) {
    if(!Array.isArray(rows) || !rows.length || rows.length>2000)fail('余额调整数据须为非空数组且不超过 2000 条');
    return db.transaction(()=>{
      const accountMap=new Map(accounts(userId).map(a=>[a.name,a])), seen=new Map();
      let inserted=0,duplicates=0;
      for(const row of rows) {
        const a=accountMap.get(row.accountName);if(!a || a.currency!==row.currency)fail('截图账户不存在或货币不匹配');
        const before=cents(row.beforeBalance,true),after=cents(row.afterBalance,true),date=entryDate(row.date);
        cents((after-before)/100,true);
        if(a.snapshotAt && date.slice(0,10)>a.snapshotAt.slice(0,10))fail('历史调整时间不能晚于账户快照');
        const source=text(row.source,500);if(!source)fail('截图记录缺少来源');
        const key='icost-screenshot-adjustment:v1:'+crypto.createHash('sha256').update(a.id+'|'+date).digest('hex');
        const raw={kind:'icost-screenshot-adjustment-v1',source,datePrecision:'minute',checkpoint:{before:before/100,after:after/100}};
        const old=db.prepare('SELECT raw FROM bookkeeping_entries WHERE user_id=? AND source_key=?').get(userId,key);
        const prior=old?.raw?JSON.parse(old.raw):seen.get(key);
        if(prior) {if(JSON.stringify(prior.checkpoint)!==JSON.stringify(raw.checkpoint))fail('重复截图的调整余额不一致，请核对');duplicates++;continue;}
        seen.set(key,raw);
        if(apply) {
          const e=normalizeEntry(userId,{date,type:'余额调整',amount:(after-before)/100,currency:a.currency,accountId:a.id,category:'余额调整',note:'截图补录：'+source+'（金额为调整差额，不计入收支）'},true,[a.id]);
          insertEntry(userId,e,{historical:true,sourceKey:key,raw});
        }
        inserted++;
      }
      return {inserted,duplicates,accounts:new Set(rows.map(r=>r.accountName)).size,applied:apply};
    })();
  }
  function backup(userId) {
    return db.transaction(()=>({version:1,userId,createdAt:new Date().toISOString(),tables:Object.fromEntries(
      ['accounts','entries','settings','categories','groups'].map(name=>['bookkeeping_'+name,db.prepare('SELECT * FROM bookkeeping_'+name+' WHERE user_id=?').all(userId)])
    )}))();
  }
  return { accounts, saveAccount, entries, saveEntry, removeEntry, removeAccount, reorderAccounts, archiveAccount, adjust, settings, saveSettings, savePeriodPreferences, saveWeekdayPreferences, saveAnalysisScope, saveAutoRates, importRows, importBalanceAdjustments, backup, catalog };
}

export function summarize(entries) {
  const totals = {}, categories = {}, incomeCategories = {}, days = {};
  for (const e of entries) {
    if (isBalanceOnlyEntry(e)) continue;
    const t = totals[e.currency] ||= { income: 0, expense: 0, refund: 0, reimbursement: 0, fees: 0, transfers: 0 };
    const amount = cents(e.amount, true), fee = cents(e.fee || 0, true);
    let expense = 0, income = 0;
    if (['支出', '已报销'].includes(e.type)) expense = amount;
    if (e.type === '收入') income = amount;
    if (e.type === '退款入账') { t.refund += amount; expense = -amount; }
    if (e.type === '报销入账') { t.reimbursement += amount; expense = -amount; }
    if (TRANSFER_TYPES.includes(e.type)) t.transfers += amount;
    if (e.type !== '余额调整') expense += fee;
    t.income += income; t.expense += expense; t.fees += fee;
    const categoryKey = JSON.stringify([e.currency, e.category]);
    categories[categoryKey] = (categories[categoryKey] || 0) + expense;
    if(e.type==='收入') {
      const item=incomeCategories[categoryKey] ||= {amount:0,count:0};
      item.amount+=income;item.count++;
    }
    const dayKey = JSON.stringify([e.currency, e.date.slice(0, 10)]);
    const d = days[dayKey] ||= { expense: 0, income: 0 }; d.expense += expense; d.income += income;
  }
  return {
    totals: Object.fromEntries(Object.entries(totals).map(([c, t]) => [c, Object.fromEntries(Object.entries({ ...t, net: t.income - t.expense }).map(([k, v]) => [k, v / 100]))])),
    categories: Object.entries(categories).map(([k, v]) => { const [currency, category] = JSON.parse(k); return { currency, category, amount: v / 100 }; }).sort((a, b) => b.amount - a.amount),
    incomeCategories: Object.entries(incomeCategories).map(([k,v])=>{const [currency,category]=JSON.parse(k);return {currency,category,amount:v.amount/100,count:v.count};}).sort((a,b)=>b.amount-a.amount),
    days: Object.entries(days).map(([k, v]) => { const [currency, date] = JSON.parse(k); return { currency, date, income: v.income / 100, expense: v.expense / 100 }; }).sort((a, b) => a.date.localeCompare(b.date))
  };
}
