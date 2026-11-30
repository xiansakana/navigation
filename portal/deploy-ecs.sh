#!/bin/bash
# portal 阿里云 ECS 部署（:80 服务导航，含 Torn 压价助手等）
set -e

APP_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$APP_DIR"
ROOT="$(cd "$APP_DIR/.." && pwd)"
source "$ROOT/scripts/navigation-node-env.sh"
load_navigation_node

echo "==> 检查 Node.js..."
if ! command -v node >/dev/null 2>&1; then
    curl -fsSL https://rpm.nodesource.com/setup_22.x | bash -
    yum install -y nodejs || apt-get install -y nodejs
fi
node -v

if [ ! -f config.json ]; then
    cp config.ecs.example.json config.json
    echo "已创建 config.json，请编辑 auth 与 services 后重新运行"
    exit 1
fi

source "$ROOT/scripts/load-deployed-postgres-env.sh"
load_pm2_postgres_env portal
if [ -f "$ROOT/scripts/patch-portal-config.py" ]; then
    python3 "$ROOT/scripts/patch-portal-config.py" "$APP_DIR/config.json" || true
fi
if [ -f "$ROOT/scripts/validate-portal-config.py" ]; then
    python3 "$ROOT/scripts/validate-portal-config.py" "$APP_DIR/config.json"
fi

PORT="$(grep -o '"port"[[:space:]]*:[[:space:]]*[0-9]*' config.json | head -1 | grep -o '[0-9]*')"
if [ "$PORT" = "80" ] && [ "$(id -u)" != "0" ]; then
    echo "端口 80 需要 root 权限运行"
    exit 1
fi

echo "==> 启动 portal..."
npm install --production
bash "$ROOT/scripts/restore-portal-dependency-access.sh"
npm run build:views
npm install -g pm2 2>/dev/null || true
source "$ROOT/scripts/blog-media-service-env.sh"
source "$ROOT/scripts/piclist-control-env.sh"
source "$ROOT/scripts/portal-codex-control-env.sh"
source "$ROOT/scripts/portal-postgres-env.sh"
source "$ROOT/scripts/start-scoped-portal.sh"
source "$ROOT/scripts/knowledge-media-service-env.sh"
load_blog_media_user
load_knowledge_media_sandbox
load_piclist_control
load_portal_codex_control
if [[ "$ROOT" == /opt/navigation && "${NAVIGATION_DATABASE_ENGINE:-}" == postgres ]] && pm2 describe portal >/dev/null 2>&1; then
    bash "$ROOT/scripts/provision-postgres-runtime-role.sh" portal
    load_portal_postgres_env
    bash "$ROOT/scripts/install-resource-collector.sh"
    export NAVIGATION_RESOURCE_SOCKET=/run/navigation-resource-collector.sock NAVIGATION_REQUIRE_PORTAL_PROXY=1
    load_portal_service_user
    start_portal
else
    pm2 delete portal 2>/dev/null || true
    pm2 start ecosystem.config.cjs
fi
verify_pm2_postgres_env portal
verify_blog_media_user portal
verify_knowledge_media_sandbox portal
verify_piclist_control
verify_portal_codex_control
verify_navigation_node portal
pm2 save
pm2 startup systemd -u root --hp /root 2>/dev/null || true

sleep 1
curl -sf -o /dev/null -w "HTTP %{http_code}\n" "http://127.0.0.1:${PORT:-80}/login/" || true

PUBLIC_IP="$(curl -s --max-time 3 ifconfig.me 2>/dev/null || echo '你的公网IP')"
echo ""
echo "部署完成。"
echo "1. 安全组放行 TCP 80"
echo "2. 浏览器打开: http://${PUBLIC_IP}/"
echo "3. 登录后在卡片进入「Torn 工具箱」，再选压价助手或公司监听"
echo "4. 确保 torn-undercut (:8790) 与 torn-company (:8791) 已通过 pm2 运行"
