#!/bin/bash

load_knowledge_media_sandbox() {
    [[ "$ROOT" == /opt/navigation ]] || return 0
    NAVIGATION_KNOWLEDGE_MEDIA_SANDBOX=1 /usr/bin/node "$ROOT/scripts/check-knowledge-media-sandbox.mjs" || return
    export NAVIGATION_KNOWLEDGE_MEDIA_SANDBOX=1
}

verify_knowledge_media_sandbox() {
    [[ "${NAVIGATION_KNOWLEDGE_MEDIA_SANDBOX:-}" == 1 ]] || return 0
    local pid
    pid="$(pm2 pid "$1" | tail -n 1)"
    if [[ ! "$pid" =~ ^[1-9][0-9]*$ ]] ||
        ! tr '\0' '\n' < "/proc/$pid/environ" | grep -Fx 'NAVIGATION_KNOWLEDGE_MEDIA_SANDBOX=1' >/dev/null; then
        echo "Knowledge media sandbox is missing for $1" >&2
        return 1
    fi
}
