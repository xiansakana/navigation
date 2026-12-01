#!/bin/bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
command -v python3 >/dev/null
if [[ "$ROOT" == /opt/navigation && -f /etc/navigation/postgres.env ]]; then
  export NAVIGATION_DATABASE_ENGINE=postgres
  export NAVIGATION_POSTGRES_CLIENT_CONTAINER="${NAVIGATION_POSTGRES_CLIENT_CONTAINER:-navigation-postgres-postgres-1}"
  export NAVIGATION_POSTGRES_BACKUP_SERVICE="${NAVIGATION_POSTGRES_BACKUP_SERVICE:-navigation-production-backup}"
  export NAVIGATION_BACKUP_DIR="${NAVIGATION_BACKUP_DIR:-/opt/backups/navigation/postgres}"
fi
export NAVIGATION_DATABASE_ENGINE="${NAVIGATION_DATABASE_ENGINE:-sqlite}"
export NAVIGATION_BACKUP_DIR="${NAVIGATION_BACKUP_DIR:-/opt/backups/navigation}"
[[ "$NAVIGATION_BACKUP_DIR" == /* && "$NAVIGATION_BACKUP_DIR" != *[\"$'\n\r']* ]]
case "$NAVIGATION_DATABASE_ENGINE" in
  postgres)
    [[ "${NAVIGATION_POSTGRES_BACKUP_SERVICE:-}" =~ ^[a-zA-Z0-9_.-]{1,80}$ ]]
    [[ -z "${NAVIGATION_POSTGRES_CLIENT_CONTAINER:-}" || "$NAVIGATION_POSTGRES_CLIENT_CONTAINER" =~ ^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$ ]]
    ;;
  sqlite) ;;
  *) echo 'Invalid NAVIGATION_DATABASE_ENGINE' >&2; exit 1 ;;
esac
install -d -m 700 "$NAVIGATION_BACKUP_DIR"
# Reuse a recently verified upload when initial recovery verification was performed separately.
# Failure leaves the existing schedule unchanged.
if [[ $# -eq 2 && "$1" == --verified-receipt ]]; then
  node --input-type=module - "$2" <<'JS'
import fs from 'node:fs';
import path from 'node:path';
const file = path.resolve(process.argv[2]);
if (path.dirname(file) !== path.resolve(process.env.NAVIGATION_BACKUP_DIR) || !/^navigation-[\d-]+\.tar\.gz\.115\.json$/.test(path.basename(file))) throw new Error('Invalid backup receipt path');
const receipt = JSON.parse(fs.readFileSync(file, 'utf8'));
const age = Date.now() - Date.parse(receipt.verifiedAt);
if (receipt.state !== 'verified' || !Number.isFinite(age) || age < 0 || age > 12 * 3600000 || !receipt.parts?.length || receipt.parts.some(part => !part.verified)) throw new Error('A verified upload from the last 12 hours is required');
if (fs.readFileSync(path.join(path.dirname(file), '.encryption-key')).length !== 32) throw new Error('Invalid backup encryption key');
console.log('Reusing verified backup receipt');
JS
elif [[ $# -eq 0 ]]; then
  bash "$ROOT/scripts/backup-navigation-115.sh"
else
  echo 'Usage: install-navigation-backup.sh [--verified-receipt FILE]' >&2
  exit 1
fi
umask 077
schedule="$(mktemp /etc/cron.d/.navigation-backup.XXXXXX)"
trap 'rm -f -- "$schedule"' EXIT
{
  printf 'NAVIGATION_DATABASE_ENGINE=%s\nNAVIGATION_BACKUP_DIR="%s"\n' "$NAVIGATION_DATABASE_ENGINE" "$NAVIGATION_BACKUP_DIR"
  if [[ "$NAVIGATION_DATABASE_ENGINE" == postgres ]]; then
    printf 'NAVIGATION_POSTGRES_BACKUP_SERVICE=%s\nNAVIGATION_POSTGRES_CLIENT_CONTAINER=%s\n' \
      "$NAVIGATION_POSTGRES_BACKUP_SERVICE" "${NAVIGATION_POSTGRES_CLIENT_CONTAINER:-}"
  fi
  printf '17 */12 * * * root /bin/bash "%s/scripts/backup-navigation-115.sh" >> /var/log/navigation-backup.log 2>&1 || /usr/bin/logger -p user.err -t navigation-backup "Navigation backup failed; see /var/log/navigation-backup.log"\n' "$ROOT"
} > "$schedule"
mv -fT -- "$schedule" /etc/cron.d/navigation-backup
