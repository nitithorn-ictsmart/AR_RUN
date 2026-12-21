#!/usr/bin/env bash
# /usr/local/bin/backup-ar-run.sh (Blueprint ข้อ 7.4)
# อ่านค่า DB จาก /opt/ar-run/.env (DB ar_run อยู่ที่ 192.168.100.99:5433)
# pg_dump ต้องเวอร์ชัน >= server (PG 17) → postgresql-client-17 (มีบน VM แล้วจากระบบเดิม)
# cron (ของ arrun): 20 2 * * * /usr/local/bin/backup-ar-run.sh >> /var/log/ar-run-backup.log 2>&1
set -euo pipefail

ENV_FILE="${ENV_FILE:-/opt/ar-run/.env}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/ar-run}"
KEEP_DAYS="${KEEP_DAYS:-14}"
RCLONE_REMOTE="${RCLONE_REMOTE:-}"   # เช่น nas:ar-run-backups (ว่าง = ไม่ส่ง off-site)

[[ -r "$ENV_FILE" ]] || { echo "อ่าน $ENV_FILE ไม่ได้"; exit 1; }
get_env() { grep -E "^$1=" "$ENV_FILE" | tail -1 | cut -d= -f2-; }
DB_HOST=$(get_env DB_HOST); DB_PORT=$(get_env DB_PORT); DB_USER=$(get_env DB_USER); DB_NAME=$(get_env DB_NAME)
[[ "$DB_NAME" == "ar_run" ]] || { echo "DB_NAME ต้องเป็น ar_run (ได้ $DB_NAME)"; exit 1; }
export PGPASSWORD="$(get_env DB_PASSWORD)"

DATE=$(date +"%Y%m%d_%H%M")
FILE="$BACKUP_DIR/run_${DATE}.backup"
mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"

echo "[$(date -Is)] backup $DB_NAME@$DB_HOST:$DB_PORT → $FILE"
pg_dump -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -F c -f "$FILE" "$DB_NAME"
chmod 600 "$FILE"
pg_restore --list "$FILE" > /dev/null   # ตรวจว่าไฟล์อ่านได้จริง

find "$BACKUP_DIR" -name "run_*.backup" -type f -mtime +"$KEEP_DAYS" -delete

if [[ -n "$RCLONE_REMOTE" ]]; then
  rclone copy "$FILE" "$RCLONE_REMOTE/"
  echo "[$(date -Is)] off-site copy → $RCLONE_REMOTE"
fi
echo "[$(date -Is)] done ($(du -h "$FILE" | cut -f1))"

# กู้คืน (ใช้ user postgres): pg_restore -h 192.168.100.99 -p 5433 -U postgres -d ar_run --clean --if-exists /var/backups/ar-run/run_YYYYMMDD_HHMM.backup
