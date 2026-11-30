#!/bin/bash
set -euo pipefail
umask 077
root="$(cd "$(dirname "$0")/.." && pwd -P)"
cd "$root"
account=navigation-qq-bot
uid="$(id -u "$account")"
gid="$(id -g "$account")"
[[ "$uid" != 0 && "$gid" != 0 && "$(id -G "$account")" == "$gid" ]]

runtime="$root/qq-bot/data/runtime"
legacy="$root/qq-bot/config.json"
[[ ! -L "$runtime" ]]
if [[ ! -d "$runtime" ]]; then
    [[ -f "$legacy" && ! -L "$legacy" ]]
    stage="$(mktemp -d "$root/qq-bot/data/.qq-config.XXXXXX")"
    trap 'rm -f -- "$stage/config.json"; rmdir -- "$stage"' EXIT
    install -m 0600 -o "$uid" -g "$gid" "$legacy" "$stage/config.json"
    chgrp "$gid" "$stage"
    chmod 0770 "$stage"
    mv -T -- "$stage" "$runtime"
    trap - EXIT
fi
[[ "$(stat -c %u "$runtime")" = 0 && -f "$runtime/config.json" && ! -L "$runtime/config.json" ]]
chgrp "$gid" "$runtime"
chmod 0770 "$runtime"
node --input-type=module - "$runtime/config.json" "$uid" "$gid" <<'JS'
import { closeSync, constants, fchmodSync, fchownSync, fstatSync, openSync } from 'node:fs';
const [file, uid, gid] = process.argv.slice(2);
const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
try {
  const info = fstatSync(fd);
  if (!info.isFile() || info.nlink !== 1 || ![0, Number(uid)].includes(info.uid)) throw new Error('Invalid QQ Bot runtime config');
  fchownSync(fd, Number(uid), Number(gid));
  fchmodSync(fd, 0o600);
} finally { closeSync(fd); }
JS

setfacl -m "u:$account:--x" "$root" "$root/qq-bot" "$root/qq-bot/data" /etc/navigation
setfacl -RP -m "u:$account:r-X" "$root/shared" "$root/qq-bot/src" "$root/qq-bot/public" "$root/qq-bot/node_modules"
bash "$root/scripts/share-portfolio-module-code.sh" "$account"

settings=/etc/navigation/qq-bot
[[ ! -L "$settings" ]]
install -d -m 0750 -o root -g "$gid" "$settings"
install -m 0644 "$root/scripts/navigation-qq-bot-config.service" "$root/scripts/navigation-qq-bot-config.path" /etc/systemd/system/
systemctl daemon-reload
systemctl start navigation-qq-bot-config.service
systemctl enable --now navigation-qq-bot-config.path >&2

for file in /run/docker.sock /root/.pm2/rpc.sock /root/.codex /etc/navigation/postgres.env \
    "$root/portal/config.json" "$root/stock-manage/config.json" "$root/data/codex.json" "$root/data/integrations.json" "$legacy"; do
    if runuser -u "$account" -- test -r "$file"; then
        echo "Unexpected QQ Bot access to $file" >&2
        exit 1
    fi
done
if runuser -u "$account" -- test -w "$root/qq-bot/src/server.js"; then
    echo 'QQ Bot code is writable by the service account' >&2
    exit 1
fi

NODE_TEST_CONTEXT=qq-bot-preflight NAVIGATION_INTEGRATIONS_CONFIG="$settings/integrations.json" NAVIGATION_CODEX_CONFIG="$settings/codex.json" \
    runuser -u "$account" -- /usr/bin/setpriv --no-new-privs -- "${NAVIGATION_NODE:-/usr/bin/node}" --input-type=module - "$runtime" >&2 <<'JS'
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, unlink, rmdir } from 'node:fs/promises';
import path from 'node:path';
import { loadConfig, saveConfig } from './qq-bot/src/config.js';
import { getPostgresCodexIdentity, getPostgresMonitoring } from './qq-bot/src/postgres.js';
import { requestNapcatRestartSocket } from './qq-bot/src/napcat-restart.js';
import { readCodexCatalogSocket } from './qq-bot/src/codex-catalog-socket.js';
import { usesScopedQqBotPostgres } from './shared/db/postgres/config.js';
import './qq-bot/src/server.js';

const config = loadConfig();
assert.ok(usesScopedQqBotPostgres());
assert.equal(config.codex.externalExecutor, true);
assert.equal(config.codex.binary, undefined);
assert.equal(config.codex.proxyUrl, undefined);
const stage = await mkdtemp(path.join(process.argv[2], '.config-probe-'));
const file = path.join(stage, 'config.json');
try {
  await writeFile(file, '{}', { mode: 0o600 });
  saveConfig({ channels: { qq: { enabled: false } } }, file);
  assert.equal(loadConfig(file).channels.qq.enabled, false);
} finally { await unlink(file); await rmdir(stage); }
const db = await getPostgresMonitoring();
try { await (await getPostgresCodexIdentity())(); }
finally { await db.close(); }
await requestNapcatRestartSocket(process.env.NAVIGATION_NAPCAT_RESTART_SOCKET, 'status');
if (config.codex.enabled) {
  const catalog = await readCodexCatalogSocket(process.env.NAVIGATION_QQ_CODEX_CATALOG_SOCKET);
  assert.ok(catalog.models.some(model => model.id === catalog.defaults.model));
}
console.log('QQ Bot dedicated account verified configuration, database and local sockets');
JS
printf '%s %s\n' "$uid" "$gid"
