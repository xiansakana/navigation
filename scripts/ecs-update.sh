#!/bin/bash
# 在 ECS 上更新 navigation 仓库并重启服务
# 用法: ./scripts/ecs-update.sh --expected-sha <已推送的提交> [--only checkout-permissions,postgres-app-role,postgres-admin-rotate,postgres-backup-role,origin-https,origin-peer-log,origin-peer-access,origin-client-observe,origin-client-enforce,origin-log-redaction,knowledge-storage-worker,node-systemd-helpers,pm2-node,codex-update,codex-worker,torn-monitor-worker,undercut,company,qq-bot,portal,napcat,stock-manage,qqq-dip,siyuan,siyuan-gateway,siyuan-share,piclist]
set -e

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
source "$ROOT/scripts/load-deployed-postgres-env.sh"
source "$ROOT/scripts/qq-bot-postgres-env.sh"
source "$ROOT/scripts/qq-bot-restart-env.sh"
source "$ROOT/scripts/qq-bot-catalog-env.sh"
source "$ROOT/scripts/start-qq-bot.sh"
source "$ROOT/scripts/qqq-dip-postgres-env.sh"
source "$ROOT/scripts/navigation-node-env.sh"
source "$ROOT/scripts/blog-media-service-env.sh"
source "$ROOT/scripts/piclist-control-env.sh"
source "$ROOT/scripts/portal-codex-control-env.sh"
source "$ROOT/scripts/portal-postgres-env.sh"
source "$ROOT/scripts/start-scoped-portal.sh"
source "$ROOT/scripts/knowledge-media-service-env.sh"

SKIP_PULL=false
ONLY=""
EXPECTED_SHA=""

while [[ $# -gt 0 ]]; do
    case "$1" in
        --skip-pull) SKIP_PULL=true; shift ;;
        --only) ONLY="$2"; shift 2 ;;
        --expected-sha) EXPECTED_SHA="$2"; shift 2 ;;
        *) echo "未知参数: $1"; exit 1 ;;
    esac
done

should_run() {
    local name="$1"
    [[ -z "$ONLY" ]] && return 0
    echo ",$ONLY," | grep -q ",$name,"
}

verify_service_ready() {
    local service="$1" port
    port="$(node -e 'process.stdout.write(String(require("./config.json").server?.port || process.argv[1]))' "$2")"
    echo "==> $service readiness"
    curl --fail --silent --show-error --retry 10 --retry-delay 1 --retry-connrefused \
        --retry-max-time 35 --max-time 5 "http://127.0.0.1:$port/readyz"
    printf '\n'
}

git_pull_with_retry() {
    local attempt max=3 delay=5
    for attempt in $(seq 1 "$max"); do
        echo "==> git pull (尝试 $attempt/$max)"
        if git pull --ff-only; then
            return 0
        fi
        if [[ "$attempt" -lt "$max" ]]; then
            echo "git pull 失败，${delay}s 后重试..."
            sleep "$delay"
            delay=$((delay * 2))
        fi
    done
    echo ""
    echo "错误: 无法从 GitHub 拉取代码（国内网络访问 GitHub 443 不稳定）。"
    echo "部署已停止；请检查 GitHub 连接并重试，勿自动改用 SCP。"
    return 1
}

if [[ "$SKIP_PULL" != true && -z "$EXPECTED_SHA" ]]; then
    echo "错误: 常规部署必须提供 --expected-sha，先推送本地提交再部署。"
    exit 1
fi

if [[ -n "$EXPECTED_SHA" && ! "$EXPECTED_SHA" =~ ^[0-9a-fA-F]{7,40}$ ]]; then
    echo "错误: --expected-sha 必须是 7-40 位十六进制提交哈希。"
    exit 1
fi

if [[ "$SKIP_PULL" != true ]]; then
    if [[ -n "$(git status --porcelain --untracked-files=normal)" ]]; then
        echo "错误: ECS 仓库存在未提交或未跟踪文件。请先人工核对并保留这些改动，勿直接覆盖。"
        exit 1
    fi
    previous_sha="$(git rev-parse HEAD)"
    git_pull_with_retry
    current_sha="$(git rev-parse HEAD)"
    if [[ "$current_sha" != "$previous_sha" && "$current_sha" == "$(git rev-parse "$EXPECTED_SHA^{commit}")" ]]; then
        exec "$ROOT/scripts/ecs-update.sh" --expected-sha "$EXPECTED_SHA" --only "$ONLY"
    fi
