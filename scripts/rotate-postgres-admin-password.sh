#!/bin/bash
set -euo pipefail
umask 077

container="${1:-navigation-postgres-postgres-1}"
secret="${2:-/opt/navigation-postgres/postgres-password}"
mounted=/run/secrets/navigation_postgres_password
[[ -f "$secret" && ! -L "$secret" ]]
test "$(stat -c '%a %u' "$secret")" = '600 0'
test "$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/run/secrets/navigation_postgres_password"}}{{.Source}}{{end}}{{end}}' "$container")" = "$secret"
exec 9>"$secret.rotate.lock"
flock -x 9

admin=(docker exec -i "$container" psql -X -qAt -v ON_ERROR_STOP=1 -U navigation_db_admin -d navigation)
tcp_login() {
    printf '%s\n' "$(< "$1")" | docker exec -i "$container" sh -c '
        IFS= read -r PGPASSWORD
        export PGPASSWORD LC_ALL=C PGCONNECT_TIMEOUT=5
        exec psql -X -w -qAt -v ON_ERROR_STOP=1 -h 127.0.0.1 -U navigation_db_admin -d navigation -c "SELECT current_user"
    '
}
set_password() {
    local password
    password="$(cat "$1")"
    printf '%s\n%s\n' "$password" "$password" | "${admin[@]}" -c '\password navigation_db_admin'
}
write_secret() {
    python3 - "$1" "$secret" <<'PY'
import os
import stat
import sys

source, target = sys.argv[1:]
with open(source, 'rb') as file:
    data = file.read()
fd = os.open(target, os.O_WRONLY | os.O_NOFOLLOW)
with os.fdopen(fd, 'wb') as file:
    info = os.fstat(file.fileno())
    if not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or stat.S_IMODE(info.st_mode) != 0o600:
        raise SystemExit('Invalid owner or permissions for the PostgreSQL secret')
    file.write(data)
    file.truncate()
    file.flush()
    os.fsync(file.fileno())
PY
}
verify_mount() {
    docker exec -u 0 "$container" cat "$mounted" | cmp -s "$secret" -
}

test "$("${admin[@]}" -c "SELECT count(*) FROM pg_stat_activity WHERE usename='navigation_db_admin' AND backend_type='client backend' AND pid<>pg_backend_pid()" </dev/null)" = 0
verify_mount
test "$(tcp_login "$secret")" = navigation_db_admin

stage="$(mktemp -d "$(dirname "$secret")/.postgres-admin-rotation.XXXXXX")"
changed=false
finish() {
    local status="$?"
    trap - EXIT
    if ((status != 0)) && [[ "$changed" == true ]]; then
        if ! set_password "$stage/previous" || ! write_secret "$stage/previous" ||
            ! verify_mount || [[ "$(tcp_login "$stage/previous")" != navigation_db_admin ]]; then
            echo "PostgreSQL administrator rollback requires attention. Private recovery files: $stage" >&2
            exit "$status"
        fi
        echo 'Restored and verified the previous PostgreSQL administrator credential.' >&2
    fi
    rm -f -- "$stage/previous" "$stage/replacement"
    rmdir -- "$stage"
    exit "$status"
}
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
cp -p -- "$secret" "$stage/previous"
openssl rand -hex 32 > "$stage/replacement"

changed=true
set_password "$stage/replacement"
write_secret "$stage/replacement"
verify_mount
test "$(tcp_login "$secret")" = navigation_db_admin
if old_login="$(tcp_login "$stage/previous" 2>&1)" || [[ "$old_login" != *'password authentication failed'* ]]; then
    echo 'Could not establish that PostgreSQL rejects the previous password.' >&2
    exit 1
fi
changed=false
printf '%s\n' 'Verified the new administrator password, rejection of the prior password, and the live secret mount.'
