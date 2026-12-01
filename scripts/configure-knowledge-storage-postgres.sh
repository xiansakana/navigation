#!/bin/bash
set -euo pipefail
umask 077

root="$(cd "$(dirname "$0")/.." && pwd -P)"
ROOT="$root"
cd "$root"
source "$root/scripts/navigation-node-env.sh"
load_navigation_node
worker_node="${NAVIGATION_NODE:-/usr/bin/node}"
account=navigation-knowledge-storage
portal_pid="$(pm2 pid portal | tail -n 1)"
if [[ ! "$portal_pid" =~ ^[1-9][0-9]*$ ]] ||
    ! tr '\0' '\n' < "/proc/$portal_pid/environ" | grep -Fx 'NAVIGATION_KNOWLEDGE_STORAGE_SHARED_FILES=1' >/dev/null; then
    echo 'Deploy Portal with the knowledge storage ACL before switching the storage worker' >&2
    exit 1
fi
bash "$root/scripts/configure-knowledge-storage-user.sh"
source "$root/scripts/load-deployed-postgres-env.sh"
load_deployed_postgres_env
bash "$root/scripts/provision-postgres-runtime-role.sh" knowledge-storage

service=knowledge-storage-worker.service
config=/etc/navigation/knowledge-storage-postgres.env
dropin_dir=/etc/systemd/system/$service.d
dropin="$dropin_dir/zz-storage-postgres.conf"
stage="$(mktemp -d /etc/navigation/.knowledge-storage-role.XXXXXX)"
trap 'rm -f -- "$stage/env" "$stage/previous"; rmdir -- "$stage"' EXIT
"$worker_node" --input-type=module - "$stage/env" <<'JS'
import { readFileSync, writeFileSync } from 'node:fs';
import { postgresProductionTarget } from './shared/db/postgres/config.js';
const target = postgresProductionTarget();
const password = readFileSync('/etc/navigation/knowledge-storage-postgres-password', 'utf8').trim();
if (!/^[0-9a-f]{64}$/.test(password)) throw new Error('Invalid knowledge storage database password');
const url = new URL(target.connectionString);
url.username = 'navigation_knowledge_storage';
url.password = password;
url.searchParams.delete('user');
url.searchParams.delete('password');
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
writeFileSync(process.argv[2], ['NAVIGATION_DATABASE_ENGINE=postgres',
  'NAVIGATION_POSTGRES_DATABASE=' + quote(target.database), 'NAVIGATION_POSTGRES_URL=' + quote(url.href),
  'NAVIGATION_KNOWLEDGE_STORAGE_POSTGRES_ROLE=1', ''].join('\n'), { flag: 'wx', mode: 0o600 });
JS
(
    unset NAVIGATION_POSTGRES_APP_ROLE
    for alias in ${!NAVIGATION_@}; do
        if [[ "$alias" = NAVIGATION_*_POSTGRES_URL ]]; then unset "$alias"; fi
    done
    set -a
    source "$stage/env"
    set +a
    KNOWLEDGE_STORAGE_CONFIG="$root/portal/data/knowledge-storage.json" \
        runuser -u "$account" -- "$worker_node" "$root/scripts/knowledge-storage-worker.mjs" --check
    "$worker_node" --input-type=module <<'JS'
import { portalPostgresDatabase } from './portal/src/postgres.js';
import { verifyConfiguredPostgres } from './shared/db/postgres/readiness.js';
const db = portalPostgresDatabase(process.env.NAVIGATION_POSTGRES_URL);
try {
  await verifyConfiguredPostgres(db);
  const { rows: [state] } = await db.query(`SELECT count(*)::int AS active FROM navigation.knowledge_sources
    WHERE lease IS NOT NULL AND heartbeat > (extract(epoch FROM now())*1000)::bigint - 120000`);
  if (state.active) throw new Error('Wait for active knowledge storage leases before switching the role');
} finally { await db.close(); }
JS
)
mv -fT "$stage/env" "$config"
install -d -m 0755 "$dropin_dir"
if [[ -f "$dropin" ]]; then cp -p -- "$dropin" "$stage/previous"; fi
cat > "$dropin" <<EOF
[Service]
User=$account
Group=$account
ExecStart=
ExecStart=$worker_node $root/scripts/knowledge-storage-worker.mjs
ExecStartPre=$worker_node $root/scripts/knowledge-storage-worker.mjs --check
EnvironmentFile=
EnvironmentFile=$config
ReadWritePaths=
ReadWritePaths=$root/portal/data/knowledge
CapabilityBoundingSet=
InaccessiblePaths=-/etc/navigation -/opt/navigation-postgres -/run/docker.sock -/var/lib/docker
InaccessiblePaths=-$root/portal/config.json -$root/portal/data/knowledge-provider.key -$root/portal/data/knowledge-bilibili.key
InaccessiblePaths=-$root/qq-bot/config.json -$root/data/codex.json -$root/data/integrations.json -$root/alist/data
EOF
chmod 0644 "$dropin"
systemctl daemon-reload

verify_worker() {
    local pid
    systemctl restart "$service" || return
    pid="$(systemctl show -p MainPID --value "$service")"
    [[ "$pid" =~ ^[1-9][0-9]*$ ]] || return 1
    sleep 5
    systemctl is-active --quiet "$service" || return
    [[ "$pid" == "$(systemctl show -p MainPID --value "$service")" ]] || return 1
    verify_navigation_systemd_node "$service" || return
    "$worker_node" --input-type=module - "$pid" "$(id -u "$account")" "$(id -g "$account")" <<'JS'
import { readFileSync } from 'node:fs';
const env = readFileSync('/proc/' + process.argv[2] + '/environ', 'utf8').split('\0');
const status = readFileSync('/proc/' + process.argv[2] + '/status', 'utf8');
const urls = env.filter(value => /^NAVIGATION_(?:.+_)?POSTGRES_URL=/.test(value));
if (!env.includes('NAVIGATION_KNOWLEDGE_STORAGE_POSTGRES_ROLE=1') ||
    urls.length !== 1 || new URL(urls[0].slice(urls[0].indexOf('=') + 1)).username !== 'navigation_knowledge_storage') {
  throw new Error('Knowledge storage worker is missing its scoped database connection');
}
if (!/^CapEff:[ \t]+0+$/m.test(status)) throw new Error('Knowledge storage worker retained Linux capabilities');
for (const [field, expected] of [['Uid', process.argv[3]], ['Gid', process.argv[4]]]) {
  if (!status.match(new RegExp('^' + field + ':[\\t ]+(.+)$', 'm'))?.[1].trim().split(/\s+/).every(value => value === expected)) {
    throw new Error('Knowledge storage worker identity check failed');
  }
}
console.log('Knowledge storage worker account and database role verified');
JS
}

if ! verify_worker; then
    if [[ -f "$stage/previous" ]]; then
        install -m 0644 "$stage/previous" "$dropin"
    else
        rm -f -- "$dropin"
    fi
    systemctl daemon-reload
    systemctl restart "$service"
    systemctl is-active "$service"
    exit 1
fi
