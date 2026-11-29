#!/bin/bash
# ECS 部署思源分享服务端（Siyuan Share Web）
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT/siyuan-share"
chmod go-rwx .

PORT="${SIYUAN_SHARE_PORT:-6807}"
PUBLIC_URL="${SIYUAN_SHARE_PUBLIC_URL:-https://share.saoyu.fun}"
SHARE_SOURCE_REVISION=263921d55fc096edd3669d22874ee185b96fea58
SHARE_IMAGE="navigation-siyuan-share:${SHARE_SOURCE_REVISION:0:12}"
PREVIOUS_IMAGE_ID=sha256:0494eb42aa2585fbb46907709eda16307df64eedd9827a2dadc156077fa06cc1

if ! command -v docker >/dev/null 2>&1; then
    echo "请先安装 Docker"
    exit 1
fi

if [ ! -f .env ]; then
    cp .env.example .env
fi
# shellcheck disable=SC1091
source .env 2>/dev/null || true
PORT="${SIYUAN_SHARE_PORT:-6807}"
PUBLIC_URL="${SIYUAN_SHARE_PUBLIC_URL:-https://share.saoyu.fun}"

if [ ! -f config.php ]; then
    cp config.example.php config.php
    echo "已创建 config.php（自 config.example.php）"
fi

mkdir -p data/storage data/uploads
chmod -R 775 data/storage data/uploads 2>/dev/null || true

build_share_image() {
    local build_root="$ROOT/siyuan-share/.build"
    local src_dir="$build_root/src-$SHARE_SOURCE_REVISION"
    local dockerfile="$build_root/Dockerfile-$SHARE_SOURCE_REVISION"
    mkdir -p "$build_root"
    if [ ! -d "$src_dir/.git" ]; then
        git init -q "$src_dir"
    fi
    if [ "$(git -C "$src_dir" rev-parse HEAD 2>/dev/null || true)" != "$SHARE_SOURCE_REVISION" ]; then
        git -C "$src_dir" fetch --depth 1 https://github.com/b8l8u8e8/siyuan-plugin-share.git "$SHARE_SOURCE_REVISION"
        git -C "$src_dir" checkout --detach "$SHARE_SOURCE_REVISION"
    fi
    test -z "$(git -C "$src_dir" status --porcelain)"
    git -C "$src_dir" show "$SHARE_SOURCE_REVISION:php-site/Dockerfile" > "$dockerfile"
    python3 - "$dockerfile" <<'PY'
import sys
path = sys.argv[1]
text = open(path, encoding="utf-8").read()
base = 'FROM php:8.1-fpm-alpine\n'
if text.count(base) != 1:
    raise SystemExit('Share Dockerfile base image has changed')
text = text.replace(base, 'FROM php:8.1-fpm-alpine@sha256:a84e0422af72d9a60a8f73756b622bcd37c5a8f85609e43e0a6e16c0a1a7820e\n', 1)
needle = "RUN set -eux; \\"
insert = (
    "RUN set -eux; \\\n"
    "    sed -i 's/dl-cdn.alpinelinux.org/mirrors.aliyun.com/g' /etc/apk/repositories; \\"
)
if "mirrors.aliyun.com" not in text:
    text = text.replace(needle, insert, 1)
open(path, "w", encoding="utf-8").write(text)
PY
    docker build -t "$SHARE_IMAGE" -f "$dockerfile" "$src_dir"
}

if ! docker image inspect "$SHARE_IMAGE" >/dev/null 2>&1; then
    if docker image inspect "$PREVIOUS_IMAGE_ID" >/dev/null 2>&1; then
        docker image tag "$PREVIOUS_IMAGE_ID" "$SHARE_IMAGE"
    else
        build_share_image
    fi
fi

echo "==> 启动思源分享服务（${PUBLIC_URL}）..."
docker compose up -d

sleep 3
if curl -sf -o /dev/null "${PUBLIC_URL}/login" 2>/dev/null || curl -sf -o /dev/null "http://127.0.0.1:${PORT}/login"; then
    echo "思源分享已就绪: ${PUBLIC_URL}"
else
    echo "容器已启动，等待就绪…"
    docker compose logs --tail 30
fi

echo ""
echo "下一步："
echo "  1. 浏览器打开 ${PUBLIC_URL} 注册账号"
echo "  2. 登录后在网站生成 API Key"
echo "  3. 思源 /notes/ → 插件「思源分享」→ 服务端地址填 ${PUBLIC_URL}，粘贴 API Key"
echo "  4. 分享链接形如 ${PUBLIC_URL}/s/xxxxxxxx"
