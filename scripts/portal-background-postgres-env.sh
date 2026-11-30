#!/bin/bash

load_portal_background_postgres_env() {
    local secret=/etc/navigation/portal-background-postgres-password
    [[ -f "$secret" ]] || return 0
    if [[ -L "$secret" || "$(stat -c '%a %u' "$secret")" != '600 0' ]]; then
        echo 'Portal background database credential permissions are invalid' >&2
        return 1
    fi
    NAVIGATION_POSTGRES_URL="$(/usr/bin/node --input-type=module - "$secret" <<'JS'
import { readFileSync } from 'node:fs';
const url = new URL(process.env.NAVIGATION_POSTGRES_URL);
const password = readFileSync(process.argv[2], 'utf8').trim();
if (!/^[a-f0-9]{64}$/.test(password)) throw new Error('Invalid Portal background database password');
url.username = 'navigation_portal_background';
url.password = password;
url.searchParams.delete('user');
url.searchParams.delete('password');
process.stdout.write(url.href);
JS
)" || return
    export NAVIGATION_POSTGRES_URL NAVIGATION_POSTGRES_APP_ROLE=navigation_portal_background
    export NAVIGATION_PORTAL_BACKGROUND_POSTGRES_ROLE=1
    local alias
    for alias in ${!NAVIGATION_@}; do
        if [[ "$alias" = NAVIGATION_*_POSTGRES_URL ]]; then
            export "$alias=$NAVIGATION_POSTGRES_URL"
        fi
    done
    /usr/bin/node --input-type=module <<'JS'
import { portalPostgresDatabase } from './portal/src/postgres.js';
import { verifyConfiguredPostgres } from './shared/db/postgres/readiness.js';
const db = portalPostgresDatabase(process.env.NAVIGATION_POSTGRES_URL);
try { await verifyConfiguredPostgres(db); }
finally { await db.close(); }
JS
}
