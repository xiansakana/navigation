const dayMillis = 86400000;
const dateKey = time => new Date(time).toISOString().slice(0, 10);

export function applyReconstructedAssets(points, reconstruction, excluded, today) {
  if (!reconstruction?.start || !points.length) return points;
  const accounts = Object.entries(reconstruction.accounts).filter(([id]) => !excluded.has(id));
  const result = points.filter(point => point.date < reconstruction.start);
  let index = 0;
  for (let time = Date.parse(reconstruction.start); time <= Date.parse(today); time += dayMillis) {
    const date = dateKey(time);
    while (index + 1 < points.length && points[index + 1].date <= date) index++;
    const original = points[index];
    const point = original.date === date ? original : {
      ...original, date, asOf: original.date, source: 'carried'
    };
    if (point.source === 'current') {
      result.push(point);
      continue;
    }
    let delta = 0;
    let estimatedPrice = false;
    const startingBalances = [];
    const affected = accounts.filter(([, account]) => Object.hasOwn(account.points, date));
    for (const [, account] of affected) {
      const adjustment = account.points[date];
      delta += adjustment.delta;
      estimatedPrice ||= adjustment.estimatedPrice === true;
      if (account.start === date && account.initialCny) {
        startingBalances.push({ name: account.name, value: account.initialCny });
      }
    }
    if (!affected.length) {
      result.push(point);
      continue;
    }
    result.push({
      ...point,
      balance: Math.round((point.balance + delta) * 100) / 100,
      source: 'reconstructed',
      asOf: date,
      ...(estimatedPrice ? { estimatedPrice } : {}),
      ...(startingBalances.length ? { startingBalances } : {})
    });
  }
  return result;
}
