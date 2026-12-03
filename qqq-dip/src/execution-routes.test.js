import test from 'node:test';
import assert from 'node:assert/strict';
import { registerExecutionRoutes } from './execution-routes.js';

function fixture(initialRound) {
  const routes = { get: {}, post: {}, put: {}, delete: {} };
  const app = Object.fromEntries(Object.keys(routes).map((method) => [method, (path, ...handlers) => {
    routes[method][path] = handlers.at(-1);
  }]));
  let round = initialRound;
  let reads = 0;
  const store = {
    getRound: async () => { reads++; return structuredClone(round); },
    setRound: async (value) => { round = structuredClone(value); },
    addAction: async (value) => value
  };
  registerExecutionRoutes(app, {
    store, quotes: {}, liveEval: async () => ({}), refreshEvaluation: async () => ({ ok: true }),
    hasDipPermission: () => true, requireDip: () => (_req, _res, next) => next(),
    canViewActions: () => true, visibleActions: (_req, rows) => rows,
    canViewFunds: () => true, canViewLots: () => true
  });
  return { handler: routes.post['/api/actions'], getRound: store.getRound, get reads() { return reads; } };
}

function response() {
  return {
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
}

function request(body) {
  return { headers: { 'x-portal-permissions': Buffer.from('["service:qqq-dip:tier-exec:edit"]').toString('base64url') }, body };
}

test('cancel rejects prototype-property tiers before reading or mutating the round', async () => {
  const fixtureState = fixture({ executionPlans: {} });
  const res = response();
  await fixtureState.handler(request({ type: 'execute', operation: 'cancel', tier: '__proto__' }), res);
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error, '档位无效');
  assert.equal(fixtureState.reads, 0);
  assert.equal({}.cancelled, undefined);
});

test('cancel still updates a valid execution tier', async () => {
  const fixtureState = fixture({ executionPlans: { T2: { id: 'plan-2', cancelled: false } } });
  const res = response();
  await fixtureState.handler(request({ type: 'execute', operation: 'cancel', tier: 'T2', planId: 'plan-2' }), res);
  assert.equal(res.body.ok, true);
  assert.equal((await fixtureState.getRound()).executionPlans.T2.cancelled, true);
});
