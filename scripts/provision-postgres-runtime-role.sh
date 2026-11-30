#!/bin/bash
set -euo pipefail
umask 077

root="$(cd "$(dirname "$0")/.." && pwd -P)"
role=navigation_torn_worker
secret=/etc/navigation/torn-worker-postgres-password
grants=torn-worker-permissions.sql
schema=()
case "${1:-}" in
    torn) ;;
    application)
        role=navigation_app
        secret=/etc/navigation/application-postgres-password
        grants=application-permissions.sql
        ;;
    knowledge-storage)
        role=navigation_knowledge_storage
        secret=/etc/navigation/knowledge-storage-postgres-password
        grants=knowledge-storage-permissions.sql
        ;;
    portal-background)
        role=navigation_portal_background
        secret=/etc/navigation/portal-background-postgres-password
        grants=portal-background-permissions.sql
        ;;
    qq-bot)
        role=navigation_qq_bot
        secret=/etc/navigation/qq-bot-postgres-password
        grants=qq-bot-permissions.sql
        ;;
    codex-worker)
        role=navigation_codex_worker
        secret=/etc/navigation/codex-worker-postgres-password
        grants=codex-worker-permissions.sql
        ;;
    qqq-dip)
        role=navigation_qqq_dip
        secret=/etc/navigation/qqq-dip-postgres-password
        grants=qqq-dip-permissions.sql
        ;;
    stock-manage)
        role=navigation_stock_manage
        secret=/etc/navigation/stock-manage-postgres-password
        grants=stock-manage-permissions.sql
        ;;
    portal)
        role=navigation_portal
        secret=/etc/navigation/portal-postgres-password
        grants=portal-permissions.sql
        schema+=("$root/shared/db/postgres/knowledge-gemini-cooldowns.sql")
        ;;
    *) exit 2 ;;
esac
exec 9>"$secret.lock"
flock -x 9
if [[ ! -e "$secret" ]]; then
    temporary="$(mktemp "$secret.XXXXXX")"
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
cat "${schema[@]}" "$root/shared/db/postgres/$grants" | "${psql[@]}" --single-transaction -f -
printf '%s\n%s\n' "$password" "$password" | "${psql[@]}" -c "\password $role"
"${psql[@]}" -c "ALTER ROLE $role LOGIN"
