export function massiveRequestOptions(apiKey) {
  return { headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {}, redirect: 'error' };
}