else
    echo "警告: 已跳过 git pull；此模式仅用于明确授权的紧急维护。"
fi

if [[ -n "$EXPECTED_SHA" ]]; then
    actual_sha="$(git rev-parse HEAD)"
    expected_full="$(git rev-parse "$EXPECTED_SHA^{commit}")"
    if [[ "$actual_sha" != "$expected_full" ]]; then
        echo "错误: ECS HEAD ($actual_sha) 与目标提交 ($expected_full) 不一致，已停止部署。"
        exit 1
    fi
    echo "==> 已核对部署提交: $actual_sha"
fi
if [[ "$ROOT" == /opt/navigation ]]; then
    if [[ ! -d "$ROOT/.git" || -L "$ROOT/.git" || "$(stat -c '%u' "$ROOT/.git")" != 0 ]]; then
        echo '错误: 生产部署仓库的 .git 必须是 root 所有的实际目录。' >&2
        exit 1
    fi
    chmod 0700 -- "$ROOT/.git"
fi

if [[ "$ONLY" == checkout-permissions ]]; then
    [[ "$ROOT" == /opt/navigation ]] || exit 1
    echo '生产部署仓库的 .git 已设为仅 root 可访问。'
    exit 0
fi

load_navigation_node

# First platform transition: verify a private off-host archive before changing authentication/runtime.
if [[ -f data/navigation.db && ! -f data/platform-runtime-v1.json ]]; then
    node scripts/configure-backup115.mjs
    bash scripts/backup-navigation-115.sh
    echo '首次切换已完成云备份。请先在异机完整恢复并校验，再执行 node scripts/migrate-platform-runtime.mjs --apply，然后重跑部署。'
    exit 1
fi

if [[ -n "$ONLY" ]] && should_run codex-update; then
    install -m 0644 "$ROOT/scripts/navigation-codex-update.service" /etc/systemd/system/
    install -m 0644 "$ROOT/scripts/navigation-codex-update.timer" /etc/systemd/system/
    systemctl daemon-reload
    systemctl enable --now navigation-codex-update.timer
fi

if [[ -n "$ONLY" ]] && should_run postgres-app-role; then
    bash "$ROOT/scripts/activate-postgres-app-role.sh"
fi

if [[ -n "$ONLY" ]] && should_run postgres-admin-rotate; then
    bash "$ROOT/scripts/rotate-postgres-admin-password.sh"
fi

if [[ -n "$ONLY" && "$ROOT" == /opt/navigation ]] && should_run postgres-backup-role; then
    docker exec -i navigation-postgres-postgres-1 psql -X -q -v ON_ERROR_STOP=1 \
        -U navigation_db_admin -d navigation --single-transaction -f - < "$ROOT/shared/db/postgres/backup-permissions.sql"
fi

if [[ -n "$ONLY" && "$ROOT" == /opt/navigation ]] && should_run origin-https; then
    bash "$ROOT/scripts/enable-origin-https.sh"
fi

if [[ "$ONLY" == origin-peer-log && "$ROOT" == /opt/navigation ]]; then
    bash "$ROOT/scripts/configure-origin-peer-log.sh"
    exit 0
fi

if [[ "$ONLY" == origin-log-redaction && "$ROOT" == /opt/navigation ]]; then
    bash "$ROOT/scripts/configure-origin-access-log.sh"
    exit 0
fi

if [[ "$ONLY" == origin-peer-access && "$ROOT" == /opt/navigation ]]; then
    bash "$ROOT/scripts/configure-origin-peer-access.sh"
    exit 0
fi

if [[ "$ROOT" == /opt/navigation && "$ONLY" =~ ^origin-client-(observe|enforce)$ ]]; then
    bash "$ROOT/scripts/configure-origin-peer-access.sh" "${BASH_REMATCH[1]}"
    exit 0
fi

if [[ -n "$ONLY" ]] && should_run knowledge-storage-worker; then
    bash "$ROOT/scripts/configure-knowledge-storage-postgres.sh"
fi

