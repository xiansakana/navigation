import { fetchJsonWithRetry } from './torn-api.js';
import { toNumber } from './utils.js';
import { historyDate, historyTime } from './company-details-history.js';

// Maps the company page labels shown by 冰蛙宝鉴 to Torn company_type values.
export const COMPANY_TYPE_NAMES = {
  1: 'Hair Salon', 2: 'Law Firm', 3: 'Flower Shop', 4: 'Car Dealership',
  5: 'Clothing Store', 6: 'Gun Shop', 7: 'Game Shop', 8: 'Candle Shop',
  9: 'Toy Shop', 10: 'Adult Novelties', 11: 'Cyber Cafe', 12: 'Grocery Store',
  13: 'Theater', 14: 'Sweet Shop', 15: 'Cruise Line', 16: 'Television Network',
  18: 'Zoo', 19: 'Firework Stand', 20: 'Property Broker', 21: 'Furniture Store',
  22: 'Gas Station', 23: 'Music Store', 24: 'Nightclub', 25: 'Pub',
  26: 'Gents Strip Club', 27: 'Restaurant', 28: 'Oil Rig', 29: 'Fitness Center',
  30: 'Mechanic Shop', 31: 'Amusement Park', 32: 'Lingerie Store',
  33: 'Meat Warehouse', 34: 'Farm', 35: 'Software Corporation',
  36: 'Ladies Strip Club', 37: 'Private Security Firm', 38: 'Mining Corporation',
  39: 'Detective Agency', 40: 'Logistics Management'
};

const FULL_SELECTIONS = 'profile,employees,stock,detailed,news';
const LIMITED_SELECTIONS = 'profile,stock,detailed,news';
const POSITIONS_TTL_MS = 6 * 60 * 60 * 1000;
let positionsCache = null;

export async function fetchCompanyPositions(apiKey, options = {}) {
  const request = options.request || (() => fetchJsonWithRetry(
    'https://api.torn.com/torn/?selections=companies&key=' + encodeURIComponent(apiKey)
  ));
  const data = await request();
  return data?.companies || {};
}

export async function loadCompanyPositions(apiKey, options = {}) {
  if (options.cache !== false && positionsCache && Date.now() - positionsCache.at < POSITIONS_TTL_MS) {
    return positionsCache.value;
  }
  const value = await fetchCompanyPositions(apiKey, options);
  if (options.cache !== false) positionsCache = { at: Date.now(), value };
  return value;
}

function decodeCodePoint(value) {
  return Number.isInteger(value) && value > 0 && value <= 0x10ffff ? String.fromCodePoint(value) : '';
}

function toPlainText(value) {
  return String(value ?? '')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => decodeCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => decodeCodePoint(Number(dec)))
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function largestIndex(required) {
  return required[0] + required[1] < required[2] ? 2 : required[0] > required[1] ? 0 : 1;
}

function middleIndex(required) {
  if ((required[0] - required[1]) * (required[1] - required[2]) > 0) return 1;
  if ((required[0] - required[2]) * (required[2] - required[1]) > 0) return 2;
  return 0;
}

function positiveIndex(required, index) {
  if (required[index] > 0) return index;
  const fallback = required.findIndex(value => value > 0);
  return fallback === -1 ? index : fallback;
}

function efficiencyRatio(required, actual) {
  if (!required || required <= 0) return 1;
  return actual / required <= 1 ? actual / required : 1 + (actual - required) / required * 0.5;
}

function statClass(required, actual) {
  if (!required) return '';
  const ratio = 1.2 * actual / required;
  return ratio < 1 ? 'eff-red' : ratio < 2 ? 'eff-yellow' : 'eff-green';
}

function predictionClass(ratio) {
  return ratio < 1 ? 'eff-red' : ratio < 1.5 ? 'eff-yellow' : 'eff-green';
}

function predictEfficiency(required, actual) {
  if (!required.some(value => value > 0)) return { value: null, ratio: null, className: '', statClasses: ['', '', ''] };
  const bigIndex = positiveIndex(required, largestIndex(required));
  const midIndex = positiveIndex(required, middleIndex(required));
  const bigRequired = required[bigIndex], bigActual = actual[bigIndex];
  const midRequired = required[midIndex], midActual = actual[midIndex];
  const ratio = 0.67 * efficiencyRatio(bigRequired, bigActual) + 0.33 * efficiencyRatio(midRequired, midActual);
  const bonus = (main, sub) => Math.floor(Math.max(0, 5 * Math.log2(1.2 * sub / main)));
  const first = bigRequired ? Math.min(45, bigActual / bigRequired * 45 * 1.2) : 0;
  const second = midRequired ? Math.min(45, midActual / midRequired * 45 * 1.2) : 0;
  const value = Math.floor(first + Math.floor(second + bonus(bigRequired, bigActual) + bonus(midRequired, midActual)));
  return {
    value,
    ratio,
    className: predictionClass(ratio),
    statClasses: required.map((req, index) => statClass(req, actual[index]))
  };
}

export async function fetchCompanyDetails(apiKey, options = {}) {
  const request = options.request || (selections => fetchJsonWithRetry(
    'https://api.torn.com/company/?selections=' + selections + '&key=' + encodeURIComponent(apiKey)
  ));
  try {
    return { data: await request(FULL_SELECTIONS), limitedPermissions: false };
  } catch (error) {
    // Torn error 7: the key cannot read the employee roster (not a director).
    if (error?.apiCode !== 7) throw error;
    return { data: await request(LIMITED_SELECTIONS), limitedPermissions: true };
  }
}

