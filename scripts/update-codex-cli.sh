#!/bin/bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd -P)"
cd "$ROOT"
source "$ROOT/scripts/navigation-node-env.sh"
load_navigation_node
if [[ -f /etc/navigation/postgres.env ]]; then
    source "$ROOT/scripts/load-deployed-postgres-env.sh"
    source "$ROOT/scripts/codex-worker-postgres-env.sh"
    load_deployed_postgres_env
    load_codex_worker_postgres_env
    [[ "${NAVIGATION_CODEX_WORKER_POSTGRES_ROLE:-}" == 1 ]]
fi
exec "${NAVIGATION_NODE:-node}" "$ROOT/scripts/update-codex-cli.mjs" "$@"
