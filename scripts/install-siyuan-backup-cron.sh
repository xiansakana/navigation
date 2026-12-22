#!/bin/bash
# 安装/更新思源每天 12:00 本地备份与 13:30 115 异地上传（ECS 时区 Asia/Shanghai）。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SCRIPT="$ROOT/scripts/backup-siyuan.sh"
LOG="/var/log/siyuan-backup.log"
UPLOAD_SCRIPT="$ROOT/scripts/backup-siyuan-115.sh"
UPLOAD_LOG="/var/log/siyuan-backup-115.log"

chmod +x "$SCRIPT" "$UPLOAD_SCRIPT"
mkdir -p /opt/backups/siyuan
touch "$LOG" "$UPLOAD_LOG"

# 仅替换这两个脚本的活动任务，保留其他任务、注释和环境变量。
# 使用 bash 调用，避免 checkout 后执行权限变化导致定时任务失败。
CRON_LINE="0 12 * * * /bin/bash $SCRIPT >> $LOG 2>&1"
UPLOAD_CRON_LINE="30 13 * * * /bin/bash $UPLOAD_SCRIPT >> $UPLOAD_LOG 2>&1"
current_cron=$(crontab -l 2>/dev/null || true)
cron_file=$(mktemp)
trap 'rm -f -- "$cron_file"' EXIT
printf '%s\n' "$current_cron" | awk -v script="$SCRIPT" -v upload="$UPLOAD_SCRIPT" '
    /^[[:space:]]*#/ { print; next }
    ($6 == script || ($6 == "/bin/bash" && $7 == script)) ||
    ($6 == upload || ($6 == "/bin/bash" && $7 == upload)) { next }
    { print }
' > "$cron_file"
printf '%s\n' "$CRON_LINE" "$UPLOAD_CRON_LINE" >> "$cron_file"
crontab "$cron_file"
echo "已更新 cron: $CRON_LINE"
echo "已更新 cron: $UPLOAD_CRON_LINE"

echo "备份目录: /opt/backups/siyuan"
echo "日志: $LOG / $UPLOAD_LOG"
echo ""
echo "立即试跑: $SCRIPT"
echo "立即上传: $UPLOAD_SCRIPT"
