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
