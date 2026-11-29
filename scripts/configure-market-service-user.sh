#!/bin/bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd -P)"
service="${1:-}"
case "$service" in
    stock-manage)
        account=navigation-stock
        extra_dirs=("$root/portal/src" "$root/portal/node_modules")
        extra_files=()
        ;;
    qqq-dip)
        account=navigation-qqq
        extra_dirs=()
        extra_files=()
        if [[ -d "$root/qqq-dip/data" ]]; then extra_dirs+=("$root/qqq-dip/data"); fi
        if [[ -f "$root/data/integrations.json" ]]; then extra_files+=("$root/data/integrations.json"); fi
        ;;
    *) exit 2 ;;
esac
if ! id "$account" >/dev/null 2>&1; then
    useradd --system --user-group --no-create-home --home-dir /nonexistent --shell "$(command -v nologin)" "$account"
fi
uid="$(id -u "$account")"
gid="$(id -g "$account")"
test "$uid" -ne 0
test "$gid" -ne 0
getent passwd "$account" | grep -q '/nologin$'

setfacl -m "u:$account:--x" "$root" "$root/$service" "$root/data"
if [[ "$service" == stock-manage ]]; then setfacl -m "u:$account:--x" "$root/portal"; fi
setfacl -RP -m "u:$account:r-X" "$root/shared" "$root/$service/src" "$root/$service/public" \
    "$root/$service/node_modules" "${extra_dirs[@]}"
setfacl -m "u:$account:r--" "$root/$service/config.json" "$root/data/portal-portfolio.key" "${extra_files[@]}"
if id navigation-qqq >/dev/null 2>&1; then
    setfacl -m u:navigation-qqq:--x "$root/stock-manage"
    setfacl -RP -m u:navigation-qqq:r-X "$root/stock-manage/src" "$root/stock-manage/public" "$root/stock-manage/node_modules"
    runuser -u navigation-qqq -- test -r "$root/stock-manage/public/js/trade-asset-type.js"
fi
runuser -u "$account" -- test -r "$root/$service/config.json"
runuser -u "$account" -- test -r "$root/data/portal-portfolio.key"
printf '%s %s\n' "$uid" "$gid"
