#!/bin/bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd -P)"
account=navigation-torn
if ! id "$account" >/dev/null 2>&1; then
    useradd --system --user-group --no-create-home --home-dir /nonexistent --shell "$(command -v nologin)" "$account"
fi
uid="$(id -u "$account")"
gid="$(id -g "$account")"
test "$uid" -ne 0
test "$gid" -ne 0
test "$(id -G "$account")" = "$gid"
getent passwd "$account" | grep -q '/nologin$'

setfacl -m "u:$account:--x" "$root" "$root/scripts" "$root/portal" "$root/data" "$root/torn-toolbox-desktop"
setfacl -RP -m "u:$account:r-X" "$root/shared" "$root/portal/src" "$root/portal/node_modules" \
    "$root/torn-toolbox-desktop/src" "$root/torn-toolbox-desktop/public" "$root/torn-toolbox-desktop/node_modules"
setfacl -m "u:$account:r--" "$root/scripts/torn-monitor-worker.mjs" \
    "$root/portal/config.json" "$root/data/integrations.json"
for file in "$root/torn-toolbox-desktop/config.undercut.json" "$root/torn-toolbox-desktop/config.company.json"; do
    if [[ ! -f "$file" || -L "$file" || "$(stat -c %u "$file")" != 0 ]]; then
        echo "Invalid Torn service config: $file" >&2
        exit 1
    fi
    setfacl -m "g::---,o::---,u:$account:rw-" "$file"
done
legacy="$root/torn-toolbox-desktop/config.json"
if [[ -e "$legacy" || -L "$legacy" ]]; then
    if [[ ! -f "$legacy" || -L "$legacy" || "$(stat -c %u "$legacy")" != 0 ]]; then
        echo "Invalid legacy Torn config: $legacy" >&2
        exit 1
    fi
    chmod 0600 "$legacy"
fi

cd "$root"
runuser -u "$account" -- /usr/bin/node --input-type=module <<'JS'
import { access } from 'node:fs/promises';
import { constants } from 'node:fs';
import { loadConfig } from './portal/src/config.js';
import { loadServiceConfig } from './torn-toolbox-desktop/src/config.js';
import { integrationConfig } from './shared/runtime-config.js';
import { portalIdentity } from './portal/src/postgres-rbac.js';
import { postgresProductionTarget } from './shared/db/postgres/config.js';
import './portal/src/torn-module-api.js';

if (!postgresProductionTarget() || !loadConfig().runtime?.tornMonitorWorker) throw new Error('Torn PostgreSQL worker is not configured');
if (!integrationConfig().notifyToken) throw new Error('Torn notification integration is not configured');
for (const service of ['undercut', 'company']) {
  loadServiceConfig(service);
  await access(`./torn-toolbox-desktop/config.${service}.json`, constants.R_OK | constants.W_OK);
}
await portalIdentity.ready();
JS

for file in /root/.pm2/rpc.sock /var/run/docker.sock "$root/qq-bot/config.json" "$root/alist/data/data.db"; do
    if runuser -u "$account" -- test -r "$file"; then
        echo "Unexpected access for $account to $file" >&2
        exit 1
    fi
done
printf '%s %s\n' "$uid" "$gid"
