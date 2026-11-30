#!/bin/bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd -P)"
source "$root/scripts/portal-service-account.sh"
ensure_portal_service_account
account=navigation-portal
socket=/run/navigation-resource-collector.sock
setfacl -m "u:$account:--x" "$root" "$root/portal" "$root/portal/src"
setfacl -m "u:$account:r--" "$root/portal/src/resource-collector-client.js"
install -m 0644 "$root/scripts/navigation-resource-collector.socket" /etc/systemd/system/
install -m 0644 "$root/scripts/navigation-resource-collector@.service" /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now navigation-resource-collector.socket
expected="660 0 $(id -g "$account")"
if [[ "$(stat -c '%a %u %g' "$socket")" != "$expected" ]]; then
    systemctl restart navigation-resource-collector.socket
fi
[[ "$(stat -c '%a %u %g' "$socket")" == "$expected" ]]

cd "$root"
runuser -u "$account" -- node --input-type=module - "$socket" <<'JS'
import { readServiceResources } from './portal/src/resource-collector-client.js';
const { sources, processes } = await readServiceResources(process.argv[2]);
if (!sources.pm2 || !sources.docker || !sources.dockerStats || !processes.some(p => p.name === 'portal')) {
  throw new Error('Navigation resource collector did not return PM2 and Docker metrics');
}
JS
