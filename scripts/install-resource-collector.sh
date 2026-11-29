#!/bin/bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd -P)"
install -m 0644 "$root/scripts/navigation-resource-collector.socket" /etc/systemd/system/
install -m 0644 "$root/scripts/navigation-resource-collector@.service" /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now navigation-resource-collector.socket

cd "$root"
node --input-type=module <<'JS'
import { readServiceResources } from './portal/src/resources.js';
const { sources, processes } = await readServiceResources('/run/navigation-resource-collector.sock');
if (!sources.pm2 || !sources.docker || !sources.dockerStats || !processes.some(p => p.name === 'portal')) {
  throw new Error('Navigation resource collector did not return PM2 and Docker metrics');
}
JS
