#!/bin/bash

ensure_portal_service_account() {
    local account=navigation-portal uid gid
    if ! id "$account" >/dev/null 2>&1; then
        useradd --system --user-group --no-create-home --home-dir /nonexistent --shell "$(command -v nologin)" "$account" || return
    fi
    uid="$(id -u "$account")" && gid="$(id -g "$account")" || return
    [[ "$uid" != 0 && "$gid" != 0 && "$(id -G "$account")" == "$gid" ]] || return
    getent passwd "$account" | grep -q '/nologin$'
}
