#!/bin/bash

load_qqq_dip_postgres_env() {
    local secret=/etc/navigation/qqq-dip-postgres-password
    [[ -f "$secret" ]] || return 0
    [[ ! -L "$secret" && "$(stat -c '%a %u' "$secret")" == '600 0' ]] || return 1
    NAVIGATION_POSTGRES_URL="$(node --input-type=module - "$secret" <<'JS'
import { readFileSync } from 'node:fs';
const url = new URL(process.env.NAVIGATION_POSTGRES_URL);
const password = readFileSync(process.argv[2], 'utf8').trim();
if (!/^[a-f0-9]{64}$/.test(password)) throw new Error('Invalid QQQ dip database password');
url.username = 'navigation_qqq_dip';
url.password = password;
url.searchParams.delete('user');
url.searchParams.delete('password');
process.stdout.write(url.href);
JS
)" || return
    export NAVIGATION_POSTGRES_URL NAVIGATION_POSTGRES_APP_ROLE=navigation_qqq_dip NAVIGATION_QQQ_DIP_POSTGRES_ROLE=1
    local alias
    for alias in ${!NAVIGATION_@}; do
        if [[ "$alias" = NAVIGATION_*_POSTGRES_URL ]]; then export "$alias=$NAVIGATION_POSTGRES_URL"; fi
    done
    (
        cd "$ROOT/qqq-dip" || exit
        node --input-type=module <<'JS'
import pg from 'pg';
import { createPostgresPool } from '../shared/db/postgres/pool.js';
import { verifyConfiguredPostgres } from '../shared/db/postgres/readiness.js';
const db = createPostgresPool(pg.Pool, process.env.NAVIGATION_POSTGRES_URL, 'navigation-qqq-dip-deployment');
try { await verifyConfiguredPostgres(db); }
finally { await db.close(); }
JS
    )
}
