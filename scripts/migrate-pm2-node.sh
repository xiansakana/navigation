#!/bin/bash
set -euo pipefail
umask 077

ROOT="$(cd "$(dirname "$0")/.." && pwd -P)"
cd "$ROOT"
[[ "$ROOT" == /opt/navigation ]]
source "$ROOT/scripts/navigation-node-env.sh"
source "$ROOT/scripts/load-deployed-postgres-env.sh"
source "$ROOT/scripts/portal-postgres-env.sh"
load_navigation_node
load_pm2_postgres_env portal
load_portal_postgres_env

unit=pm2-root.service
cli=/usr/lib/node_modules/pm2/bin/pm2
export PM2_HOME=/root/.pm2
dropin_dir=/etc/systemd/system/$unit.d
dropin="$dropin_dir/20-navigation-node.conf"
systemctl is-enabled --quiet "$unit"
test "$(stat -c %u "$cli")" = 0
exec 9>/run/navigation-pm2-node.lock
flock -n 9

old_pid="$(cat "$PM2_HOME/pm2.pid")"
[[ "$old_pid" =~ ^[1-9][0-9]*$ ]]
old_node="$(readlink -f "/proc/$old_pid/exe")"
if systemctl is-active --quiet "$unit"; then
    [[ "$(systemctl show "$unit" -p MainPID --value)" = "$old_pid" && "$old_node" = "$NAVIGATION_NODE" ]]
    verify_navigation_systemd_node "$unit"
    exit 0
fi
[[ "$old_node" == /usr/bin/node || "$old_node" == "$NAVIGATION_NODE" ]]

"$NAVIGATION_NODE" --input-type=module <<'JS'
import { portalPostgresDatabase } from './portal/src/postgres.js';
const db = portalPostgresDatabase(process.env.NAVIGATION_POSTGRES_URL);
try {
  const { rows: [active] } = await db.query(`SELECT
    (SELECT count(*)::int FROM navigation.qq_codex_jobs WHERE state='running') AS codex,
    (SELECT count(*)::int FROM navigation.blog_video_uploads WHERE state IN ('queued','compressing','storing')) AS blogs,
    (SELECT count(*)::int FROM navigation.knowledge_imports WHERE state='downloading') AS imports,
    (SELECT count(*)::int FROM navigation.knowledge_documents WHERE backend='gemini' AND status='processing') AS gemini`);
  if (Object.values(active).some(Boolean)) throw new Error('Wait for active tasks before replacing the PM2 daemon');
  console.log('No running Codex, blog media, knowledge import or Gemini jobs');
} finally { await db.close(); }
JS

"$NAVIGATION_NODE" "$cli" save
backup="$(mktemp -d /opt/navigation-runtime/security-scan/pm2-daemon.XXXXXX)"
install -m 0600 "$PM2_HOME/dump.pm2" "$backup/dump.pm2"
"$NAVIGATION_NODE" scripts/verify-pm2-restoration.mjs "$backup/dump.pm2" "$NAVIGATION_NODE" "$cli"
if [[ -f "$dropin" ]]; then cp -p "$dropin" "$backup/previous.conf"; fi
printf 'PM2 rollback configuration saved at %s\n' "$backup"
install -d -m 0755 "$dropin_dir"
install -m 0644 "$ROOT/scripts/pm2-root-node.conf" "$dropin"
systemctl daemon-reload
systemd-analyze verify "$unit"

switch_daemon() {
    "$NAVIGATION_NODE" "$cli" kill || return
    systemctl start "$unit" || return
    verify_navigation_systemd_node "$unit" || return
    sleep 2
    "$NAVIGATION_NODE" scripts/verify-pm2-restoration.mjs "$backup/dump.pm2" "$NAVIGATION_NODE" "$cli" || return
    "$NAVIGATION_NODE" scripts/verify-platform.mjs --all-pm2-services || return
    "$NAVIGATION_NODE" "$cli" save
}

if ! switch_daemon; then
    systemctl stop "$unit"
    if [[ -f "$backup/previous.conf" ]]; then
        install -m 0644 "$backup/previous.conf" "$dropin"
    else
        rm -f -- "$dropin"
    fi
    systemctl daemon-reload
    install -m 0600 "$backup/dump.pm2" "$PM2_HOME/dump.pm2"
    "$old_node" "$cli" resurrect
    "$NAVIGATION_NODE" scripts/verify-pm2-restoration.mjs "$backup/dump.pm2" "$NAVIGATION_NODE" "$cli"
    "$NAVIGATION_NODE" scripts/verify-platform.mjs --all-pm2-services
    echo 'Restored the previous PM2 daemon and process list after the cutover failed.' >&2
    exit 1
fi
