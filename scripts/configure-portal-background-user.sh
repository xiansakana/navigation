#!/bin/bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd -P)"
cd "$root"
account=navigation-background
if ! id "$account" >/dev/null 2>&1; then
    useradd --system --user-group --no-create-home --home-dir /nonexistent --shell "$(command -v nologin)" "$account"
fi
uid="$(id -u "$account")"
gid="$(id -g "$account")"
test "$uid" -ne 0
test "$gid" -ne 0
test "$(id -G "$account")" = "$gid"
getent passwd "$account" | grep -q '/nologin$'

media="$root/portal/data/blog-media"
setfacl -m "u:$account:--x" "$root" "$root/portal" "$root/portal/data" "$root/stock-manage" \
    "$root/stock-manage/src" "$root/stock-manage/public" "$root/stock-manage/public/js" /etc/navigation
setfacl -RP -m "u:$account:r-X" "$root/shared" "$root/portal/src" "$root/portal/node_modules"
setfacl -m "u:$account:r--" "$root/stock-manage/src/trades.js" "$root/stock-manage/src/date-formatters.js" \
    "$root/stock-manage/src/markets.js" "$root/stock-manage/src/hk-fund-nav.js" "$root/stock-manage/public/js/trade-asset-type.js"
setfacl -RP -m "u:$account:rwX" "$media"
find "$media" -type d -exec setfacl -m "d:u:$account:rwx" {} +

config=/etc/navigation/portal-background
test ! -L "$config"
install -d -m 0750 -o root -g "$gid" "$config"
install -m 0644 "$root/scripts/navigation-portal-background-config.service" \
    "$root/scripts/navigation-portal-background-config.path" /etc/systemd/system/
systemctl daemon-reload
systemctl start navigation-portal-background-config.service
systemctl enable --now navigation-portal-background-config.path >&2

for file in /root/.pm2/rpc.sock /run/docker.sock /etc/navigation/postgres.env \
    "$root/portal/config.json" "$root/qq-bot/config.json" "$root/piclist/.env" "$root/piclist/data/config.json" \
    "$root/portal/data/knowledge-provider.key" "$root/stock-manage/config.json" "$root/data/integrations.json"; do
    if runuser -u "$account" -- test -r "$file"; then
        echo "Unexpected background access to $file" >&2
        exit 1
    fi
done
if runuser -u "$account" -- test -w "$root/portal/src/background.js"; then
    echo 'Portal background code must not be writable by the service account' >&2
    exit 1
fi

stage="$(mktemp -d "$media/.background-probe-XXXXXX")"
trap 'rm -f -- "$stage/source.mp4" "$stage/result.mp4" "$stage/thumb.jpg"; rmdir -- "$stage"' EXIT
chmod 0770 "$stage"
ffmpeg -v error -nostdin -f lavfi -i 'color=size=64x64:rate=5' -t 1 -c:v libx264 -threads 1 "$stage/source.mp4"
PORTAL_CONFIG_PATH="$config/portal.json" PICLIST_CONFIG_PATH="$config/piclist.json" NAVIGATION_BLOG_MEDIA_SANDBOX=1 \
    runuser -u "$account" -- /usr/bin/setpriv --no-new-privs -- "${NAVIGATION_NODE:-/usr/bin/node}" --input-type=module - "$stage" <<'JS'
import assert from 'node:assert/strict';
import { readFile, readlink } from 'node:fs/promises';
import path from 'node:path';
import { loadConfig } from './portal/src/config.js';
import { videoStorage } from './portal/src/blog-media-storage.js';
import { compressVideo, makeThumbnail, runMediaCommand } from './portal/src/blog-media-process.js';
import { getBookkeepingBackend } from './portal/src/bookkeeping-runtime.js';
import { getBlogPostgresRepository } from './portal/src/blog-postgres-runtime.js';
import { portalIdentity } from './portal/src/postgres-rbac.js';
import { postgresProductionTarget, usesScopedPortalBackgroundPostgres } from './shared/db/postgres/config.js';
import './portal/src/blog.js';

assert.equal(loadConfig().runtime.externalWorkers, true);
assert.ok(postgresProductionTarget() && usesScopedPortalBackgroundPostgres());
const bookkeeping = await getBookkeepingBackend();
try {
  assert.equal(bookkeeping.mode, 'postgres');
  assert.ok(await getBlogPostgresRepository());
  await portalIdentity.ready();
} finally { await bookkeeping.db.close(); }
const storage = videoStorage('video/mp4');
storage.release();
const [, , directory] = process.argv;
const source = path.join(directory, 'source.mp4');
const output = path.join(directory, 'result.mp4');
assert.ok(await compressVideo(source, output) > 12);
assert.ok((await makeThumbnail(output, path.join(directory, 'thumb.jpg'))).length > 0);
assert.notEqual((await runMediaCommand('readlink', ['/proc/self/ns/net'])).trim(), await readlink('/proc/self/ns/net'));
assert.match(await readFile('/proc/self/status', 'utf8'), /^NoNewPrivs:\s+1$/m);
JS
printf '%s %s\n' "$uid" "$gid"
