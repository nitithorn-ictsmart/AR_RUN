'use strict';
// Auth Service :3021: ผู้เล่นเข้าด้วยชื่อ (/join, ไม่ใช้ DB) | admin ล็อกอินด้วยรหัส + รหัสผ่าน (/login) แล้วออก JWT
const crypto = require('node:crypto');
const {
  createApp, finalize, listen, db, getStore, config, keys: K, signToken, requireAuth,
  verifyPassword, strField, HttpError, log, AVATAR_RE, DEFAULT_AVATAR,
} = require('@ar-raid/shared');

const MAX_FAILS = 10;
const PLAYER_ID_BASE = 1_000_000; // id ผู้เล่นไม่ชนกับ id ของ admin/พนักงานในตาราง employees
const NAME_MAX = 30;
const NAME_RE = /^[\p{L}\p{M}\p{N} ._-]+$/u; // ไทย/อังกฤษ/ตัวเลข ไม่มีสัญลักษณ์แปลก ๆ หรืออีโมจิ
const FAIL_WINDOW_SEC = 300;

function buildApp() {
  const app = createApp('auth');

  app.post('/api/auth/login', async (req, res) => {
    const code = strField(req.body?.employeeCode, 'รหัสพนักงาน', { max: 32 }).toUpperCase();
    const store = getStore();
    const failKey = K.loginFail(code);
    if (Number(await store.get(failKey)) >= MAX_FAILS) {
      throw new HttpError(429, 'too_many_attempts', 'พยายามเข้าสู่ระบบบ่อยเกินไป กรุณารอ 5 นาที');
    }

    const { rows } = await db.query(
      `SELECT id, employee_code, display_name, department, role, password_hash
         FROM employees WHERE employee_code = $1 AND is_active AND role = 'admin'`,
      [code],
    );
    const emp = rows[0];
    const ok = emp && verifyPassword(req.body?.password, emp.password_hash);
    if (!ok) {
      if (emp && !req.body?.password) {
        throw new HttpError(401, 'password_required', 'บัญชีผู้ดูแลต้องใส่รหัสผ่าน');
      }
      if ((await store.incr(failKey)) === 1) await store.expire(failKey, FAIL_WINDOW_SEC);
      log.warn('login failed', { code, ip: req.ip });
      throw new HttpError(401, 'invalid_login', 'รหัสผู้ดูแลหรือรหัสผ่านไม่ถูกต้อง');
    }

    await store.del(failKey);
    res.json({
      token: signToken(emp),
      user: { id: emp.id, code: emp.employee_code, name: emp.display_name, department: emp.department, role: emp.role },
    });
  });

  // ผู้เล่น: พิมพ์ชื่อแล้วเข้าเล่น ไม่บันทึกผู้เล่นลง PostgreSQL (log ระหว่างเล่นเก็บชื่อไว้ในแต่ละแถวแทน)
  // ชื่อห้ามซ้ำ: จองไว้ใน Redis คู่กับ deviceKey (สุ่มเก็บในเบราว์เซอร์) เครื่องเดิมกลับมาใช้ชื่อเดิมได้ เครื่องอื่นใช้ไม่ได้
  app.post('/api/auth/join', async (req, res) => {
    const name = strField(req.body?.name, 'ชื่อ', { min: 2, max: 60 }).normalize('NFC').replace(/\s+/g, ' ');
    if (name.length > NAME_MAX || !NAME_RE.test(name)) {
      throw new HttpError(400, 'invalid_name', `ชื่อต้องยาว 2–${NAME_MAX} ตัว ใช้ได้เฉพาะตัวอักษร ตัวเลข ช่องว่าง และ . _ -`);
    }
    const deviceKey = strField(req.body?.deviceKey, 'deviceKey', { min: 16, max: 128 });
    // ตัวละคร: ไม่ส่ง = ค่าเริ่มต้น, ส่งผิดรูปแบบ = 400 (เปลี่ยนตัวละครทีหลังได้ด้วยการ /join ซ้ำด้วยชื่อและเครื่องเดิม)
    const avatar = req.body?.avatar ?? DEFAULT_AVATAR;
    if (typeof avatar !== 'string' || !AVATAR_RE.test(avatar)) throw new HttpError(400, 'invalid_avatar', 'ตัวละครไม่ถูกต้อง');
    const device = crypto.createHash('sha256').update(deviceKey).digest('hex');
    const store = getStore();
    const nameKey = K.playerName(name.toLowerCase());
    const ttl = config.game.playerNameTtlSec;

    let id;
    const owner = await store.get(nameKey);
    if (owner) {
      const [ownerId, ownerDevice] = owner.split(':');
      if (ownerDevice !== device) throw new HttpError(409, 'name_taken', 'ชื่อนี้มีคนใช้แล้ว กรุณาใช้ชื่ออื่น (เช่น เติมแผนกหรือชื่อเล่นต่อท้าย)');
      id = Number(ownerId);
      await store.expire(nameKey, ttl);
    } else {
      id = PLAYER_ID_BASE + (await store.incr(K.playerSeq));
      // SET NX: ถ้ามีคนจองชื่อเดียวกันตัดหน้าไปในเสี้ยววินาทีเดียวกัน ให้คนหลังเลือกชื่อใหม่
      if (!(await store.set(nameKey, `${id}:${device}`, { nx: true, ex: ttl }))) {
        throw new HttpError(409, 'name_taken', 'ชื่อนี้มีคนใช้แล้ว กรุณาใช้ชื่ออื่น');
      }
    }
    const player = { id, employee_code: `P${id}`, display_name: name, department: null, role: 'player', avatar };
    res.json({ token: signToken(player), user: { id, code: player.employee_code, name, department: null, role: 'player', avatar } });
  });

  app.get('/api/auth/me', requireAuth(), (req, res) => res.json({ user: req.user }));

  return finalize(app);
}

function start(port) {
  const server = listen(buildApp(), port, 'auth-service');
  return { server, close: () => new Promise((r) => server.close(r)) };
}

module.exports = { buildApp, start };
