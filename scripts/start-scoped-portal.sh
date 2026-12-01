#!/bin/bash

load_portal_service_user() {
    [[ "$ROOT" == /opt/navigation && "${NAVIGATION_DATABASE_ENGINE:-}" == postgres ]] || return 0
    local identities
    identities="$(bash "$ROOT/scripts/configure-portal-service-user.sh")" || return
    read -r NAVIGATION_PORTAL_UID NAVIGATION_PORTAL_GID <<< "$identities"
    export NAVIGATION_PORTAL_UID NAVIGATION_PORTAL_GID
    if [[ -f "$ROOT/portal/data/knowledge-storage.json" ]]; then
        bash "$ROOT/scripts/configure-knowledge-storage-user.sh" || return
        export NAVIGATION_KNOWLEDGE_STORAGE_SHARED_FILES=1
    fi
}

verify_portal_service_user() {
    local pid="$1"
    [[ "$pid" =~ ^[1-9][0-9]*$ ]] || return 1
    node --input-type=module - "$pid" <<'JS'
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const status = readFileSync('/proc/' + process.argv[2] + '/status', 'utf8');
for (const [name, value] of [['Uid', process.env.NAVIGATION_PORTAL_UID], ['Gid', process.env.NAVIGATION_PORTAL_GID]]) {
  assert.deepEqual(status.match(new RegExp('^' + name + ':[ \\t]+(.+)$', 'm'))?.[1].trim().split(/\s+/), Array(4).fill(value));
}
assert.match(status, /^Groups:[ \t]*$/m);
assert.match(status, /^NoNewPrivs:\s+1$/m);
for (const name of ['CapEff', 'CapBnd', 'CapAmb']) {
  assert.equal(BigInt('0x' + status.match(new RegExp('^' + name + ':[ \\t]+([0-9a-f]+)$', 'm'))[1]), 1024n);
}
JS
}

preflight_portal_service_user() (
    cd "$ROOT" || exit
    local port shadow
    port="$(node --input-type=module -e "import {createServer} from 'node:net';const s=createServer();s.listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})")" || exit
    NAVIGATION_PORTAL_PREFLIGHT_PORT="$port" bash "$ROOT/scripts/launch-portal-account.sh" &
    shadow=$!
    trap 'kill "$shadow" 2>/dev/null || true; wait "$shadow" 2>/dev/null || true' EXIT
    NAVIGATION_PORTAL_VERIFY_PORT="$port" node "$ROOT/scripts/verify-platform.mjs" --portal-account || exit
    verify_portal_service_user "$shadow"
)

start_portal() {
    local config="$ROOT/portal/ecosystem.config.cjs" pid previous_uid previous_database_role
    if [[ -z "${NAVIGATION_PORTAL_UID:-}" ]]; then
        pm2 startOrRestart "$config" --update-env
        return
    fi
    preflight_portal_service_user || return
    pid="$(pm2 pid portal | tail -n 1)"
    previous_uid="$(ps -p "$pid" -o euid= 2>/dev/null | tr -d ' ')"
    if [[ -r "/proc/$pid/environ" ]]; then
        previous_database_role="$(tr '\0' '\n' < "/proc/$pid/environ" | sed -n 's/^NAVIGATION_POSTGRES_APP_ROLE=//p')"
    fi
    if [[ "$previous_uid" == 0 ]]; then pm2 delete portal || return; fi
    if pm2 startOrRestart "$config" --update-env \
        && node "$ROOT/scripts/verify-platform.mjs" --portal-account \
        && verify_pm2_postgres_env portal \
        && verify_portal_service_user "$(pm2 pid portal | tail -n 1)"; then
        if [[ "$ROOT" == /opt/navigation && -f "$ROOT/stock-manage/config.json" ]]; then
            setfacl -x u:navigation-portal "$ROOT/stock-manage/config.json" || return
            if runuser -u navigation-portal -- test -r "$ROOT/stock-manage/config.json"; then
                echo 'Unexpected Portal access to the stock service configuration' >&2
                return 1
            fi
        fi
        return 0
    fi
    if [[ "$previous_uid" == 0 ]]; then
        pm2 delete portal 2>/dev/null || true
        env -u NAVIGATION_PORTAL_UID -u NAVIGATION_PORTAL_GID pm2 start "$config" || return
        node "$ROOT/scripts/verify-platform.mjs" --portal-account || return
        echo 'Portal account cutover failed and the previous process was restored' >&2
    elif [[ "$previous_database_role" == navigation_app && "${NAVIGATION_PORTAL_POSTGRES_ROLE:-}" == 1 ]]; then
        unset NAVIGATION_PORTAL_POSTGRES_ROLE
        load_pm2_postgres_env portal || return
        pm2 startOrRestart "$config" --update-env || return
        node "$ROOT/scripts/verify-platform.mjs" --portal-account || return
        verify_pm2_postgres_env portal || return
        echo 'Portal database role cutover failed and the previous role was restored' >&2
    fi
    return 1
}
