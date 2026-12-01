#!/bin/bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd -P)"
config=/etc/nginx/nginx.conf
exec 9>/run/navigation-origin-https.lock
flock -x 9
[[ -f "$config" && ! -L "$config" ]]
systemctl is-active --quiet nginx

staging="$(mktemp -d /etc/nginx/.navigation-access-log.XXXXXX)"
installed=0
reloaded=0
cleanup() {
    local result=$?
    if (( result != 0 && installed )); then
        mv -fT -- "$staging/previous" "$config"
        if (( reloaded )); then nginx -t && systemctl reload nginx; fi
    fi
    rm -f -- "$staging/previous" "$staging/candidate"
    rmdir -- "$staging"
}
trap cleanup EXIT

cp -a -- "$config" "$staging/candidate"
python3 "$root/scripts/render-origin-access-log.py" < "$config" > "$staging/candidate"
if cmp -s "$config" "$staging/candidate"; then
    nginx -t
    exit 0
fi

cp -a -- "$config" "$staging/previous"
mv -fT -- "$staging/candidate" "$config"
installed=1
nginx -t
reloaded=1
systemctl reload nginx
for host in saoyu.fun www.saoyu.fun share.saoyu.fun; do
    curl --fail --silent --show-error --max-time 15 -o /dev/null "https://$host/login/"
done
echo 'Nginx access log stores request paths and referrer origins.'
