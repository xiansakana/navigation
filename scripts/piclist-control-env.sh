#!/bin/bash

load_piclist_control() {
    [[ "$ROOT" == /opt/navigation ]] || return 0
    local account=navigation-portal socket=/run/navigation-piclist-control.sock configSocket=/run/navigation-piclist-config.sock
    source "$ROOT/scripts/portal-service-account.sh" || return
    ensure_portal_service_account || return
    setfacl -m "u:$account:--x" "$ROOT" "$ROOT/portal" "$ROOT/portal/src" || return
    setfacl -m "u:$account:r--" "$ROOT/portal/src/piclist-control.js" "$ROOT/portal/src/piclist-config-client.js" "$ROOT/portal/src/local-json-control.js" || return
    install -m 0644 "$ROOT/scripts/navigation-piclist-control.socket" "$ROOT/scripts/navigation-piclist-control@.service" \
        "$ROOT/scripts/navigation-piclist-config.socket" "$ROOT/scripts/navigation-piclist-config@.service" /etc/systemd/system/ || return
    systemctl daemon-reload || return
    systemctl enable --now navigation-piclist-control.socket navigation-piclist-config.socket || return
    [[ "$(stat -c '%a %u %g' "$socket")" == "660 0 $(id -g "$account")" ]] || return
    [[ "$(stat -c '%a %u %g' "$configSocket")" == "660 0 $(id -g "$account")" ]] || return
    (
        cd "$ROOT" || exit
        runuser -u "$account" -- node --input-type=module - "$socket" "$configSocket" <<'JS'
import assert from 'node:assert/strict';
import { requestPiclistControl } from './portal/src/piclist-control.js';
import { requestPiclistConfig } from './portal/src/piclist-config-client.js';
await requestPiclistControl(process.argv[2], 'inspect');
assert.equal((await requestPiclistConfig(process.argv[3], 'health')).ready, true);
JS
    ) || return
    export NAVIGATION_PICLIST_CONTROL_SOCKET="$socket"
    export NAVIGATION_PICLIST_CONFIG_SOCKET="$configSocket"
}

verify_piclist_control() {
    [[ -n "${NAVIGATION_PICLIST_CONTROL_SOCKET:-}" ]] || return 0
    local pid
    pid="$(pm2 pid portal | tail -n 1)"
    [[ "$pid" =~ ^[1-9][0-9]*$ ]] || return 1
    tr '\0' '\n' < "/proc/$pid/environ" | grep -Fx "NAVIGATION_PICLIST_CONTROL_SOCKET=$NAVIGATION_PICLIST_CONTROL_SOCKET" >/dev/null || return
    tr '\0' '\n' < "/proc/$pid/environ" | grep -Fx "NAVIGATION_PICLIST_CONFIG_SOCKET=$NAVIGATION_PICLIST_CONFIG_SOCKET" >/dev/null
}
