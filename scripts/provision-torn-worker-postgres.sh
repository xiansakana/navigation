#!/bin/bash
set -euo pipefail
umask 077

root="$(cd "$(dirname "$0")/.." && pwd -P)"
secret=/etc/navigation/torn-worker-postgres-password
exec 9>/etc/navigation/.torn-worker-postgres.lock
flock -x 9
if [[ ! -e "$secret" ]]; then
    temporary="$(mktemp /etc/navigation/.torn-worker-password.XXXXXX)"
    trap 'rm -f -- "$temporary"' EXIT
    openssl rand -hex 32 > "$temporary"
    mv -fT "$temporary" "$secret"
    trap - EXIT
fi
test ! -L "$secret"
test "$(stat -c '%a %u' "$secret")" = '600 0'
password="$(cat "$secret")"
[[ "$password" =~ ^[a-f0-9]{64}$ ]]

psql=(docker exec -i navigation-postgres-postgres-1 psql -X -q -v ON_ERROR_STOP=1 -U navigation_db_admin -d navigation)
"${psql[@]}" --single-transaction -f - < "$root/shared/db/postgres/torn-worker-permissions.sql"
printf '%s\n%s\n' "$password" "$password" | "${psql[@]}" -c '\password navigation_torn_worker'
"${psql[@]}" -c 'ALTER ROLE navigation_torn_worker LOGIN'
