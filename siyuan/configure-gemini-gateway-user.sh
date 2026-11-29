#!/bin/bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd -P)"
account=navigation-gemini
if ! id "$account" >/dev/null 2>&1; then
    useradd --system --user-group --no-create-home --home-dir /nonexistent --shell "$(command -v nologin)" "$account"
fi
test "$(id -u "$account")" -ne 0
test "$(id -g "$account")" -ne 0
getent passwd "$account" | grep -q '/nologin$'
setfacl -m "u:$account:--x" "$root" "$root/siyuan" "$root/portal" "$root/portal/node_modules"
setfacl -m "u:$account:r--" "$root/siyuan/gemini-gateway.mjs"
setfacl -RP -m "u:$account:r-X" "$root/portal/node_modules/undici"
runuser -u "$account" -- test -r "$root/portal/node_modules/undici/index.js"
