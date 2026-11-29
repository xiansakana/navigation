#!/bin/bash

load_deployed_postgres_env() {
    local file=/etc/navigation/postgres.env
    if [[ -L "$file" || "$(stat -c %u "$file")" != 0 ]] || (( (8#$(stat -c %a "$file") & 077) != 0 )); then
        echo 'PostgreSQL 环境文件权限无效。' >&2
        return 1
    fi
    set -a
    # shellcheck disable=SC1090
    source "$file"
    set +a
    [[ "${NAVIGATION_DATABASE_ENGINE:-}" == postgres && -n "${NAVIGATION_POSTGRES_URL:-}" && -n "${NAVIGATION_POSTGRES_DATABASE:-}" ]]
}

load_pm2_postgres_env() {
    [[ -f /etc/navigation/postgres.env ]] || return 0
    load_deployed_postgres_env || return
    [[ "${NAVIGATION_POSTGRES_APP_ROLE:-}" == navigation_app ]] || return 0
    local pid entry name
    pid="$(pm2 pid "$1" | tail -n 1)"
    if [[ "$pid" =~ ^[1-9][0-9]*$ && -r "/proc/$pid/environ" ]]; then
        # PM2 merges the old environment into restarts, including retired aliases.
        while IFS= read -r -d '' entry; do
            name="${entry%%=*}"
            if [[ "$name" =~ ^NAVIGATION_[A-Z0-9_]+_POSTGRES_URL$ ]]; then
                export "$name=$NAVIGATION_POSTGRES_URL"
            fi
        done < "/proc/$pid/environ"
    fi
}

verify_application_postgres_process() {
    [[ "${NAVIGATION_POSTGRES_APP_ROLE:-}" == navigation_app ]] || return 0
    /usr/bin/node --input-type=module - "$1" "$2" <<'JS'
import { readFileSync } from 'node:fs';
const [, , pid, service] = process.argv;
if (!/^[1-9][0-9]*$/.test(pid)) throw new Error('Missing PID for ' + service);
const env = readFileSync('/proc/' + pid + '/environ', 'utf8').split('\0');
const urls = env.filter(value => /^NAVIGATION_(?:.+_)?POSTGRES_URL=/.test(value));
const expected = process.env.NAVIGATION_POSTGRES_URL;
if (!env.includes('NAVIGATION_POSTGRES_APP_ROLE=navigation_app') ||
    !env.includes('NAVIGATION_POSTGRES_URL=' + expected) ||
    urls.some(value => value.slice(value.indexOf('=') + 1) !== expected)) {
  throw new Error('Expected application database role is not active for ' + service);
}
console.log(service + ' uses the PostgreSQL application role');
JS
}

verify_pm2_postgres_env() {
    [[ "${NAVIGATION_POSTGRES_APP_ROLE:-}" == navigation_app ]] || return 0
    local pid
    pid="$(pm2 pid "$1" | tail -n 1)"
    verify_application_postgres_process "$pid" "$1"
}
