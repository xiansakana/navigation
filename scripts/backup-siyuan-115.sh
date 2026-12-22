#!/bin/bash
# 把思源每日归档加密分片上传 115；失败时保留本地归档和回执。
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DESTINATION="${SIYUAN_BACKUP_DIR:-/opt/backups/siyuan}"
LOG="${SIYUAN_BACKUP_LOG:-/var/log/siyuan-backup-115.log}"
export NAVIGATION_BACKUP_PROFILE=siyuan
install -d -m 700 "$DESTINATION"
touch "$LOG"
exec >>"$LOG" 2>&1
exec 9>"$DESTINATION/.115-backup.lock"
flock -n 9 || { echo "Siyuan 115 backup already running" >&2; exit 75; }
log() { echo "[$(date '+%Y-%m-%d %H:%M:%S')] $*"; }

upload() {
  local archive="$1" attempt
  if [[ ! -f "$archive" ]]; then
    log "归档已不在本地，跳过: $archive"
    return 0
  fi
  for attempt in 1 2 3; do
    if node "$ROOT/scripts/backup-115.mjs" upload "$archive"; then return 0; fi
    if ((attempt < 3)); then
      log "上传失败，${attempt}/3，15 秒后续传"
      sleep 15
    fi
  done
  return 1
}

# 优先重试未完成的回执，复用已验证分片；成功后本轮结束，避免积压多份上传。
mapfile -t receipts < <(find "$DESTINATION" -maxdepth 1 -type f -name 'siyuan-workspace-*.tar.gz.115.json' -printf '%f\n' | sort -r)
for name in "${receipts[@]}"; do
  receipt="$DESTINATION/$name"
  if ! grep -q '"state": *"verified"' "$receipt"; then
    archive="${receipt%.115.json}"
    log "续传未完成备份: $archive"
    upload "$archive"
    exit 0
  fi
done

mapfile -t archives < <(find "$DESTINATION" -maxdepth 1 -type f -name 'siyuan-workspace-*.tar.gz' -printf '%f\n' | sort -r)
for name in "${archives[@]}"; do
  archive="$DESTINATION/$name"
  [[ -f "$archive.115.json" ]] && continue
  log "上传新备份: $archive"
  upload "$archive"
  exit 0
done
log "没有待上传的思源归档"