if [[ -n "$ONLY" && "$ROOT" == /opt/navigation ]] && should_run node-systemd-helpers; then
    install -m 0644 "$ROOT/scripts/navigation-portal-background-config.service" \
        "$ROOT/scripts/navigation-codex-update.service" /etc/systemd/system/
    bash "$ROOT/scripts/install-resource-collector.sh"
    systemctl start navigation-portal-background-config.service
fi

if [[ "$ONLY" == pm2-node ]]; then
    bash "$ROOT/scripts/migrate-pm2-node.sh"
fi

if should_run portal || should_run stock-manage || should_run qqq-dip; then
    node "$ROOT/scripts/configure-portfolio-proxy.mjs"
fi

if should_run qq-bot; then
    echo "==> qq-bot"
    cd "$ROOT/qq-bot"
    npm ci --omit=dev
    npm run build
    if pm2 describe qq-bot >/dev/null 2>&1; then
        (
            load_pm2_postgres_env qq-bot
            load_qq_bot_postgres_env
            load_qq_bot_restart_socket
            load_qq_bot_catalog_socket
            start_qq_bot
            verify_qq_bot_ready
            verify_pm2_postgres_env qq-bot
            verify_navigation_node qq-bot
            verify_qq_bot_restart_socket
            verify_qq_bot_catalog_socket
        )
    else
        echo "qq-bot 未运行，请先配置 config.json 并执行 ./deploy-ecs.sh"
    fi
fi

cd "$ROOT"
TORN_WORKER=false
if node --input-type=module -e "import {loadConfig} from './portal/src/config.js';process.exit(loadConfig().runtime?.tornMonitorWorker?0:1)"; then TORN_WORKER=true; fi
if should_run torn-monitor-worker || { [ "$TORN_WORKER" = true ] && { should_run undercut || should_run company; }; }; then
    node "$ROOT/scripts/migrate-torn-toolbox-owner.mjs" --root "$ROOT"
    bash "$ROOT/scripts/start-torn-monitor-worker.sh"
    TORN_WORKER=true
fi

if [ "$TORN_WORKER" = false ] && { should_run undercut || should_run company; }; then
    echo "==> torn-toolbox-desktop"
    cd "$ROOT/torn-toolbox-desktop"
    npm ci --omit=dev
    if [ -f config.json ] && { [ ! -f config.undercut.json ] || [ ! -f config.company.json ]; }; then
        node scripts/migrate-config.mjs
    fi
fi

if [ "$TORN_WORKER" = false ] && should_run undercut; then
    if pm2 describe torn-undercut >/dev/null 2>&1; then
        pm2 restart torn-undercut
    elif pm2 describe torn-toolbox >/dev/null 2>&1; then
        echo "检测到旧进程 torn-toolbox，请运行 torn-toolbox-desktop/deploy-ecs.sh 完成迁移"
    else
        echo "torn-undercut 未运行，请先配置 config.undercut.json 并执行 ./deploy-ecs.sh"
    fi
fi

if [ "$TORN_WORKER" = false ] && should_run company; then
    if pm2 describe torn-company >/dev/null 2>&1; then
        pm2 restart torn-company
    else
        echo "torn-company 未运行，请先配置 config.company.json 并执行 ./deploy-ecs.sh"
    fi
fi

