#!/bin/bash
set -euo pipefail
umask 077

root="$(cd "$(dirname "$0")/.." && pwd -P)"
account=navigation-media
if ! id "$account" >/dev/null 2>&1; then
    useradd --system --user-group --no-create-home --home-dir /nonexistent --shell "$(command -v nologin)" "$account"
fi
uid="$(id -u "$account")"
gid="$(id -g "$account")"
test "$uid" -ne 0
test "$gid" -ne 0
test "$(id -G "$account")" = "$gid"
test -x /usr/bin/setpriv
test -x /usr/bin/bwrap
getent passwd "$account" | grep -q '/nologin$'

media_root="$root/portal/data/blog-media"
install -d -m 0700 "$media_root"
setfacl -m "u:$account:--x" "$root" "$root/portal" "$root/portal/data"
setfacl -RP -m "u:$account:rwX" "$media_root"
find "$media_root" -type d -exec setfacl -m "d:u:$account:rwx" {} +

for file in /root/.pm2/rpc.sock /run/docker.sock /etc/navigation/postgres.env "$root/portal/config.json" \
    "$root/piclist/.env" "$root/piclist/data/config.json" "$root/portal/data/knowledge-provider.key"; do
    if runuser -u "$account" -- test -r "$file"; then
        echo "Unexpected media processing access to $file" >&2
        exit 1
    fi
done

cd "$root"
NAVIGATION_BLOG_MEDIA_SANDBOX=1 NAVIGATION_BLOG_MEDIA_UID="$uid" NAVIGATION_BLOG_MEDIA_GID="$gid" /usr/bin/node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { compressVideo, makeThumbnail, removeUploadFiles, runMediaCommand, uploadDirectory } from './portal/src/blog-media-process.js';

const id = crypto.randomBytes(16).toString('hex');
const directory = uploadDirectory(id);
try {
  await fs.mkdir(directory);
  // A different account must be able to read a newly uploaded input and write its outputs.
  const clip = path.join(directory, 'input.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'color=size=64x64:rate=5',
    '-t', '1', '-c:v', 'libx264', '-threads', '1', clip]);
  const source = path.join(directory, 'portal-source.mp4');
  await fs.copyFile(clip, source);
  const thumb = await makeThumbnail(source, path.join(directory, 'thumbnail.jpg'));
  assert.ok(thumb.length > 0);
  assert.ok(await compressVideo(source, path.join(directory, 'transcode.mp4')) > 12);
  const status = await runMediaCommand('cat', ['/proc/self/status']);
  const uid = process.env.NAVIGATION_BLOG_MEDIA_UID;
  assert.match(status, new RegExp('^Uid:\\s+' + uid + '\\s+' + uid + '\\s+' + uid + '\\s+' + uid + '$', 'm'));
  assert.match(status, /^NoNewPrivs:\s+1$/m);
  assert.match(status, /^CapEff:\s+0+$/m);
  const childNetwork = await runMediaCommand('readlink', ['/proc/self/ns/net']);
  assert.notEqual(childNetwork.trim(), await fs.readlink('/proc/self/ns/net'));
  const childUserNamespace = await runMediaCommand('readlink', ['/proc/self/ns/user']);
  assert.notEqual(childUserNamespace.trim(), await fs.readlink('/proc/self/ns/user'));
  await runMediaCommand('test', ['!', '-e', '/opt/navigation/portal/config.json']);
} finally {
  await removeUploadFiles(id);
}
JS
printf '%s %s\n' "$uid" "$gid"
