#!/bin/bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd -P)"
account=navigation-knowledge-storage
if ! id "$account" >/dev/null 2>&1; then
    useradd --system --user-group --no-create-home --home-dir /nonexistent --shell "$(command -v nologin)" "$account"
fi
uid="$(id -u "$account")"
gid="$(id -g "$account")"
test "$uid" -ne 0
test "$gid" -ne 0
test "$(id -G "$account")" = "$gid"
getent passwd "$account" | grep -q '/nologin$'

directory="$root/portal/data/knowledge"
storage="$root/portal/data/knowledge-storage.json"
[[ -d "$directory" && ! -L "$directory" && -f "$storage" && ! -L "$storage" ]]
test "$(stat -c %u "$storage")" = 0
setfacl -m "u:$account:--x" "$root" "$root/scripts" "$root/portal" "$root/portal/data"
setfacl -RP -m "u:$account:r-X" "$root/shared" "$root/portal/src" "$root/portal/node_modules"
setfacl -m "u:$account:r--" "$root/scripts/knowledge-storage-worker.mjs" "$storage"
find "$directory" -xdev -type d -exec setfacl -m "u:$account:rwx,d:u:$account:rwx" {} +
find "$directory" -xdev -type f -name source -exec setfacl -m "u:$account:r--" {} +

runuser -u "$account" -- test -r "$storage"
runuser -u "$account" -- test -w "$directory"
runuser -u "$account" -- test -r "$root/portal/node_modules/pg/package.json"
for file in "$root/portal/config.json" "$root/qq-bot/config.json" "$root/data/integrations.json" \
    "$root/portal/data/knowledge-provider.key" "$root/portal/data/knowledge-bilibili.key" \
    /etc/navigation/postgres.env /run/docker.sock; do
    if runuser -u "$account" -- test -r "$file"; then
        echo "Unexpected knowledge storage worker read access to $file" >&2
        exit 1
    fi
done
