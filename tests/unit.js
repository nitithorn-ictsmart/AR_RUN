'use strict';
// ทดสอบแบบไม่แตะ DB / Redis: ตัวละคร (avatar) + JWT, "นักวิ่งที่อยู่ใกล้" และสิ่งกีดขวาง/เปลี่ยนลู่ใน tap.lua (รันผ่าน fengari ด้วย in-memory store)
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
  const keys = (pid) => [K(`nonce:${pid}`), K(`p:${pid}`), K(`buff:${pid}`), K('bottles'), K(`got:${pid}`), K('dist'), K('finish'), K('names'), K('avatars'), K('obstacles'), K('lanes')];
  // ผู้เล่น 1..10 ระยะ 100, 200, …, 1000 ซม.
  for (let i = 1; i <= 10; i++) {
    await store.zAdd(K('dist'), i * 100, String(i));
    await store.hSet(K('names'), i, `นักวิ่ง ${i}`);
    if (i !== 4) await store.hSet(K('avatars'), i, `${i % 4}-${i % 8}-${i % 6}`);
  }
  const G = config.game;
  // เรียก tap.lua 1 ชุด: events = [[kind, ค่า, เวลาแข่ง]] (kind: c แตะขวด, j กระโดด, l เปลี่ยนลู่)
  const call = async (st, pid, { nonce = 'n', now = Date.now(), nowRace = 10000, taps = 0, jumps = 0, events = [], trackCm = 20000, autoCps = 0 } = {}) => {
    await st.set(K(`nonce:${pid}`), nonce, { ex: 60 });
    return st.runLua('tap', keys(pid), [
      nonce, `${nonce}-next`, 60, now, nowRace, taps, jumps, trackCm, 3600,
      G.maxTapsPerSec, G.maxJumpsPerSec, G.maxTapsPerRequest, G.tapSendEveryMs, G.tapCm, G.jumpCm,
      G.powerStart, G.powerMax, G.powerStep, G.maxSpeedMult, G.powerX2Mult, G.bottleTravelMs, G.bottleToleranceMs,
      G.bottleLookaheadMs, pid, G.obstacleSetbackCm, G.obstacleStunMs, G.jumpAirMs, G.laneChangeGapMs, G.obstacleLookaheadM * 100, G.jumpGraceMs, G.powerX2Sec * 1000, autoCps,
      events.length, ...events.flat(),
    ]);
  };
  const tap = async (pid, nonce) => {
    await store.hSet(K(`p:${pid}`), 'power', String(G.powerStart));
    return call(store, pid, { nonce });
  };
  const parse = (r) => (r[15] ? String(r[15]).split(',').map((s) => s.split('|')) : []);

  let r = await tap('5', 'n5');
  ok(r[0] === 'ok', 'tap.lua รันผ่าน');
  let near = parse(r);
  ok(near.map((x) => x[0]).join() === '8,7,6,4,3,2', `ผู้เล่นอันดับกลาง: ข้างหน้า 3 ข้างหลัง 3 ไม่รวมตัวเอง (${near.map((x) => x[0]).join()})`);
  const p6 = near.find((x) => x[0] === '6');
  ok(p6 && p6[1] === '600' && p6[2] === '2-6-0' && p6[3] === '0' && p6[4] === 'นักวิ่ง 6', 'ส่ง id|ซม.|ตัวละคร|ลู่|ชื่อ ครบ');
  ok(near.find((x) => x[0] === '4')?.[2] === '', 'คนที่ไม่มีตัวละครใน Redis ส่งค่าว่าง (server แปลงเป็นค่าเริ่มต้น)');

  near = parse(await tap('10', 'n10'));
  ok(near.map((x) => x[0]).join() === '9,8,7', `ผู้นำ: เห็นแค่คนข้างหลัง 3 คน (${near.map((x) => x[0]).join()})`);
  near = parse(await tap('1', 'n1'));
  ok(near.map((x) => x[0]).join() === '4,3,2', `คนท้ายสุด: เห็นแค่คนข้างหน้า 3 คน (${near.map((x) => x[0]).join()})`);

  // คนที่ยังไม่มีระยะ (ยังไม่เคยกด) และไม่มีใครอื่น
  const solo = createMemoryStore();
  await solo.set('t:nonce:x', 'nx', { ex: 60 });
  r = await call(solo, 'x', { nonce: 'nx', nowRace: 1000 });
  ok(r[0] === 'ok' && !r[15], 'ไม่มีนักวิ่งคนอื่น → nearby ว่าง');

  // --- tap.lua: สิ่งกีดขวางและเปลี่ยนลู่ (ผลลัพธ์: r[3] ระยะสุทธิ, r[4] ระยะรวม, r[16] ลู่, r[17] สะดุดถึง, r[18] ชน, r[19] สิ่งกีดขวางข้างหน้า, r[20] ระยะก่อนหัก)
  const ob = createMemoryStore();
  const T0 = 1700000000000;
  // 1 = รั้วเตี้ย 10 ม., 2 = รั้วสูง 25 ม., 3 = กำแพงโล่งลู่ขวา (1) 40 ม., 4 = กำแพงโล่งลู่กลาง (0) 50 ม.
  for (const [id, type, lane, cm] of [[1, 'low', 0, 1000], [2, 'high', 0, 2500], [3, 'wall', 1, 4000], [4, 'wall', 0, 5000]]) {
    await ob.zAdd(K('obstacles'), cm, `${id}:${type}:${lane}`);
  }
  // ผู้เล่นใหม่ที่ระยะ cm: ส่งชุด 1 วินาที (nowRace 10000 → ช่วง 9000–10000) กด 10 ครั้ง = 300 ซม. ผ่านจุดที่เป็นสิ่งกีดขวาง
  const run = async (pid, startCm, opts = {}) => {
    await ob.zAdd(K('dist'), startCm, pid);
    return call(ob, pid, { now: T0, taps: 10, ...opts });
  };
  const hitOf = (r) => r[18];

  r = await run('a', 900);
  ok(hitOf(r) === '1|low|1000|200' && Number(r[4]) === 800 && Number(r[3]) === -100 && Number(r[20]) === 100,
    `รั้วเตี้ย ไม่กระโดด → ชน ถอยไป 8.0 ม. (ได้ ${r[4]} ซม., hit=${hitOf(r)})`);
  ok(Number(r[17]) > 9000, 'ชนแล้วมีเวลาสะดุด');
  // ชุดถัดไป (ช่วง 10000–11000) สะดุดถึง ~10333: กด 330 ซม. ได้แค่ราว 2 ใน 3 (กระโดดไว้ให้ผ่านรั้วเตี้ยรอบสอง)
  const near2 = await call(ob, 'a', { nonce: 'a2', now: T0 + 1000, nowRace: 11000, taps: 7, jumps: 3, events: [['j', 0, 10800]] });
  ok(!near2[18] && Number(near2[3]) > 150 && Number(near2[3]) < 300, `ช่วงสะดุดกดไม่ได้ระยะเต็ม (ได้ ${near2[3]} จาก 330 ซม.)`);

  r = await run('b', 900, { taps: 7, jumps: 3, events: [['j', 0, 9200]] });
  ok(!hitOf(r) && Number(r[4]) === 900 + 330, `รั้วเตี้ย กระโดดก่อนถึง → ผ่าน (${r[4]} ซม.)`);
  r = await run('c', 900, { taps: 7, jumps: 3, events: [['j', 0, 9990]] });
  ok(hitOf(r), 'กระโดดช้าเกินไป (หลังข้ามจุด) → ชน');
  // กระโดดไว้ในชุดก่อนหน้า (จำไว้ใน Redis): ยังลอยอยู่ตอนข้าม → ผ่าน, ลอยหมดแล้ว → ชน
  for (const [pid, jumpT, pass] of [['d1', 9990, true], ['d2', 9000, false]]) {
    await run(pid, 900, { taps: 0, events: [['j', 0, jumpT]] });
    r = await call(ob, pid, { nonce: 'n2', now: T0 + 1000, nowRace: 11000, taps: 10 }); // ข้ามราว 10333
    ok(pass ? !hitOf(r) : !!hitOf(r), `กระโดดไว้ชุดก่อนหน้าที่ ${jumpT} → ข้ามตอน ~10333 ${pass ? 'ยังลอยอยู่ → ผ่าน' : 'ลอยหมดแล้ว → ชน'}`);
  }

  r = await run('e', 2400, { taps: 7, jumps: 3, events: [['j', 0, 9200]] });
  ok(String(hitOf(r)).startsWith('2|high'), 'รั้วสูง กระโดดครั้งเดียว → ชน');
  r = await run('f', 2400, { taps: 7, jumps: 3, events: [['j', 0, 9100], ['j', 0, 9200]] });
  ok(!hitOf(r) && Number(r[4]) === 2400 + 330, 'รั้วสูง กระโดด 2 ครั้งติดกัน → ผ่าน');

  r = await run('g', 3900);
  ok(String(hitOf(r)).startsWith('3|wall') && Number(r[16]) === 0, 'กำแพง อยู่ลู่กลาง (ไม่โล่ง) → ชน');
  r = await run('h', 3900, { events: [['l', 1, 9050]] });
  ok(!hitOf(r) && Number(r[16]) === 1 && Number(r[4]) === 4200, 'กำแพง ย้ายไปลู่ขวา (โล่ง) ก่อนถึง → ผ่าน');
  r = await run('i', 3900, { taps: 7, jumps: 3, events: [['j', 0, 9200]] });
  ok(String(hitOf(r)).startsWith('3|wall'), 'กำแพง กระโดดไม่พ้น');
  r = await run('j', 3900, { events: [['l', 1, 9990]] });
  ok(hitOf(r), 'ย้ายลู่หลังข้ามกำแพงไปแล้ว → ชน');
  r = await run('k', 3900, { events: [['l', -1, 9050], ['l', -1, 9060]] });
  ok(Number(r[16]) === -1, 'เปลี่ยนลู่ทีละช่อง ถี่เกินไม่นับ (ลู่ = -1)');
  r = await run('l', 4900, { events: [['l', -1, 9000], ['l', 1, 9300], ['l', 1, 9700]] });
  ok(Number(r[16]) === 1 && !hitOf(r), `ย้ายซ้าย แล้วย้ายกลับ (ผ่านกำแพงโล่งลู่กลางตอนอยู่กลาง) ลู่ = ${r[16]}`);
  ok(await ob.hmGet(K('lanes'), ['h', 'k']).then((v) => v.join() === '1,-1'), 'บันทึกลู่ของผู้เล่นไว้ให้คนอื่นวาดเงา');

  r = await run('m', 100, { taps: 0 });
  ok(String(r[19]).startsWith('1:low:0:1000'), `ส่งสิ่งกีดขวางข้างหน้าให้ client (${r[19]})`);
  r = await run('n', 100, { events: [['x', 0, 9500]] }).then(() => 'x').catch(() => 'err');
  ok(r === 'x', 'event ชนิดแปลกถูกข้ามเฉย ๆ ใน Lua (API ตรวจก่อนถึงตรงนี้)');

  // --- ขวดพลัง ⚡: แตะแล้ว Power x2 นับจากเวลาที่แตะ (ชุด 9000–10000 แตะที่ 9400 → 40% ปกติ + 60% x2 = 300 × 1.6 = 480 ซม.)
  const pb = createMemoryStore();
  await pb.zAdd(K('bottles'), 9500, '1:power');
  await pb.zAdd(K('bottles'), 12000, '2:water');
  let pr = await call(pb, 'z', { nonce: 'z1', now: T0, taps: 10, events: [['c', 1, 9400]] });
  ok(String(pr[11]).startsWith('1|1|power|0') && Number(pr[4]) === 480, `แตะขวดพลัง → ระยะ ${pr[4]} ซม. (คาดไว้ 480) items=${pr[11]}`);
  ok(Number(pr[6]) > T0 && Number(pr[14]) === 200, `ได้ Power x2 (buffUntil ${pr[6] > T0 ? 'ตั้งแล้ว' : 'ไม่มี'}, ตัวคูณ ×${Number(pr[14]) / 100})`);
  ok(Number(await pb.get(K('buff:z'))) === Number(pr[6]), 'บัฟเก็บใน Redis key buff (หมดอายุเอง)');
  const pr2 = await call(pb, 'z', { nonce: 'z2', now: T0 + 1000, nowRace: 11000, taps: 10 });
  ok(Number(pr2[3]) === 600 && !pr2[11], `ชุดถัดไปยังอยู่ใน Power x2 (ได้ ${pr2[3]} ซม.)`);
  const pr3 = await call(pb, 'y', { nonce: 'y1', now: T0, taps: 10 });
  ok(Number(pr3[4]) === 300 && Number(pr3[6]) === 0, 'คนที่ไม่ได้แตะขวดพลังไม่ได้ x2');

  // --- วิ่งอัตโนมัติ: ไม่กดเลยก็วิ่งเบา ๆ (100 ซม./วินาที) ปุ่มวิ่งเพิ่มจากตรงนี้ ตัวคูณ Power ใช้กับทั้งหมด
  const au = createMemoryStore();
  let ar = await call(au, 'a', { nonce: 'a1', now: T0, autoCps: 100 }); // ไม่เคยส่ง → นับ 1 วินาที (sendEveryMs)
  ok(Number(ar[3]) === 100, `ไม่กดเลย วิ่งอัตโนมัติ 1 วินาที = ${ar[3]} ซม. (คาดไว้ 100)`);
  ar = await call(au, 'a', { nonce: 'a2', now: T0 + 1000, taps: 10, autoCps: 100 });
  ok(Number(ar[3]) === 400, `กดวิ่ง 10 ครั้ง + อัตโนมัติ = ${ar[3]} ซม. (คาดไว้ 400)`);
  ar = await call(au, 'a', { nonce: 'a3', now: T0 + 6000, autoCps: 100 });
  ok(Number(ar[3]) === 500, `ไม่ส่งนาน 5 วินาที (เครือข่ายสะดุด) ยังนับอัตโนมัติครบ = ${ar[3]} ซม.`);
  ar = await call(au, 'a', { nonce: 'a3b', now: T0 + 14000, autoCps: 100 });
  ok(Number(ar[3]) === 500, `ห่าง 8 วินาที นับไม่เกิน 5 ชุด (5 วินาที) = ${ar[3]} ซม.`);
  ar = await call(au, 'a', { nonce: 'a4', now: T0 + 15000, autoCps: 0 });
  ok(Number(ar[3]) === 0, 'ปิดวิ่งอัตโนมัติ (0) → ไม่กดไม่ขยับ');

  // --- รูปทรงสนาม (แสดงผลอย่างเดียว): ค่าต้องตรงกันทั้ง Server / เว็บ / DB
  const fs = require('fs');
  const path = require('path');
  const { race } = require('../services/shared/src');
  const cur = await import('../web/src/ar/curves.ts'); // Node ที่รันเทสต์ตัด type ได้ (dev เท่านั้น)
  const sqlShapes = [...fs.readFileSync(path.join(__dirname, '../db/schema.sql'), 'utf8').match(/shape IN \(([^)]*)\)/)[1].matchAll(/'(\w+)'/g)].map((m) => m[1]);
  ok(JSON.stringify(race.TRACK_SHAPES) === JSON.stringify(cur.TRACK_SHAPES) && JSON.stringify(sqlShapes) === JSON.stringify(race.TRACK_SHAPES),
    `รูปทรงสนามตรงกัน Server / เว็บ / schema.sql (${race.TRACK_SHAPES.join(',')})`);
  ok(race.TRACK_SHAPES[0] === 'straight' && cur.asShape('xx') === 'straight' && cur.asShape('oval') === 'oval' && !cur.isCurvy('straight') && cur.isCurvy('oval'),
    'ค่าไม่รู้จักถือเป็นทางตรง');
  const straight = cur.pathPoints('straight', 200, 100);
  ok(straight.every((p) => Math.abs(p.y) < 1e-9) && Math.abs(straight[100].x - 200) < 1e-6, 'ทางตรง: เส้นทางตรง ยาวเท่าสนาม');
  for (const sh of race.TRACK_SHAPES.filter((x) => x !== 'straight')) {
    const pts = cur.pathPoints(sh, 200, 240);
    const len = pts.slice(1).reduce((a, p, i) => a + Math.hypot(p.x - pts[i].x, p.y - pts[i].y), 0);
    ok(pts.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)) && Math.abs(len - 200) < 0.5
      && pts.some((p) => Math.abs(p.y) > 5), `${sh}: เส้นทางโค้งจริง ไม่มีค่าเพี้ยน ความยาว ${len.toFixed(1)} ม.`);
    ok(cur.curvatureAt(sh, 200, 1) === 0 && cur.curvatureAt(sh, 200, 199) === 0, `${sh}: จุดเริ่มและเส้นชัยเป็นทางตรง`);
  }
  const oval = cur.pathPoints('oval', 200, 240).at(-1);
  ok(Math.abs(oval.y) < 5, 'รูปไข่: วนกลับมาที่แนวเดียวกับจุดเริ่ม'); 

  console.log(failed ? `\n✗ ไม่ผ่าน ${failed} ข้อ` : '\n✓ ผ่านทั้งหมด');
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
