#!/bin/bash

load_codex_worker_postgres_env() {
    local secret=/etc/navigation/codex-worker-postgres-password
    [[ -f "$secret" ]] || return 0
    [[ ! -L "$secret" && "$(stat -c '%a %u' "$secret")" == '600 0' ]] || return 1
    NAVIGATION_POSTGRES_URL="$(node --input-type=module - "$secret" <<'JS'
import { readFileSync } from 'node:fs';
const url = new URL(process.env.NAVIGATION_POSTGRES_URL);
const password = readFileSync(process.argv[2], 'utf8').trim();
if (!/^[a-f0-9]{64}$/.test(password)) throw new Error('Invalid Codex worker database password');
url.username = 'navigation_codex_worker';
url.password = password;
url.searchParams.delete('user');
url.searchParams.delete('password');
process.stdout.write(url.href);
JS
)" || return
    export NAVIGATION_POSTGRES_URL NAVIGATION_POSTGRES_APP_ROLE=navigation_codex_worker NAVIGATION_CODEX_WORKER_POSTGRES_ROLE=1
    local alias
    for alias in ${!NAVIGATION_@}; do
        if [[ "$alias" = NAVIGATION_*_POSTGRES_URL ]]; then export "$alias=$NAVIGATION_POSTGRES_URL"; fi
    done
    (
        cd "$ROOT" || exit
        node --input-type=module <<'JS'
import { getPostgresCodexIdentity, getPostgresMonitoring } from './qq-bot/src/postgres.js';
const db = await getPostgresMonitoring();
try { await (await getPostgresCodexIdentity())(); }
finally { await db.close(); }
JS
    )
}
