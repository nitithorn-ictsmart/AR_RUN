'use strict';
// ค่าทั้งหมดมาจาก .env เท่านั้น (ไม่มีรหัสผ่าน/host ฝังในโค้ด) ค่า default ในไฟล์นี้มีแค่ตัวเลขปรับสมดุลเกม
const path = require('node:path');
const fs = require('node:fs');
const dotenv = require('dotenv');

// โหลด .env ของ service ก่อน แล้วค่อยหาที่ root ของ repo/โปรเจกต์ (/opt/ar-run/.env)
for (const p of [path.join(process.cwd(), '.env'), path.resolve(__dirname, '../../../.env')]) {
  if (fs.existsSync(p)) dotenv.config({ path: p, quiet: true });
}

const env = process.env;
const int = (v, d) => (v === undefined || v === '' ? d : Number.parseInt(v, 10));
const isProd = env.NODE_ENV === 'production';
const num = (v, d) => (v === undefined || v === '' ? d : Number(v));
const cm = (v, d) => Math.round(num(v, d) * 100);

const config = {
  isProd,
  db: {
    host: env.DB_HOST,
    port: int(env.DB_PORT),
    user: env.DB_USER,
    password: env.DB_PASSWORD,
    database: env.DB_NAME,
    max: int(env.DB_POOL_MAX, 10),
    // เปิดเมื่อ PostgreSQL ตั้ง SSL ไว้ (DB อยู่คนละเครื่อง ข้อมูลวิ่งผ่าน LAN)
    ssl: env.DB_SSL === 'true' ? { rejectUnauthorized: env.DB_SSL_REJECT_UNAUTHORIZED !== 'false' } : undefined,
  },
  redisUrl: env.REDIS_URL || '',
  // นำหน้าทุก Redis key/channel (Redis บน VM ใช้ร่วมกับระบบอื่น ต้องไม่ชนกัน) เช่น "run:"
  redisPrefix: env.REDIS_PREFIX || '',
  jwt: {
    secret: env.JWT_SECRET,
    expiresIn: env.JWT_EXPIRES_IN || '8h',
  },
  corsOrigins: (env.CORS_ORIGIN || '').split(',').map((s) => s.trim()).filter(Boolean),
  tvDisplayKey: env.TV_DISPLAY_KEY || '',
  game: {
    // ---- เกมแข่งวิ่ง (Blueprint ข้อ 1.2) ระยะทั้งหมดคิดเป็นเซนติเมตร (จำนวนเต็ม) ----
    // คนทั่วไป ~7 ครั้ง/วิ (วิ่ง 5 + กระโดด 2) ≈ 2.3 ม./วิ ที่ Power Level 3 → สนาม 200 ม. ใช้ ~87 วิ
    tapCm: cm(env.METERS_PER_TAP, 0.3), // ปุ่มวิ่ง
    autoRunCm: cm(env.AUTO_RUN_MPS, 1), // วิ่งอัตโนมัติ ม./วินาที (0 = ปิด) ปุ่มวิ่ง/กระโดดเพิ่มความเร็วจากตรงนี้
    jumpCm: cm(env.METERS_PER_JUMP, 0.4), // ปุ่มกระโดด (กดรัวได้ระยะต่อครั้งมากกว่า แต่จำกัดจำนวนแยก)
    // จำกัดรวมทั้งสองปุ่ม (ไม่ใช่ต่อปุ่ม) ไม่ให้การมีสองปุ่มเพิ่มเพดานความเร็ว
    maxTapsPerSec: int(env.MAX_TAPS_PER_SEC, 10),
    // กระโดดได้ไม่เกินเท่านี้ต่อวินาทีภายในเพดานรวม (ส่วนเกินนับเป็นก้าววิ่ง) กันทุกคนกดแต่ปุ่มกระโดด
    maxJumpsPerSec: int(env.MAX_JUMPS_PER_SEC, 3),
    maxTapsPerRequest: int(env.MAX_TAPS_PER_REQUEST, 30),
    tapSendEveryMs: int(env.TAP_SEND_EVERY_MS, 1000),
    // Power Level 0..POWER_MAX เริ่มที่ POWER_START ตัวคูณความเร็ว = 1 + (level - start) x POWER_STEP → 0.4 ... 1.4
    powerStart: int(env.POWER_START, 3),
    powerMax: int(env.POWER_MAX, 5),
    powerStep: num(env.POWER_STEP, 0.2),
    // Power x2 (ได้จากแตะขวดพลัง ⚡) ตัวคูณรวมทั้งหมดไม่เกิน MAX_SPEED_MULT
    powerX2Mult: num(env.POWER_X2_MULT, 2),
    powerX2Sec: int(env.POWER_X2_SEC, 8),
    maxSpeedMult: num(env.MAX_SPEED_MULT, 3),
    // ขวด: ไหลจากขวามาถึงนักวิ่งภายใน BOTTLE_TRAVEL_MS (2 เท่าของฉากหลัง) ห่างกันเฉลี่ย BOTTLE_GAP_MS
    bottleTravelMs: int(env.BOTTLE_TRAVEL_MS, 2000),
    bottleGapMs: int(env.BOTTLE_GAP_MS, 2500),
    // สัดส่วน น้ำ,ขวดเปล่า,เบียร์,ขวดพลัง ⚡ (เปอร์เซ็นต์) ขวดพลังแตะแล้วได้ Power x2 นาน POWER_X2_SEC วินาที
    bottleMix: (env.BOTTLE_MIX || '50,30,20,5').split(',').map(Number),
    bottleToleranceMs: int(env.BOTTLE_TOLERANCE_MS, 400), // เผื่อ latency ตอนตรวจว่าแตะขวดทันไหม
    bottleLookaheadMs: int(env.BOTTLE_LOOKAHEAD_MS, 5000), // ส่งตารางขวดให้ client ทีละช่วงเท่านี้ (กันบอทอ่านทั้งรอบ)
    // สิ่งกีดขวาง: วางตามระยะบนสนาม (ม.) ห่างกันเฉลี่ย OBSTACLE_GAP_M (0 = ไม่มี) สัดส่วน รั้วเตี้ย,รั้วสูง,กำแพง (เปอร์เซ็นต์)
    // รั้วเตี้ย = กระโดด 1 ครั้ง, รั้วสูง = กระโดด 2 ครั้งภายใน JUMP_AIR_MS ก่อนถึง, กำแพง = ต้องอยู่ลู่ที่โล่ง (กระโดดไม่พ้น)
    obstacleGapM: num(env.OBSTACLE_GAP_M, 18),
    obstacleFirstM: num(env.OBSTACLE_FIRST_M, 30), // ชิ้นแรกอยู่ที่ระยะนี้ (ช่วงแรกโล่ง)
    obstacleEndClearM: num(env.OBSTACLE_END_CLEAR_M, 15), // ก่อนเส้นชัยโล่งเท่านี้
    obstacleMix: (env.OBSTACLE_MIX || '40,30,30').split(',').map(Number),
    obstacleSetbackCm: cm(env.OBSTACLE_SETBACK_M, 2), // ชนแล้วถอยจากสิ่งกีดขวาง
    obstacleStunMs: int(env.OBSTACLE_STUN_MS, 1000), // ชนแล้วสะดุด (กดไม่มีผล) นานเท่านี้
    obstacleLookaheadM: num(env.OBSTACLE_LOOKAHEAD_M, 45), // ส่งสิ่งกีดขวางข้างหน้าให้ client ไกลเท่านี้
    jumpAirMs: int(env.JUMP_AIR_MS, 700), // กดกระโดดแล้วลอยอยู่นานเท่านี้
    jumpGraceMs: int(env.JUMP_GRACE_MS, 250), // กระโดดช้ากว่าจุดข้ามไม่เกินเท่านี้ก็ยังนับ (ภาพบนจอช้ากว่าตำแหน่งใน Server เล็กน้อย)
    laneChangeGapMs: int(env.LANE_CHANGE_GAP_MS, 150), // เปลี่ยนลู่ถี่สุดได้ทุกเท่านี้
    finishersToEnd: int(env.FINISHERS_TO_END, 10), // จบรอบเมื่อมีคนถึงเส้นชัยครบเท่านี้ (หรือหมดเวลา)
    stateTtlSec: int(env.RUN_STATE_TTL_SEC, 6 * 3600), // อายุ key สถานะผู้เล่นของรอบ (Power, ขวดที่เก็บ)
    nonceTtlSec: int(env.NONCE_TTL_SEC, 120),
    playerNameTtlSec: int(env.PLAYER_NAME_TTL_HOURS, 24) * 3600, // จองชื่อผู้เล่นไว้นานเท่านี้หลังเข้าเล่นครั้งล่าสุด
    broadcastMs: int(env.BROADCAST_MS, 250),
  },
};

