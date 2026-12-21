'use strict';
// Load test: จำลองผู้เล่น N คนแข่งวิ่งพร้อมกัน
//   node tests/load/raid-load.js [--players 300] [--seconds 60] [--base https://ar-run.x.com] [--bots 5]
// ไม่ใส่ --base = ยิงเข้า service ตรง ๆ (3021–3025)
// ตรวจ: latency, error, ระยะตรงกัน 3 แหล่ง (client รวม gainedCm = distanceCm ล่าสุดจาก Server = damage_logs), bot โดนจำกัด
// สนามยาวมากจนไม่มีใครถึงเส้นชัย (รอบไม่จบเองระหว่างทดสอบ) ⚠️ สร้างสนาม/รอบทดสอบใน DB ห้ามยิงใส่ DB ระหว่างมีงานจริง
require('@ar-raid/shared'); // โหลด .env (ADMIN_CODE / ADMIN_PASSWORD)
const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, arr) => (v.startsWith('--') ? [...a, [v.slice(2), arr[i + 1]]] : a), []));
const PLAYERS = Number(args.players || 300);
const SECONDS = Number(args.seconds || 60);
const BOTS = Number(args.bots || 5);
const BASE = args.base || '';
const PORT = { auth: 3021, boss: 3022, attack: 3023, 'raid-status': 3024, admin: 3025 }; // ตรงกับ infra/ecosystem.config.cjs
const url = (path) => {
  if (BASE) return BASE + path;
  const svc = path.split('?')[0].split('/')[2];
  return `http://127.0.0.1:${PORT[svc]}${path}`;
};

