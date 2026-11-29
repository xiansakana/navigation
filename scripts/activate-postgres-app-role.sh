#!/bin/bash
set -euo pipefail
umask 077

root="$(cd "$(dirname "$0")/.." && pwd -P)"
cd "$root"
exec 9>/etc/navigation/.postgres-app-role.lock
flock -x 9
source "$root/scripts/load-deployed-postgres-env.sh"
load_deployed_postgres_env
bash "$root/scripts/provision-postgres-runtime-role.sh" application

file=/etc/navigation/postgres.env
candidate="$(mktemp "$file.XXXXXX")"
trap 'rm -f -- "$candidate"' EXIT
/usr/bin/node --input-type=module - "$file" "$candidate" <<'JS'
import { readFileSync, writeFileSync } from 'node:fs';
const [, , source, output] = process.argv;
const url = new URL(process.env.NAVIGATION_POSTGRES_URL);
const password = readFileSync('/etc/navigation/application-postgres-password', 'utf8').trim();
if (!/^[0-9a-f]{64}$/.test(password)) throw new Error('Invalid application database password');
url.username = 'navigation_app';
url.password = password;
url.searchParams.delete('user');
url.searchParams.delete('password');
const quotedUrl = "'" + url.href.replaceAll("'", "'\\''") + "'";
const lines = readFileSync(source, 'utf8').trimEnd().split('\n')
  .filter(line => !/^\s*(?:export\s+)?NAVIGATION_POSTGRES_APP_ROLE=/.test(line))
  .map(line => line.replace(/^(\s*(?:export\s+)?NAVIGATION_(?:[A-Z0-9_]+_)?POSTGRES_URL=).*$/, (_, prefix) => prefix + quotedUrl));
lines.push('NAVIGATION_POSTGRES_APP_ROLE=navigation_app');
writeFileSync(output, lines.join('\n') + '\n', { mode: 0o600 });
JS
(
    set -a
    source "$candidate"
    set +a
    /usr/bin/node --input-type=module <<'JS'
import { postgresProductionTarget } from './shared/db/postgres/config.js';
import { verifyConfiguredPostgres } from './shared/db/postgres/readiness.js';
import { portalPostgresDatabase } from './portal/src/postgres.js';
const target = postgresProductionTarget();
if (!target || process.env.NAVIGATION_POSTGRES_APP_ROLE !== 'navigation_app') throw new Error('Missing application role');
const db = portalPostgresDatabase(target.connectionString);
try { await verifyConfiguredPostgres(db); }
finally { await db.close(); }
JS
)
backup="$(mktemp /etc/navigation/.postgres.env.previous.XXXXXX)"
cp -p -- "$file" "$backup"
mv -fT -- "$candidate" "$file"
printf 'PostgreSQL application role verified. Previous root-only environment saved to %s\n' "$backup"
