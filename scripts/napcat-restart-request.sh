#!/bin/bash
set -euo pipefail

if ! IFS= read -r -n 16 -t 3 request; then
    printf 'ERROR\n'
    exit 0
fi
case "$request" in
    status)
        if /usr/bin/docker --host unix:///run/docker.sock inspect --type container --format '{{.State.Running}}' napcat >/dev/null; then
            printf 'OK\n'
        else
            printf 'ERROR\n'
        fi
        ;;
    restart)
        if /usr/bin/docker --host unix:///run/docker.sock restart napcat >&2; then
            printf 'OK\n'
        else
            printf 'ERROR\n'
        fi
        ;;
    *) printf 'ERROR\n' ;;
esac
