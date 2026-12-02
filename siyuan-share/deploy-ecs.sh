#!/bin/bash
# ECS 部署思源分享服务端（Siyuan Share Web）
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT/siyuan-share"
chmod go-rwx .

PORT="${SIYUAN_SHARE_PORT:-6807}"
PUBLIC_URL="${SIYUAN_SHARE_PUBLIC_URL:-https://share.saoyu.fun}"
SHARE_SOURCE_REVISION=263921d55fc096edd3669d22874ee185b96fea58
SHARE_BASE_IMAGE="navigation-siyuan-share:${SHARE_SOURCE_REVISION:0:12}-php84-libxml2-r5"
SHARE_IMAGE="${SHARE_BASE_IMAGE}-bootstrap-v2-openssl3510-busybox-r32"

if ! command -v docker >/dev/null 2>&1; then
    echo "请先安装 Docker"
    exit 1
fi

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
text = text.replace(base, 'FROM php:8.4-fpm-alpine@sha256:c0e41e0c856bf97b2e749f40a804031ce938d0d496c4c7d91ad416d993172826\n', 1)
text = text.replace('docker-php-ext-install -j"$(nproc)"', 'docker-php-ext-install -j1', 1)
needle = "RUN set -eux; \\"
insert = (
    "RUN set -eux; \\\n"
    "    sed -i 's/dl-cdn.alpinelinux.org/mirrors.aliyun.com/g' /etc/apk/repositories; \\"
)
if "mirrors.aliyun.com" not in text:
    text = text.replace(needle, insert, 1)
text += "\nRUN apk upgrade --no-cache libxml2\n"
open(path, "w", encoding="utf-8").write(text)
PY
    DOCKER_BUILDKIT=1 docker build -t "$SHARE_BASE_IMAGE" -f "$dockerfile" "$src_dir"
}

if ! docker image inspect "$SHARE_IMAGE" >/dev/null 2>&1; then
    if ! docker image inspect "$SHARE_BASE_IMAGE" >/dev/null 2>&1; then
        build_share_image
    fi
    DOCKER_BUILDKIT=1 docker build -t "$SHARE_IMAGE" --build-arg "SHARE_BASE_IMAGE=$SHARE_BASE_IMAGE" \
        bootstrap
fi
docker run --rm --network none --entrypoint php "$SHARE_IMAGE" -r \
    'if (version_compare(PHP_VERSION,"8.4.27","<") || !extension_loaded("pdo_sqlite") || !extension_loaded("gd") || !extension_loaded("zip")) exit(1);'
docker run --rm --network none --entrypoint /bin/sh "$SHARE_IMAGE" -ec \
    'test "$(apk version -t "$(apk info -v libxml2 | sed s/^libxml2-//)" 2.13.9-r5)" != "<"; test -s /usr/local/bin/docker-entrypoint.sh; nginx -t'

if [[ "${1:-}" == --build-only ]]; then
    exit 0
fi
if [ ! -f .env ]; then
    install -m 0600 .env.example .env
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

wait_for_share() {
    for _ in $(seq 1 15); do
        if curl -sf --max-time 3 -o /dev/null "http://127.0.0.1:$PORT/login"; then
            return 0
        fi
        sleep 1
    done
    return 1
}

previous_id="$(docker inspect --format '{{.Image}}' siyuan-share-web 2>/dev/null || true)"
if [[ -n "$previous_id" ]]; then
    docker image tag "$previous_id" navigation-siyuan-share:rollback
fi
echo "==> 启动思源分享服务（${PUBLIC_URL}）..."
if ! SIYUAN_SHARE_IMAGE="$SHARE_IMAGE" docker compose up -d || ! wait_for_share; then
    if [[ -n "$previous_id" ]]; then
        SIYUAN_SHARE_IMAGE=navigation-siyuan-share:rollback docker compose up -d && wait_for_share
    fi
    echo '思源分享更新未通过本机就绪检查。' >&2
    exit 1
fi
echo "思源分享已就绪: ${PUBLIC_URL}"

echo ""
echo "下一步："
echo "  1. 浏览器打开 ${PUBLIC_URL} 注册账号"
echo "  2. 登录后在网站生成 API Key"
echo "  3. 思源 /notes/ → 插件「思源分享」→ 服务端地址填 ${PUBLIC_URL}，粘贴 API Key"
echo "  4. 分享链接形如 ${PUBLIC_URL}/s/xxxxxxxx"
