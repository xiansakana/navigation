// Federal Reserve H.10 weekly release. Every cross in a row uses the same
// observation date; this is official published data, not a live quote.
export const FED_H10_SERIES = {
  USD: ['DEXCHUS', false], HKD: ['DEXHKUS', false], JPY: ['DEXJPUS', false],
  MYR: ['DEXMAUS', false], EUR: ['DEXUSEU', true], GBP: ['DEXUSUK', true], SGD: ['DEXSIUS', false]
};
const FED_MARKETS = {
  USD: 'CHINA, P.R.', HKD: 'HONG KONG', JPY: 'JAPAN', MYR: 'MALAYSIA',
  EUR: '*EMU MEMBERS', GBP: '*UNITED KINGDOM', SGD: 'SINGAPORE'
};
const dayMs = 86400000;
const valid = n => Number.isFinite(n) && n > 0 && n < 1e6;

export function parseFedWeeklyFx(html, series = FED_H10_SERIES) {
  const release = /Release Date:\s*([A-Z][a-z]+ \d{1,2}, \d{4})/.exec(html)?.[1];
  const published = Date.parse(release + ' UTC');
  const table = /<table\b[^>]*class="statistics"[^>]*>([\s\S]*?)<\/table>/i.exec(html)?.[1];
  if (!Number.isFinite(published) || !table) return [];
  const cells = row => [...row.matchAll(/<(?:th|td)\b[^>]*>([^<]*)<\/(?:th|td)>/gi)]
    .map(match => match[1].trim());
  const [header, ...rows] = [...table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map(match => cells(match[1]));
  if (header?.[0] !== 'COUNTRY' || header[1] !== 'CURRENCY' || header.length !== 7) return [];
  const year = new Date(published).getUTCFullYear();
  const dates = header.slice(2).map(label => {
    if (!/^[A-Za-z]+\.? \d{1,2}$/.test(label)) return NaN;
    const observation = Date.parse(label + ' ' + year + ' UTC');
    return observation > published ? Date.parse(label + ' ' + (year - 1) + ' UTC') : observation;
  });
  if (dates.some((date, index) => !Number.isFinite(date) || date >= published || date < published - 14 * dayMs ||
      (index && date - dates[index - 1] !== dayMs))) return [];
  const markets = new Map(rows.map(row => [row[0], row.slice(2)]));
  const yuan = markets.get(FED_MARKETS.USD);
  if (!yuan) return [];
  return dates.flatMap((date, index) => {
    const cny = Number(yuan[index]);
    if (!valid(cny)) return [];
    return Object.entries(FED_MARKETS).flatMap(([currency, country]) => {
      const value = Number(markets.get(country)?.[index]);
      const rate = currency === 'USD' ? cny : series[currency][1] ? cny * value : cny / value;
      return valid(value) && valid(rate) ? [{ currency, date: new Date(date).toISOString().slice(0, 10), rate, source: 'fed-h10-weekly' }] : [];
    });
  });
}
