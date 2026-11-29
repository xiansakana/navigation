#!/bin/bash

load_torn_worker_postgres_env() {
    NAVIGATION_POSTGRES_URL="$(/usr/bin/node --input-type=module <<'JS'
import { readFileSync } from 'node:fs';
const url = new URL(process.env.NAVIGATION_POSTGRES_URL);
const password = readFileSync('/etc/navigation/torn-worker-postgres-password', 'utf8').trim();
if (!/^[a-f0-9]{64}$/.test(password)) throw new Error('Invalid Torn worker database password');
url.username = 'navigation_torn_worker';
url.password = password;
url.searchParams.delete('user');
url.searchParams.delete('password');
process.stdout.write(url.href);
JS
)" || return
    export NAVIGATION_POSTGRES_URL NAVIGATION_TORN_POSTGRES_RESTRICTED=1
    local alias
    for alias in ${!NAVIGATION_@}; do
        if [[ "$alias" = NAVIGATION_*_POSTGRES_URL ]]; then
            # PM2 retains old environment names across an in-place restart.
            export "$alias=$NAVIGATION_POSTGRES_URL"
        fi
    done
}
