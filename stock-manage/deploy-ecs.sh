#!/bin/bash
# stock-manage ECS 部署
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$APP_DIR"
ROOT="$(cd "$APP_DIR/.." && pwd -P)"

postgres_env=/etc/navigation/postgres.env
if [[ -f "$postgres_env" ]]; then
    # shellcheck disable=SC1090
    source "$APP_DIR/../scripts/load-deployed-postgres-env.sh"
    load_pm2_postgres_env stock-manage
fi

if [ ! -f config.json ]; then
    install -m 0600 config.example.json config.json
    echo "已创建 config.json，请确认后重新运行"
    exit 1
fi

stock_node="${STOCK_MANAGE_NODE:-/opt/navigation-runtime/node22/bin/node}"
if [[ ! -x "$stock_node" && -z "${STOCK_MANAGE_NODE:-}" ]]; then
    stock_node="$(command -v node || true)"
fi
if [[ ! -x "$stock_node" ]] || ! "$stock_node" -e 'const [major, minor] = process.versions.node.split(".").map(Number); process.exit(major > 22 || (major === 22 && minor >= 13) ? 0 : 1)'; then
    echo '股票服务需要 Node.js 22.13 或更新版本，请通过 STOCK_MANAGE_NODE 指定独立运行时。' >&2
    exit 1
fi
export STOCK_MANAGE_NODE="$(readlink -f "$stock_node")"
export PATH="$(dirname "$STOCK_MANAGE_NODE"):$PATH"
command -v pm2 >/dev/null

previous_pid="$(pm2 pid stock-manage | tail -n 1)"
if [[ "$previous_pid" =~ ^[0-9]+$ && -r "/proc/$previous_pid/environ" ]]; then
    if tr '\0' '\n' < "/proc/$previous_pid/environ" | grep -x 'NAVIGATION_DATABASE_ENGINE=postgres' >/dev/null && [[ "${NAVIGATION_DATABASE_ENGINE:-}" != postgres ]]; then
        echo '股票服务正在使用 PostgreSQL，缺少部署环境变量，已保留原进程。' >&2
        exit 1
    fi
fi

echo "==> 安装依赖并构建..."
npm ci --omit=dev
npm run build

mkdir -p data
if [[ -f "$postgres_env" && "${NAVIGATION_DATABASE_ENGINE:-}" == postgres ]]; then
    if [[ "$ROOT" == /opt/navigation ]]; then
        source "$ROOT/scripts/stock-postgres-env.sh"
        load_stock_postgres_env
    fi
    identities="$(bash "$APP_DIR/../scripts/configure-market-service-user.sh" stock-manage)"
    read -r NAVIGATION_STOCK_UID NAVIGATION_STOCK_GID <<< "$identities"
    export NAVIGATION_STOCK_UID NAVIGATION_STOCK_GID
    # 回测序列缓存需进程账号可写；父目录 data/ 是可穿越的 /opt/navigation/data。
    # 用 ACL 只授予 navigation-stock 对该子目录的读写，不改整体权限。
    if [[ -n "${NAVIGATION_STOCK_UID:-}" ]]; then
        cache_dir="$APP_DIR/../data/backtest-cache"
        mkdir -p "$cache_dir"
        chgrp "$NAVIGATION_STOCK_GID" "$cache_dir" 2>/dev/null || true
        chmod 770 "$cache_dir"
        setfacl -m "u:${NAVIGATION_STOCK_UID}:rwx,d:u:${NAVIGATION_STOCK_UID}:rwx" "$cache_dir" 2>/dev/null \
            || chown "$NAVIGATION_STOCK_UID:$NAVIGATION_STOCK_GID" "$cache_dir"
    fi
fi
if [[ "${NAVIGATION_STOCK_POSTGRES_ROLE:-}" == 1 ]]; then
    (
        port="$(node -e 'const s=require("node:net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')"
        NAVIGATION_STOCK_PREFLIGHT_PORT="$port" NAVIGATION_REQUIRE_PORTAL_PROXY=1 \
            /usr/bin/setpriv --reuid "$NAVIGATION_STOCK_UID" --regid "$NAVIGATION_STOCK_GID" --clear-groups --no-new-privs -- node src/server.js &
        candidate=$!
        trap 'kill "$candidate" 2>/dev/null || true; wait "$candidate" 2>/dev/null || true' EXIT
        node "$ROOT/scripts/verify-stock-postgres-account.mjs" "$port"
    )
fi
pm2 startOrRestart ecosystem.config.cjs --update-env
port="$(node -p 'require("./config.json").server?.port || 5000')"
curl --fail --silent --show-error --retry 10 --retry-delay 1 --retry-connrefused \
    --retry-max-time 35 --max-time 5 "http://127.0.0.1:$port/readyz"
printf '\n'
pid="$(pm2 pid stock-manage | tail -n 1)"
test "$pid" -gt 0
test "$(readlink -f "/proc/$pid/exe")" = "$STOCK_MANAGE_NODE"
if [[ "${NAVIGATION_DATABASE_ENGINE:-}" == postgres ]]; then
    tr '\0' '\n' < "/proc/$pid/environ" | grep -x 'NAVIGATION_DATABASE_ENGINE=postgres' >/dev/null
    if [[ -f "$postgres_env" ]]; then verify_pm2_postgres_env stock-manage; fi
fi
if [[ -n "${NAVIGATION_STOCK_UID:-}" ]]; then
    test "$(ps -p "$pid" -o euid= | tr -d ' ')" = "$NAVIGATION_STOCK_UID"
    grep -Eq '^NoNewPrivs:[[:space:]]+1$' "/proc/$pid/status"
fi
pm2 save
