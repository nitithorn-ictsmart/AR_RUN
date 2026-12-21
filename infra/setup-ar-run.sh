#!/usr/bin/env bash
# เพิ่มส่วนของ AR Monster Run บน VM ที่มีระบบอื่นอยู่แล้ว (Blueprint ข้อ 2.1 และ 7) รันซ้ำได้
# ไม่ติดตั้ง/อัปเกรดแพ็กเกจ, ไม่แตะ Redis config, ไม่เปลี่ยน UFW default, ไม่ติดตั้ง cloudflared (tunnel อยู่ที่เครื่อง .100)
# ผู้ดูแลรันเอง (ต้องใส่รหัส sudo) จากโฟลเดอร์ที่ deploy.sh --setup อัปโหลดไว้:
#   sudo TUNNEL_HOST=192.168.100.100 bash ~/ar-run-setup/setup-ar-run.sh
set -euo pipefail
[[ $EUID -eq 0 ]] || { echo "ต้องรันด้วย sudo"; exit 1; }
cd "$(dirname "$0")"

APP_USER="${APP_USER:-arrun}"                 # user ที่รันแอป (ไม่ใช่ root, แยกจาก arraid ของเกมเดิม)
DEPLOY_USER="${DEPLOY_USER:-${SUDO_USER:-}}"   # user ที่ deploy ผ่าน SSH
TUNNEL_HOST="${TUNNEL_HOST:-192.168.100.100}"  # เครื่องที่รัน cloudflared
PORT=8082

echo "== 1. ตรวจของที่ต้องมีอยู่แล้วบนเครื่อง"
for c in node npm pm2 nginx redis-cli pg_dump; do command -v "$c" >/dev/null || { echo "ไม่พบ $c (ติดตั้งก่อน)"; exit 1; }; done
node -v | grep -q '^v22' || echo "⚠️ Node ไม่ใช่ v22 ($(node -v))"
pg_dump --version
redis-cli ping
ss -ltn | grep -q ":$PORT " && ! grep -q "listen $PORT;" /etc/nginx/sites-available/ar-run 2>/dev/null && { echo "พอร์ต $PORT ถูกใช้แล้ว"; exit 1; }
for p in 3021 3022 3023 3024 3025; do
  ss -ltn | grep -q ":$p " && echo "⚠️ พอร์ต $p มีโปรแกรมใช้อยู่ (ถ้าเป็น run-* ของ $APP_USER เองไม่เป็นไร)"
done

echo "== 2. user $APP_USER + โฟลเดอร์"
id "$APP_USER" >/dev/null 2>&1 || useradd --system --create-home --shell /bin/bash "$APP_USER"
install -d -o "$APP_USER" -g "$APP_USER" -m 750 /opt/ar-run
install -d -o "$APP_USER" -g "$APP_USER" -m 755 /var/www/ar-run
install -d -o "$APP_USER" -g "$APP_USER" -m 700 /var/backups/ar-run
touch /var/log/ar-run-backup.log && chown "$APP_USER" /var/log/ar-run-backup.log

echo "== 3. สิทธิ์ deploy: $DEPLOY_USER สั่งงานในนาม $APP_USER ได้โดยไม่ต้องใส่รหัส (ไม่ได้สิทธิ์ root)"
if [[ -n "$DEPLOY_USER" && "$DEPLOY_USER" != root ]]; then
  echo "$DEPLOY_USER ALL=($APP_USER) NOPASSWD: ALL" > /etc/sudoers.d/ar-run-deploy
  chmod 440 /etc/sudoers.d/ar-run-deploy
  visudo -cf /etc/sudoers.d/ar-run-deploy
fi

echo "== 4. Nginx :$PORT (site ar-run)"
install -m 644 nginx/ar-run /etc/nginx/sites-available/ar-run
sed -i "s/set_real_ip_from [0-9.]*;/set_real_ip_from $TUNNEL_HOST;/" /etc/nginx/sites-available/ar-run
ln -sf /etc/nginx/sites-available/ar-run /etc/nginx/sites-enabled/ar-run
# ถ้า config ชนกับ site อื่น: ถอด symlink ออก ไม่ให้ค้างจน reload ของระบบอื่นพังตาม
nginx -t || { rm -f /etc/nginx/sites-enabled/ar-run; echo "nginx -t ไม่ผ่าน ถอด ar-run ออกแล้ว (site อื่นไม่ถูกแตะ)"; exit 1; }
systemctl reload nginx

echo "== 5. UFW: เปิด $PORT เฉพาะจาก $TUNNEL_HOST (ไม่แตะกฎอื่น)"
ufw allow from "$TUNNEL_HOST" to any port "$PORT" proto tcp comment 'ar-run tunnel'
ufw status | grep "$PORT" || true

echo "== 6. Backup ทุกคืน 02:20"
install -m 755 backup-ar-run.sh /usr/local/bin/backup-ar-run.sh
echo "20 2 * * * $APP_USER /usr/local/bin/backup-ar-run.sh >> /var/log/ar-run-backup.log 2>&1" > /etc/cron.d/ar-run-backup
chmod 644 /etc/cron.d/ar-run-backup

echo "== 7. PM2 ของ $APP_USER เปิดเองตอนบูต (แยกจาก PM2 ของ user อื่น)"
env PATH="$PATH" pm2 startup systemd -u "$APP_USER" --hp "/home/$APP_USER" >/dev/null
sudo -u "$APP_USER" -H pm2 install pm2-logrotate >/dev/null || true

echo
echo "เสร็จ ขั้นต่อไป:"
echo " 1) สร้าง /opt/ar-run/.env (chmod 600, เจ้าของ $APP_USER) ดูตัวอย่าง .env.example: DB_NAME=ar_run, DB_USER=run_app, REDIS_PREFIX=run:, CORS_ORIGIN=https://ar-run.ictsmart.co.th"
echo " 2) ที่เครื่อง .100: เพิ่ม Public Hostname ar-run.ictsmart.co.th → http://<IP ของ VM นี้>:$PORT ใน tunnel ubuntu-server"
echo " 3) จากเครื่อง dev: bash infra/deploy.sh toshiba-vm"
