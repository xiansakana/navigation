#!/bin/bash

load_qq_bot_catalog_socket() {
    [[ "$ROOT" == /opt/navigation ]] || return 0
    local socket=/run/navigation-qq-codex-catalog.sock
    if ! (
        cd "$ROOT" || exit
        node --input-type=module -e "import { codexConfig } from './shared/runtime-config.js'; const config = codexConfig(); process.exit(config?.enabled && config.externalExecutor ? 0 : 1);"
    ); then return 0; fi
    install -m 0644 "$ROOT/scripts/navigation-qq-codex-catalog.socket" \
        "$ROOT/scripts/navigation-qq-codex-catalog@.service" /etc/systemd/system/ || return
    systemctl daemon-reload || return
    systemctl enable --now navigation-qq-codex-catalog.socket || return
    [[ "$(stat -c '%a %u %g' "$socket")" == "660 0 $(id -g navigation-qq-bot)" ]] || return
    export NAVIGATION_QQ_CODEX_CATALOG_SOCKET="$socket"
}

verify_qq_bot_catalog_socket() {
    [[ -n "${NAVIGATION_QQ_CODEX_CATALOG_SOCKET:-}" ]] || return 0
    local pid
    pid="$(pm2 pid qq-bot | tail -n 1)"
    [[ "$pid" =~ ^[1-9][0-9]*$ ]] || return 1
    tr '\0' '\n' < "/proc/$pid/environ" | grep -Fx "NAVIGATION_QQ_CODEX_CATALOG_SOCKET=$NAVIGATION_QQ_CODEX_CATALOG_SOCKET" >/dev/null
}
