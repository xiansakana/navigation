import { createStore } from './store.js';
import { createPostgresStore } from './postgres-store.js';

export function openStore(config, database) {
  return database ? createPostgresStore(config, database) : createStore(config);
}
