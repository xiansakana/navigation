#!/bin/bash

load_qq_bot_postgres_env() {
    local secret=/etc/navigation/qq-bot-postgres-password
    [[ -f "$secret" ]] || return 0
    if [[ -L "$secret" || "$(stat -c '%a %u' "$secret")" != '600 0' ]]; then
        echo 'QQ Bot database credential permissions are invalid' >&2
        return 1
    fi
    NAVIGATION_POSTGRES_URL="$(node --input-type=module - "$secret" <<'JS'
import { readFileSync } from 'node:fs';
const url = new URL(process.env.NAVIGATION_POSTGRES_URL);
const password = readFileSync(process.argv[2], 'utf8').trim();
if (!/^[a-f0-9]{64}$/.test(password)) throw new Error('Invalid QQ Bot database password');
url.username = 'navigation_qq_bot';
url.password = password;
url.searchParams.delete('user');
url.searchParams.delete('password');
process.stdout.write(url.href);
JS
)" || return
    export NAVIGATION_POSTGRES_URL NAVIGATION_POSTGRES_APP_ROLE=navigation_qq_bot NAVIGATION_QQ_BOT_POSTGRES_ROLE=1
    local alias
    for alias in ${!NAVIGATION_@}; do
        if [[ "$alias" = NAVIGATION_*_POSTGRES_URL ]]; then
            export "$alias=$NAVIGATION_POSTGRES_URL"
        fi
    done
    (
        cd "$ROOT" || exit
        node --input-type=module <<'JS'
import { loadConfig } from './qq-bot/src/config.js';
import { getPostgresCodexIdentity, getPostgresMonitoring } from './qq-bot/src/postgres.js';
const config = loadConfig();
if (config.codex?.enabled && !config.codex.externalExecutor) throw new Error('QQ Bot requires the external Codex worker');
const db = await getPostgresMonitoring();
try { await (await getPostgresCodexIdentity())(); }
finally { await db.close(); }
JS
    )
}
