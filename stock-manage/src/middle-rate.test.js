import test from 'node:test';
import assert from 'node:assert/strict';
import {
  fetchFilingMonthMiddleRates,
  filingMonthRateRange,
  clearMiddleRateCache
} from './middle-rate.js';

function mockResponse(records, head = ['USD/CNY', 'HKD/CNY']) {
  return {
    ok: true,
    status: 200,
    json: async () => ({ data: { head }, records })
  };
}

test('filing month rate range maps to the previous calendar month', () => {
  assert.deepEqual(filingMonthRateRange('2027-03'), {
    filingMonth: '2027-03',
    startDate: '2027-02-01',
    endDate: '2027-02-28'
  });
  assert.deepEqual(filingMonthRateRange('2027-01'), {
    filingMonth: '2027-01',
    startDate: '2026-12-01',
    endDate: '2026-12-31'
  });
  assert.throws(() => filingMonthRateRange('2027-13'), /申报月份/);
});

test('fetches USD/CNY and HKD/CNY middle rates for the previous month last published day', async () => {
  clearMiddleRateCache();
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url);
    const parsed = new URL(url);
    const currency = parsed.searchParams.get('currency');
    if (currency === 'USD/CNY') {
      return mockResponse([
        { date: '2026-10-30', values: ['7.1234'] },
        { date: '2026-10-29', values: ['7.0000'] }
      ]);
    }
    if (currency === 'HKD/CNY') {
      return mockResponse([
        { date: '2026-10-30', values: ['0.91234'] },
        { date: '2026-10-29', values: ['0.90000'] }
      ]);
    }
    throw new Error('unexpected currency');
  };
  const rates = await fetchFilingMonthMiddleRates('2026-11', {
    fetchImpl,
    now: new Date('2026-12-18T04:00:00.000Z'),
    useCache: false
  });
  assert.equal(urls.length, 2);
  for (const url of urls) {
    const parsed = new URL(url);
    assert.equal(parsed.searchParams.get('startDate'), '2026-10-01');
    assert.equal(parsed.searchParams.get('endDate'), '2026-10-31');
  }
  assert.equal(rates.usdCnyRate, 7.1234);
  assert.equal(rates.hkdCnyRate, 0.91234);
  assert.equal(rates.rateDate, '2026-10-30');
  assert.equal(rates.requestedDate, '2026-10-31');
  assert.equal(rates.source, 'cfets');
});

test('rejects filing months whose previous month has not ended yet', async () => {
  let calls = 0;
  await assert.rejects(() => fetchFilingMonthMiddleRates('2027-01', {
    fetchImpl: async () => { calls += 1; return mockResponse([]); },
    now: new Date('2026-12-18T04:00:00.000Z'),
    useCache: false
  }), /上一月尚未结束/);
  assert.equal(calls, 0);
});

test('retries and reports a clear error when CFETS fails', async () => {
  let calls = 0;
  await assert.rejects(() => fetchFilingMonthMiddleRates('2026-11', {
    fetchImpl: async () => { calls += 1; throw new Error('network down'); },
    now: new Date('2026-12-18T04:00:00.000Z'),
    useCache: false
  }), /自动获取 2026-11 申报对应的上一月人民币汇率中间价失败/);
  assert.ok(calls >= 2, `expected retries, got ${calls} calls`);
});