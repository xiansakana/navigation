export function finnhubRequestOptions(apiKey) {
  return { headers: { 'X-Finnhub-Token': apiKey }, redirect: 'error' };
}
