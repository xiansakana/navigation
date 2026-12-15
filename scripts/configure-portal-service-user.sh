#!/bin/bash
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd -P)"
source "$root/scripts/portal-service-account.sh"
ensure_portal_service_account
account=navigation-portal

setfacl -m "u:$account:--x" "$root" "$root/scripts" "$root/data" "$root/portal" "$root/portal/data" /etc/navigation \
    "$root/piclist" "$root/piclist/data" "$root/stock-manage" "$root/torn-toolbox-desktop" "$root/torn-toolbox-desktop/src"
setfacl -RP -m "u:$account:r-X" "$root/shared" "$root/portal/src" "$root/portal/public" "$root/portal/node_modules" \
    "$root/stock-manage/src" "$root/stock-manage/public" "$root/stock-manage/node_modules"
if [[ -d "$root/portal/assets" ]]; then setfacl -RP -m "u:$account:r-X" "$root/portal/assets"; fi

setfacl -m "u:$account:r--" "$root/portal/package.json" "$root/portal/config.json" "$root/data/portal-portfolio.key" \
    "$root/scripts/knowledge-worker.mjs" "$root/scripts/windows-worker/Installer.cs" \
    "$root/stock-manage/package.json" "$root/torn-toolbox-desktop/package.json" \
    "$root/torn-toolbox-desktop/src/config.js" "$root/torn-toolbox-desktop/src/watchers.js"
for file in "$root/data/codex.json" "$root/data/integrations.json" "$root/piclist/.env" "$root/piclist/data/config.json" \
    "$root/portal/data/knowledge-provider.key" "$root/portal/data/knowledge-bilibili.key" \
    "$root/portal/data/knowledge-gemini.json" "$root/portal/data/knowledge-storage.json" \
    "$root/torn-toolbox-desktop/config.company.json"; do
    if [[ -f "$file" && ! -L "$file" ]]; then setfacl -m "u:$account:r--" "$file"; fi
done

# Cloud-upload secrets and transfer state. The key is created once by root and
# only read by the Portal; upload jobs stay under the ACL-protected data tree.
cloud_upload_key="$root/portal/data/cloud-upload.key"
if [[ ! -f "$cloud_upload_key" ]]; then
    (umask 077; head -c 32 /dev/urandom > "$cloud_upload_key")
fi
chown root:root "$cloud_upload_key"
chmod 600 "$cloud_upload_key"
setfacl -m "u:$account:r--" "$cloud_upload_key"

for directory in "$root/portal/data/knowledge" "$root/portal/data/blog-media" "$root/portal/data/cloud-upload"; do
    mkdir -p -- "$directory"
    [[ ! -L "$directory" ]]
    setfacl -RP -m "u:$account:rwX" "$directory"
    find "$directory" -type d -exec setfacl -m "d:u:$account:rwx" {} +
done

for file in "$root/portal/src/server.js" "$root/portal/config.json" "$root/piclist/data" "$root/piclist/data/config.json" \
    "$root/stock-manage/config.json" "$root/portal/data/cloud-upload.key" /run/docker.sock /root/.pm2/rpc.sock; do
    if runuser -u "$account" -- test -w "$file"; then
        echo "Unexpected Portal write access to $file" >&2
        exit 1
    fi
done
for file in /root/.codex /etc/navigation/postgres.env; do
    if runuser -u "$account" -- test -r "$file"; then
        echo "Unexpected Portal read access to $file" >&2
        exit 1
    fi
done
for file in "$root/scripts/knowledge-worker.mjs" "$root/scripts/windows-worker/Installer.cs"; do
    if ! runuser -u "$account" -- test -r "$file"; then
        echo "Missing Portal read access to $file" >&2
        exit 1
    fi
done

market_config=/etc/navigation/portal-market
[[ ! -L "$market_config" ]]
install -d -m 0750 -o root -g "$(id -g "$account")" "$market_config"
install -m 0644 "$root/scripts/navigation-portal-market-config.service" \
    "$root/scripts/navigation-portal-market-config.path" /etc/systemd/system/
systemctl daemon-reload
systemctl start navigation-portal-market-config.service
systemctl enable --now navigation-portal-market-config.path >&2

printf '%s %s\n' "$(id -u "$account")" "$(id -g "$account")"
