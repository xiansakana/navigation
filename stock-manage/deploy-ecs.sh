#!/bin/bash
# stock-manage ECS 部署
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$APP_DIR"

postgres_env=/etc/navigation/postgres.env
if [[ -f "$postgres_env" ]]; then
    if [[ -L "$postgres_env" || "$(stat -c %u "$postgres_env")" != 0 ]] || (( (8#$(stat -c %a "$postgres_env") & 077) != 0 )); then
        echo 'PostgreSQL 环境文件权限无效。' >&2
        exit 1
    fi
    set -a
    # shellcheck disable=SC1090
    source "$postgres_env"
    set +a
    test "$NAVIGATION_DATABASE_ENGINE" = postgres
    test -n "$NAVIGATION_POSTGRES_URL" && test -n "$NAVIGATION_POSTGRES_DATABASE"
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
    identities="$(bash "$APP_DIR/../scripts/configure-stock-service-user.sh")"
    read -r NAVIGATION_STOCK_UID NAVIGATION_STOCK_GID <<< "$identities"
    export NAVIGATION_STOCK_UID NAVIGATION_STOCK_GID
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
fi
if [[ -n "${NAVIGATION_STOCK_UID:-}" ]]; then
    test "$(ps -p "$pid" -o euid= | tr -d ' ')" = "$NAVIGATION_STOCK_UID"
fi
pm2 save
