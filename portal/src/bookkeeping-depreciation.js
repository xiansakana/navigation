const DEPRECIABLE_TYPES = ['支出', '已报销'];
const rounded = n => Math.round((n + Number.EPSILON) * 100) / 100;
const dayNum = date => Math.round(Date.parse(String(date).slice(0, 10) + 'T12:00:00Z') / 86400000);
const fromDayNum = n => new Date(n * 86400000).toISOString().slice(0, 10);
const todayBeijing = () => new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
const monthEnd = month => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);

export function normalizeDepreciation(input = {}, date, type, costCents = null) {
  const enabled = DEPRECIABLE_TYPES.includes(type) &&
    [true, 1, '1', 'true', 'on'].includes(input.depreciable);
  if (!enabled) return { depreciable: false, depreciationDays: null, depreciationEndDate: null, depreciationResidual: null };
  const rawDays = input.depreciationDays ?? input.depreciation_days;
  let depreciationDays = null;
  if (rawDays !== '' && rawDays != null) {
    const days = Number(rawDays);
    if (!Number.isInteger(days) || days <= 0 || days > 36500) throw new Error('折旧使用天数须为 1 至 36500 的整数');
    depreciationDays = days;
  }
  const rawEnd = input.depreciationEndDate ?? input.depreciation_end_date;
  let depreciationEndDate = null;
  if (rawEnd) {
    const end = String(rawEnd).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(end) || !Number.isFinite(dayNum(end))) throw new Error('折旧截止日格式无效');
    const purchase = String(date).slice(0, 10), today = todayBeijing();
    if (end < purchase || end > today) throw new Error('折旧截止日须在购买日与今天之间');
    depreciationEndDate = end;
  }
  const rawResidual = input.depreciationResidual ?? input.depreciation_residual;
  let depreciationResidual = 0;
  if (rawResidual !== '' && rawResidual != null) {
    const n = Number(rawResidual);
    if (!Number.isFinite(n) || n < 0) throw new Error('折旧残值不能为负数');
    depreciationResidual = Math.round(n * 100) / 100;
  }
  if (costCents != null && depreciationResidual * 100 > costCents) throw new Error('折旧残值不能超过实付金额');
  return { depreciable: true, depreciationDays, depreciationEndDate, depreciationResidual };
}

function unionDays(intervals) {
  if (!intervals.length) return 0;
  intervals.sort((a, b) => a[0] - b[0]);
  let total = 0, current = intervals[0];
  for (let i = 1; i < intervals.length; i++) {
    const [start, end] = intervals[i];
    if (start <= current[1] + 1) current[1] = Math.max(current[1], end);
    else { total += current[1] - current[0] + 1; current = [start, end]; }
  }
  return total + current[1] - current[0] + 1;
}

function rangeOf(filter, today, entries) {
  const dates = entries.map(e => String(e.date).slice(0, 10));
  const earliest = dates.length ? dates.reduce((a, b) => a < b ? a : b) : today;
  let start = filter.start || (filter.month ? filter.month + '-01' : filter.day || earliest);
  let end = filter.end || (filter.month ? monthEnd(filter.month) : filter.day || today);
  if (filter.through) end = filter.through;
  if (end > today) end = today;
  if (start > end) start = end;
  return { start, end };
}

export function depreciationSummary(entries = [], filter = {}, today = todayBeijing(), quote = null) {
  const start = rangeOf(filter, today, entries), calendarDays = dayNum(start.end) - dayNum(start.start) + 1;
  const missingCurrencies = new Set(), intervals = [], items = [];
  let total = 0, activeDailyAverage = 0, activeCount = 0, disposedCount = 0, assetTotal = 0, residualTotal = 0;
  const currencyFilter = filter.currency || '';
  for (const e of entries) {
    if (!e || !e.depreciable || !DEPRECIABLE_TYPES.includes(e.type)) continue;
    if (currencyFilter && e.currency !== currencyFilter) continue;
    const purchase = String(e.date || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(purchase)) continue;
    const residual = Number(e.depreciationResidual || 0);
    const cost = Number(e.amount || 0) - Number(e.refund || 0) - residual;
    if (!(cost > 0)) continue;
    const rate = e.currency === 'CNY' ? 1 : Number(e.historicalRate) > 0 ? Number(e.historicalRate) : quote?.(e.currency, purchase)?.rate;
    if (!Number.isFinite(rate) || rate <= 0) { missingCurrencies.add(e.currency); continue; }
    const costCny = rounded(cost * rate);
    const endDate = e.depreciationEndDate || null;
    const limit = dayNum(endDate || today);
    const holding = Math.max(1, limit - dayNum(purchase) + 1);
    const days = e.depreciationDays > 0 ? Math.min(Number(e.depreciationDays), holding) : holding;
    const serviceEnd = dayNum(purchase) + days - 1;
    const rawDaily = costCny / days, daily = rounded(rawDaily);
    const overlapStart = Math.max(dayNum(purchase), dayNum(start.start));
    const overlapEnd = Math.min(serviceEnd, dayNum(start.end));
    const rangeDays = overlapEnd >= overlapStart ? overlapEnd - overlapStart + 1 : 0;
    const rangeAmount = rounded(rawDaily * rangeDays);
    if (rangeDays > 0) { intervals.push([overlapStart, overlapEnd]); total += rawDaily * rangeDays; }
    if (!endDate) { activeCount++; activeDailyAverage += rawDaily; }
    else disposedCount++;
    assetTotal += costCny;
    residualTotal += residual * rate;
    items.push({ id: e.id, date: purchase, note: e.note || '', currency: e.currency, amount: Number(e.amount || 0), refund: Number(e.refund || 0),
      residual, costCny, rate, days, daily, endDate, serviceEnd: fromDayNum(serviceEnd), rangeDays, rangeAmount, active: !endDate });
  }
  const activeDays = unionDays(intervals);
  return {
    count: items.length, activeCount, disposedCount,
    assetTotal: rounded(assetTotal), residualTotal: rounded(residualTotal), rangeStart: start.start, rangeEnd: start.end,
    calendarDays, activeDays, total: rounded(total),
    dailyAverage: activeDays ? rounded(total / activeDays) : 0,
    activeDailyAverage: rounded(activeDailyAverage),
    missingCurrencies: [...missingCurrencies],
    items: items.sort((a, b) => a.date.localeCompare(b.date) || a.note.localeCompare(b.note)),
    note: '独立折旧统计：按勾选账单的实付成本（扣已退款与回收残值）直线摊销；未填年限按购买日到截止日/今天摊完；截止日之后不再计入。仅跟随时间范围与货币筛选，不影响收支、星期、分类和资产统计；外币按账单日历史汇率折算 CNY。'
  };
}