function assertConfig() {
  const required = ['DB_HOST', 'DB_PORT', 'DB_USER', 'DB_PASSWORD', 'DB_NAME', 'JWT_SECRET', 'REDIS_PREFIX'];
  if (isProd) required.push('REDIS_URL', 'CORS_ORIGIN', 'TV_DISPLAY_KEY');
  const missing = required.filter((k) => !env[k]);
  // กันเผลอชี้ไปที่ DB / Redis ของเกมเดิม (AR Monster Raid ใช้ DB ชื่อ raid_db และ key ไม่มี prefix)
  if (env.DB_NAME === 'raid_db') missing.push('DB_NAME (ห้ามใช้ raid_db ซึ่งเป็น DB ของเกมเดิม ให้ใช้ ar_run)');
  if (env.REDIS_PREFIX !== undefined && env.REDIS_PREFIX !== '' && !env.REDIS_PREFIX.endsWith(':')) missing.push('REDIS_PREFIX (ต้องลงท้ายด้วย : เช่น run:)');
  if (isProd && env.JWT_SECRET && env.JWT_SECRET.length < 32) missing.push('JWT_SECRET (ต้องยาว >= 32 ตัวอักษร)');
  if (isProd && env.TV_DISPLAY_KEY && env.TV_DISPLAY_KEY.length < 16) missing.push('TV_DISPLAY_KEY (ต้องยาว >= 16 ตัวอักษร)');
  if (missing.length) throw new Error('ตั้งค่าใน .env ไม่ครบ: ' + missing.join(', '));
}

module.exports = { config, assertConfig };
