#!/bin/bash
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd -P)"
account=navigation-codex-worker
home=/var/lib/qq-codex/home
config=/etc/navigation/codex-worker
uid=$(id -u "$account")
gid=$(id -g "$account")
[[ "$uid" != 0 && "$gid" != 0 && "$(id -G "$account")" == "$gid" ]]
[[ "$(getent passwd "$account" | cut -d: -f6)" == "$home" ]]
[[ "$(realpath "$home")" == "$home" && "$(stat -c '%u:%a' "$home")" == "$uid:700" ]]
[[ "$(stat -c '%u:%a' "$home/.ssh/github_deploy")" == "$uid:600" ]]
[[ ! -L "$config" ]]
install -d -o root -g "$gid" -m 0750 "$config"
setfacl -m "u:$account:--x" "$root" "$root/scripts" "$root/qq-bot" "$root/portal" "$root/portal/src" /var/lib/qq-codex /etc/navigation
setfacl -RP -m "u:$account:r-X" "$root/shared" "$root/qq-bot/src" "$root/qq-bot/node_modules"
setfacl -m "u:$account:r--" "$root/qq-bot/package.json" "$root/portal/package.json" \
    "$root/scripts/codex-worker.mjs" "$root/scripts/verify-codex-worker-account.mjs" \
    "$root/scripts/portal-codex-control.mjs" "$root/scripts/read-qq-codex-catalog.mjs" \
    "$root/portal/src/codex-server-sessions.js" "$root/portal/src/codex-control-socket.js" "$root/portal/src/local-json-control.js"
install -m 0644 "$root/scripts/navigation-codex-worker-config.service" "$root/scripts/navigation-codex-worker-config.path" /etc/systemd/system/
systemctl daemon-reload
systemctl start navigation-codex-worker-config.service
systemctl enable --now navigation-codex-worker-config.path
for file in "$root/scripts/codex-worker.mjs" "$root/shared/codex/codex-runner.js" "$root/qq-bot/src/config.js" /run/docker.sock; do
    if runuser -u "$account" -- test -w "$file"; then exit 1; fi
done
for file in /root/.codex /etc/navigation/postgres.env "$root/portal/config.json"; do
    if runuser -u "$account" -- test -r "$file"; then exit 1; fi
done
