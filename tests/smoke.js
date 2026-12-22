'use strict';
// Smoke test เกมแข่งวิ่งครบ flow: node tests/smoke.js [baseUrl]
// baseUrl ว่าง = เรียกแต่ละ service ตรง port (dev), ใส่ https://run.x.com = ผ่าน Nginx/Tunnel
// ⚠️ สร้างสนาม "Smoke Track" และรอบแข่งทดสอบใน DB ar_run ล้างด้วย npm run db:reset-game -- --yes
const WebSocket = require('ws');
const { config } = require('@ar-raid/shared'); // โหลด .env (ADMIN_CODE / ADMIN_PASSWORD) และกติกาให้ตรงกับ Server
const G = config.game; // ทดสอบผ่านโดเมนจริงต้องใช้ค่าเดียวกับบน VM
const TRACK_M = 30;
const BASE = process.argv[2] || '';
const url = (svc, port, path) => (BASE ? BASE + path : `http://127.0.0.1:${port}${path}`);
const P = { auth: 3021, boss: 3022, attack: 3023, status: 3024, admin: 3025 }; // ตรงกับ infra/ecosystem.config.cjs
const EFFECT = { water: 1, empty: -1, beer: -2 };
const mult = (level) => 1 + (level - G.powerStart) * G.powerStep;
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));

let fails = 0;
const ok = (cond, msg) => { console.log(`${cond ? '✓' : '✗'} ${msg}`); if (!cond) fails++; };

let rateLimited = 0;
async function call(svc, path, { method = 'GET', token, body } = {}) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url(svc, P[svc], path), {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    // ผ่านโดเมนจริง Nginx จำกัด /api/attack ต่อ token (3 ครั้ง/วินาที) smoke ยิงถี่กว่าผู้เล่นจริง จึงรอแล้วลองใหม่
    // (429 จาก Nginx ไม่ถึง Server: nonce ยังไม่ถูกใช้ ส่งซ้ำได้)
    if (res.status === 429 && attempt < 20) { rateLimited++; await sleep(400); continue; }
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = { error: `non_json_${res.status}` }; }
    return { status: res.status, body: json };
  }
}

