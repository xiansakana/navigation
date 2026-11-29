#!/bin/bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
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
cd "$ROOT/portal"
npm install --omit=dev
cd "$ROOT/torn-toolbox-desktop"
npm run build
cd "$ROOT"
verify_worker() {
  node --input-type=module -e '
  import {readFile} from "node:fs/promises";
  import {setTimeout} from "node:timers/promises";
  import {loadConfig} from "./portal/src/config.js";
  import {tornWorkerPort} from "./portal/src/torn-worker-transport.js";
  const base = "http://127.0.0.1:" + tornWorkerPort(loadConfig());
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
  read -r NAVIGATION_TORN_UID NAVIGATION_TORN_GID <<< "$identities"
  export NAVIGATION_TORN_UID NAVIGATION_TORN_GID
  previous_uid=
  if pm2 describe torn-monitor-worker >/dev/null 2>&1; then
    pid="$(pm2 pid torn-monitor-worker | tail -n 1)"
    if [[ "$pid" =~ ^[1-9][0-9]*$ ]]; then
      previous_uid="$(ps -p "$pid" -o euid= | tr -d ' ')"
    fi
    if [[ "$previous_uid" != "$NAVIGATION_TORN_UID" ]]; then
      pm2 delete torn-monitor-worker
    fi
  fi
  if ! pm2 startOrRestart "$ROOT/scripts/torn-monitor-worker.ecosystem.config.cjs" --update-env || ! verify_worker "$NAVIGATION_TORN_UID" "$NAVIGATION_TORN_GID"; then
    if [[ "$previous_uid" == 0 ]]; then
      if pm2 describe torn-monitor-worker >/dev/null 2>&1; then pm2 delete torn-monitor-worker; fi
      start_worker_as_current_user
      verify_worker 0
      pm2 save
      echo 'Restored the previous Torn worker account after the cutover failed.' >&2
    fi
    exit 1
  fi
else
  start_worker_as_current_user
  verify_worker
fi
for old in torn-company torn-undercut; do
  if pm2 describe "$old" >/dev/null 2>&1; then pm2 delete "$old"; fi
done
if [ "$migrating" = true ]; then pm2 restart portal; fi
pm2 save
