#!/bin/bash
# 在 ECS 上为 Cloudflare 回源开启 443：portal 继续占用 :80，nginx 仅监听 443 并反代到本机 80。
# 首次配置使用已签发且可验证的 TLS 证书。
set -euo pipefail

DOMAIN="${DOMAIN:-saoyu.fun}"
SSL_DIR="/etc/nginx/ssl"
CRT="${NAVIGATION_ORIGIN_CERT:-$SSL_DIR/${DOMAIN}.crt}"
KEY="${NAVIGATION_ORIGIN_KEY:-$SSL_DIR/${DOMAIN}.key}"
CA="${NAVIGATION_ORIGIN_CA_FILE:-/etc/pki/tls/certs/ca-bundle.crt}"
NGINX_CONF="/etc/nginx/nginx.conf"
SITE_CONF="/etc/nginx/conf.d/saoyu-origin-https.conf"
NAV_CONF="/etc/nginx/conf.d/navigation.conf"

[[ "$DOMAIN" =~ ^([a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?\.)+[a-zA-Z0-9]+$ ]]
exec 9>/run/navigation-origin-https.lock
flock -x 9
if [[ -e "$SITE_CONF" || -L "$SITE_CONF" ]]; then
  nginx -t
  echo '已保留现有 HTTPS 虚拟主机配置。'
  exit 0
fi

for file in "$CRT" "$KEY"; do
  [[ "$file" =~ ^/[a-zA-Z0-9._/-]+$ && -s "$file" ]] || { echo '请先安装证书和私钥。' >&2; exit 1; }
done
[[ -r "$CA" ]]
key_mode="$(stat -Lc '%a' "$KEY")"
[[ "$(stat -Lc '%u' "$KEY")" == 0 ]] && (( (8#$key_mode & 077) == 0 ))
if [[ "$(openssl x509 -in "$CRT" -subject_hash -noout)" == "$(openssl x509 -in "$CRT" -issuer_hash -noout)" ]]; then
  echo '源站证书须由受信任的证书机构签发。' >&2
  exit 1
fi
for name in "$DOMAIN" "www.$DOMAIN"; do
  openssl verify -CAfile "$CA" -untrusted "$CRT" -purpose sslserver -verify_hostname "$name" "$CRT"
done
cert_key="$(openssl x509 -in "$CRT" -pubkey -noout)"
private_key="$(openssl pkey -in "$KEY" -passin pass: -pubout)"
[[ "$cert_key" == "$private_key" ]] || { echo '证书与私钥不匹配。' >&2; exit 1; }

staging="$(mktemp -d /etc/nginx/.navigation-origin.XXXXXX)"
nginx_was_active=0
if systemctl is-active --quiet nginx; then nginx_was_active=1; fi
site_installed=0
nginx_reconfigured=0
cleanup() {
  local result=$?
  if (( result != 0 )); then
    if (( site_installed )); then rm -f -- "$SITE_CONF"; fi
    if [[ -e "$staging/nginx.conf" ]]; then mv -fT -- "$staging/nginx.conf" "$NGINX_CONF"; fi
    if [[ -e "$staging/navigation.conf" || -L "$staging/navigation.conf" ]]; then
      mv -fT -- "$staging/navigation.conf" "$NAV_CONF"
    fi
    if (( nginx_reconfigured )); then
      if (( nginx_was_active )); then systemctl reload nginx; else systemctl stop nginx; fi
    fi
  fi
  rm -f -- "$staging/site.conf" "$staging/nginx.conf"
  rmdir -- "$staging"
}
trap cleanup EXIT

if [[ -e "$NAV_CONF" || -L "$NAV_CONF" ]]; then
  [[ ! -e "${NAV_CONF}.disabled" && ! -L "${NAV_CONF}.disabled" ]]
  echo "==> 停用会占用 :80 的 navigation.conf（portal 已占用 80）"
  mv -T -- "$NAV_CONF" "$staging/navigation.conf"
fi

if grep -q 'listen       80;' "$NGINX_CONF" && ! grep -q 'saoyu-disabled-default-80' "$NGINX_CONF"; then
  [[ ! -L "$NGINX_CONF" ]]
  cp -a -- "$NGINX_CONF" "$staging/nginx.conf"
  echo "==> 注释 nginx 默认 server :80，避免与 portal 抢端口"
  python3 - <<'PY'
from pathlib import Path
p = Path("/etc/nginx/nginx.conf")
text = p.read_text()
old = '''    server {
        listen       80;
        listen       [::]:80;
        server_name  _;
        root         /usr/share/nginx/html;

        # Load configuration files for the default server block.
        include /etc/nginx/default.d/*.conf;

        error_page 404 /404.html;
        location = /404.html {
        }

        error_page 500 502 503 504 /50x.html;
        location = /50x.html {
        }
    }'''
new = '''    # saoyu-disabled-default-80: portal 占用 :80，由 conf.d 提供 :443
    # server {
    #     listen       80;
    #     listen       [::]:80;
    #     server_name  _;
    #     root         /usr/share/nginx/html;
    #     include /etc/nginx/default.d/*.conf;
    # }'''
if old not in text:
    raise SystemExit("nginx.conf default server block not found; abort")
p.write_text(text.replace(old, new, 1))
print("patched nginx.conf")
PY
fi

cat > "$staging/site.conf" <<EOF
# Cloudflare origin HTTPS: 443 -> portal :80
server {
    listen 443 ssl http2;
    listen [::]:443 ssl http2;
    server_name ${DOMAIN} www.${DOMAIN};

    ssl_certificate     ${CRT};
    ssl_certificate_key ${KEY};
    ssl_session_timeout 1d;
    ssl_session_cache shared:SSL:10m;
    ssl_protocols TLSv1.2 TLSv1.3;

    client_max_body_size 64m;

    location / {
        proxy_pass http://127.0.0.1:80;
        proxy_set_header X-Forwarded-Host \$host;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$remote_addr;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection \$connection_upgrade;
        proxy_read_timeout 86400s;
        proxy_buffering off;
    }
}
EOF

python3 "$(dirname "$0")/sync-blog-upload-nginx.py" "$staging/site.conf" --write-only
mv -T -- "$staging/site.conf" "$SITE_CONF"
site_installed=1

echo "==> nginx -t"
nginx -t
nginx_reconfigured=1
if (( nginx_was_active )); then systemctl reload nginx; else systemctl start nginx; fi

echo "==> 本机探测"
curl --cacert "$CA" -fsS --max-time 15 --resolve "${DOMAIN}:443:127.0.0.1" -o /dev/null "https://${DOMAIN}/login/"
systemctl enable nginx
if [[ -e "$staging/navigation.conf" || -L "$staging/navigation.conf" ]]; then
  mv -T -- "$staging/navigation.conf" "${NAV_CONF}.disabled"
fi
echo '已验证 HTTPS 回源，可以在 Cloudflare 控制面核对 Full (strict) 设置。'
