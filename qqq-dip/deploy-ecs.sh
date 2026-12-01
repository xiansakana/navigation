#!/bin/bash
# qqq-dip ECS 部署（:5001）
set -e

APP_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$APP_DIR"
ROOT="$(cd "$APP_DIR/.." && pwd)"
source "$ROOT/scripts/navigation-node-env.sh"
load_navigation_node
require_navigation_deploy_tools

echo "==> 安装依赖..."
npm ci --omit=dev

if [ ! -f config.json ]; then
    install -m 0600 config.example.json config.json
    echo "已创建 config.json，请填入 API Key / QQ token 后重新运行"
    exit 1
fi

mkdir -p data

echo "==> 启动 qqq-dip..."
if [[ "$ROOT" == /opt/navigation && -f /etc/navigation/qqq-dip-postgres-password ]]; then
    source "$ROOT/scripts/load-deployed-postgres-env.sh"
    source "$ROOT/scripts/qqq-dip-postgres-env.sh"
    load_pm2_postgres_env qqq-dip
    load_qqq_dip_postgres_env
    identities="$(bash "$ROOT/scripts/configure-market-service-user.sh" qqq-dip)"
    read -r NAVIGATION_QQQ_UID NAVIGATION_QQQ_GID <<< "$identities"
    export NAVIGATION_QQQ_UID NAVIGATION_QQQ_GID
    pm2 startOrRestart ecosystem.config.cjs --update-env
    port="$(node -p 'require("./config.json").server?.port || 5001')"
    curl --fail --silent --show-error --retry 10 --retry-delay 1 --retry-connrefused \
        --retry-max-time 35 --max-time 5 "http://127.0.0.1:$port/readyz" >/dev/null
    verify_pm2_postgres_env qqq-dip
    pid="$(pm2 pid qqq-dip | tail -n 1)"
    grep -Eq '^NoNewPrivs:[[:space:]]+1$' "/proc/$pid/status"
else
    pm2 delete qqq-dip 2>/dev/null || true
    TRUST_PROXY=1 pm2 start src/server.js --name qqq-dip --interpreter "${NAVIGATION_NODE:-node}"
fi
verify_navigation_node qqq-dip
pm2 save

sleep 1
curl -sf -o /dev/null -w "qqq-dip HTTP %{http_code}\n" http://127.0.0.1:5001/api/health || true
echo "部署完成。portal 访问: /stock-manage/dip/"
