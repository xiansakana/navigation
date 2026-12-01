#!/usr/bin/env node
import { loadConfig } from '../src/storage.js';
import { massiveRequestOptions } from '../../shared/massive-auth.js';

const config = loadConfig();
const poly = 'O:BULL270115C00005000';
const key = config.polygonApiKey;
const today = new Date();
const fmt = (d) => d.toISOString().slice(0, 10);
const from = fmt(new Date(today.getTime() - 86400000 * 10));
const to = fmt(today);

const urls = [
  ['day-range', `https://api.polygon.io/v2/aggs/ticker/${encodeURIComponent(poly)}/range/1/day/${from}/${to}?adjusted=true&sort=asc&limit=15`],
  ['hour-range', `https://api.polygon.io/v2/aggs/ticker/${encodeURIComponent(poly)}/range/1/hour/${from}/${to}?adjusted=true&sort=asc&limit=50`],
  ['min-range', `https://api.polygon.io/v2/aggs/ticker/${encodeURIComponent(poly)}/range/1/minute/${fmt(today)}/${to}?adjusted=true&sort=desc&limit=5`],
];
for (const [label, url] of urls) {
  const res = await fetch(url, massiveRequestOptions(key));
  const body = await res.json();
  console.log(label, res.status, body.status, body.error || '', 'n=', body.resultsCount ?? body.results?.length);
  console.log(JSON.stringify(body.results?.slice(-3), null, 2));
}
