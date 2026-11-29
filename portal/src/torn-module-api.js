import { handleTornChainApi } from './torn-chain.js';
import { handleFactionApi } from './torn-factions.js';
import { handleTornShoppingApi } from './torn-shopping.js';
import { handleTornUsersApi } from './torn-users.js';
import { handleCompanyAlertsApi } from './torn-company-alerts.js';

const handlers = {
  'torn-company-alerts': handleCompanyAlertsApi,
  'torn-users': handleTornUsersApi,
  'torn-shopping': handleTornShoppingApi,
  'torn-factions': handleFactionApi,
  'torn-chain': handleTornChainApi
};

export function tornModuleApiHandler(id) {
  if (!Object.hasOwn(handlers, id)) return undefined;
  return (req, res, url, session, { json, config }) => handlers[id](req, res, url, session, json, config);
}
