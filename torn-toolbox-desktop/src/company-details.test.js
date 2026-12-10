import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchCompanyDetails, loadCompanyDetails, normalizeCompanyDetails } from './company-details.js';

const payload = {
  company: {
    name: '测试公司', company_type: 40, rating: 9, employees_hired: 2,
    employees_capacity: 20, daily_income: 10000, weekly_income: 60000,
    days_old: 300, daily_customers: 50
  },
  company_detailed: { trains_available: 12, advertising_budget: 500 },
  company_stock: {
    Oil: { price: 100, sold_worth: 6000, sold_amount: 60, in_stock: 10, cost: 50 },
    TV: { price: 200, sold_worth: 4000, sold_amount: 20, in_stock: 5, cost: 100 }
  },
  company_employees: {
    123: {
      name: '员工甲', position: 'Trainer', days_in_company: 100,
      manual_labor: 1000, intelligence: 2000, endurance: 3000, wage: 800,
      last_action: { timestamp: 1700000000, relative: '5m ago' },
      status: { description: 'Okay' },
      effectiveness: {
        working_stats: 6000, total: 450, settled_in: 100, merits: 8,
        director_education: 5, management: 4, addiction: 0, inactivity: -1
      }
    },
    456: { name: '员工乙', position: 'Janitor', wage: 200, effectiveness: { total: 100 } }
  },
  news: {
    1: { news: '公司报告', timestamp: 1700000000 },
    2: { news: '员工加入', timestamp: 1699900000 }
  }
};

test('normalizeCompanyDetails maps profile, stock, employees and summary', () => {
  const details = normalizeCompanyDetails(payload, { watcherId: 'w1', watcherLabel: '账号 1' });
  assert.equal(details.name, '测试公司');
  assert.equal(details.companyType, 'Logistics Management');
  assert.equal(details.trainsAvailable, 12);
  assert.equal(details.summary.wages, 1000);
  assert.equal(details.summary.soldWorth, 10000);
  assert.equal(details.summary.averagePrice, 125);
  assert.equal(details.summary.stockCost, 5000);
  assert.equal(details.summary.estimatedProfit, 3500);
  assert.equal(details.stock.length, 2);
  assert.equal(details.employees.length, 2);
  assert.equal(details.employees[0].name, '员工甲');
  assert.equal(details.employees[0].total, 450);
  assert.equal(details.news.length, 2);
  assert.equal(details.news[0].text, '公司报告');
});

test('normalizeCompanyDetails tolerates missing employee permission', () => {
  const details = normalizeCompanyDetails({ company: payload.company }, { limitedPermissions: true });
  assert.equal(details.limitedPermissions, true);
  assert.equal(details.employees.length, 0);
  assert.equal(details.summary.wages, 0);
});

test('fetchCompanyDetails retries without employees on Torn error 7', async () => {
  const seen = [];
  const request = async selections => {
    seen.push(selections);
    if (selections.includes('employees')) {
      const error = new Error('not a director');
      error.apiCode = 7;
      throw error;
    }
    return payload;
  };
  const result = await fetchCompanyDetails('key', { request });
  assert.equal(result.limitedPermissions, true);
  assert.deepEqual(seen, ['profile,employees,stock,detailed,news', 'profile,stock,detailed,news']);
});

test('fetchCompanyDetails propagates other API errors', async () => {
  const error = new Error('bad key');
  error.apiCode = 2;
  await assert.rejects(() => fetchCompanyDetails('key', {
    request: async () => { throw error; }
  }), /bad key/);
});

test('loadCompanyDetails combines fetch and normalization', async () => {
  const details = await loadCompanyDetails('key', { watcherId: 'w1' }, {
    request: async () => payload
  });
  assert.equal(details.watcherId, 'w1');
  assert.equal(details.name, '测试公司');
  assert.equal(details.limitedPermissions, false);
});
