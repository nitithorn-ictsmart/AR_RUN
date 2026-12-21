// /opt/ar-run/ecosystem.config.cjs: PM2 ของ user arrun ดูแล 5 services (Blueprint ข้อ 7.3)
// ทุก service อ่าน secret จาก /opt/ar-run/.env (chmod 600) ชื่อ PM2 ขึ้นต้น run- ไม่ชนกับระบบอื่นบน VM
const base = '/opt/ar-run/services';
const svc = (name, dir, port, extra = {}) => ({
  name,
  cwd: `${base}/${dir}`,
  script: 'src/server.js',
  instances: 1,
  exec_mode: 'fork',
  max_memory_restart: '250M',
  kill_timeout: 10000,
  time: true,
  env: { NODE_ENV: 'production', PORT: port, SERVICE_NAME: name },
  ...extra,
});

module.exports = {
  apps: [
    svc('run-auth', 'auth-service', 3021),
    svc('run-course', 'boss-service', 3022), // Course & Quiz (ชื่อโฟลเดอร์สืบทอดมา)
    // Run Service: cluster 2 instance (state ทั้งหมดอยู่ใน Redis, ชุดกดประมวลผลใน Lua ครั้งเดียว)
    svc('run-run', 'attack-service', 3023, { instances: 2, exec_mode: 'cluster', max_memory_restart: '350M' }),
    // ต้องมี instance เดียว: ตัดจบรอบเมื่อหมดเวลา และถือ WebSocket ของทุกจอ
    svc('run-status', 'raid-status-service', 3024),
    svc('run-admin', 'admin-service', 3025),
  ],
};
