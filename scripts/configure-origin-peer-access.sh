#!/bin/bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd -P)"
directory=/etc/nginx/conf.d
rule=02-navigation-origin-peer-access.conf
sites=(saoyu-origin-https.conf share.saoyu.fun.conf)
exec 9>/run/navigation-origin-https.lock
flock -x 9
systemctl is-active --quiet nginx
for file in "$rule" "${sites[@]}"; do
    [[ ! -L "$directory/$file" ]]
done

staging="$(mktemp -d /etc/nginx/.navigation-peer-access.XXXXXX)"
installed=()
reloaded=0
cleanup() {
    local result=$? file
    if (( result != 0 && ${#installed[@]} )); then
        for file in "${installed[@]}"; do
            if [[ -f "$staging/$file.before" ]]; then
                mv -fT -- "$staging/$file.before" "$directory/$file"
            else
                rm -f -- "$directory/$file"
            fi
        done
        if (( reloaded )); then nginx -t && systemctl reload nginx; fi
    fi
    for file in "$rule" "${sites[@]}" ranges; do
        rm -f -- "$staging/$file.before" "$staging/$file.next"
    done
    rmdir -- "$staging"
}
trap cleanup EXIT

curl --fail --silent --show-error --max-time 15 'https://api.cloudflare.com/client/v4/ips' |
    python3 "$root/scripts/render-cloudflare-real-ip.py" --peer-log > "$staging/ranges.next"
cmp "$staging/ranges.next" "$directory/01-navigation-origin-peer-log.conf"
install -m 0644 "$root/scripts/nginx-origin-peer-access.conf" "$staging/$rule.next"
for file in "${sites[@]}"; do
    cp -a -- "$directory/$file" "$staging/$file.next"
    python3 - "$directory/$file" > "$staging/$file.next" <<'PY'
import pathlib
import re
import sys

path = pathlib.Path(sys.argv[1])
config = path.read_text()
server = 'saoyu.fun www.saoyu.fun' if path.name == 'saoyu-origin-https.conf' else 'share.saoyu.fun'
pattern = re.compile(r'(?m)^([ \t]*)server_name[ \t]+' + re.escape(server) + r';$')
matches = list(pattern.finditer(config))
if len(matches) != 1:
    sys.exit('Expected a single matching HTTPS virtual host')
match = matches[0]
gate = '\n' + match[1] + 'if ($navigation_deny_direct) { return 403; }'
if '$navigation_deny_direct' in config:
    if not config.startswith(gate, match.end()) or config.count('$navigation_deny_direct') != 1:
        sys.exit('Inconsistent origin peer guard')
else:
    config = config[:match.end()] + gate + config[match.end():]
sys.stdout.write(config)
PY
done

for file in "$rule" "${sites[@]}"; do
    if cmp -s "$staging/$file.next" "$directory/$file"; then continue; fi
    if [[ -f "$directory/$file" ]]; then cp -a -- "$directory/$file" "$staging/$file.before"; fi
    mv -fT -- "$staging/$file.next" "$directory/$file"
    installed+=("$file")
done
nginx -t
if (( ${#installed[@]} )); then
    reloaded=1
    systemctl reload nginx
fi
for host in saoyu.fun www.saoyu.fun share.saoyu.fun; do
    curl --fail --silent --show-error --max-time 15 -o /dev/null "https://$host/login/"
done
echo 'Nginx origin peer restrictions are active.'
