#!/bin/bash

start_legacy_portal_background() {
    if pm2 describe portal-background >/dev/null 2>&1; then
        pm2 restart portal-background --update-env
    else
        pm2 start "$ROOT/portal/src/background.js" --cwd "$ROOT/portal" --name portal-background --kill-timeout 3600000 \
            --interpreter "${NAVIGATION_NODE:-node}"
    fi
}

verify_portal_background_process() {
    local pid
    sleep 1
    pid="$(pm2 pid portal-background | tail -n 1)"
    /usr/bin/node --input-type=module - "$pid" <<'JS'
import assert from 'node:assert/strict';
import { readFile, readlink } from 'node:fs/promises';
import { basename } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { portalPostgresDatabase } from './portal/src/postgres.js';

const [pid] = process.argv.slice(2);
assert.match(pid, /^[1-9][0-9]*$/);
const env = (await readFile('/proc/' + pid + '/environ', 'utf8')).split('\0');
for (const value of ['PORTAL_CONFIG_PATH=/etc/navigation/portal-background/portal.json',
  'PICLIST_CONFIG_PATH=/etc/navigation/portal-background/piclist.json', 'NAVIGATION_PORTAL_BACKGROUND_POSTGRES_ROLE=1']) {
  assert.ok(env.includes(value), 'Unexpected Portal background configuration');
}
const status = await readFile('/proc/' + pid + '/status', 'utf8');
const { NAVIGATION_PORTAL_BACKGROUND_UID: uid, NAVIGATION_PORTAL_BACKGROUND_GID: gid } = process.env;
for (const [field, expected] of [['Uid', uid], ['Gid', gid]]) {
  assert.deepEqual(status.match(new RegExp('^' + field + ':[ \\t]+(.+)$', 'm'))?.[1].trim().split(/\s+/),
    Array(4).fill(expected));
}
assert.ok(status.match(/^Groups:[ \t]*(.*)$/m)?.[1].trim().split(/\s+/).every(group => !group || group === gid));
assert.match(status, /^CapEff:\s+0+$/m);
assert.match(status, /^NoNewPrivs:\s+1$/m);

const db = portalPostgresDatabase(process.env.NAVIGATION_POSTGRES_URL);
try {
  // Confirm the new worker has opened its own database connections and still runs after its first heartbeat.
  await delay(11000);
  assert.equal(basename(await readlink('/proc/' + pid + '/exe')), 'node');
  const { rows: [row] } = await db.query(`SELECT count(*)::int AS workers FROM pg_stat_activity
    WHERE usename=current_user AND pid<>pg_backend_pid()`);
  assert.ok(row.workers > 0, 'Portal background did not open its database connection');
} finally { await db.close(); }
console.log('Portal background dedicated account and process permissions verified');
JS
}

start_scoped_portal_background() {
    local identities previous_uid pid
    identities="$(bash "$ROOT/scripts/configure-portal-background-user.sh")" || return
    read -r NAVIGATION_PORTAL_BACKGROUND_UID NAVIGATION_PORTAL_BACKGROUND_GID <<< "$identities"
    export NAVIGATION_PORTAL_BACKGROUND_UID NAVIGATION_PORTAL_BACKGROUND_GID
    pid="$(pm2 pid portal-background | tail -n 1)"
    if [[ "$pid" =~ ^[1-9][0-9]*$ ]]; then
        previous_uid="$(ps -o euid= -p "$pid" | tr -d ' ')"
    fi
    if pm2 describe portal-background >/dev/null 2>&1 && [[ "${previous_uid:-}" != "$NAVIGATION_PORTAL_BACKGROUND_UID" ]]; then
        pm2 delete portal-background || return
    fi
    if pm2 startOrRestart "$ROOT/scripts/portal-background.ecosystem.config.cjs" --update-env &&
        verify_portal_background_process; then
        return 0
    fi
    if [[ "${previous_uid:-}" == 0 ]]; then
        if pm2 describe portal-background >/dev/null 2>&1; then pm2 delete portal-background || return; fi
        start_legacy_portal_background || return
        verify_pm2_postgres_env portal-background || return
        pm2 save || return
        echo 'Restored the previous Portal background account after the cutover failed.' >&2
    fi
    return 1
}
