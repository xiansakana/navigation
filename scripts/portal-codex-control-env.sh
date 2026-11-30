#!/bin/bash

load_portal_codex_control() {
    [[ "$ROOT" == /opt/navigation ]] || return 0
    local account=navigation-portal socket=/run/navigation-portal-codex-control.sock
    install -m 0644 "$ROOT/scripts/navigation-portal-codex-control.socket" \
        "$ROOT/scripts/navigation-portal-codex-control@.service" /etc/systemd/system/ || return
    systemctl daemon-reload || return
    systemctl enable --now navigation-portal-codex-control.socket || return
    [[ "$(stat -c '%a %u %g' "$socket")" == "660 0 $(id -g "$account")" ]] || return
    runuser -u "$account" -- test -w "$socket" || return
    if runuser -u "$account" -- test -x /root; then
        echo 'Portal account must not have access to the root home directory' >&2
        return 1
    fi
    setfacl -m "u:$account:r--" "$ROOT/portal/src/codex-control-socket.js" "$ROOT/portal/src/local-json-control.js" || return
    (
        cd "$ROOT" || exit
        runuser -u "$account" -- node --input-type=module - "$socket" <<'JS'
import assert from 'node:assert/strict';
import { requestCodexControl } from './portal/src/codex-control-socket.js';
assert.equal((await requestCodexControl(process.argv[2], 'health')).ready, true);
JS
    ) || return
    export NAVIGATION_PORTAL_CODEX_CONTROL_SOCKET="$socket"
}

verify_portal_codex_control() {
    [[ -n "${NAVIGATION_PORTAL_CODEX_CONTROL_SOCKET:-}" ]] || return 0
    local pid
    pid="$(pm2 pid portal | tail -n 1)"
    [[ "$pid" =~ ^[1-9][0-9]*$ ]] || return 1
    tr '\0' '\n' < "/proc/$pid/environ" | grep -Fx "NAVIGATION_PORTAL_CODEX_CONTROL_SOCKET=$NAVIGATION_PORTAL_CODEX_CONTROL_SOCKET" >/dev/null
}
