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
setfacl -m "u:$account:r--" "$root/scripts/torn-monitor-worker.mjs"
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
bash "$root/scripts/provision-postgres-runtime-role.sh" torn >&2
source "$root/scripts/torn-worker-postgres-env.sh"
load_torn_worker_postgres_env
config_dir=/etc/navigation/torn-worker
test ! -L "$config_dir"
install -d -m 0750 -o root -g "$gid" "$config_dir"
setfacl -m "u:$account:--x" /etc/navigation
umask 077
stage="$(mktemp -d "$config_dir/.stage.XXXXXX")"
trap 'rm -f -- "$stage/portal.json" "$stage/integrations.json"; rmdir -- "$stage"' EXIT
/usr/bin/node --input-type=module - "$stage" <<'JS'
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig } from './portal/src/config.js';
import { integrationConfig } from './shared/runtime-config.js';
import { projectTornWorkerConfig } from './portal/src/torn-worker-config.js';

const { config, integrations } = projectTornWorkerConfig(loadConfig(), integrationConfig());
for (const [name, data] of [['portal.json', config], ['integrations.json', integrations]]) {
  writeFileSync(join(process.argv[2], name), JSON.stringify(data) + '\n', { flag: 'wx', mode: 0o600 });
}
JS
for name in portal.json integrations.json; do
    chgrp "$gid" "$stage/$name"
    chmod 0640 "$stage/$name"
    mv -fT "$stage/$name" "$config_dir/$name"
done

PORTAL_CONFIG_PATH="$config_dir/portal.json" NAVIGATION_INTEGRATIONS_CONFIG="$config_dir/integrations.json" \
    runuser -u "$account" -- "${NAVIGATION_NODE:-/usr/bin/node}" --input-type=module <<'JS'
import { access } from 'node:fs/promises';
import { constants } from 'node:fs';
import { loadConfig } from './portal/src/config.js';
import { loadServiceConfig } from './torn-toolbox-desktop/src/config.js';
import { integrationConfig } from './shared/runtime-config.js';
import { portalIdentity } from './portal/src/postgres-rbac.js';
import { postgresProductionTarget } from './shared/db/postgres/config.js';
import './portal/src/torn-module-api.js';

const config = loadConfig();
if (!postgresProductionTarget() || !config.runtime?.tornMonitorWorker ||
    !/^[a-f0-9]{64}$/.test(config.runtime.tornWorkerSigningKey) || config.auth?.sessionSecret) {
  throw new Error('Scoped Torn PostgreSQL worker config is invalid');
}
if (!integrationConfig().notifyToken) throw new Error('Torn notification integration is not configured');
for (const service of ['undercut', 'company']) {
  loadServiceConfig(service);
  await access(`./torn-toolbox-desktop/config.${service}.json`, constants.R_OK | constants.W_OK);
}
await portalIdentity.ready();
JS

for file in /root/.pm2/rpc.sock /var/run/docker.sock /etc/navigation/postgres.env /etc/navigation/torn-worker-postgres-password \
    "$root/qq-bot/config.json" "$root/alist/data/data.db"; do
    if runuser -u "$account" -- test -r "$file"; then
        echo "Unexpected access for $account to $file" >&2
        exit 1
    fi
done
printf '%s %s\n' "$uid" "$gid"
