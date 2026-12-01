#!/bin/bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd -P)"
config=/etc/nginx/conf.d/01-navigation-origin-peer-log.conf
log=/var/log/nginx/navigation-origin-peers.log
exec 9>/run/navigation-origin-https.lock
flock -x 9
[[ ! -L "$config" && ! -L "$log" ]]
systemctl is-active --quiet nginx

staging="$(mktemp -d /etc/nginx/.navigation-origin-log.XXXXXX)"
changed=0
cleanup() {
    local result=$?
    if (( result != 0 && changed )); then
        if [[ -f "$staging/previous" ]]; then
            mv -fT -- "$staging/previous" "$config"
        else
            rm -f -- "$config"
        fi
        nginx -t && systemctl reload nginx
    fi
    rm -f -- "$staging/previous" "$staging/candidate"
    rmdir -- "$staging"
}
trap cleanup EXIT

curl --fail --silent --show-error --max-time 15 'https://api.cloudflare.com/client/v4/ips' |
    python3 "$root/scripts/render-cloudflare-real-ip.py" --peer-log > "$staging/candidate"
if cmp -s "$staging/candidate" "$config"; then
    nginx -t
    exit 0
fi

[[ ! -e "$log" || -f "$log" ]]
if [[ ! -e "$log" ]]; then install -o nginx -g root -m 0640 /dev/null "$log"; fi
if [[ -f "$config" ]]; then cp -a -- "$config" "$staging/previous"; fi
chmod 0644 "$staging/candidate"
mv -fT -- "$staging/candidate" "$config"
changed=1
nginx -t
systemctl reload nginx
for host in saoyu.fun www.saoyu.fun share.saoyu.fun; do
    curl --fail --silent --show-error --max-time 15 -o /dev/null "https://$host/login/"
done
echo 'Cloudflare origin peer classification is enabled.'
