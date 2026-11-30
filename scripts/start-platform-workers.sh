#!/bin/bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
source "$ROOT/scripts/load-deployed-postgres-env.sh"
source "$ROOT/scripts/navigation-node-env.sh"
source "$ROOT/scripts/blog-media-service-env.sh"
source "$ROOT/scripts/portal-background-postgres-env.sh"
source "$ROOT/scripts/start-portal-background.sh"
source "$ROOT/scripts/codex-worker-postgres-env.sh"
load_navigation_node
if [[ "${1:-}" != --only-codex ]] && node --input-type=module -e "import {loadConfig} from './portal/src/config.js';process.exit(loadConfig().runtime?.externalWorkers?0:1)"; then
  (
    load_pm2_postgres_env portal-background
    load_portal_background_postgres_env
    load_blog_media_user
    if [[ "$ROOT" == /opt/navigation && "${NAVIGATION_PORTAL_BACKGROUND_POSTGRES_ROLE:-}" == 1 ]]; then
      start_scoped_portal_background
    else
      start_legacy_portal_background
    fi
    verify_pm2_postgres_env portal-background
    verify_blog_media_user portal-background
    verify_navigation_node portal-background
  )
fi
if node --input-type=module -e "import {codexConfig} from './shared/runtime-config.js';process.exit(codexConfig()?.externalExecutor?0:1)"; then
  (
    load_pm2_postgres_env codex-worker
    if [[ "$ROOT" == /opt/navigation ]] && id navigation-qq-bot >/dev/null 2>&1; then
      NAVIGATION_CODEX_ARTIFACT_READER_UID="$(id -u navigation-qq-bot)"
      test "$NAVIGATION_CODEX_ARTIFACT_READER_UID" -gt 0
      export NAVIGATION_CODEX_ARTIFACT_READER_UID
      setfacl -m "u:$NAVIGATION_CODEX_ARTIFACT_READER_UID:--x" /var/lib/qq-codex
      node "$ROOT/scripts/share-existing-qq-codex-artifacts.mjs"
    fi
    load_codex_worker_postgres_env
    pm2 startOrRestart "$ROOT/scripts/codex-worker.ecosystem.config.cjs" --update-env
    verify_pm2_postgres_env codex-worker
    verify_navigation_node codex-worker
  )
fi
