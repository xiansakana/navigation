#!/bin/bash

load_navigation_node() {
    [[ "$ROOT" == /opt/navigation ]] || return 0
    local runtime=/opt/navigation-runtime candidate target entry metadata owner mode
    candidate="$runtime/node22/bin/node"
    target="$(readlink -f "$candidate")" || return
    if [[ "$target" != "$runtime"/node-v22.*/bin/node || ! -x "$target" ]]; then
        echo 'Navigation requires a Node.js 22 runtime under /opt/navigation-runtime' >&2
        return 1
    fi
    for entry in "$runtime" "$(dirname "$(dirname "$target")")" "$(dirname "$target")" "$target"; do
        metadata="$(stat -c '%u %a' "$entry")" || return
        read -r owner mode <<< "$metadata"
        if [[ "$owner" != 0 ]] || (( (8#$mode & 022) != 0 )); then
            echo "Untrusted Node.js runtime ownership or permissions: $entry" >&2
            return 1
        fi
    done
    "$target" -e 'if (process.versions.node.split(".")[0] !== "22") process.exit(1)' || return
    export NAVIGATION_NODE="$target" PATH="$(dirname "$target"):$PATH"
}

verify_navigation_node() {
    [[ -n "${NAVIGATION_NODE:-}" ]] || return 0
    local pid actual
    pid="$(pm2 pid "$1" | tail -n 1)"
    [[ "$pid" =~ ^[1-9][0-9]*$ ]] || return 1
    actual="$(readlink -f "/proc/$pid/exe")" || return
    if [[ "$actual" != "$NAVIGATION_NODE" ]]; then
        echo "Node.js runtime verification failed for $1" >&2
        return 1
    fi
    printf '%s uses Node.js %s\n' "$1" "$("$NAVIGATION_NODE" --version)"
}
