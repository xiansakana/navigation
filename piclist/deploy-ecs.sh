#!/bin/bash
# ECS 部署 PicList HTTP 图床服务（picgo-server）
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT/piclist"

if ! command -v docker >/dev/null 2>&1; then
    echo "请先安装 Docker"
    exit 1
fi

echo "==> 从锁文件构建 PicList 镜像..."
docker compose build
if [[ "${1:-}" == --build-only ]]; then
    exit 0
fi

if [ ! -f .env ]; then
    install -m 0600 .env.example .env
    echo "已创建 .env（请编辑 PICLIST_SERVER_KEY 与 B2 凭证）"
fi
# shellcheck disable=SC1091
source .env 2>/dev/null || true

PORT="${PICLIST_PORT:-36677}"
PUBLIC_URL="${PICLIST_PUBLIC_URL:-https://saoyu.fun/piclist-upload}"
KEY="${PICLIST_SERVER_KEY:-changeme}"

if [ "$KEY" = "changeme" ] || [ "$KEY" = "换成强密钥" ]; then
    echo "警告: PICLIST_SERVER_KEY 仍为默认值，请在 .env 中设置强密钥后再暴露公网"
fi

mkdir -p data

if [ ! -f data/config.json ]; then
    install -m 0600 config.example.json data/config.json
    echo "已创建 data/config.json（请填入 Backblaze B2 Application Key）"
fi

echo "==> 启动 PicList（${PUBLIC_URL}）..."
previous_id="$(docker inspect --format '{{.Image}}' piclist 2>/dev/null || true)"
if [[ -n "$previous_id" ]]; then
    docker image tag "$previous_id" piclist-server:rollback
fi
if ! docker compose up -d --wait --wait-timeout 50; then
    if [[ -n "$previous_id" ]]; then
        PICLIST_IMAGE=piclist-server:rollback docker compose up -d
    fi
    echo 'PicList 更新未通过容器就绪检查。' >&2
    exit 1
fi
echo "PicList 已就绪: ${PUBLIC_URL}"

echo ""
echo "上传接口: ${PUBLIC_URL}/upload?key=<PICLIST_SERVER_KEY>"
echo "下一步:"
echo "  1. 编辑 piclist/.env → 设置 PICLIST_SERVER_KEY"
echo "  2. 编辑 piclist/data/config.json → 填入 B2 accessKeyID / secretAccessKey"
echo "  3. 客户端（Typora / Obsidian / PicHoro）服务器地址填 ${PUBLIC_URL}，密钥填 PICLIST_SERVER_KEY"
