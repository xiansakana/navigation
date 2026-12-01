#!/bin/bash
# qq-bot 阿里云 ECS 一键部署（在 /opt/qq-bot 目录下运行）
set -e

APP_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$APP_DIR"
ROOT="$(cd "$APP_DIR/.." && pwd)"
source "$ROOT/scripts/navigation-node-env.sh"
load_navigation_node
require_navigation_deploy_tools
node -v
npm -v

if [ ! -f config.json ]; then
    install -m 0600 config.example.json config.json
    echo "已创建 config.json，请编辑后重新运行本脚本"
    echo "  nano config.json"
    echo "必改项:"
    echo "  - server.host = 127.0.0.1（仅由 Portal 反代访问）"
    echo "  - server.notifyToken = 强随机字符串"
    echo "  - napcat.accessToken = ECS 上 NapCat 的 HTTP Token"
    exit 1
fi

npm ci --omit=dev

echo "==> 启动 qq-bot..."
source "$APP_DIR/../scripts/load-deployed-postgres-env.sh"
source "$ROOT/scripts/qq-bot-postgres-env.sh"
source "$ROOT/scripts/qq-bot-restart-env.sh"
source "$ROOT/scripts/qq-bot-catalog-env.sh"
source "$ROOT/scripts/start-qq-bot.sh"
load_pm2_postgres_env qq-bot
load_qq_bot_postgres_env
load_qq_bot_restart_socket
load_qq_bot_catalog_socket
start_qq_bot
verify_pm2_postgres_env qq-bot
verify_navigation_node qq-bot
verify_qq_bot_restart_socket
verify_qq_bot_catalog_socket
pm2 save
pm2 startup systemd -u root --hp /root 2>/dev/null || true

echo "==> 本机健康检查..."
sleep 1
curl -s http://127.0.0.1:8787/health
echo ""
echo "部署完成。请通过 Portal 的 /notifications/ 访问管理页面。"
