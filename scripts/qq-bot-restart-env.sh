#!/bin/bash

load_qq_bot_restart_socket() {
    [[ "$ROOT" == /opt/navigation ]] || return 0
    (
        cd "$ROOT" || exit
        node --input-type=module <<'JS'
import { loadConfig } from './qq-bot/src/config.js';
const command = loadConfig().napcat?.watchdog?.restartCommand;
if (Array.isArray(command) && command.length && JSON.stringify(command.map(String)) !== '["docker","restart","napcat"]') {
  throw new Error('The configured NapCat watchdog command differs from the standard ECS restart');
}
JS
    ) || return
    local account=navigation-qq-bot socket=/run/navigation-napcat-restart.sock
    if ! id "$account" >/dev/null 2>&1; then
        useradd --system --user-group --no-create-home --home-dir /nonexistent --shell "$(command -v nologin)" "$account" || return
    fi
    [[ "$(id -u "$account")" != 0 && "$(id -G "$account")" == "$(id -g "$account")" ]] || return
    setfacl -m "u:$account:--x" "$ROOT" "$ROOT/qq-bot" "$ROOT/qq-bot/src" || return
    setfacl -m "u:$account:r--" "$ROOT/qq-bot/src/napcat-restart.js" || return
    install -m 0644 "$ROOT/scripts/navigation-napcat-restart.socket" "$ROOT/scripts/navigation-napcat-restart@.service" /etc/systemd/system/ || return
    systemctl daemon-reload || return
    systemctl enable --now navigation-napcat-restart.socket || return
    [[ "$(stat -c '%a %u %g' "$socket")" == "660 0 $(id -g "$account")" ]] || return
    (
        cd "$ROOT" || exit
        runuser -u "$account" -- node --input-type=module - "$socket" <<'JS'
import { requestNapcatRestartSocket } from './qq-bot/src/napcat-restart.js';
await requestNapcatRestartSocket(process.argv[2], 'status');
JS
    ) || return
    export NAVIGATION_NAPCAT_RESTART_SOCKET="$socket"
}

verify_qq_bot_restart_socket() {
    [[ -n "${NAVIGATION_NAPCAT_RESTART_SOCKET:-}" ]] || return 0
    local pid
    pid="$(pm2 pid qq-bot | tail -n 1)"
    [[ "$pid" =~ ^[1-9][0-9]*$ ]] || return 1
    tr '\0' '\n' < "/proc/$pid/environ" | grep -Fx "NAVIGATION_NAPCAT_RESTART_SOCKET=$NAVIGATION_NAPCAT_RESTART_SOCKET" >/dev/null
}
