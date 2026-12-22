'use strict';
// กติกาแข่งวิ่งที่ใช้ร่วมกันหลาย service: นาฬิกาของรอบ, ตารางขวด, ตัวคูณความเร็ว, อันดับ (Blueprint ข้อ 1 และ 4)
const crypto = require('node:crypto');
const { config } = require('./config');
const { getStore } = require('./store');
const K = require('./keys');
const { normalizeAvatar } = require('./avatar');

const G = config.game;
const BOTTLE_TYPES = ['water', 'empty', 'beer', 'power'];
// ผลของการแตะขวดต่อ Power Level: น้ำ +1, ขวดเปล่า -1, เบียร์ -2 (โจทย์ข้อ 5–6)
// ขวดพลัง ⚡ ไม่เปลี่ยน Power Level แต่ให้ Power x2 (Lua ตั้งบัฟเอง)
const BOTTLE_EFFECT = { water: 1, empty: -1, beer: -2, power: 0 };

// เวลาแข่งที่ผ่านไป (ms) ไม่นับช่วงหยุดชั่วคราว: ใช้วัดเวลาของขวดและเวลาถึงเส้นชัย
function raceMs(raid, now = Date.now()) {
  if (!raid) return 0;
  // หยุดชั่วคราว/จบแล้ว: นาฬิกาหยุดที่ remainingMs ที่บันทึกไว้
  const left = raid.status === 'running' ? raid.endsAt - now : raid.remainingMs || 0;
  return Math.min(raid.durationMs, Math.max(0, raid.durationMs - left));
}

// สุ่มตารางขวดของทั้งรอบครั้งเดียวตอนเริ่ม: ทุกคนเจอขวดชุดเดียวกันในเวลาเดียวกัน (แฟร์)
// t = เวลาแข่ง (ms) ที่ขวดไหลมาถึงตัวนักวิ่ง ขวดเริ่มเห็นบนจอตั้งแต่ t - BOTTLE_TRAVEL_MS
function generateBottles(durationMs, gapMs = G.bottleGapMs) {
  const mix = G.bottleMix;
  const total = mix.reduce((a, b) => a + b, 0);
  const pickType = () => {
    let r = crypto.randomInt(total);
    for (let i = 0; i < mix.length; i++) { if (r < mix[i]) return BOTTLE_TYPES[i]; r -= mix[i]; }
    return BOTTLE_TYPES[0];
  };
  const out = [];
  // ขวดแรกมาหลังเริ่ม ~3 วินาที ระยะห่างสุ่ม 60–140% ของค่าเฉลี่ย ไม่ให้เดาจังหวะได้
  let t = G.bottleTravelMs + 1000;
  while (t < durationMs - 500) {
    out.push({ id: out.length + 1, type: pickType(), t });
    t += Math.round(gapMs * (0.6 + crypto.randomInt(81) / 100));
  }
  return out;
}

// เก็บตารางขวดเป็น ZSET (member "id:type", คะแนน = tHit) ให้ Lua ค้นหาขวดตามช่วงเวลาได้เร็ว
// ลบของเดิมก่อน กันขวดค้างจากรอบเลขเดียวกัน (เช่น Redis ยังมี key ของรอบเก่าอยู่)
const saveBottles = (raidId, bottles, ttlSec) => getStore().del(K.bottles(raidId)).then(() => getStore().zAddMany(K.bottles(raidId), bottles.map((b) => ({ member: `${b.id}:${b.type}`, score: b.t }))))
  .then(() => getStore().expire(K.bottles(raidId), ttlSec));
const parseBottle = (member, t) => {
  const [id, type] = String(member).split(':');
  return { id: Number(id), type, t: Number(t) };
};

