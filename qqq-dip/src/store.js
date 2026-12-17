import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { resolveRoot } from './config.js';
import { DEFAULT_EVENTS, emptyRound } from './playbook.js';
import { portfolioDipLots } from './portfolio-lots.js';
import {
  getPortfolioCash,
  setPortfolioCash,
  migrateDipCashOnce,
  getPortfolioStore
} from '../../shared/db/portfolio-bridge.js';

function parseJson(text, fallback) {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

export function paginateActions(actions, { limit = 100, offset = 0, source = 'all' } = {}) {
  const all = Array.isArray(actions) ? actions : [];
  const rows = source === 'auto' || source === 'user'
    ? all.filter((action) => action.source === source)
    : all;
  const start = Math.max(0, Number(offset) || 0);
  const lim = Math.max(1, Math.min(Number(limit) || 100, 500));
  return {
    total: rows.length,
    limit: lim,
    offset: start,
    source,
    items: rows.slice(start, start + lim)
  };
}

export function defaultNotify(seed = {}) {
  return {
    desktop: seed.desktop === true,
    qq: {
      enabled: seed.qq?.enabled !== false,
      url: seed.qq?.url || 'http://127.0.0.1:8787/notify',
      token: seed.qq?.token || ''
    },
    slack: { enabled: seed.slack?.enabled === true },
    targets: Array.isArray(seed.targets) && seed.targets.length
      ? seed.targets
      : [{ id: 't-default', type: 'group', groupId: '', atUserId: '', userId: '' }],
    events: { ...DEFAULT_EVENTS, ...(seed.events || {}) }
  };
}

export function defaultCash() {
  return { cashUsd: 0, cashCny: 0, usdCnyRate: 7.2, fxSource: null, fxUpdatedAt: null };
}

export function defaultSettings() {
  return {
    variant: 'default',
    autoStart: false,
    intervalSeconds: 30,
    showSpy: true,
    soxlEnabled: false
  };
}

function emptyData(config) {
  return {
    cash: defaultCash(),
    round: emptyRound(),
    settings: defaultSettings(),
    notify: defaultNotify(config?.notify),
    quotes: {},
    lots: [],
    actions: []
  };
}

export async function createStore(config) {
  const dbPath = path.resolve(resolveRoot(), config.dbPath || 'data/qqq-dip.db');
  const jsonPath = dbPath.replace(/\.db$/i, '.json');
  fs.mkdirSync(path.dirname(jsonPath), { recursive: true });

  let data = emptyData(config);
  if (fs.existsSync(jsonPath)) {
    data = { ...emptyData(config), ...parseJson(fs.readFileSync(jsonPath, 'utf8'), {}) };
    data.cash = { ...defaultCash(), ...(data.cash || {}) };
    data.round = { ...emptyRound(), ...(data.round || {}) };
    data.settings = { ...defaultSettings(), ...(data.settings || {}) };
    data.notify = defaultNotify(data.notify);
    data.quotes = data.quotes && typeof data.quotes === 'object' ? data.quotes : {};
    data.lots = Array.isArray(data.lots) ? data.lots : [];
    data.actions = Array.isArray(data.actions) ? data.actions : [];
  }

  const canonicalQqToken = String(config?.notify?.qq?.token || '').trim();

  function resolveNotifyToken(stored) {
    const saved = String(stored || '').trim();
    if (canonicalQqToken) return canonicalQqToken;
    return saved;
  }

  function syncNotifyToken() {
    if (!canonicalQqToken) return;
    const stored = String(data.notify?.qq?.token || '').trim();
    if (stored !== canonicalQqToken) {
      data.notify = defaultNotify({
        ...data.notify,
        qq: { ...data.notify?.qq, token: canonicalQqToken }
      });
    }
  }

  syncNotifyToken();

  // One-time: import dip JSON cash into portfolio only when holdings pocket is 0.
  await migrateDipCashOnce({ ...defaultCash(), ...(data.cash || {}) });
  data.cash = { ...defaultCash(), ...(await getPortfolioCash()) };

  function persist() {
    const tmp = jsonPath + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, jsonPath);
  }

  async function getCash() {
    const cash = { ...defaultCash(), ...(await getPortfolioCash()) };
    data.cash = cash;
    return { ...cash };
  }

  async function setCash(cash) {
    const prev = await getCash();
    const next = await setPortfolioCash({
      cashUsd: cash.cashUsd != null ? Number(cash.cashUsd) || 0 : prev.cashUsd,
      cashCny: cash.cashCny != null ? Number(cash.cashCny) || 0 : prev.cashCny,
      usdCnyRate: Number(cash.usdCnyRate) > 0 ? Number(cash.usdCnyRate) : prev.usdCnyRate,
      fxSource: cash.fxSource != null ? cash.fxSource : prev.fxSource,
      fxUpdatedAt: cash.fxUpdatedAt != null ? cash.fxUpdatedAt : prev.fxUpdatedAt
    });
    data.cash = { ...defaultCash(), ...next };
    persist();
    return data.cash;
  }

  function getRound() {
    return { ...emptyRound(), ...data.round };
  }

  function setRound(round) {
    data.round = round;
    persist();
    return round;
  }

  function getSettings() {
    return { ...defaultSettings(), ...data.settings };
  }

  function setSettings(patch) {
    data.settings = { ...getSettings(), ...patch };
    persist();
    return data.settings;
  }

  function getNotify() {
    const n = defaultNotify(data.notify);
    n.qq.token = resolveNotifyToken(n.qq.token);
    return n;
  }

  function setNotify(patch, previous = getNotify()) {
    const prev = defaultNotify(previous);
    const incoming = patch || {};
    const qq = { ...prev.qq, ...(incoming.qq || {}) };
    if (!incoming.qq?.token || !String(incoming.qq.token).trim() || String(incoming.qq.token).includes('*')) {
      qq.token = resolveNotifyToken(prev.qq.token);
    }
    const targets = Array.isArray(incoming.targets) ? incoming.targets : prev.targets;
    data.notify = {
      desktop: incoming.desktop ?? prev.desktop,
      qq,
      slack: { enabled: incoming.slack?.enabled ?? prev.slack.enabled },
      targets: targets.map((t, i) => ({
        id: t.id || `t-${Date.now()}-${i}`,
        type: t.type === 'private' ? 'private' : 'group',
        groupId: String(t.groupId || '').trim(),
        atUserId: String(t.atUserId || '').trim(),
        userId: String(t.userId || '').trim()
      })),
      events: { ...DEFAULT_EVENTS, ...prev.events, ...(incoming.events || {}) }
    };
    persist();
    return data.notify;
  }

  function getQuotes() {
    return data.quotes || {};
  }

  function setQuotes(quotes) {
    data.quotes = quotes || {};
    persist();
    return data.quotes;
  }

  function addAction(entry) {
    const row = {
      id: entry.id || randomUUID(),
      ts: entry.ts || new Date().toISOString(),
      type: entry.type || 'signal',
      source: entry.source || 'auto',
      tier: entry.tier || null,
      symbol: entry.symbol || null,
      message: String(entry.message || ''),
      payload: entry.payload != null ? entry.payload : null
    };
    data.actions.unshift(row);
    if (data.actions.length > 1000) data.actions = data.actions.slice(0, 1000);
    persist();
    return row;
  }

  function listActionRows({ limit = 100, offset = 0, source = 'all' } = {}) {
    return paginateActions(data.actions, { limit, offset, source });
  }

  function patchAction(id, patch) {
    const prev = data.actions.find((a) => a.id === id);
    if (!prev || prev.type !== 'note' || prev.source !== 'user' || prev.payload?.syncedTradeIds?.length) return null;
    if (patch.message != null) prev.message = String(patch.message);
    persist();
    return prev;
  }

  async function getLots() {
    const manual = data.lots.filter((lot) => lot.source !== 'portfolio-trade');
    const fillMetadata = data.actions.flatMap((action) => (action.payload?.syncedTradeIds || []).map((id, index) => ({
      id: `portfolio:${id}`, otmClass: action.payload?.legs?.[index]?.otmClass
    })));
    const portfolio = await getPortfolioStore();
    const synced = portfolioDipLots((await portfolio.read()).trades, [...fillMetadata, ...data.lots], data.hiddenTradeLots || []);
    const next = [...manual, ...synced];
    if (JSON.stringify(next) !== JSON.stringify(data.lots)) {
      data.lots = next;
      persist();
    }
    return data.lots.slice();
  }

  function saveLot(lot) {
    const id = lot.id || randomUUID();
    const next = { ...lot, id };
    const idx = data.lots.findIndex((l) => l.id === id);
    if (idx >= 0) data.lots[idx] = next;
    else data.lots.push(next);
    persist();
    return next;
  }

  function removeLot(id) {
    if (data.lots.some((lot) => lot.id === id && lot.source === 'portfolio-trade')) {
      data.hiddenTradeLots = [...new Set([...(data.hiddenTradeLots || []), id])];
    }
    data.lots = data.lots.filter((l) => l.id !== id);
    persist();
  }

  function markFired(key) {
    const round = getRound();
    round.firedAlerts = { ...(round.firedAlerts || {}), [key]: new Date().toISOString() };
    setRound(round);
    return round;
  }

  async function markExecuted(tier, payload) {
    const cashUsd = Math.max(0, Number(payload.cashUsd) || 0);
    const cashCny = Math.max(0, Number(payload.cashCny) || 0);
    const cash = await getCash();
    const usd = payload.usd != null
      ? Number(payload.usd) || 0
      : roundMoneyLocal(cashUsd + (cash.usdCnyRate > 0 ? cashCny / cash.usdCnyRate : 0));
    const round = getRound();
    const previous = round.executed?.[tier] || {};
    round.executed = {
      ...(round.executed || {}),
      [tier]: {
        usd: roundMoneyLocal((Number(previous.usd) || 0) + usd),
        cashUsd: roundMoneyLocal((Number(previous.cashUsd) || 0) + cashUsd),
        cashCny: roundMoneyLocal((Number(previous.cashCny) || 0) + cashCny),
        complete: payload.complete !== false,
        at: new Date().toISOString(),
        note: payload.note || ''
      }
    };
    // Cash deduct is applied once via portfolio-bridge when syncing trades.
    setRound(round);
    return round;
  }

  function roundMoneyLocal(n) {
    return Math.round((Number(n) || 0) * 100) / 100;
  }

  persist();

  return {
    dbPath: jsonPath,
    getCash,
    setCash,
    getRound,
    setRound,
    getSettings,
    setSettings,
    getNotify,
    setNotify,
    getQuotes,
    setQuotes,
    addAction,
    listActionRows,
    patchAction,
    getLots,
    saveLot,
    removeLot,
    markFired,
    markExecuted,
    ensureUser: async () => undefined
  };
}
