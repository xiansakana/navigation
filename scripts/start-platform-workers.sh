#!/bin/bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
source "$ROOT/scripts/load-deployed-postgres-env.sh"
source "$ROOT/scripts/navigation-node-env.sh"
source "$ROOT/scripts/blog-media-service-env.sh"
source "$ROOT/scripts/portal-background-postgres-env.sh"
source "$ROOT/scripts/start-portal-background.sh"
load_navigation_node
if node --input-type=module -e "import {loadConfig} from './portal/src/config.js';process.exit(loadConfig().runtime?.externalWorkers?0:1)"; then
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
    pm2 startOrRestart "$ROOT/scripts/codex-worker.ecosystem.config.cjs" --update-env
    verify_pm2_postgres_env codex-worker
    verify_navigation_node codex-worker
  )
fi
