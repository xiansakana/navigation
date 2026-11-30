#!/bin/bash

verify_qq_bot_user() {
    local pid
    pid="$(pm2 pid qq-bot | tail -n 1)"
    node --input-type=module - "$pid" <<'JS'
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const pid = process.argv[2];
assert.match(pid, /^[1-9][0-9]*$/);
const status = readFileSync('/proc/' + pid + '/status', 'utf8');
const { NAVIGATION_QQ_BOT_UID: uid, NAVIGATION_QQ_BOT_GID: gid } = process.env;
for (const [field, id] of [['Uid', uid], ['Gid', gid]]) {
  assert.deepEqual(status.match(new RegExp('^' + field + ':[ \\t]+(.+)$', 'm'))?.[1].trim().split(/\s+/), Array(4).fill(id));
}
assert.ok(status.match(/^Groups:[ \t]*(.*)$/m)?.[1].trim().split(/\s+/).every(group => !group || group === gid));
assert.match(status, /^CapEff:\s+0+$/m);
assert.match(status, /^NoNewPrivs:\s+1$/m);
const env = readFileSync('/proc/' + pid + '/environ', 'utf8').split('\0');
for (const entry of ['NAVIGATION_INTEGRATIONS_CONFIG=/etc/navigation/qq-bot/integrations.json',
  'NAVIGATION_CODEX_CONFIG=/etc/navigation/qq-bot/codex.json', 'NAVIGATION_QQ_BOT_POSTGRES_ROLE=1']) assert.ok(env.includes(entry));
console.log('QQ Bot dedicated account and configuration verified');
JS
}

verify_qq_bot_ready() {
    local port
    port="$(node --input-type=module -e 'import { loadConfig } from "./src/config.js"; process.stdout.write(String(loadConfig().server.port || 8787))')" || return
    curl --fail --silent --show-error --retry 10 --retry-delay 1 --retry-connrefused \
        --retry-max-time 35 --max-time 5 "http://127.0.0.1:$port/readyz"
}

start_qq_bot() {
    local ecosystem="$ROOT/qq-bot/ecosystem.config.cjs"
    if [[ "$ROOT" != /opt/navigation || "${NAVIGATION_QQ_BOT_POSTGRES_ROLE:-}" != 1 ]]; then
        pm2 startOrRestart "$ecosystem" --update-env
        return
    fi
    local pid previous_uid identities
    pid="$(pm2 pid qq-bot | tail -n 1)"
    if [[ "$pid" =~ ^[1-9][0-9]*$ ]]; then
        previous_uid="$(ps -o euid= -p "$pid" | tr -d ' ')"
    fi
    identities="$(bash "$ROOT/scripts/configure-qq-bot-user.sh")" || return
    read -r NAVIGATION_QQ_BOT_UID NAVIGATION_QQ_BOT_GID <<< "$identities"
    export NAVIGATION_QQ_BOT_UID NAVIGATION_QQ_BOT_GID
    if pm2 describe qq-bot >/dev/null 2>&1 && [[ "${previous_uid:-}" != "$NAVIGATION_QQ_BOT_UID" ]]; then
        pm2 delete qq-bot || return
    fi
    if pm2 startOrRestart "$ecosystem" --update-env && verify_qq_bot_ready && verify_qq_bot_user; then
        return 0
    fi
    if [[ "${previous_uid:-}" == 0 ]]; then
        if pm2 describe qq-bot >/dev/null 2>&1; then pm2 delete qq-bot || return; fi
        unset NAVIGATION_QQ_BOT_UID NAVIGATION_QQ_BOT_GID
        pm2 startOrRestart "$ecosystem" --update-env || return
        verify_qq_bot_ready || return
        pm2 save || return
        echo 'Restored the previous QQ Bot system account after the cutover failed.' >&2
    fi
    return 1
}
