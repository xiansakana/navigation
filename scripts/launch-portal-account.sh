#!/bin/bash
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd -P)"
[[ "${NAVIGATION_PORTAL_UID:-}" == "$(id -u navigation-portal)" && "${NAVIGATION_PORTAL_UID:-}" != 0 ]]
[[ "${NAVIGATION_PORTAL_GID:-}" == "$(id -g navigation-portal)" && "${NAVIGATION_PORTAL_GID:-}" != 0 ]]
if [[ "$root" == /opt/navigation ]]; then
    export NAVIGATION_BOOKKEEPING_MARKET_CONFIG=/etc/navigation/portal-market/market.json
fi
exec /usr/bin/setpriv --reuid "$NAVIGATION_PORTAL_UID" --regid "$NAVIGATION_PORTAL_GID" --clear-groups --no-new-privs \
    --inh-caps=-all,+net_bind_service --ambient-caps=-all,+net_bind_service --bounding-set=-all,+net_bind_service \
    -- /usr/bin/env HOME=/nonexistent "${NAVIGATION_NODE:-/usr/bin/node}" "$root/portal/src/server.js"