async function main() {
  const adminCode = process.env.ADMIN_CODE;
  const adminPass = process.env.ADMIN_PASSWORD;
  if (!adminCode || !adminPass) throw new Error('ตั้ง ADMIN_CODE / ADMIN_PASSWORD ใน .env ก่อน');

  // --- auth (เหมือนเกมเดิม)
  let r = await call('auth', '/api/auth/login', { method: 'POST', body: { employeeCode: adminCode } });
  ok(r.status === 401 && r.body.error === 'password_required', 'admin ต้องใส่รหัสผ่าน');
  r = await call('auth', '/api/auth/login', { method: 'POST', body: { employeeCode: adminCode, password: adminPass } });
  ok(r.status === 200, 'admin login');
  const admin = r.body.token;
  const run = Date.now().toString(36);
  const dev = (n) => `smoke-device-${run}-${n}`.padEnd(20, 'x');
  const join = async (name, device, avatar) => (await call('auth', '/api/auth/join', { method: 'POST', body: { name, deviceKey: device, avatar } }));
  const login = async (n) => (await join(`Smoke P${n} ${run}`, dev(n))).body.token;
  r = await join(`Smoke P1 ${run}`, dev(1));
  ok(r.status === 200 && r.body.user.role === 'player' && r.body.user.id >= 1000000, 'ผู้เล่นเข้าด้วยชื่อ');
  const p1 = r.body.token;
  const p1Id = r.body.user.id;
  r = await join(`  smoke p1 ${run.toUpperCase()}  `, dev(9));
  ok(r.status === 409 && r.body.error === 'name_taken', 'ชื่อซ้ำกับคนอื่น (ไม่สนตัวพิมพ์/ช่องว่าง) เข้าไม่ได้');
  r = await join('<script>', dev(3));
  ok(r.status === 400, 'ชื่อมีสัญลักษณ์แปลกไม่ได้');
  ok((await call('auth', '/api/auth/me', { token: p1 })).body.user?.avatar === '0-0-0', 'ไม่เลือกตัวละคร = ค่าเริ่มต้น');
  r = await join(`Smoke P2 ${run}`, dev(2), '9-9-9');
  ok(r.status === 400 && r.body.error === 'invalid_avatar', 'ตัวละครผิดรูปแบบเข้าไม่ได้');
  r = await call('admin', '/api/admin/bosses', { token: p1 });
  ok(r.status === 403, 'player เข้า admin ไม่ได้');

  // --- สนามทดสอบ
  await call('admin', '/api/admin/raid/stop', { method: 'POST', token: admin });
  r = await call('admin', '/api/admin/bosses', { method: 'POST', token: admin, body: { name: 'Smoke Track', trackM: 5, timeLimitSec: 120 } });
  ok(r.status === 400, 'สนามสั้นกว่า 10 ม. ไม่ได้');
  r = await call('admin', '/api/admin/bosses', { method: 'POST', token: admin, body: { name: 'Smoke Track', trackM: TRACK_M, timeLimitSec: 120, rewardText: 'test' } });
  ok(r.status === 201 && r.body.trackM === TRACK_M, `สร้างสนาม ${TRACK_M} ม.`);
  const trackId = r.body.id;
  r = await call('attack', '/api/attack/session', { method: 'POST', token: p1 });
  ok(r.status === 409 && r.body.error === 'raid_not_active', 'วิ่งไม่ได้ก่อนเริ่มรอบ');

  // --- WS จอทีวี
  const events = [];
  const wsBase = BASE ? BASE.replace(/^http/, 'ws') : `ws://127.0.0.1:${P.status}`;
  const ws = new WebSocket(`${wsBase}/api/raid-status/ws?key=${encodeURIComponent(process.env.TV_DISPLAY_KEY || '')}`);
  ws.on('message', (m) => events.push(JSON.parse(m)));
  await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });
  const lastSnap = () => events.filter((e) => e.type === 'snapshot').at(-1);

  r = await call('admin', '/api/admin/raid/start', { method: 'POST', token: admin, body: { trackId } });
  ok(r.status === 201 && r.body.trackM === TRACK_M && r.body.durationMs === 120000, 'เริ่มรอบแข่ง');
  const raidId = r.body.raidId;
  r = await call('admin', '/api/admin/raid/start', { method: 'POST', token: admin, body: { trackId } });
  ok(r.status === 409, 'เริ่มซ้อนไม่ได้');

  // --- session
  r = await call('attack', '/api/attack/session', { method: 'POST', token: p1 });
  ok(r.status === 200 && r.body.nonce && r.body.state.power === G.powerStart && r.body.state.distanceCm === 0, `เปิด session: Power ${r.body.state?.power}, ระยะ 0`);
  ok(r.body.rules?.tapCm === G.tapCm && r.body.rules.jumpCm === G.jumpCm && r.body.rules.bottleEffect?.beer === -2, 'session ส่งกติกาของรอบมาให้');
  ok(Array.isArray(r.body.bottles) && r.body.bottles.every((b) => b.t - G.bottleTravelMs <= r.body.raceMs + G.bottleLookaheadMs), `ได้ขวดเฉพาะช่วงข้างหน้า (${r.body.bottles?.length} ใบ) ไม่ใช่ทั้งรอบ`);
  let nonce = r.body.nonce;

  // --- ปุ่มวิ่ง / ปุ่มกระโดด
  r = await call('attack', '/api/attack/tap', { method: 'POST', token: p1, body: { nonce, taps: 5 } });
  ok(r.status === 200 && r.body.gainedCm === 5 * G.tapCm && r.body.distanceCm === 5 * G.tapCm, `วิ่ง 5 ครั้ง = ${r.body.gainedCm} ซม.`);
  const used = nonce; nonce = r.body.nonce;
  r = await call('attack', '/api/attack/tap', { method: 'POST', token: p1, body: { nonce: used, taps: 5 } });
  ok(r.status === 409 && r.body.error === 'bad_nonce', 'nonce ใช้ซ้ำไม่ได้');
  r = await call('attack', '/api/attack/session', { method: 'POST', token: p1 });
  nonce = r.body.nonce;
  r = await call('attack', '/api/attack/tap', { method: 'POST', token: p1, body: { nonce, taps: 2, jumps: 2 } });
  ok(r.status === 200 && r.body.gainedCm === 2 * G.tapCm + 2 * G.jumpCm, `วิ่ง 2 + กระโดดรัว 2 = ${r.body.gainedCm} ซม. (กระโดดได้ระยะเพิ่ม)`);
  nonce = r.body.nonce;
  await sleep(1000);
  r = await call('attack', '/api/attack/tap', { method: 'POST', token: p1, body: { nonce, taps: 500, jumps: 499 } });
  const acc = (r.body.accepted?.taps || 0) + (r.body.accepted?.jumps || 0);
  ok(r.status === 200 && acc <= G.maxTapsPerSec + 1, `bot ส่ง 999 ครั้ง (สองปุ่มรวมกัน) → รับแค่ ${acc}`);
  nonce = r.body.nonce;
  await sleep(1000);
  r = await call('attack', '/api/attack/tap', { method: 'POST', token: p1, body: { nonce, taps: 0, jumps: 10 } });
  ok(r.status === 200 && r.body.accepted.jumps <= G.maxJumpsPerSec + 1 && r.body.accepted.taps >= 10 - G.maxJumpsPerSec - 2,
    `กดแต่กระโดด 10 ครั้ง/วิ → กระโดด ${r.body.accepted?.jumps} (เพดาน ${G.maxJumpsPerSec}/วิ) ส่วนเกินนับเป็นวิ่ง ${r.body.accepted?.taps}`);
  nonce = r.body.nonce;
  r = await call('attack', '/api/attack/tap', { method: 'POST', token: p1, body: { nonce, taps: 0, events: [{ type: 'collect', id: 9998, t: 5000 }, { type: 'collect', id: 9999, t: 100 }] } });
  ok(r.status === 200, 'event ที่เวลาย้อนกลับ ไม่ทำให้ระบบพัง (ถูก flag)');
  nonce = r.body.nonce;
  r = await call('attack', '/api/attack/tap', { method: 'POST', token: p1, body: { nonce, taps: 1, events: [{ type: 'hack' }] } });
  ok(r.status === 400, 'event ชนิดแปลกถูกปฏิเสธ');
  r = await call('attack', '/api/attack/session', { method: 'POST', token: p1 });
  nonce = r.body.nonce;

  // --- ขวด: รอจนขวดใบแรกโผล่บนจอ แล้วแตะ
  let bottles = r.body.bottles;
  let raceAt = (resp) => resp.body.raceMs + (Date.now() - resp.body.serverNow); // นาฬิกาแข่งโดยประมาณฝั่ง client
  const sess = r;
  const first = bottles.find((b) => b.t > raceAt(sess) + 600); // ขวดที่ยังไม่ผ่านตัวนักวิ่ง
  ok(!!first, `มีขวดใบแรก (${first?.type} ที่ ${first?.t} ms)`);
  const waitMs = first.t - G.bottleTravelMs - raceAt(sess) + 300;
  if (waitMs > 0) await sleep(waitMs);
  r = await call('attack', '/api/attack/tap', { method: 'POST', token: p1, body: { nonce, taps: 0, events: [{ type: 'collect', id: 9999, t: raceAt(sess) }] } });
  ok(r.status === 200 && r.body.items[0]?.reason === 'unknown', 'แตะขวดที่ไม่มีอยู่จริง ไม่มีผล');
  nonce = r.body.nonce;
  const expectPower = Math.max(0, Math.min(G.powerMax, G.powerStart + EFFECT[first.type]));
  r = await call('attack', '/api/attack/tap', { method: 'POST', token: p1, body: { nonce, taps: 0, events: [{ type: 'collect', id: first.id, t: raceAt(sess) }] } });
  ok(r.status === 200 && r.body.items[0]?.ok && r.body.items[0].type === first.type && r.body.power === expectPower,
    `แตะขวด${first.type === 'water' ? 'น้ำ' : first.type === 'empty' ? 'เปล่า' : 'เบียร์'} → Power ${G.powerStart} → ${r.body.power} (คาดไว้ ${expectPower})`);
  nonce = r.body.nonce;
  bottles = r.body.bottles;
  r = await call('attack', '/api/attack/tap', { method: 'POST', token: p1, body: { nonce, taps: 0, events: [{ type: 'collect', id: first.id, t: raceAt(sess) }] } });
  ok(r.status === 200 && r.body.items[0]?.reason === 'duplicate' && r.body.power === expectPower, 'แตะขวดเดิมซ้ำไม่ได้ผลซ้ำ');
  nonce = r.body.nonce;
  const future = r.body.bottles.find((b) => b.t - G.bottleTravelMs > raceAt(sess) + G.bottleToleranceMs + 500);
  if (future) {
    r = await call('attack', '/api/attack/tap', { method: 'POST', token: p1, body: { nonce, taps: 0, events: [{ type: 'collect', id: future.id, t: future.t }] } });
    ok(r.status === 200 && r.body.items[0]?.reason === 'not_visible', 'แตะขวดที่ยังไม่โผล่บนจอไม่ได้ (บอทอ่านตารางล่วงหน้า)');
    nonce = r.body.nonce;
  } else {
    console.log('- ข้ามทดสอบขวดที่ยังไม่โผล่ (ช่วงนี้ไม่มีขวดถัดไปในตาราง)');
  }
  await sleep(700);
  r = await call('attack', '/api/attack/tap', { method: 'POST', token: p1, body: { nonce, taps: 5 } });
  const want = Math.round(5 * G.tapCm * mult(expectPower));
  ok(r.status === 200 && r.body.gainedCm === want, `Power ${expectPower} → วิ่ง 5 ครั้ง = ${r.body.gainedCm} ซม. (คาดไว้ ${want}, x${r.body.mult})`);
  nonce = r.body.nonce;

  // --- ควิซ → Power x2
  const { body: quizzes } = await call('admin', '/api/admin/quizzes', { token: admin });
  ok(quizzes.filter((x) => x.isActive && x.skill === 'power').length >= 30, `ควิซชาร์จ Power x2 อย่างน้อย 30 ข้อ (${quizzes.length})`);
  r = await call('attack', '/api/attack/skill', { method: 'POST', token: p1, body: { nonce, skill: 'power' } });
  ok(r.status === 403 && r.body.error === 'no_charge', 'ใช้ Power x2 โดยไม่ชาร์จไม่ได้');
  nonce = r.body.nonce;
  r = await call('attack', '/api/attack/skill', { method: 'POST', token: p1, body: { nonce, skill: 'ultimate' } });
  ok(r.status === 400, 'สกิลของเกมเดิมใช้ไม่ได้แล้ว');
  r = await call('attack', '/api/attack/session', { method: 'POST', token: p1 });
  nonce = r.body.nonce;
  r = await call('boss', '/api/boss/quiz?skill=nope', { token: p1 });
  ok(r.status === 400, 'ขอควิซของสกิลที่ไม่มีไม่ได้');
  const q = await call('boss', '/api/boss/quiz?skill=power', { token: p1 });
  ok(q.status === 200 && q.body.skill === 'power' && !('answerIndex' in q.body), 'ได้ควิซ (ไม่มีเฉลยติดมา)');
  r = await call('boss', '/api/boss/quiz', { token: p1 });
  ok(r.status === 429, 'ควิซติด cooldown');
  const ans = quizzes.find((x) => x.id === q.body.quizId).answerIndex;
  r = await call('boss', '/api/boss/quiz/answer', { method: 'POST', token: p1, body: { quizId: q.body.quizId, answerIndex: ans } });
  ok(r.status === 200 && r.body.correct && r.body.charged && r.body.skill === 'power', 'ตอบถูก → ชาร์จ Power x2');
  r = await call('attack', '/api/attack/skill', { method: 'POST', token: p1, body: { nonce, skill: 'power' } });
  ok(r.status === 200 && r.body.mult === G.powerX2Mult && r.body.buffUntil > Date.now(), `ใช้ Power x${r.body.mult} นาน ${Math.round((r.body.buffUntil - Date.now()) / 1000)} วิ`);
  nonce = r.body.nonce;
  await sleep(700);
  r = await call('attack', '/api/attack/tap', { method: 'POST', token: p1, body: { nonce, taps: 5 } });
  const want2 = Math.round(5 * G.tapCm * Math.min(G.maxSpeedMult, mult(expectPower) * G.powerX2Mult));
  ok(r.status === 200 && r.body.gainedCm === want2 && r.body.buffUntil > Date.now(), `วิ่ง 5 ครั้งตอน Power x2 = ${r.body.gainedCm} ซม. (คาดไว้ ${want2})`);
  nonce = r.body.nonce;
  r = await join(`Smoke P2 ${run}`, dev(2), '2-5-3');
  ok(r.status === 200 && r.body.user.avatar === '2-5-3', 'เลือกตัวละครตอนเข้าเล่น');
  const p2 = r.body.token;
  const p2Id = r.body.user.id;
  let s2 = await call('attack', '/api/attack/session', { method: 'POST', token: p2 });
  let n2 = s2.body.nonce;
  r = await call('attack', '/api/attack/tap', { method: 'POST', token: p2, body: { nonce: n2, taps: 5 } });
  ok(r.status === 200 && r.body.gainedCm === 5 * G.tapCm && r.body.rank === 2, `Power x2 ไม่ส่งผลกับคนอื่น และคนที่ 2 อยู่อันดับ ${r.body.rank}`);
  const near1 = r.body.nearby?.find((x) => x.id === p1Id);
  ok(near1 && near1.avatar === '0-0-0' && near1.name === `Smoke P1 ${run}` && near1.distanceCm > r.body.distanceCm
    && !r.body.nearby.some((x) => x.id === p2Id), 'tap ส่งนักวิ่งที่อยู่ใกล้ (ระยะ ตัวละคร ชื่อ) ไม่รวมตัวเอง');
  n2 = r.body.nonce;
  // Power x2 หมดอายุเอง (TTL ใน Redis)
  await sleep(G.powerX2Sec * 1000 + 300);
  r = await call('attack', '/api/attack/tap', { method: 'POST', token: p1, body: { nonce, taps: 3 } });
  ok(r.status === 200 && r.body.buffUntil === 0 && r.body.mult === mult(expectPower), `Power x2 หมดอายุหลัง ${G.powerX2Sec} วิ (กลับเป็น x${r.body.mult})`);
  nonce = r.body.nonce;

  // --- หยุดชั่วคราว / ดำเนินการต่อ (นาฬิกาแข่งต้องหยุด)
  r = await call('admin', '/api/admin/raid/pause', { method: 'POST', token: admin });
  ok(r.status === 200, 'หยุดชั่วคราว');
  await sleep(700);
  const paused = lastSnap();
  ok(paused?.status === 'paused' && paused.remainingMs > 0, `snapshot status=paused เหลือ ${paused?.remainingMs} ms`);
  r = await call('attack', '/api/attack/tap', { method: 'POST', token: p1, body: { nonce, taps: 3 } });
  ok(r.status === 409 && r.body.error === 'raid_not_active' && r.body.status === 'paused', 'วิ่งไม่ได้ระหว่างหยุดชั่วคราว');
  await sleep(1000);
  ok(lastSnap()?.raceMs === paused.raceMs && lastSnap()?.remainingMs === paused.remainingMs, 'ระหว่างหยุด นาฬิกาแข่งไม่เดิน');
  r = await call('admin', '/api/admin/raid/resume', { method: 'POST', token: admin });
  ok(r.status === 200, 'ดำเนินการต่อ');
  await sleep(600);
  ok(events.some((e) => e.type === 'raid_pause') && events.some((e) => e.type === 'raid_resume'), 'TV ได้ event pause/resume');

  // --- วิ่งจนถึงเส้นชัย
  const runToFinish = async (token, tokenNonce, label) => {
    let n = tokenNonce; let last;
    for (let i = 0; i < 40; i++) {
      await sleep(1000);
      last = await call('attack', '/api/attack/tap', { method: 'POST', token, body: { nonce: n, taps: 6, jumps: 4 } });
      if (last.status !== 200) break;
      n = last.body.nonce;
      if (last.body.finishMs !== null) break;
    }
    ok(last?.status === 200 && last.body.finishMs > 0 && last.body.distanceCm === TRACK_M * 100, `${label} ถึงเส้นชัย อันดับ ${last?.body.rank} เวลา ${last?.body.finishMs} ms (ระยะไม่เกินสนาม)`);
    return { n, last };
  };
  r = await call('attack', '/api/attack/session', { method: 'POST', token: p1 });
  let f1 = await runToFinish(p1, r.body.nonce, 'P1');
  ok(f1.last.body.rank === 1, 'คนแรกที่ถึงได้อันดับ 1');
  r = await call('attack', '/api/attack/tap', { method: 'POST', token: p1, body: { nonce: f1.n, taps: 5 } });
  ok(r.status === 200 && r.body.gainedCm === 0 && r.body.rank === 1, 'ถึงเส้นชัยแล้วไม่ได้ระยะเพิ่ม อันดับคงที่');
  s2 = await call('attack', '/api/attack/session', { method: 'POST', token: p2 });
  const f2 = await runToFinish(p2, s2.body.nonce, 'P2');
  ok(f2.last.body.rank === 2 && f2.last.body.finishMs > f1.last.body.finishMs, 'คนที่สองที่ถึงได้อันดับ 2');
  const p3 = await login(3);
  const s3 = await call('attack', '/api/attack/session', { method: 'POST', token: p3 });
  r = await call('attack', '/api/attack/tap', { method: 'POST', token: p3, body: { nonce: s3.body.nonce, taps: 3 } });
  ok(r.status === 200 && r.body.rank === 3, `คนที่ยังวิ่งอยู่ต่อท้ายคนที่ถึงแล้ว (อันดับ ${r.body.rank})`);

  await sleep(800);
  const snap = lastSnap();
  ok(snap?.top[0]?.empId === p1Id && snap.top[0].finishMs > 0 && snap.top[1].finishMs > 0 && snap.top[2].finishMs === null,
    'snapshot จอทีวี: Top เรียงคนถึงเส้นชัยก่อน แล้วตามด้วยระยะ');
  ok(snap?.top.some((t) => t.avatar === '2-5-3') && snap.top.every((t) => /^\d-\d-\d$/.test(t.avatar)), 'snapshot จอทีวีมีตัวละครของทุกคน');
  ok(snap?.players === 3 && snap.finishers === 2 && snap.spread.reduce((a, b) => a + b, 0) === 3 && snap.spread.at(-1) === 2,
    `snapshot: ${snap?.players} คน, ถึงแล้ว ${snap?.finishers}, กระจาย [${snap?.spread}]`);
  ok(events.filter((e) => e.type === 'finish').map((e) => e.rank).join() === '1,2', 'TV ได้ event finish ตามลำดับ');
  ok(events.some((e) => e.type === 'power_x2' && e.empId === p1Id), 'TV ได้ event power_x2');
  ok(snap?.top?.every((t) => Number.isInteger(t.power)), `snapshot Top 10 มี Power Level (${snap?.top?.map((t) => t.power)})`);

  // --- สิ้นสุดรอบ + สรุปผล
  r = await call('admin', '/api/admin/raid/stop', { method: 'POST', token: admin });
  ok(r.status === 200, 'สิ้นสุดรอบ');
  await sleep(1500);
  const end = events.find((e) => e.type === 'race_end');
  ok(end?.status === 'stopped' && end.podium?.length === 3 && end.podium[0].id === p1Id, `TV ได้ race_end พร้อมโพเดียม (${end?.podium?.map((x) => x.name).join(', ')})`);
  r = await call('attack', '/api/attack/session', { method: 'POST', token: p1 });
  ok(r.status === 409, 'วิ่งต่อหลังจบรอบไม่ได้');
  r = await call('admin', `/api/admin/raids/${raidId}/summary`, { token: admin });
  const top = r.body.ranking?.[0];
  ok(r.status === 200 && r.body.raid.status === 'stopped' && r.body.totals.players === 3 && r.body.totals.finishers === 2,
    `สรุปผล: ${r.body.raid?.status}, ${r.body.totals?.players} คน, ถึงเส้นชัย ${r.body.totals?.finishers}`);
  ok(top?.name === `Smoke P1 ${run}` && top.distanceM === TRACK_M && top.finishMs > 0 && top.jumps > 0 && top.powerX2 === 1
    && top.water + top.empty + top.beer === 1, `อันดับ 1 ในสรุป: ${top?.name} ${top?.distanceM} ม. ขวด ${top?.water}/${top?.empty}/${top?.beer}`);
  ok(r.body.cheat.flags >= 2, `บันทึก cheat flag (${r.body.cheat.flags}: bot + nonce ซ้ำ + สกิลไม่ชาร์จ)`);
  r = await call('admin', `/api/admin/raids/${raidId}/flags`, { token: admin });
  const reasons = new Set(r.body.map((f) => f.reason));
  ok(['tap_rate_exceeded', 'bad_nonce', 't_backwards', 'skill_without_charge'].every((x) => reasons.has(x)), `รายการต้องสงสัย: ${[...reasons].join(', ')}`);
  ws.close();

  // --- เริ่มรอบใหม่: ระยะ/Power เริ่มใหม่ | สิ้นสุดขณะหยุดชั่วคราว
  r = await call('admin', '/api/admin/raid/start', { method: 'POST', token: admin, body: { trackId } });
  ok(r.status === 201 && r.body.raidId !== raidId, 'เริ่มรอบใหม่หลังจบ');
  const raid2 = r.body.raidId;
  r = await call('attack', '/api/attack/session', { method: 'POST', token: p1 });
  ok(r.status === 200 && r.body.state.distanceCm === 0 && r.body.state.power === G.powerStart && r.body.state.finishMs === null, 'รอบใหม่ ระยะและ Power เริ่มใหม่');
  await call('admin', '/api/admin/raid/pause', { method: 'POST', token: admin });
  r = await call('admin', '/api/admin/raid/stop', { method: 'POST', token: admin });
  ok(r.status === 200, 'สิ้นสุดได้ขณะหยุดชั่วคราว');
  r = await call('admin', `/api/admin/raids/${raid2}/summary`, { token: admin });
  ok(r.body.raid?.status === 'stopped', `รอบที่สิ้นสุดบันทึกเป็น stopped (${r.body.raid?.status})`);
  r = await call('admin', '/api/admin/raid/resume', { method: 'POST', token: admin });
  ok(r.status === 409, 'ดำเนินการต่อรอบที่สิ้นสุดแล้วไม่ได้');

  // --- รอบที่ 3: ถึงเส้นชัยครบ FINISHERS_TO_END คน → จบรอบเอง (finished)
  r = await call('admin', '/api/admin/raid/start', { method: 'POST', token: admin, body: { trackId } });
  const raid3 = r.body.raidId;
  const ws3 = new WebSocket(`${wsBase}/api/raid-status/ws?key=${encodeURIComponent(process.env.TV_DISPLAY_KEY || '')}`);
  const ev3 = [];
  ws3.on('message', (m) => ev3.push(JSON.parse(m)));
  const racers = [];
  for (let i = 0; i < G.finishersToEnd + 1; i++) racers.push(await login(100 + i));
  const results = await Promise.all(racers.slice(0, G.finishersToEnd).map(async (tk) => {
    let n = (await call('attack', '/api/attack/session', { method: 'POST', token: tk })).body.nonce;
    let last;
    for (let i = 0; i < 40 && n; i++) {
      await sleep(1000);
      last = await call('attack', '/api/attack/tap', { method: 'POST', token: tk, body: { nonce: n, taps: 7, jumps: 3 } });
      if (last.status !== 200 || last.body.finished) break;
      n = last.body.nonce;
    }
    return last;
  }));
  ok(results.every((x) => x?.status === 200 && x.body.finished), `${G.finishersToEnd} คนถึงเส้นชัย`);
  ok(results.filter((x) => x.body.nonce === null).length === 1, 'คนที่ทำให้ครบได้ nonce = null (รอบจบ)');
  await sleep(800);
  const end3 = ev3.find((e) => e.type === 'race_end');
  ok(end3?.status === 'finished' && end3.raidId === raid3 && end3.podium.length === 3, `ครบ ${G.finishersToEnd} คน → race_end (finished) อัตโนมัติ`);
  r = await call('attack', '/api/attack/session', { method: 'POST', token: racers.at(-1) });
  ok(r.status === 409 && r.body.status === 'finished', 'คนที่มาหลังรอบจบ เข้าวิ่งไม่ได้');
  r = await call('admin', `/api/admin/raids/${raid3}/summary`, { token: admin });
  const times = r.body.ranking.map((x) => x.finishMs);
  ok(r.body.raid.status === 'finished' && r.body.totals.finishers === G.finishersToEnd && times.every((t, i) => i === 0 || t >= times[i - 1]),
    'สรุปผลรอบ 3 เรียงตามเวลาถึงเส้นชัย');
  ws3.close();

  if (rateLimited) console.log(`(ผ่าน Nginx: รอ rate limit 429 ไป ${rateLimited} ครั้ง)`);
  console.log(fails ? `\n${fails} รายการไม่ผ่าน` : '\nผ่านทั้งหมด');
  process.exit(fails ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(1); });
