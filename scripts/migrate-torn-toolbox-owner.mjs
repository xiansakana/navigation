// One-time migration: assign legacy Torn toolbox watchers to the built-in admin
// account so that per-owner isolation does not expose them to newly signed-in users.
// Idempotent: a version marker prevents re-assigning after an administrator has
// deliberately moved a watcher to another owner.
//
// Usage: node scripts/migrate-torn-toolbox-owner.mjs [--root /opt/navigation]

import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
let root = process.cwd();
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--root' && args[i + 1]) root = args[++i];
}
const dir = path.resolve(root, 'torn-toolbox-desktop');
const OWNER = 'usr_admin';
const MARKER = 'ownerMigrationVersion';
const VERSION = 1;

let changed = 0;
for (const service of ['undercut', 'company']) {
  const file = path.join(dir, `config.${service}.json`);
  if (!fs.existsSync(file)) {
    console.log(`${service}: config missing, skipped`);
    continue;
  }
  const config = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (config[MARKER] >= VERSION) {
    console.log(`${service}: already migrated (v${config[MARKER]})`);
    continue;
  }
  const watchers = config[service]?.watchers;
  if (!Array.isArray(watchers)) {
    config[MARKER] = VERSION;
    fs.writeFileSync(file, JSON.stringify(config, null, 2) + '\n', { mode: 0o660 });
    console.log(`${service}: no watchers, marker set`);
    continue;
  }
  let assigned = 0;
  for (const watcher of watchers) {
    if (!watcher.ownerId) { watcher.ownerId = OWNER; assigned++; }
  }
  config[MARKER] = VERSION;
  fs.writeFileSync(file, JSON.stringify(config, null, 2) + '\n', { mode: 0o660 });
  changed += assigned;
  console.log(`${service}: assigned ${assigned} watcher(s) to ${OWNER}`);
}
console.log(`done, ${changed} watcher(s) assigned`);
