#!/bin/bash

load_blog_media_user() {
    [[ "$ROOT" == /opt/navigation ]] || return 0
    local identity
    identity="$(bash "$ROOT/scripts/configure-blog-media-user.sh")" || return
    read -r NAVIGATION_BLOG_MEDIA_UID NAVIGATION_BLOG_MEDIA_GID <<< "$identity"
    export NAVIGATION_BLOG_MEDIA_UID NAVIGATION_BLOG_MEDIA_GID
    export NAVIGATION_BLOG_MEDIA_SANDBOX=1
}

verify_blog_media_user() {
    [[ -n "${NAVIGATION_BLOG_MEDIA_UID:-}" ]] || return 0
    local pid
    pid="$(pm2 pid "$1" | tail -n 1)"
    /usr/bin/node --input-type=module - "$pid" "$1" <<'JS'
import { readFileSync } from 'node:fs';
const [, , pid, service] = process.argv;
if (!/^[1-9][0-9]*$/.test(pid)) throw new Error('Missing PID for ' + service);
const env = readFileSync('/proc/' + pid + '/environ', 'utf8').split('\0');
for (const name of ['NAVIGATION_BLOG_MEDIA_UID', 'NAVIGATION_BLOG_MEDIA_GID', 'NAVIGATION_BLOG_MEDIA_SANDBOX']) {
  if (!env.includes(name + '=' + process.env[name])) throw new Error('Media process isolation is missing for ' + service);
}
console.log(service + ' uses the dedicated media processing account');
JS
}
