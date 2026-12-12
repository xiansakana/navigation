export function selectAffordableCall(contracts, { band, expiryWindow, expiries = [], budget, now = Date.now() }) {
  const inExpiryWindow = (expiry) => expiryWindow?.from && expiryWindow?.to
    ? /^\d{4}-\d{2}-\d{2}$/.test(String(expiry)) && expiry >= expiryWindow.from && expiry <= expiryWindow.to
    : expiries.includes(expiry);
  const eligible = contracts.filter((c) => c.strike >= band?.low && c.strike <= band?.high
    && inExpiryWindow(c.expiry) && (!c.sharesPerContract || c.sharesPerContract === 100));
  const quoted = eligible.filter((c) => Number.isFinite(c.ask) && c.ask > 0
    && Number.isFinite(Date.parse(c.asOf)) && now - Date.parse(c.asOf) <= 86400000
    && Date.parse(c.asOf) <= now + 300000);
  const costCents = (c) => Math.round(c.ask * 10000);
  const affordable = quoted.filter((c) => costCents(c) <= Math.round(budget * 100));
  const mid = (band?.low + band?.high) / 2;
  const expiryMidpoint = expiryWindow?.from && expiryWindow?.to
    ? (Date.parse(`${expiryWindow.from}T00:00:00Z`) + Date.parse(`${expiryWindow.to}T00:00:00Z`)) / 2
    : null;
  const expiryDistance = (row) => expiryMidpoint == null
    ? 0 : Math.abs(Date.parse(`${row.expiry}T00:00:00Z`) - expiryMidpoint);
  const hasActivity = (row) => Number(row.openInterest) > 0 || Number(row.volume) > 0;
  const spreadPct = (row) => Number.isFinite(row.bid) && row.bid >= 0 && row.ask >= row.bid
    ? (row.ask - row.bid) / ((row.ask + row.bid) / 2 || row.ask) : Infinity;
  affordable.sort((a, b) => Number(hasActivity(b)) - Number(hasActivity(a))
    || spreadPct(a) - spreadPct(b)
    || (Number(b.openInterest) || 0) - (Number(a.openInterest) || 0)
    || (Number(b.volume) || 0) - (Number(a.volume) || 0)
    || expiryDistance(a) - expiryDistance(b)
    || Math.abs(a.strike - mid) - Math.abs(b.strike - mid) || a.ask - b.ask);
  const contract = affordable[0];
  const lowest = contract ? null : quoted.reduce((best, row) => (
    !best || costCents(row) < costCents(best) ? row : best
  ), null);
  return contract ? { contract, shares: Math.floor(Math.round(budget * 100) / costCents(contract)),
    oneContractCost: Math.round(contract.ask * 10000) / 100 } : {
    shares: 0, skipped: true,
    reason: quoted.length ? '预算不足一张合规期权，跳过并保留期权预算'
      : '缺少合规合约的有效卖价，暂停期权建议并保留预算',
    minimumCost: lowest ? costCents(lowest) / 100 : null,
    referenceContract: lowest?.ticker ? { ticker: lowest.ticker, ask: lowest.ask, strike: lowest.strike, expiry: lowest.expiry } : null
  };
}
