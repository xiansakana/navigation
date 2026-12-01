#!/bin/bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd -P)"
if [[ "$root" != /opt/navigation ]]; then exit 0; fi
dependencies="$root/portal/node_modules"
for account in navigation-torn navigation-stock navigation-background navigation-knowledge-storage; do
    if id "$account" >/dev/null 2>&1; then
        setfacl -RP -m "u:$account:r-X" "$dependencies"
        runuser -u "$account" -- test -r "$dependencies/pg/package.json"
    fi
done
if id navigation-gemini >/dev/null 2>&1; then
    setfacl -m u:navigation-gemini:--x "$dependencies"
    setfacl -RP -m u:navigation-gemini:r-X "$dependencies/undici"
    runuser -u navigation-gemini -- test -r "$dependencies/undici/index.js"
fi
