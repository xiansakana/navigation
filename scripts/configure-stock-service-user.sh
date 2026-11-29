#!/bin/bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd -P)"
account=navigation-stock
if ! id "$account" >/dev/null 2>&1; then
    useradd --system --user-group --no-create-home --home-dir /nonexistent --shell "$(command -v nologin)" "$account"
fi
uid="$(id -u "$account")"
gid="$(id -g "$account")"
test "$uid" -ne 0
test "$gid" -ne 0
getent passwd "$account" | grep -q '/nologin$'

setfacl -m "u:$account:--x" "$root" "$root/stock-manage" "$root/portal" "$root/data"
setfacl -RP -m "u:$account:r-X" "$root/shared" "$root/stock-manage/src" "$root/stock-manage/public" \
    "$root/stock-manage/node_modules" "$root/portal/src" "$root/portal/node_modules"
setfacl -m "u:$account:r--" "$root/stock-manage/config.json" "$root/data/portal-portfolio.key"
runuser -u "$account" -- test -r "$root/stock-manage/config.json"
runuser -u "$account" -- test -r "$root/data/portal-portfolio.key"
printf '%s %s\n' "$uid" "$gid"
