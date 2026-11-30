#!/bin/bash

load_stock_postgres_env() {
    local secret=/etc/navigation/stock-manage-postgres-password
    [[ -f "$secret" ]] || return 0
    [[ ! -L "$secret" && "$(stat -c '%a %u' "$secret")" == '600 0' ]] || return 1
    NAVIGATION_POSTGRES_URL="$(node --input-type=module - "$secret" <<'JS'
import { readFileSync } from 'node:fs';
const url = new URL(process.env.NAVIGATION_POSTGRES_URL);
const password = readFileSync(process.argv[2], 'utf8').trim();
if (!/^[a-f0-9]{64}$/.test(password)) throw new Error('Invalid stock database password');
url.username = 'navigation_stock_manage';
url.password = password;
url.searchParams.delete('user');
url.searchParams.delete('password');
process.stdout.write(url.href);
JS
)" || return
    export NAVIGATION_POSTGRES_URL NAVIGATION_POSTGRES_APP_ROLE=navigation_stock_manage NAVIGATION_STOCK_POSTGRES_ROLE=1
    local alias
    for alias in ${!NAVIGATION_@}; do
        if [[ "$alias" = NAVIGATION_*_POSTGRES_URL ]]; then export "$alias=$NAVIGATION_POSTGRES_URL"; fi
    done
    (
        cd "$ROOT/stock-manage" || exit
        node --input-type=module <<'JS'
import pg from 'pg';
import { createPostgresPool } from '../shared/db/postgres/pool.js';
import { verifyConfiguredPostgres } from '../shared/db/postgres/readiness.js';
const db = createPostgresPool(pg.Pool, process.env.NAVIGATION_POSTGRES_URL, 'navigation-stock-deployment');
try {
  await verifyConfiguredPostgres(db);
  await db.query("SELECT user_id,symbol,date,close FROM navigation.bookkeeping_security_prices WHERE source LIKE 'verified-backfill:%' LIMIT 1");
} finally { await db.close(); }
JS
    )
}