if should_run portal; then
    bash "$ROOT/scripts/ensure-blog-ffmpeg.sh"
    echo "==> portal"
    python3 "$ROOT/scripts/sync-blog-upload-nginx.py"
    if [ -f "$ROOT/scripts/patch-portal-config.py" ]; then
        python3 "$ROOT/scripts/patch-portal-config.py" "$ROOT/portal/config.json" || true
    fi
    if [ -f "$ROOT/scripts/validate-portal-config.py" ]; then
        python3 "$ROOT/scripts/validate-portal-config.py" "$ROOT/portal/config.json"
    fi
    if [ -f "$ROOT/scripts/sync-portal-proxy-services.py" ]; then
        python3 "$ROOT/scripts/sync-portal-proxy-services.py" || true
    fi
    if [ -f "$ROOT/scripts/sync-portal-siyuan-publish.py" ]; then
        python3 "$ROOT/scripts/sync-portal-siyuan-publish.py" "$ROOT/portal/config.json" || true
    fi
    if [ -f "$ROOT/scripts/sync-share-site-url.py" ]; then
        python3 "$ROOT/scripts/sync-share-site-url.py" || true
    fi
    if [[ "$ROOT" == /opt/navigation ]]; then
        python3 "$ROOT/scripts/remove-portal-service.py" "$ROOT/portal/config.json" alist
    fi
    cd "$ROOT/portal"
    npm ci --omit=dev
    bash "$ROOT/scripts/restore-portal-dependency-access.sh"
    if id navigation-gemini >/dev/null 2>&1; then
        bash "$ROOT/siyuan/configure-gemini-gateway-user.sh"
    fi
    npm run build:views
    if pm2 describe portal >/dev/null 2>&1; then
        (
            load_pm2_postgres_env portal
            if [[ "$ROOT" = /opt/navigation ]]; then
                if [[ "${NAVIGATION_DATABASE_ENGINE:-}" == postgres ]]; then
                    bash "$ROOT/scripts/provision-postgres-runtime-role.sh" portal
                    load_portal_postgres_env
                fi
                bash "$ROOT/scripts/install-resource-collector.sh"
                export NAVIGATION_RESOURCE_SOCKET=/run/navigation-resource-collector.sock
            fi
            load_blog_media_user
            load_knowledge_media_sandbox
            load_piclist_control
            load_portal_codex_control
            load_portal_service_user
            export NAVIGATION_REQUIRE_PORTAL_PROXY=1
            start_portal
            verify_service_ready portal 8080
            verify_pm2_postgres_env portal
            verify_blog_media_user portal
            verify_knowledge_media_sandbox portal
            verify_piclist_control
            verify_portal_codex_control
            verify_navigation_node portal
        )
    else
        echo "portal 未运行，请先配置 config.json 并执行 ./deploy-ecs.sh"
    fi
    if [[ "$ROOT" == /opt/navigation ]]; then
        bash "$ROOT/scripts/remove-alist-ecs.sh"
    fi
fi

if should_run stock-manage; then
    echo "==> stock-manage"
    if [[ -n "$ONLY" && "$ROOT" == /opt/navigation && -f /etc/navigation/postgres.env ]]; then
        bash "$ROOT/scripts/provision-postgres-runtime-role.sh" stock-manage
    fi
    NAVIGATION_REQUIRE_PORTAL_PROXY=1 bash "$ROOT/stock-manage/deploy-ecs.sh"
fi

if should_run qqq-dip; then
    echo "==> qqq-dip"
    cd "$ROOT/qqq-dip"
    npm ci --omit=dev
    npm run build
    if pm2 describe qqq-dip >/dev/null 2>&1; then
        if [[ -f /etc/navigation/postgres.env ]]; then
            (
                load_pm2_postgres_env qqq-dip
                if [[ "$ROOT" == /opt/navigation ]]; then
                    if [[ -n "$ONLY" ]]; then
                        docker exec -i navigation-postgres-postgres-1 psql -X -q -v ON_ERROR_STOP=1 \
                          -U navigation_db_admin -d navigation --single-transaction \
                          -f - < "$ROOT/shared/db/postgres/005-qqq-dip-multi-owner.sql"
                        bash "$ROOT/scripts/provision-postgres-runtime-role.sh" qqq-dip
                    fi
                    load_qqq_dip_postgres_env
                fi
                identities="$(bash "$ROOT/scripts/configure-market-service-user.sh" qqq-dip)"
                read -r NAVIGATION_QQQ_UID NAVIGATION_QQQ_GID <<< "$identities"
                export NAVIGATION_QQQ_UID NAVIGATION_QQQ_GID
                pm2 startOrRestart ecosystem.config.cjs --update-env
                verify_service_ready qqq-dip 5001
                verify_navigation_node qqq-dip
                verify_pm2_postgres_env qqq-dip
                pid="$(pm2 pid qqq-dip | tail -n 1)"
                test "$(ps -p "$pid" -o euid= | tr -d ' ')" = "$NAVIGATION_QQQ_UID"
                grep -Eq '^NoNewPrivs:[[:space:]]+1$' "/proc/$pid/status"
                tr '\0' '\n' < "/proc/$pid/environ" | grep -x 'NAVIGATION_DATABASE_ENGINE=postgres' >/dev/null
            )
        else
            NAVIGATION_REQUIRE_PORTAL_PROXY=1 TRUST_PROXY=1 pm2 restart qqq-dip --update-env
        fi
        verify_service_ready qqq-dip 5001
    else
        echo "qqq-dip 未运行，请先配置 config.json 并执行 ./deploy-ecs.sh"
    fi
