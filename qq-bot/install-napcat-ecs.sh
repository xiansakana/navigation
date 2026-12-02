#!/bin/bash
# ECS 安装 Docker + NapCat（在任意目录执行，会创建 /opt/napcat）
set -e
APP_DIR="$(cd "$(dirname "$0")" && pwd)"

echo "==> 安装 Docker..."
if ! command -v docker >/dev/null 2>&1; then
    if [ -f /etc/alinux-release ] || [ -f /etc/centos-release ] || [ -f /etc/redhat-release ]; then
        yum install -y yum-utils
        yum-config-manager --add-repo https://mirrors.aliyun.com/docker-ce/linux/centos/docker-ce.repo || true
        yum install -y docker-ce docker-ce-cli containerd.io docker-compose-plugin
    else
        apt-get update
        apt-get install -y docker.io docker-compose-plugin
    fi
fi

systemctl enable docker
systemctl start docker

# The configured RPM mirror still ships Compose 2.27.0, which is below the
# upstream fix for remote OCI Compose path traversal. Keep the root CLI plugin
# pinned to a verified upstream release; the package-managed plugin stays intact.
COMPOSE_VERSION=v5.8.1
COMPOSE_SHA256=cf2713394ca63900da5d00e0be12045634cea93a504e1ab2f2ae24eed7f2d359
COMPOSE_PLUGIN=/root/.docker/cli-plugins/docker-compose
if [ -e "$COMPOSE_PLUGIN" ] || [ -L "$COMPOSE_PLUGIN" ]; then
    if [ -L "$COMPOSE_PLUGIN" ] || [ ! -f "$COMPOSE_PLUGIN" ] ||
        ! "$COMPOSE_PLUGIN" version 2>/dev/null | grep -Fxq "Docker Compose version $COMPOSE_VERSION"; then
        echo "Refusing to replace an unexpected root Docker Compose plugin: $COMPOSE_PLUGIN" >&2
        exit 1
    fi
    installed_sha256=$(sha256sum "$COMPOSE_PLUGIN" | awk '{print $1}')
    if [ "$installed_sha256" != "$COMPOSE_SHA256" ]; then
        echo "Refusing to accept a root Docker Compose plugin with an unexpected SHA-256: $COMPOSE_PLUGIN" >&2
        exit 1
    fi
else
    if ! command -v curl >/dev/null 2>&1; then
        if [ -f /etc/alinux-release ] || [ -f /etc/centos-release ] || [ -f /etc/redhat-release ]; then
            yum install -y curl
        else
            apt-get update
            apt-get install -y curl
        fi
    fi
    compose_work=$(mktemp -d)
    compose_plugin_tmp=
    cleanup_compose_work() {
        if [ -n "$compose_plugin_tmp" ]; then rm -f -- "$compose_plugin_tmp"; fi
        if [ -n "$compose_work" ]; then rm -rf -- "$compose_work"; fi
    }
    trap cleanup_compose_work EXIT
    curl --fail --silent --show-error --location --retry 2 \
        "https://github.com/docker/compose/releases/download/${COMPOSE_VERSION}/docker-compose-linux-x86_64" \
        -o "$compose_work/docker-compose"
    printf '%s  %s\n' "$COMPOSE_SHA256" "$compose_work/docker-compose" | sha256sum -c
    if [ -L /root/.docker ] || [ -L /root/.docker/cli-plugins ]; then
        echo "Refusing to install through a symlinked root Docker config directory" >&2
        exit 1
    fi
    install -d -m 0700 /root/.docker /root/.docker/cli-plugins
    compose_plugin_tmp=$(mktemp "${COMPOSE_PLUGIN}.install.XXXXXXXXXX")
    install -m 0755 "$compose_work/docker-compose" "$compose_plugin_tmp"
    if ! ln "$compose_plugin_tmp" "$COMPOSE_PLUGIN"; then
        echo "Refusing to replace a root Docker Compose plugin installed concurrently" >&2
        exit 1
    fi
    rm -f -- "$compose_plugin_tmp"
    compose_plugin_tmp=
    rm -rf "$compose_work"
    compose_work=
    trap - EXIT
fi
docker compose version | grep -Fx "Docker Compose version $COMPOSE_VERSION"

mkdir -p /opt/napcat/config /opt/napcat/ntqq
if ! command -v setfacl >/dev/null 2>&1; then
    if [ -f /etc/alinux-release ] || [ -f /etc/centos-release ] || [ -f /etc/redhat-release ]; then
        yum install -y acl
    else
        apt-get update
        apt-get install -y acl
    fi
fi
# Keep QQ login state and configuration readable only by the NapCat owner.
find /opt/napcat/config /opt/napcat/ntqq -type d \
    -exec setfacl -m 'g::---,o::---,d:u::rwx,d:g::---,d:o::---' {} +
find /opt/napcat/config /opt/napcat/ntqq -type f \
    -exec setfacl -m 'g::---,o::---' {} +
cd /opt/napcat

if [ ! -f docker-compose.yml ]; then
    docker build -t navigation-napcat:jammy-security "$APP_DIR/napcat"
    cat > docker-compose.yml << 'EOF'
services:
  napcat:
    image: navigation-napcat:jammy-security
    container_name: napcat
    hostname: napcat
    restart: always
    security_opt:
      - no-new-privileges:true
    cap_drop:
      - ALL
    cap_add:
      - CHOWN
      - DAC_OVERRIDE
      - FOWNER
      - SETGID
      - SETUID
    mac_address: "02:42:ac:11:00:02"
    environment:
      - NAPCAT_UID=10001
      - NAPCAT_GID=10001
      - ACCOUNT=${ACCOUNT:-}
      - NAPCAT_QUICK_ACCOUNT=${ACCOUNT:-}
      - NAPCAT_QUICK_PASSWORD=${NAPCAT_QUICK_PASSWORD:-}
      - NAPCAT_QUICK_PASSWORD_MD5=${NAPCAT_QUICK_PASSWORD_MD5:-}
    ports:
      - "127.0.0.1:3000:3000"
      - "127.0.0.1:3001:3001"
      - "127.0.0.1:6099:6099"
    volumes:
      - ./config:/app/napcat/config
      - ./ntqq:/app/.config/QQ
EOF
fi

echo "==> 启动 NapCat..."
if docker compose config --images | grep -Fxq 'navigation-napcat:jammy-security' &&
   ! docker image inspect navigation-napcat:jammy-security >/dev/null 2>&1; then
    docker build -t navigation-napcat:jammy-security "$APP_DIR/napcat"
fi
docker compose up -d

echo ""
echo "NapCat 已启动。下一步："
echo "  1. 在本机建立 SSH 隧道：ssh -N -L 6099:127.0.0.1:6099 <ECS SSH 地址>"
echo "  2. 浏览器打开: http://127.0.0.1:6099/webui"
echo "  3. 扫码登录 QQ → 网络配置 → 启用 HTTP 端口 3000，复制 HTTP Token"
echo "  4. 编辑 /opt/qq-bot/config.json 填入 accessToken，server.host 保持 127.0.0.1"
echo "  5. cd /opt/qq-bot && bash deploy-ecs.sh"
echo ""
echo "查看登录二维码/日志: docker logs -f napcat"
