#!/bin/bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd -P)"
directory=/etc/nginx/conf.d
rule=02-navigation-origin-peer-access.conf
sites=(saoyu-origin-https.conf share.saoyu.fun.conf)
mode="${1:-}"
[[ -z "$mode" || "$mode" == observe || "$mode" == enforce ]]
exec 9>/run/navigation-origin-https.lock
flock -x 9
systemctl is-active --quiet nginx
files=("$rule" "${sites[@]}")
if [[ -n "$mode" ]]; then
    client_ca=/etc/nginx/ssl/navigation-origin-client-ca.pem
    aop=03-navigation-origin-client.conf
    [[ -s "$client_ca" && ! -L "$client_ca" ]]
    openssl x509 -in "$client_ca" -noout -checkend 86400
    if [[ "$mode" == enforce ]]; then
        [[ -f "$directory/$aop" ]]
        since="$(date --date='10 minutes ago' --iso-8601=seconds)"
        for host in saoyu.fun www.saoyu.fun share.saoyu.fun; do
            if ! awk -v host="$host" -v since="$since" \
                '$1 >= since && $2 == host && $3 == "SUCCESS" && $4 == 200 { verified=1 } END { exit !verified }' \
                /var/log/nginx/navigation-origin-client.log; then
                echo "Missing a recent successful certificate check for $host" >&2
                exit 1
            fi
        done
    fi
    files+=("$aop")
fi
for file in "${files[@]}"; do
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
    for file in "${files[@]}" ranges; do
        rm -f -- "$staging/$file.before" "$staging/$file.next"
    done
    rmdir -- "$staging"
}
trap cleanup EXIT

curl --fail --silent --show-error --max-time 15 'https://api.cloudflare.com/client/v4/ips' |
    python3 "$root/scripts/render-cloudflare-real-ip.py" --peer-log > "$staging/ranges.next"
cmp "$staging/ranges.next" "$directory/01-navigation-origin-peer-log.conf"
install -m 0644 "$root/scripts/nginx-origin-peer-access.conf" "$staging/$rule.next"
if [[ -n "$mode" ]]; then
    install -m 0644 "$root/scripts/nginx-origin-client.conf" "$staging/$aop.next"
fi
for file in "${sites[@]}"; do
    cp -a -- "$directory/$file" "$staging/$file.next"
    python3 - "$directory/$file" "$mode" > "$staging/$file.next" <<'PY'
import pathlib
import re
import sys

path = pathlib.Path(sys.argv[1])
config = path.read_text()
lines = config.splitlines(keepends=True)
proxy_pass_pattern = re.compile(r'^([ \t]*)proxy_pass[ \t]+[^;\n]+;[ \t]*$')
forwarded_host_pattern = re.compile(r'^([ \t]*)proxy_set_header[ \t]+X-Forwarded-Host[ \t]+([^;\n]+);[ \t]*$')
for index, line in enumerate(lines):
    current = forwarded_host_pattern.match(line.rstrip('\r\n'))
    if not current:
        continue
    previous = proxy_pass_pattern.match(lines[index - 1].rstrip('\r\n')) if index else None
    if current.group(1) != (previous.group(1) if previous else None) or current.group(2).strip() != '$host':
        sys.exit('Unexpected X-Forwarded-Host configuration requires review')
updated = []
for index, line in enumerate(lines):
    updated.append(line)
    proxy_pass = proxy_pass_pattern.match(line.rstrip('\r\n'))
    if not proxy_pass:
        continue
    expected = proxy_pass.group(1) + 'proxy_set_header X-Forwarded-Host $host;'
    next_line = lines[index + 1].rstrip('\r\n') if index + 1 < len(lines) else ''
    if next_line == expected:
        continue
    newline = '\r\n' if line.endswith('\r\n') else '\n' if line.endswith('\n') else ''
    updated.append(expected + newline)
config = ''.join(updated)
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
mode = sys.argv[2]
if mode:
    indent = match[1]
    start = '\n' + indent + '# BEGIN Navigation origin client verification'
    end = '\n' + indent + '# END Navigation origin client verification'
    block = [
        'ssl_verify_client optional;',
        'ssl_client_certificate /etc/nginx/ssl/navigation-origin-client-ca.pem;',
    ]
    if mode == 'enforce':
        block.append('if ($navigation_deny_origin_client) { return 403; }')
    section = start + ''.join('\n' + indent + line for line in block) + end
    offset = match.end() + len(gate)
    if start in config or end in config:
        if not config.startswith(start, offset) or config.count(start) != 1 or config.count(end) != 1:
            sys.exit('Inconsistent origin client verification block')
        config = config[:offset] + config[config.index(end, offset) + len(end):]
    if 'ssl_verify_client' in config or 'ssl_client_certificate' in config:
        sys.exit('Existing origin client verification requires review')
    config = config[:offset] + section + config[offset:]
if path.name == 'share.saoyu.fun.conf':
    header = 'add_header Strict-Transport-Security "max-age=31536000" always;'
    header_pattern = re.compile(r'(?m)^([ \t]*)add_header[ \t]+Strict-Transport-Security\b[^;\n]*;[ \t]*$')
    headers = list(header_pattern.finditer(config))
    if headers:
        if len(headers) != 1 or headers[0].group(0).strip() != header or headers[0].group(1) != match[1]:
            sys.exit('Unexpected share HSTS configuration requires review')
    else:
        certificate_pattern = re.compile(r'(?m)^([ \t]*)ssl_certificate[ \t]+')
        certificates = [candidate for candidate in certificate_pattern.finditer(config) if candidate.start() > match.end()]
        if len(certificates) != 1 or certificates[0].group(1) != match[1]:
            sys.exit('Expected a single share certificate directive before adding HSTS')
        offset = certificates[0].start()
        config = config[:offset] + match[1] + header + '\n' + config[offset:]
sys.stdout.write(config)
PY
done

for file in "${files[@]}"; do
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
