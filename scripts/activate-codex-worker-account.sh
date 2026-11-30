#!/bin/bash
set -euo pipefail
umask 077

ROOT="$(cd "$(dirname "$0")/.." && pwd -P)"
[[ "$ROOT" == /opt/navigation ]]
cd "$ROOT"
account=navigation-codex-worker
base=/var/lib/qq-codex
home="$base/home"
project="$base/projects/navigation"
state="$home/.codex"
settings=/etc/navigation/codex-worker
marker="$settings/account-enabled"
[[ ! -e "$marker" && ! -L "$marker" ]]
[[ "$(realpath "$base")" == "$base" && "$(realpath "$project")" == "$project" && "$(realpath "$state")" == "$state" ]]
[[ "$(stat -c %u "$base/projects")" == 0 && "$(stat -c %u "$project")" == 0 ]]

source scripts/navigation-node-env.sh
load_navigation_node
source scripts/load-deployed-postgres-env.sh
load_pm2_postgres_env codex-worker
source scripts/codex-worker-postgres-env.sh
load_codex_worker_postgres_env
[[ "${NAVIGATION_CODEX_WORKER_POSTGRES_ROLE:-}" == 1 ]]
bash scripts/configure-codex-worker-account.sh
node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import { codexConfig } from './shared/runtime-config.js';
const { projects, logDirectory, mediaDirectory } = codexConfig();
assert.deepEqual(Object.values(projects).map(project => project.directory), ['/var/lib/qq-codex/projects/navigation']);
assert.equal(logDirectory, '/var/lib/qq-codex/logs');
assert.ok(!mediaDirectory || mediaDirectory === '/var/lib/qq-codex/media');
JS

idle() {
    local counts
    counts=$(docker exec navigation-postgres-postgres-1 psql -X -At -v ON_ERROR_STOP=1 -U navigation_db_admin -d navigation -c "SELECT
      (SELECT count(*) FROM navigation.qq_codex_jobs WHERE state IN ('queued','running')),
      (SELECT count(*) FROM navigation.codex_todos WHERE state IN ('pending','waiting_quota')
         AND next_check_at <= extract(epoch from clock_timestamp())*1000 AND scheduled_at <= extract(epoch from clock_timestamp())*1000)") || return
    [[ "$counts" == '0|0' ]]
}
idle
backup=$(mktemp -d "$base/account-migration-XXXXXX")
units=(navigation-portal-codex-control navigation-qq-codex-catalog)
for unit in "${units[@]}"; do
    [[ ! -e "/etc/systemd/system/$unit@.service.d/20-worker-account.conf" ]]
done
uid=$(id -u "$account")
gid=$(id -g "$account")
committed=0
stopped=0

restore_on_failure() {
    local status=$? unit
    if (( status != 0 && stopped && !committed )); then
        for unit in "${units[@]}"; do
            rm -f -- "/etc/systemd/system/$unit@.service.d/20-worker-account.conf"
        done
        if [[ -d "$backup/root-project" ]]; then
            [[ ! -e "$project" ]] || mv -T -- "$project" "$backup/failed-project"
            mv -T -- "$backup/root-project" "$project"
        fi
        if [[ -d "$backup/staged-state" ]]; then
            [[ ! -e "$state" ]] || mv -T -- "$state" "$backup/failed-state"
            mv -T -- "$backup/staged-state" "$state"
        fi
        rm -f -- "$marker"
        systemctl daemon-reload
        systemctl start navigation-portal-codex-control.socket navigation-qq-codex-catalog.socket
        bash "$ROOT/scripts/start-platform-workers.sh" --only-codex
    fi
}
trap restore_on_failure EXIT

pm2 stop codex-worker
stopped=1
systemctl stop navigation-portal-codex-control.socket navigation-qq-codex-catalog.socket
idle
for _ in {1..15}; do
    if ! pgrep -u root -x codex >/dev/null; then break; fi
    sleep 1
done
if pgrep -u root -x codex >/dev/null; then
    echo 'Codex is still active in the original account' >&2
    exit 1
fi

mkdir -m 0700 "$backup/new-state"
node scripts/snapshot-codex-account.mjs /root/.codex "$backup/new-state" "$state"
cp -a --reflink=auto "$project" "$backup/new-project"
chown -hR "$uid:$gid" "$backup/new-state" "$backup/new-project"
mv -T -- "$project" "$backup/root-project"
mv -T -- "$backup/new-project" "$project"
mv -T -- "$state" "$backup/staged-state"
mv -T -- "$backup/new-state" "$state"
setfacl -m "u:$account:--x" "$base/projects"
for directory in "$base/media" "$base/logs"; do
    [[ "$(realpath "$directory")" == "$directory" ]]
    chown -hR "$uid:$gid" "$directory"
done

runuser -u "$account" -- git -C "$project" status --porcelain
runuser -u "$account" -- git -C "$project" ls-remote --exit-code origin HEAD >/dev/null
CODEX_HOME="$state" NAVIGATION_CODEX_CONFIG="$settings/codex.json" runuser -u "$account" -- /usr/bin/setpriv --no-new-privs -- \
    "$NAVIGATION_NODE" "$ROOT/scripts/verify-codex-worker-account.mjs"
NAVIGATION_CODEX_WORKER_PREFLIGHT=1 CODEX_HOME="$state" NAVIGATION_CODEX_CONFIG="$settings/codex.json" \
    NAVIGATION_CODEX_WORKER_CONFIG="$settings/worker.json" runuser -u "$account" -- /usr/bin/setpriv --no-new-privs -- \
    "$NAVIGATION_NODE" "$ROOT/scripts/codex-worker.mjs"

for unit in "${units[@]}"; do
    install -d -m 0755 "/etc/systemd/system/$unit@.service.d"
    install -m 0644 scripts/navigation-codex-account.conf "/etc/systemd/system/$unit@.service.d/20-worker-account.conf"
done
systemctl daemon-reload
systemctl start navigation-portal-codex-control.socket navigation-qq-codex-catalog.socket
node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import { requestCodexControl } from './portal/src/codex-control-socket.js';
import { readCodexCatalogSocket } from './qq-bot/src/codex-catalog-socket.js';
assert.ok((await requestCodexControl('/run/navigation-portal-codex-control.sock', 'status')).account.loggedIn);
assert.ok((await readCodexCatalogSocket('/run/navigation-qq-codex-catalog.sock')).models.length);
JS
touch "$marker"
pm2 delete codex-worker
committed=1
echo "Codex worker account prepared with rollback copy at $backup"