const lat = [];
const errors = {};
let requests = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(path, { token, body, method } = {}) {
  const t0 = performance.now();
  requests++;
  try {
    const res = await fetch(url(path), {
      method: method || (body ? 'POST' : 'GET'),
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    lat.push(performance.now() - t0);
    let json = {};
    try { json = text ? JSON.parse(text) : {}; } catch { /* nginx html */ }
    if (!res.ok) errors[`${res.status} ${json.error || ''}`] = (errors[`${res.status} ${json.error || ''}`] || 0) + 1;
    return { status: res.status, body: json };
  } catch (err) {
    errors[`network ${err.cause?.code || err.message}`] = (errors[`network ${err.cause?.code || err.message}`] || 0) + 1;
    return { status: 0, body: {} };
  }
}

const pct = (arr, p) => { const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]?.toFixed(1); };

const RUN = Date.now().toString(36);
const finalCm = new Map(); // ชื่อ → distanceCm ล่าสุดที่ Server ตอบ

async function player(i, deadline, stats, isBot) {
  const name = `Load ${RUN} ${i + 1}`;
  const login = await call('/api/auth/join', { body: { name, deviceKey: `load-device-${RUN}-${i + 1}-xxxxxxxx` } });
  if (login.status !== 200) return;
  const token = login.body.token;
  let s = await call('/api/attack/session', { token, body: {} });
  let nonce = s.body.nonce;
  const every = s.body.rules?.sendEveryMs || 1000; // รอบส่งที่ Server กำหนด
  const travel = s.body.rules?.bottleTravelMs || 3000;
  let bottles = s.body.bottles || [];
  let raceAt = { ms: s.body.raceMs || 0, at: Date.now() };
  const tried = new Set();
  let gained = 0;
  await sleep(Math.random() * every);
  while (Date.now() < deadline && nonce) {
    const sec = every / 1000;
    // คนจริง: แตะวิ่ง 5–8 ครั้ง/วินาที + กระโดด 0–2 ครั้ง/วินาที + เก็บขวดที่อยู่บนจอ (ส่วนใหญ่น้ำ บางทีกดพลาดโดนกับดัก)
    // bot: ส่ง 30 วิ่ง + 30 กระโดดทุก 100ms
    const taps = isBot ? 30 : Math.max(1, Math.round(sec * (5 + Math.random() * 3)));
    const jumps = isBot ? 30 : Math.round(sec * Math.random() * 2);
    const nowRace = raceAt.ms + (Date.now() - raceAt.at);
    const events = isBot ? [] : bottles
      .filter((b) => !tried.has(b.id) && nowRace >= b.t - travel && nowRace <= b.t && (b.type === 'water' ? Math.random() < 0.8 : Math.random() < 0.15))
      .slice(0, 3)
      .map((b) => { tried.add(b.id); return { type: 'collect', id: b.id, t: Math.round(nowRace) }; });
    const r = await call('/api/attack/tap', { token, body: { nonce, taps, jumps, events } });
    if (r.status === 200) {
      const acc = (r.body.accepted?.taps || 0) + (r.body.accepted?.jumps || 0);
      stats.sent += taps + jumps; stats.accepted += acc;
      stats.collected += (r.body.items || []).filter((it) => it.ok).length;
      stats.missed += (r.body.items || []).filter((it) => !it.ok).length;
      if (isBot) stats.botAccepted += acc;
      gained += r.body.gainedCm;
      finalCm.set(name, r.body.distanceCm);
      bottles = r.body.bottles || bottles;
      raceAt = { ms: r.body.raceMs, at: Date.now() };
      nonce = r.body.nonce;
    } else if (r.status === 409 && r.body.error === 'raid_not_active') {
      break;
    } else {
      await sleep(500);
      s = await call('/api/attack/session', { token, body: {} });
      nonce = s.body.nonce;
    }
    await sleep(isBot ? 100 : every);
  }
  stats.gained += gained;
}

async function main() {
  if (!process.env.ADMIN_CODE || !process.env.ADMIN_PASSWORD) throw new Error('ตั้ง ADMIN_CODE / ADMIN_PASSWORD ใน .env ก่อน');
  const admin = await call('/api/auth/login', { body: { employeeCode: process.env.ADMIN_CODE, password: process.env.ADMIN_PASSWORD } });
  const A = admin.body.token;
  if (!A) throw new Error(`admin login ไม่ผ่าน (${admin.status})`);
  await call('/api/admin/raid/stop', { token: A, body: {} });
  const track = await call('/api/admin/bosses', {
    token: A,
    body: { name: `Load Test ${PLAYERS}p`, trackM: 100000, timeLimitSec: SECONDS + 60, rewardText: 'load test' },
  });
  const raid = await call('/api/admin/raid/start', { token: A, body: { trackId: track.body.id } });
  if (!raid.body.raidId) throw new Error(`เริ่มรอบไม่ได้: ${JSON.stringify(raid.body)}`);
  console.log(`raid #${raid.body.raidId}: ${PLAYERS} ผู้เล่น (bot ${BOTS}) เป็นเวลา ${SECONDS}s → ${BASE || 'dev ports'}`);

  const stats = { sent: 0, accepted: 0, gained: 0, collected: 0, missed: 0, botAccepted: 0 };
  const deadline = Date.now() + SECONDS * 1000;
  const t0 = Date.now();
  const progress = setInterval(() => process.stdout.write(`\r  ${Math.round((Date.now() - t0) / 1000)}s  req=${requests}  p95=${pct(lat.slice(-2000), 95)}ms   `), 2000);
  await Promise.all(Array.from({ length: PLAYERS }, (_, i) => player(i, deadline, stats, i < BOTS)));
  clearInterval(progress);
  const elapsed = (Date.now() - t0) / 1000;

  await sleep(2500); // รอ attack-service flush damage_logs
  await call('/api/admin/raid/stop', { token: A, body: {} });
  await sleep(1500);
  const sum = await call(`/api/admin/raids/${raid.body.raidId}/summary`, { token: A });

  const serverCm = [...finalCm.values()].reduce((a, b) => a + b, 0);
  const logCm = Math.round((sum.body.ranking || []).reduce((a, p) => a + p.distanceM * 100, 0));
  console.log('\n\n=== ผล');
  console.log(`requests ${requests} ใน ${elapsed.toFixed(0)}s = ${(requests / elapsed).toFixed(0)} req/s`);
  console.log(`latency ms  p50 ${pct(lat, 50)}  p95 ${pct(lat, 95)}  p99 ${pct(lat, 99)}  max ${Math.max(...lat).toFixed(0)}`);
  console.log(`errors`, Object.keys(errors).length ? errors : 'ไม่มี');
  console.log(`กด ส่ง ${stats.sent} รับ ${stats.accepted}  (bot ${BOTS} ตัวถูกรับไป ${stats.botAccepted} ≈ ${(stats.botAccepted / Math.max(1, BOTS) / elapsed).toFixed(1)} ครั้ง/วินาที/ตัว)`);
  console.log(`ขวด: เก็บได้ ${stats.collected} | ไม่ผ่าน ${stats.missed}`);
  console.log(`ระยะ (cm): client รวม ${stats.gained} | Server ล่าสุด ${serverCm} | damage_logs ${logCm} | ผู้เล่น ${sum.body.totals?.players}`);
  const ok = stats.gained === serverCm && serverCm === logCm;
  console.log(ok ? '✓ ระยะตรงกันทั้ง 3 แหล่ง' : '✗ ระยะไม่ตรงกัน');
  console.log(`cheat flags: ${sum.body.cheat?.flags} (${sum.body.cheat?.flagged_players} คน)`);
  process.exit(ok ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
