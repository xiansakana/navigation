import { createStore } from './store.js';
import { createPostgresStore } from './postgres-store.js';

export function openStore(config, database, options = {}) {
  return database ? createPostgresStore(config, database, options) : createStore(config);
}
