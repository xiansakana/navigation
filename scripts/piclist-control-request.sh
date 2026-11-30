#!/bin/bash
set -euo pipefail

if ! IFS= read -r -n 16 -t 3 request; then
    printf '{"ok":false}\n'
    exit 0
fi
case "$request" in
    inspect)
        format='{"Status":{{json .State.Status}},"Running":{{json .State.Running}},"StartedAt":{{json .State.StartedAt}},"Health":{{if .State.Health}}{"Status":{{json .State.Health.Status}}}{{else}}null{{end}}}'
        if ! /usr/bin/docker --host unix:///run/docker.sock inspect --type container --format "$format" piclist; then
            printf '{"ok":false}\n'
        fi
        ;;
    restart)
        if /usr/bin/docker --host unix:///run/docker.sock restart piclist >&2; then
            printf '{"ok":true}\n'
        else
            printf '{"ok":false}\n'
        fi
        ;;
    *) printf '{"ok":false}\n' ;;
esac