export function normalizeCompanyDetails(payload, meta = {}) {
  const company = payload?.company || {};
  const detailed = payload?.company_detailed || {};
  const typeId = toNumber(company.company_type || detailed.company_type);
  const stock = Object.entries(payload?.company_stock || {}).map(([name, row]) => ({
    name,
    price: toNumber(row?.price),
    soldWorth: toNumber(row?.sold_worth),
    soldAmount: toNumber(row?.sold_amount),
    inStock: toNumber(row?.in_stock),
    cost: toNumber(row?.cost)
  }));
  const positions = meta.positions?.[String(typeId)]?.positions || {};
  const employees = Object.entries(payload?.company_employees || {}).map(([userId, row]) => {
    const effectiveness = row?.effectiveness || {};
    const requirements = positions[row?.position] || {};
    const required = [toNumber(requirements.man_required), toNumber(requirements.int_required), toNumber(requirements.end_required)];
    const actual = [toNumber(row?.manual_labor), toNumber(row?.intelligence), toNumber(row?.endurance)];
    const predicted = predictEfficiency(required, actual);
    return {
      id: String(userId),
      name: row?.name || '未知员工',
      position: row?.position || '未指定职位',
      daysInCompany: toNumber(row?.days_in_company),
      manualLabor: toNumber(row?.manual_labor),
      intelligence: toNumber(row?.intelligence),
      endurance: toNumber(row?.endurance),
      workingStats: toNumber(effectiveness.working_stats),
      lastActionAt: toNumber(row?.last_action?.timestamp) || null,
      lastActionText: row?.last_action?.relative || '',
      status: row?.status?.description || '',
      settledIn: toNumber(effectiveness.settled_in),
      merits: toNumber(effectiveness.merits),
      directorEducation: toNumber(effectiveness.director_education),
      management: toNumber(effectiveness.management),
      addiction: toNumber(effectiveness.addiction),
      inactivity: toNumber(effectiveness.inactivity),
      total: toNumber(effectiveness.total),
      wage: toNumber(row?.wage),
      predicted: predicted.value,
      effectivenessRatio: predicted.ratio,
      predictedClass: predicted.className,
      statClasses: predicted.statClasses
    };
  });
  const allNews = Object.values(payload?.news || {})
    .map(row => ({ timestamp: toNumber(row?.timestamp), text: toPlainText(row?.news) }))
    .filter(row => row.timestamp && row.text)
    .sort((a, b) => b.timestamp - a.timestamp);
  const news = allNews.slice(0, 8);
  // 每个结算日（按北京时间）Torn 日报的发布时间，用于判断当天日报是否已生成。
  const reportTimes = {};
  for (const row of allNews) {
    if (!/report:\s*We had a total of/i.test(row.text)) continue;
    const at = new Date(row.timestamp * 1000);
    const date = historyDate(at);
    if (!reportTimes[date]) reportTimes[date] = historyTime(at);
  }

  const soldWorth = stock.reduce((sum, row) => sum + row.soldWorth, 0);
  const soldAmount = stock.reduce((sum, row) => sum + row.soldAmount, 0);
  const inStock = stock.reduce((sum, row) => sum + row.inStock, 0);
  const stockCost = stock.reduce((sum, row) => sum + row.soldAmount * row.cost, 0);
  const wages = employees.reduce((sum, row) => sum + row.wage, 0);
  const dailyIncome = toNumber(company.daily_income || detailed.daily_income);
  const advertisingBudget = toNumber(detailed.advertising_budget);

  return {
    watcherId: meta.watcherId || null,
    watcherLabel: meta.watcherLabel || '',
    fetchedAt: meta.fetchedAt || Math.floor(Date.now() / 1000),
    limitedPermissions: meta.limitedPermissions === true,
    name: company.name || '未命名公司',
    companyType: COMPANY_TYPE_NAMES[typeId] || (typeId ? '未知类型 (' + typeId + ')' : '未知类型'),
    rating: toNumber(company.rating || detailed.rating),
    employeesHired: toNumber(company.employees_hired ?? detailed.employees_hired ?? employees.length),
    employeesCapacity: toNumber(company.employees_capacity ?? detailed.employees_capacity),
    dailyIncome,
    weeklyIncome: toNumber(company.weekly_income || detailed.weekly_income),
    dailyCustomers: toNumber(company.daily_customers || detailed.daily_customers),
    daysOld: toNumber(company.days_old || detailed.days_old),
    trainsAvailable: toNumber(detailed.trains_available),
    advertisingBudget,
    summary: {
      employeeCount: employees.length,
      wages,
      soldWorth,
      soldAmount,
      inStock,
      stockCost,
      averagePrice: soldAmount ? Math.round(soldWorth / soldAmount) : 0,
      estimatedProfit: dailyIncome - wages - advertisingBudget - stockCost,
      totalEffectiveness: employees.reduce((sum, row) => sum + row.total, 0)
    },
    stock: stock.sort((a, b) => b.inStock - a.inStock),
    employees,
    news,
    reportTimes
  };
}

export async function loadCompanyDetails(apiKey, meta = {}, options = {}) {
  const result = await fetchCompanyDetails(apiKey, options);
  let positions = {};
  try { positions = await loadCompanyPositions(apiKey, options); }
  catch (error) { console.error('[company-details] 岗位数据读取失败:', error.message); }
  return normalizeCompanyDetails(result.data, { ...meta, limitedPermissions: result.limitedPermissions, positions });
}