fi

if should_run siyuan; then
    echo "==> siyuan"
    cd "$ROOT/siyuan"
    docker compose build
    docker compose up -d
    if [ -f "$ROOT/scripts/patch-siyuan-share-clipboard.py" ]; then
        python3 "$ROOT/scripts/patch-siyuan-share-clipboard.py" || true
    fi
    if [ -f "$ROOT/scripts/patch-siyuan-share-sha256.py" ]; then
        python3 "$ROOT/scripts/patch-siyuan-share-sha256.py" || true
    fi
    python3 "$ROOT/scripts/patch-siyuan-share-lifecycle.py"
fi

if { should_run siyuan || should_run siyuan-gateway; } && systemctl is-enabled --quiet navigation-siyuan-gemini.service; then
    bash "$ROOT/siyuan/configure-gemini-gateway-user.sh"
    install -m 0644 "$ROOT/siyuan/navigation-siyuan-gemini.service" /etc/systemd/system/
    systemctl daemon-reload
    systemctl restart navigation-siyuan-gemini.service
    verify_navigation_systemd_node navigation-siyuan-gemini.service
fi

if should_run siyuan-share; then
    echo "==> siyuan-share"
    if [ -f "$ROOT/scripts/sync-share-site-url.py" ]; then
        python3 "$ROOT/scripts/sync-share-site-url.py" || true
    fi
    if [ -f "$ROOT/scripts/sync-share-registration.py" ]; then
        python3 "$ROOT/scripts/sync-share-registration.py" || true
    fi
    cd "$ROOT/siyuan-share"
    bash deploy-ecs.sh
    if [ -f "$ROOT/scripts/patch-share-web-clipboard.py" ]; then
        python3 "$ROOT/scripts/patch-share-web-clipboard.py" || true
    fi
fi

if should_run piclist; then
    echo "==> piclist"
    if [ -f "$ROOT/scripts/fix-piclist-uploader.py" ]; then
        python3 "$ROOT/scripts/fix-piclist-uploader.py" || true
    fi
    if [ -f "$ROOT/scripts/fix-piclist-b2-endpoint.py" ]; then
        python3 "$ROOT/scripts/fix-piclist-b2-endpoint.py" || true
    fi
    cd "$ROOT/piclist"
    bash deploy-ecs.sh
    if [ -f "$ROOT/scripts/sync-piclist-rename.py" ]; then
        python3 "$ROOT/scripts/sync-piclist-rename.py" || true
    fi
    if [ -f "$ROOT/scripts/sync-siyuan-picgo-external.py" ] && [ -f "$ROOT/piclist/.env" ]; then
        # shellcheck disable=SC1091
        set -a && source "$ROOT/piclist/.env" && set +a
        python3 "$ROOT/scripts/sync-siyuan-picgo-external.py" || true
    fi
    if [ -f "$ROOT/scripts/patch-siyuan-picgo-paste.py" ]; then
        python3 "$ROOT/scripts/patch-siyuan-picgo-paste.py" || true
    fi
fi

if should_run napcat; then
    echo "==> napcat"
    if [ -d /opt/napcat ]; then
        cd /opt/napcat && docker compose restart napcat
    else
        echo "未找到 /opt/napcat，跳过 NapCat 重启"
    fi
fi

if [[ -n "$ONLY" && "$ROOT" == /opt/navigation ]] && should_run codex-worker; then
    bash "$ROOT/scripts/provision-postgres-runtime-role.sh" codex-worker
    if [[ -d /var/lib/qq-codex/home/.codex && ! -f /etc/navigation/codex-worker/account-enabled ]]; then
        bash "$ROOT/scripts/activate-codex-worker-account.sh"
    fi
fi

if should_run portal || should_run qq-bot; then
    bash "$ROOT/scripts/start-platform-workers.sh"
    (
        load_pm2_postgres_env portal
        load_portal_postgres_env
        node "$ROOT/scripts/verify-platform.mjs"
    )
elif should_run codex-worker; then
    bash "$ROOT/scripts/start-platform-workers.sh" --only-codex
fi
pm2 save 2>/dev/null || true
echo "==> 更新完成"
pm2 status 2>/dev/null || true
