#!/bin/bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
source "$ROOT/scripts/navigation-node-env.sh"
load_navigation_node
(
  cd "$ROOT/portal"
  npm ci --omit=dev
)
bash "$ROOT/scripts/restore-portal-dependency-access.sh"
(
  cd "$ROOT/torn-toolbox-desktop"
  npm run build
)
migrating=false
if ! node --input-type=module -e "import {loadConfig} from './portal/src/config.js';process.exit(loadConfig().runtime?.tornMonitorWorker?0:1)"; then
  node scripts/migrate-torn-monitor-worker.mjs --apply
  migrating=true
  # Old Portal holds scan instances; stop it before starting the new owner.
  pm2 stop portal
fi
for old in torn-company torn-undercut; do
  if pm2 describe "$old" >/dev/null 2>&1; then pm2 stop "$old"; fi
done
verify_worker() {
  node --input-type=module -e '
  import {randomBytes} from "node:crypto";
  import {readFile} from "node:fs/promises";
  import {setTimeout} from "node:timers/promises";
  import {loadConfig} from "./portal/src/config.js";
  import {tornWorkerPort, workerSignature} from "./portal/src/torn-worker-transport.js";
  const config = loadConfig();
  const base = "http://127.0.0.1:" + tornWorkerPort(config);
  const [expectedUid, expectedGid] = process.argv.slice(1);
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    try {
      const ready = await fetch(base + "/readyz", {signal: AbortSignal.timeout(2000)});
      if (ready.ok && (await ready.json()).ok) {
        const health = await fetch(base + "/healthz", {signal: AbortSignal.timeout(2000)});
        const {pid, ok} = await health.json();
        if (health.ok && ok && Number.isSafeInteger(pid) && pid > 0) {
          const status = await readFile("/proc/" + pid + "/status", "utf8");
          const uid = /^Uid:\s+\d+\s+(\d+)/m.exec(status)?.[1];
          const gid = /^Gid:\s+\d+\s+(\d+)/m.exec(status)?.[1];
          const groups = /^Groups:[ \t]*(.*)$/m.exec(status)?.[1].trim().split(/\s+/).filter(Boolean);
          const caps = /^CapEff:[ \t]+([a-f0-9]+)$/m.exec(status)?.[1];
          const restricted = uid === expectedUid && gid === expectedGid && groups?.every(group => group === expectedGid) && /^0+$/.test(caps);
          if (!expectedUid || (expectedGid ? restricted : uid === expectedUid)) {
            if (expectedGid) {
              const env = (await readFile("/proc/" + pid + "/environ", "utf8")).split("\0");
              if (!env.includes("PORTAL_CONFIG_PATH=/etc/navigation/torn-worker/portal.json") ||
                  !env.includes("NAVIGATION_INTEGRATIONS_CONFIG=/etc/navigation/torn-worker/integrations.json") ||
                  !env.includes("NAVIGATION_TORN_POSTGRES_RESTRICTED=1")) break;
              const databaseUrls = env.filter(value => /^NAVIGATION_(?:.+_)?POSTGRES_URL=/.test(value));
              if (!databaseUrls.length || databaseUrls.some(value =>
                new URL(value.slice(value.indexOf("=") + 1)).username !== "navigation_torn_worker")) break;
              const text = JSON.stringify({at: Date.now(), nonce: randomBytes(16).toString("hex"),
                method: "GET", path: "/api/torn-shopping/state", body: null});
              const checked = await fetch(base + "/dispatch", {method: "POST", body: text,
                headers: {"X-Torn-Signature": workerSignature(text, config)}, signal: AbortSignal.timeout(2000)});
              // The signature must pass, while a probe with no user must still be denied.
              if (checked.status !== 403 || (await checked.json()).error !== "无权执行此操作") break;
            }
            console.log("Torn worker ready, uid=" + uid);
            process.exit(0);
          }
        }
      }
    } catch {}
    await setTimeout(500);
  }
  throw Error("Torn worker readiness or process UID check failed");
' "${1:-}" "${2:-}"
}

start_worker_as_current_user() {
  if pm2 describe torn-monitor-worker >/dev/null 2>&1; then
    pm2 restart torn-monitor-worker
  else
    pm2 start "$ROOT/scripts/torn-monitor-worker.mjs" --cwd "$ROOT" --name torn-monitor-worker --kill-timeout 35000
  fi
}

if [[ -f /etc/navigation/postgres.env ]]; then
  source "$ROOT/scripts/load-deployed-postgres-env.sh"
  load_deployed_postgres_env
  identities="$(bash "$ROOT/scripts/configure-torn-worker-user.sh")"
  source "$ROOT/scripts/torn-worker-postgres-env.sh"
  load_torn_worker_postgres_env
  read -r NAVIGATION_TORN_UID NAVIGATION_TORN_GID <<< "$identities"
  export NAVIGATION_TORN_UID NAVIGATION_TORN_GID
  previous_uid=
  if pm2 describe torn-monitor-worker >/dev/null 2>&1; then
    pid="$(pm2 pid torn-monitor-worker | tail -n 1)"
    scoped=false
    if [[ "$pid" =~ ^[1-9][0-9]*$ ]]; then
      previous_uid="$(ps -p "$pid" -o euid= | tr -d ' ')"
      if tr '\0' '\n' < "/proc/$pid/environ" | grep -Fx 'NAVIGATION_TORN_POSTGRES_RESTRICTED=1' >/dev/null; then
        scoped=true
      fi
    fi
    if [[ "$previous_uid" != "$NAVIGATION_TORN_UID" || "$scoped" != true ]]; then
      # Recreate on the first database-role cutover so no old credentials are retained.
      pm2 delete torn-monitor-worker
    fi
  fi
  if ! pm2 startOrRestart "$ROOT/scripts/torn-monitor-worker.ecosystem.config.cjs" --update-env ||
      ! verify_worker "$NAVIGATION_TORN_UID" "$NAVIGATION_TORN_GID" || ! verify_navigation_node torn-monitor-worker; then
    if [[ "$previous_uid" == 0 ]]; then
      if pm2 describe torn-monitor-worker >/dev/null 2>&1; then pm2 delete torn-monitor-worker; fi
      unset NAVIGATION_TORN_POSTGRES_RESTRICTED
      load_deployed_postgres_env
      start_worker_as_current_user
      verify_worker 0
      pm2 save
      echo 'Restored the previous Torn worker account after the cutover failed.' >&2
    fi
    exit 1
  fi
  setfacl -m u:navigation-torn:--- "$ROOT/portal/config.json" "$ROOT/data/integrations.json"
  for file in "$ROOT/portal/config.json" "$ROOT/data/integrations.json"; do
    if runuser -u navigation-torn -- test -r "$file"; then
      echo "Torn worker still has access to $file" >&2
      exit 1
    fi
  done
else
  start_worker_as_current_user
  verify_worker
fi
for old in torn-company torn-undercut; do
  if pm2 describe "$old" >/dev/null 2>&1; then pm2 delete "$old"; fi
done
if [ "$migrating" = true ]; then pm2 restart portal; fi
pm2 save
