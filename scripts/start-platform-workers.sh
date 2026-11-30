#!/bin/bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
source "$ROOT/scripts/load-deployed-postgres-env.sh"
source "$ROOT/scripts/blog-media-service-env.sh"
source "$ROOT/scripts/portal-background-postgres-env.sh"
source "$ROOT/scripts/start-portal-background.sh"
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
  )
fi
if node --input-type=module -e "import {codexConfig} from './shared/runtime-config.js';process.exit(codexConfig()?.externalExecutor?0:1)"; then
  (
    load_pm2_postgres_env codex-worker
    if pm2 describe codex-worker >/dev/null 2>&1; then
      pm2 restart codex-worker --update-env
    else
      pm2 start "$ROOT/scripts/codex-worker.mjs" --cwd "$ROOT/qq-bot" --name codex-worker --kill-timeout 30000
    fi
    verify_pm2_postgres_env codex-worker
  )
fi
