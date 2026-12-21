#!/usr/bin/env bash
# Deploy AR Monster Run จากเครื่อง dev (Git Bash / Linux) ขึ้น VM ผ่าน SSH (ไม่ต้องใช้รหัส sudo) Blueprint ข้อ 7
#   bash infra/deploy.sh <ssh-host>            → build + อัปโค้ด + reload PM2 ของ arrun
#   bash infra/deploy.sh <ssh-host> --setup    → อัปโหลดไฟล์ setup ไว้ที่ ~/ar-run-setup (แล้วผู้ดูแลรัน sudo เอง)
# ต้องรัน setup-ar-run.sh บน VM และมี /opt/ar-run/.env แล้ว ไม่ส่ง .env / node_modules ขึ้นไป
# ไม่แตะของเกมเดิม (/opt/ar-raid, user arraid, :8080) และระบบอื่นบน VM
set -euo pipefail

# 🔒 ล็อกไว้จนกว่าผู้ใช้สั่งขึ้นระบบจริง (R5): ลบ 2 บรรทัดนี้เมื่อพร้อม
echo "ยกเลิก: deploy ถูกล็อกไว้จนกว่าจะเริ่ม R5 (ดู Blueprint ข้อ 9.1) ลบบล็อกนี้ใน infra/deploy.sh เมื่อพร้อม" >&2
exit 1

TARGET="${1:?ใช้: bash infra/deploy.sh <ssh-host> [--setup]}"
APP_USER="${APP_USER:-arrun}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"

if [[ "${2:-}" == "--setup" ]]; then
  ssh "$TARGET" 'rm -rf ~/ar-run-setup && mkdir -p ~/ar-run-setup/nginx'
  scp "$ROOT/infra/setup-ar-run.sh" "$ROOT/infra/backup-ar-run.sh" "$TARGET:ar-run-setup/"
  scp "$ROOT/infra/nginx/ar-run" "$TARGET:ar-run-setup/nginx/"
  echo "อัปโหลดแล้ว ให้ผู้ดูแลรัน: ssh -t $TARGET sudo TUNNEL_HOST=192.168.100.100 bash ar-run-setup/setup-ar-run.sh"
  exit 0
fi

PKG="ar-run-$(date +%Y%m%d_%H%M%S).tgz"
echo "== 1. build frontend"
(cd "$ROOT/web" && npm run build)

echo "== 2. แพ็กไฟล์"
tar -czf "/tmp/$PKG" -C "$ROOT" --exclude='node_modules' --exclude='.env' --exclude='*.log' \
  package.json package-lock.json services db scripts tests infra/ecosystem.config.cjs web/dist

echo "== 3. ส่งขึ้น $TARGET"
scp "/tmp/$PKG" "$TARGET:/tmp/$PKG"
rm -f "/tmp/$PKG"

echo "== 4. ติดตั้งบน VM (ในนาม $APP_USER)"
ssh "$TARGET" "chmod 644 /tmp/$PKG && sudo -n -u $APP_USER -H bash -s -- $PKG; rm -f /tmp/$PKG" <<'REMOTE'
set -euo pipefail
PKG="$1"
umask 022  # /opt/ar-run เป็น 750 อยู่แล้ว ส่วน dist ต้องให้ nginx อ่านได้
[[ -f /opt/ar-run/.env ]] || { echo "ไม่พบ /opt/ar-run/.env — สร้างก่อน"; exit 1; }
grep -q '^DB_NAME=ar_run$' /opt/ar-run/.env || { echo "/opt/ar-run/.env ต้องมี DB_NAME=ar_run"; exit 1; }
grep -q '^REDIS_PREFIX=run:$' /opt/ar-run/.env || { echo "/opt/ar-run/.env ต้องมี REDIS_PREFIX=run:"; exit 1; }
chmod 600 /opt/ar-run/.env
REL=$(mktemp -d)
tar -xzf "/tmp/$PKG" -C "$REL"

cd /opt/ar-run
rm -rf services db scripts tests
cp -a "$REL/services" "$REL/db" "$REL/scripts" "$REL/tests" .
cp "$REL/package.json" "$REL/package-lock.json" "$REL/infra/ecosystem.config.cjs" .
npm ci --omit=dev --no-audit --no-fund --loglevel=error

# frontend: สลับโฟลเดอร์ทีเดียว
rm -rf /var/www/ar-run/dist.new /var/www/ar-run/dist.old
cp -a "$REL/web/dist" /var/www/ar-run/dist.new
if [[ -d /var/www/ar-run/dist ]]; then mv /var/www/ar-run/dist /var/www/ar-run/dist.old; fi
mv /var/www/ar-run/dist.new /var/www/ar-run/dist
rm -rf "$REL"

pm2 startOrReload ecosystem.config.cjs --update-env >/dev/null && pm2 save >/dev/null
sleep 3
pm2 ls
for p in 3021:auth 3022:boss 3023:attack 3024:raid-status 3025:admin; do
  echo "   ${p##*:}: $(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:${p%%:*}/api/${p##*:}/health")"
done
echo "   nginx :8082 → $(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8082/play)"
echo "deploy เสร็จ"
REMOTE
