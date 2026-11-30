#!/bin/bash

load_piclist_control() {
    [[ "$ROOT" == /opt/navigation ]] || return 0
    local account=navigation-portal socket=/run/navigation-piclist-control.sock
    source "$ROOT/scripts/portal-service-account.sh" || return
    ensure_portal_service_account || return
    setfacl -m "u:$account:--x" "$ROOT" "$ROOT/portal" "$ROOT/portal/src" || return
    setfacl -m "u:$account:r--" "$ROOT/portal/src/piclist-control.js" || return
    install -m 0644 "$ROOT/scripts/navigation-piclist-control.socket" "$ROOT/scripts/navigation-piclist-control@.service" /etc/systemd/system/ || return
    systemctl daemon-reload || return
    systemctl enable --now navigation-piclist-control.socket || return
    [[ "$(stat -c '%a %u %g' "$socket")" == "660 0 $(id -g "$account")" ]] || return
    (
        cd "$ROOT" || exit
        runuser -u "$account" -- node --input-type=module - "$socket" <<'JS'
import { requestPiclistControl } from './portal/src/piclist-control.js';
await requestPiclistControl(process.argv[2], 'inspect');
JS
    ) || return
    export NAVIGATION_PICLIST_CONTROL_SOCKET="$socket"
}

verify_piclist_control() {
    [[ -n "${NAVIGATION_PICLIST_CONTROL_SOCKET:-}" ]] || return 0
    local pid
    pid="$(pm2 pid portal | tail -n 1)"
    [[ "$pid" =~ ^[1-9][0-9]*$ ]] || return 1
    tr '\0' '\n' < "/proc/$pid/environ" | grep -Fx "NAVIGATION_PICLIST_CONTROL_SOCKET=$NAVIGATION_PICLIST_CONTROL_SOCKET" >/dev/null
}
