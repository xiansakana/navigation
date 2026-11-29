#!/bin/bash
# stock-manage ECS 部署
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$APP_DIR"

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

echo "==> 安装依赖并构建..."
npm ci --omit=dev
npm run build

mkdir -p data
pm2 startOrRestart ecosystem.config.cjs --update-env
port="$(node -p 'require("./config.json").server?.port || 5000')"
curl --fail --silent --show-error --retry 10 --retry-delay 1 --retry-connrefused \
    --retry-max-time 35 --max-time 5 "http://127.0.0.1:$port/readyz"
printf '\n'
pid="$(pm2 pid stock-manage | tail -n 1)"
test "$pid" -gt 0
test "$(readlink -f "/proc/$pid/exe")" = "$STOCK_MANAGE_NODE"
pm2 save