// สุ่มตารางสิ่งกีดขวางของทั้งรอบครั้งเดียวตอนเริ่ม (ทุกคนเจอชุดเดียวกัน) วางตาม "ระยะบนสนาม" ไม่ใช่ตามเวลา
// type: low (กระโดด 1 ครั้ง) / high (กระโดด 2 ครั้ง) / wall (ต้องอยู่ลู่ที่โล่ง) lane = ลู่ที่โล่งของกำแพง (-1, 0, 1) รั้วเตี้ย/สูงขวางทั้งลู่ ใช้ 0
const OBSTACLE_TYPES = ['low', 'high', 'wall'];
function generateObstacles(trackM, gapM = G.obstacleGapM) {
  if (!(gapM > 0)) return [];
  const mix = G.obstacleMix;
  const total = mix.reduce((a, b) => a + b, 0);
  const out = [];
  let m = G.obstacleFirstM;
  while (m < trackM - G.obstacleEndClearM) {
    let r = crypto.randomInt(total);
    let type = OBSTACLE_TYPES[0];
    for (let i = 0; i < mix.length; i++) { if (r < mix[i]) { type = OBSTACLE_TYPES[i]; break; } r -= mix[i]; }
    out.push({ id: out.length + 1, type, lane: type === 'wall' ? crypto.randomInt(3) - 1 : 0, cm: Math.round(m * 100) });
    m += gapM * (0.7 + crypto.randomInt(61) / 100); // ห่าง 70–130% ของค่าเฉลี่ย
  }
  return out;
}
const saveObstacles = (raidId, list, ttlSec) => getStore().del(K.obstacles(raidId)).then(() => getStore().zAddMany(K.obstacles(raidId), list.map((o) => ({ member: `${o.id}:${o.type}:${o.lane}`, score: o.cm }))))
  .then(() => getStore().expire(K.obstacles(raidId), ttlSec));
const parseObstacle = (member, cm) => {
  const [id, type, lane] = String(member).split(':');
  return { id: Number(id), type, lane: Number(lane), cm: Number(cm) };
};
// สิ่งกีดขวางที่ client ควรเห็น: ที่เพิ่งผ่านไป + ข้างหน้าไกลสุด OBSTACLE_LOOKAHEAD_M
async function obstacleWindow(raidId, distanceCm) {
  const rows = await getStore().zRangeByScore(K.obstacles(raidId), Math.floor(distanceCm - 500), Math.floor(distanceCm + G.obstacleLookaheadM * 100));
  return rows.map((r) => parseObstacle(r.member, r.score));
}

// ขวดที่ client ควรเห็นตอนนี้ + ล่วงหน้า BOTTLE_LOOKAHEAD_MS (ไม่ส่งทั้งรอบ กันบอทอ่านล่วงหน้า)
async function bottleWindow(raidId, nowRaceMs) {
  const rows = await getStore().zRangeByScore(K.bottles(raidId), Math.floor(nowRaceMs - 500), Math.floor(nowRaceMs + G.bottleTravelMs + G.bottleLookaheadMs));
  return rows.map((r) => parseBottle(r.member, r.score));
}

// อันดับรวม: คนที่ถึงเส้นชัยแล้วเรียงตามเวลา ตามด้วยคนที่ยังวิ่งเรียงตามระยะ
async function standings(raidId, n) {
  const store = getStore();
  const finishers = await store.zRangeAsc(K.finish(raidId), 0, n - 1);
  let runners = [];
  if (finishers.length < n) {
    const done = new Set(finishers.map((f) => f.member));
    runners = (await store.zTop(K.dist(raidId), n + finishers.length)).filter((r) => !done.has(r.member)).slice(0, n - finishers.length);
  }
  const ids = [...finishers.map((f) => f.member), ...runners.map((r) => r.member)];
  if (!ids.length) return [];
  const [names, avatars, dists] = await Promise.all([
    store.hmGet(K.names(raidId), ids),
    store.hmGet(K.avatars(raidId), ids),
    Promise.all(finishers.map((f) => store.zScore(K.dist(raidId), f.member))),
  ]);
  return [
    ...finishers.map((f, i) => ({ id: Number(f.member), distanceCm: Number(dists[i]) || 0, finishMs: f.score })),
    ...runners.map((r) => ({ id: Number(r.member), distanceCm: r.score, finishMs: null })),
  ].map((x, i) => ({ rank: i + 1, ...x, name: names[i] || `#${x.id}`, avatar: normalizeAvatar(avatars[i]) }));
}

/** รูปทรงสนาม (แสดงผลอย่างเดียว) ต้องตรงกับ web/src/ar/curves.ts และ CHECK ใน schema.sql */
const TRACK_SHAPES = ['straight', 'scurve', 'oval', 'zigzag'];

module.exports = {
  TRACK_SHAPES, BOTTLE_EFFECT, raceMs, generateBottles, saveBottles, parseBottle, bottleWindow,
  generateObstacles, saveObstacles, parseObstacle, obstacleWindow, standings,
};
