'use strict';
// ทดสอบแบบไม่แตะ DB / Redis: ตัวละคร (avatar) + JWT และ "นักวิ่งที่อยู่ใกล้" ใน tap.lua (รันผ่าน fengari ด้วย in-memory store)
// npm run test:unit  (ใช้ JWT_SECRET จาก .env)
const { createMemoryStore } = require('../services/shared/src/store');
const { normalizeAvatar, AVATAR_RE } = require('../services/shared/src/avatar');
const { signToken, verifyToken } = require('../services/shared/src/auth');
const { config } = require('../services/shared/src/config');

let failed = 0;
const ok = (cond, msg) => { console.log(`${cond ? '✓' : '✗'} ${msg}`); if (!cond) failed++; };

async function main() {
  // --- avatar
  ok(normalizeAvatar('3-7-5') === '3-7-5' && normalizeAvatar('4-0-0') === '0-0-0' && normalizeAvatar(null) === '0-0-0'
    && normalizeAvatar('1-1-1|x') === '0-0-0', 'normalizeAvatar รับเฉพาะรูปแบบที่ถูก');
  ok(!AVATAR_RE.test('0-8-0') && !AVATAR_RE.test('0-0-6') && AVATAR_RE.test('0-0-0'), 'AVATAR_RE จำกัดจำนวนตัวเลือก');
  const t = signToken({ id: 1000001, employee_code: 'P1000001', display_name: 'ต้น', role: 'player', avatar: '2-5-3' });
  ok(verifyToken(t).avatar === '2-5-3', 'JWT เก็บตัวละครของผู้เล่น');
  const ta = signToken({ id: 1, employee_code: 'A1', display_name: 'admin', role: 'admin' });
  ok(verifyToken(ta).avatar === '0-0-0', 'JWT ไม่มีตัวละคร (admin / token เก่า) → ค่าเริ่มต้น');

  // --- tap.lua: nearby
  const store = createMemoryStore();
  const K = (s) => `t:${s}`;
  const keys = (pid) => [K(`nonce:${pid}`), K(`p:${pid}`), K(`buff:${pid}`), K('bottles'), K(`got:${pid}`), K('dist'), K('finish'), K('names'), K('avatars')];
  // ผู้เล่น 1..10 ระยะ 100, 200, …, 1000 ซม.
  for (let i = 1; i <= 10; i++) {
    await store.zAdd(K('dist'), i * 100, String(i));
    await store.hSet(K('names'), i, `นักวิ่ง ${i}`);
    if (i !== 4) await store.hSet(K('avatars'), i, `${i % 4}-${i % 8}-${i % 6}`);
  }
  const G = config.game;
  const tap = async (pid, nonce) => {
    await store.set(K(`nonce:${pid}`), nonce, { ex: 60 });
    await store.hSet(K(`p:${pid}`), 'power', String(G.powerStart));
    const now = Date.now();
    return store.runLua('tap', keys(pid), [
      nonce, `${nonce}-next`, 60, now, 10000, 0, 0, 20000, 3600,
      G.maxTapsPerSec, G.maxJumpsPerSec, G.maxTapsPerRequest, G.tapSendEveryMs, G.tapCm, G.jumpCm,
      G.powerStart, G.powerMax, G.powerStep, G.maxSpeedMult, G.powerX2Mult, G.bottleTravelMs, G.bottleToleranceMs,
      G.bottleLookaheadMs, pid, 0,
    ]);
  };
  const parse = (r) => (r[15] ? String(r[15]).split(',').map((s) => s.split('|')) : []);

  let r = await tap('5', 'n5');
  ok(r[0] === 'ok', 'tap.lua รันผ่าน');
  let near = parse(r);
  ok(near.map((x) => x[0]).join() === '8,7,6,4,3,2', `ผู้เล่นอันดับกลาง: ข้างหน้า 3 ข้างหลัง 3 ไม่รวมตัวเอง (${near.map((x) => x[0]).join()})`);
  const p6 = near.find((x) => x[0] === '6');
  ok(p6 && p6[1] === '600' && p6[2] === '2-6-0' && p6[3] === 'นักวิ่ง 6', 'ส่ง id|ซม.|ตัวละคร|ชื่อ ครบ');
  ok(near.find((x) => x[0] === '4')?.[2] === '', 'คนที่ไม่มีตัวละครใน Redis ส่งค่าว่าง (server แปลงเป็นค่าเริ่มต้น)');

  near = parse(await tap('10', 'n10'));
  ok(near.map((x) => x[0]).join() === '9,8,7', `ผู้นำ: เห็นแค่คนข้างหลัง 3 คน (${near.map((x) => x[0]).join()})`);
  near = parse(await tap('1', 'n1'));
  ok(near.map((x) => x[0]).join() === '4,3,2', `คนท้ายสุด: เห็นแค่คนข้างหน้า 3 คน (${near.map((x) => x[0]).join()})`);

  // คนที่ยังไม่มีระยะ (ยังไม่เคยกด) และไม่มีใครอื่น
  const solo = createMemoryStore();
  await solo.set('t:nonce:x', 'nx', { ex: 60 });
  r = await solo.runLua('tap', keys('x').map((k) => k), [
    'nx', 'nx2', 60, Date.now(), 1000, 0, 0, 20000, 3600, 10, 3, 30, 1000, 30, 40, 3, 5, 0.2, 3, 2, 2000, 400, 5000, 'x', 0,
  ]);
  ok(r[0] === 'ok' && !r[15], 'ไม่มีนักวิ่งคนอื่น → nearby ว่าง');

  console.log(failed ? `\n✗ ไม่ผ่าน ${failed} ข้อ` : '\n✓ ผ่านทั้งหมด');
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
