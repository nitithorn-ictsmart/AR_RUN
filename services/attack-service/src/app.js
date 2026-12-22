'use strict';
// Run Service (path เดิม /api/attack) :3023 (PM2 cluster 2x) ห้ามเก็บ state ใน process: ทุกอย่างอยู่ใน Redis
//
// โปรโตคอล (Blueprint ข้อ 4.1–4.2):
//   POST /api/attack/session                → nonce แรก + กติกาของรอบ + สถานะตัวเอง + ขวดช่วงแรก (ขอใหม่ = chain เก่าใช้ไม่ได้)
//   POST /api/attack/tap   {nonce, taps, jumps, events:[{type:'collect', id, t} | {type:'jump', t} | {type:'lane', lane, t}]}
//                                            → client รวมการกด 2 ปุ่ม + การแตะขวดไว้แล้วส่งทุก TAP_SEND_EVERY_MS
//                                              ตรวจ nonce, เพดาน, ขวด, ระยะ, เส้นชัย ทั้งหมดใน lua/tap.lua ครั้งเดียว
//   POST /api/attack/skill {nonce, skill:'power'} → ใช้ charge จากควิซ: Power x2 ชั่วคราว
// ทุกคำตอบมี nonce ถัดไป ระยะ/Power/อันดับคำนวณที่ Server เท่านั้น
const crypto = require('node:crypto');
const {
  createApp, finalize, listen, db, getStore, keys: K, raid: R, race, requireAuth,
  intField, HttpError, config, log, SKILLS, normalizeAvatar,
} = require('@ar-raid/shared');

const G = config.game;
const MAX_EVENTS = 30; // แตะขวด + กระโดด + เปลี่ยนลู่ รวมกันใน 1 ชุด (ส่งทุก 1 วินาที คนกดได้ไม่เกินนี้)
const RULES = {
  tapCm: G.tapCm, jumpCm: G.jumpCm, sendEveryMs: G.tapSendEveryMs, maxTapsPerRequest: G.maxTapsPerRequest,
  maxTapsPerSec: G.maxTapsPerSec, maxJumpsPerSec: G.maxJumpsPerSec,
  powerStart: G.powerStart, powerMax: G.powerMax, powerStep: G.powerStep, maxSpeedMult: G.maxSpeedMult,
  powerX2Mult: G.powerX2Mult, powerX2Sec: G.powerX2Sec,
  bottleTravelMs: G.bottleTravelMs, bottleEffect: race.BOTTLE_EFFECT,
  jumpAirMs: G.jumpAirMs, jumpGraceMs: G.jumpGraceMs, obstacleSetbackCm: G.obstacleSetbackCm, obstacleStunMs: G.obstacleStunMs, laneChangeGapMs: G.laneChangeGapMs,
};

// ---------- Log: รวมแล้ว insert เป็นชุดทุก 1 วินาที เพื่อไม่ให้ PostgreSQL รับโหลดหนัก ----------
// kind: run/jump (damage = ซม.ที่ได้), hit (ชนสิ่งกีดขวาง damage = ซม.ที่ถอยหลัง), water/empty/beer (แตะขวด), power (ใช้สกิล), finish (damage = เวลาแข่งที่ถึง ms)
let buffer = [];
async function flushLogs() {
  if (!buffer.length) return;
  const rows = buffer;
  buffer = [];
  try {
    await db.query(
      `INSERT INTO damage_logs (raid_id, employee_id, player_name, kind, hits, damage, created_at)
       SELECT * FROM unnest($1::int[], $2::int[], $3::varchar[], $4::varchar[], $5::int[], $6::int[], $7::timestamptz[])`,
      [
        rows.map((r) => r.raidId), rows.map((r) => r.empId), rows.map((r) => r.name), rows.map((r) => r.kind),
        rows.map((r) => r.hits), rows.map((r) => r.damage), rows.map((r) => r.at),
      ],
    );
  } catch (err) {
    log.error('flush damage_logs failed', { err: err.message, count: rows.length });
    if (buffer.length < 50000) buffer = rows.concat(buffer); // ลองใหม่รอบหน้า
  }
}
const logRow = (raid, user, kind, hits, damage) => {
  buffer.push({ raidId: raid.raidId, empId: user.id, name: user.name, kind, hits, damage: Math.max(0, Math.round(damage)), at: new Date() });
};

async function flag(raidId, user, reason, meta) {
  const empId = user.id;
  // บันทึกเหตุผลเดียวกันไม่เกิน 1 ครั้งต่อ 10 วินาทีต่อคน กัน log ท่วม
  if (!(await getStore().set(K.flagOnce(empId, reason), '1', { nx: true, ex: 10 }))) return;
  log.warn('cheat flag', { raidId, empId, reason, ...meta });
  await db.query(
    `INSERT INTO cheat_flags (raid_id, employee_id, player_name, reason, meta) VALUES ($1, $2, $3, $4, $5)`,
    [raidId, empId, user.name, reason, meta ? JSON.stringify(meta) : null],
  ).catch((err) => log.error('insert cheat_flag failed', { err: err.message }));
}

// ---------- helpers ----------
async function activeRaidOrThrow() {
  const raid = await R.getCurrentRaid();
  if (!R.isActive(raid)) {
    const ended = raid?.status === 'finished' || raid?.status === 'stopped';
    throw new HttpError(409, 'raid_not_active', ended ? 'การแข่งรอบนี้จบแล้ว' : 'การแข่งยังไม่เริ่ม', { status: raid?.status || 'idle' });
  }
  return raid;
}

const newNonce = () => crypto.randomBytes(16).toString('base64url');
async function issueNonce(raidId, empId) {
  const nonce = newNonce();
  await getStore().set(K.nonce(raidId, empId), nonce, { ex: G.nonceTtlSec });
  return nonce;
}

async function consumeNonce(raid, user, nonce) {
  if (typeof nonce !== 'string' || nonce.length > 64) throw new HttpError(400, 'invalid_input', 'nonce ไม่ถูกต้อง');
  const expected = await getStore().getDel(K.nonce(raid.raidId, user.id));
  if (!expected || expected !== nonce) {
    await flag(raid.raidId, user, 'bad_nonce', { hadNonce: !!expected });
    throw new HttpError(409, 'bad_nonce', 'เซสชันไม่ถูกต้อง กรุณาเริ่มใหม่', { resync: true });
  }
}

async function rankOf(raidId, empId, finished) {
  const store = getStore();
  const r = finished ? await store.zRank(K.finish(raidId), empId) : await store.zRevRank(K.dist(raidId), empId);
  return r === null ? null : Number(r) + 1;
}

// คำตอบของ tap.lua: { 'ok', accTaps, accJumps, gained (สุทธิ อาจติดลบเมื่อชน), distanceCm, power, buffUntil, finishMs, newFinish, rank, finishers, items, flags, bottles, mult×100, near,
//   lane, stunUntil, hit, obstacles, gross (ระยะก่อนหักตอนชน) }
function parseTap(r) {
  const items = r[11] ? String(r[11]).split(',').map((s) => {
    const [id, ok, a, b] = s.split('|');
    return ok === '1' ? { id: Number(id), ok: true, type: a, delta: Number(b) } : { id: Number(id), ok: false, reason: a };
  }) : [];
  const bottles = r[13] ? String(r[13]).split(',').map((s) => {
    const i = s.lastIndexOf(':');
    return race.parseBottle(s.slice(0, i), s.slice(i + 1));
  }) : [];
  return {
    accTaps: Number(r[1]), accJumps: Number(r[2]), gained: Number(r[3]), distanceCm: Number(r[4]), power: Number(r[5]),
    buffUntil: Number(r[6]), finishMs: Number(r[7]) >= 0 ? Number(r[7]) : null, newFinish: Number(r[8]) === 1,
    rank: Number(r[9]) || null, finishers: Number(r[10]), items, flags: r[12] ? String(r[12]).split(',') : [], bottles,
    mult: Number(r[14]) / 100,
    // นักวิ่งที่อยู่ใกล้ "id|ซม.|ตัวละคร|ลู่|ชื่อ" (ชื่อไม่มี | หรือ , ตาม NAME_RE)
    nearby: r[15] ? String(r[15]).split(',').map((s) => {
      const [nid, cm, avatar, lane, ...name] = s.split('|');
      return { id: Number(nid), distanceCm: Number(cm), avatar: normalizeAvatar(avatar), lane: Number(lane) || 0, name: name.join('|') || `#${nid}` };
    }) : [],
    lane: Number(r[16]) || 0,
    stunUntil: Number(r[17]) || 0,
    hit: r[18] ? (([id, type, cm, lost]) => ({ id: Number(id), type, cm: Number(cm), lostCm: Number(lost) }))(String(r[18]).split('|')) : null,
    obstacles: r[19] ? String(r[19]).split(',').map((s) => {
      const i = s.lastIndexOf(':');
      return race.parseObstacle(s.slice(0, i), s.slice(i + 1));
    }) : [],
    grossCm: Number(r[20]),
  };
}

function buildApp() {
  const app = createApp('attack');

  app.post('/api/attack/session', requireAuth(), async (req, res) => {
    const raid = await activeRaidOrThrow();
    const store = getStore();
    const id = req.user.id;
    const pKey = K.player(raid.raidId, id);
    await store.hSet(K.names(raid.raidId), id, req.user.name);
    await store.hSet(K.avatars(raid.raidId), id, req.user.avatar);
    const [powerRaw] = await store.hmGet(pKey, ['power']);
    if (powerRaw === null) await store.hSet(pKey, 'power', String(G.powerStart));
    await store.hDel(pKey, 'last'); // เริ่มนับเพดานกดใหม่จากตอนนี้
    await store.expire(pKey, G.stateTtlSec);
    await store.zAdd(K.dist(raid.raidId), 0, id, { nx: true }); // ให้ขึ้นในรายชื่อผู้แข่งตั้งแต่เข้ามา
    const now = Date.now();
    const nowRace = race.raceMs(raid, now);
    const [buffRaw, distanceCm, finishMs, bottles, laneRaw] = await Promise.all([
      store.get(K.buff(raid.raidId, id)), store.zScore(K.dist(raid.raidId), id), store.zScore(K.finish(raid.raidId), id),
      race.bottleWindow(raid.raidId, nowRace), store.hmGet(pKey, ['lane']),
    ]);
    const obstacles = await race.obstacleWindow(raid.raidId, Number(distanceCm) || 0);
    const buffUntil = Number(buffRaw) > now ? Number(buffRaw) : 0;
    res.json({
      nonce: await issueNonce(raid.raidId, id),
      raidId: raid.raidId,
      trackName: raid.name,
      trackM: raid.trackM,
      durationMs: raid.durationMs,
      endsAt: raid.endsAt,
      serverNow: now,
      raceMs: nowRace,
      rules: RULES,
      state: {
        distanceCm: Number(distanceCm) || 0, power: powerRaw === null ? G.powerStart : Number(powerRaw),
        buffUntil, finishMs, finished: finishMs !== null, rank: await rankOf(raid.raidId, id, finishMs !== null),
      },
      bottles,
      lane: Number(laneRaw[0]) || 0,
      obstacles,
    });
  });

  app.post('/api/attack/tap', requireAuth(), async (req, res) => {
    const raid = await activeRaidOrThrow();
    const nonce = req.body?.nonce;
    if (typeof nonce !== 'string' || nonce.length > 64) throw new HttpError(400, 'invalid_input', 'nonce ไม่ถูกต้อง');
    const taps = intField(req.body?.taps ?? 0, 'taps', { min: 0, max: 1000 });
    const jumps = intField(req.body?.jumps ?? 0, 'jumps', { min: 0, max: 1000 });
    const events = req.body?.events ?? [];
    if (!Array.isArray(events) || events.length > MAX_EVENTS) throw new HttpError(400, 'invalid_input', `events ต้องเป็นรายการไม่เกิน ${MAX_EVENTS} ข้อ`);
    // ส่งให้ Lua เป็นสามตัวต่อ event: kind (c แตะขวด / j กระโดด / l เปลี่ยนลู่), ค่า (id ขวด / 0 / ลู่ปลายทาง), เวลาแข่ง
    const EVENT_KIND = { collect: 'c', jump: 'j', lane: 'l' };
    const evArgs = events.flatMap((ev, i) => {
      const kind = ev && EVENT_KIND[ev.type];
      if (!kind) throw new HttpError(400, 'invalid_input', `events[${i}] ไม่ถูกต้อง`);
      const value = kind === 'c' ? intField(ev.id, `events[${i}].id`, { min: 1, max: 100000 })
        : kind === 'l' ? intField(ev.lane, `events[${i}].lane`, { min: -1, max: 1 }) : 0;
      const t = Number.isFinite(ev.t) ? Math.round(ev.t) : -1; // -1 = ใช้เวลาปัจจุบันของ Server
      return [kind, value, t < 0 ? '' : t];
    });

    const id = req.user.id;
    const now = Date.now();
    const nowRace = race.raceMs(raid, now);
    const nextNonce = newNonce();
    const raw = await getStore().runLua('tap', [
      K.nonce(raid.raidId, id), K.player(raid.raidId, id), K.buff(raid.raidId, id), K.bottles(raid.raidId),
      K.got(raid.raidId, id), K.dist(raid.raidId), K.finish(raid.raidId), K.names(raid.raidId), K.avatars(raid.raidId),
      K.obstacles(raid.raidId), K.lanes(raid.raidId),
    ], [
      nonce, nextNonce, G.nonceTtlSec, now, nowRace, taps, jumps, raid.trackM * 100, G.stateTtlSec,
      G.maxTapsPerSec, G.maxJumpsPerSec, G.maxTapsPerRequest, G.tapSendEveryMs, G.tapCm, G.jumpCm,
      G.powerStart, G.powerMax, G.powerStep, G.maxSpeedMult, G.powerX2Mult, G.bottleTravelMs, G.bottleToleranceMs,
      G.bottleLookaheadMs, id, G.obstacleSetbackCm, G.obstacleStunMs, G.jumpAirMs, G.laneChangeGapMs, G.obstacleLookaheadM * 100, G.jumpGraceMs,
      events.length, ...evArgs,
    ]);
    if (raw[0] === 'bad_nonce') {
      await flag(raid.raidId, req.user, 'bad_nonce', { hadNonce: Number(raw[1]) === 1 });
      throw new HttpError(409, 'bad_nonce', 'เซสชันไม่ถูกต้อง กรุณาเริ่มใหม่', { resync: true });
    }
    const r = parseTap(raw);
    for (const reason of r.flags) await flag(raid.raidId, req.user, reason, { taps, jumps, events: events.length, nowRace });

    // log (batch): ระยะแยกตามปุ่ม, การแตะขวดที่มีผล, เส้นชัย
    // ระยะรวมก่อนหักตอนชน (grossCm) แยกเป็นวิ่ง/กระโดด ส่วนที่ถอยหลังตอนชนลงเป็น 'hit'
    // ผลรวม run + jump − hit ใน log จึงเท่ากับระยะใน Redis พอดี
    const baseCm = r.accTaps * G.tapCm + r.accJumps * G.jumpCm;
    if (r.grossCm > 0 && baseCm > 0) {
      // ปัดส่วนวิ่งเป็นจำนวนเต็ม แล้วให้ส่วนกระโดด = ที่เหลือ
      const runCm = r.accJumps ? Math.round((r.grossCm * r.accTaps * G.tapCm) / baseCm) : r.grossCm;
      if (r.accTaps) logRow(raid, req.user, 'run', r.accTaps, runCm);
      if (r.accJumps) logRow(raid, req.user, 'jump', r.accJumps, r.grossCm - runCm);
    }
    if (r.hit) logRow(raid, req.user, 'hit', 1, r.hit.lostCm);
    for (const it of r.items) if (it.ok) logRow(raid, req.user, it.type, 1, 0);

    let ended = false;
    if (r.newFinish) {
      logRow(raid, req.user, 'finish', 1, r.finishMs);
      await getStore().publish(K.CHANNEL, { type: 'finish', raidId: raid.raidId, empId: id, name: req.user.name, rank: r.rank, timeMs: r.finishMs });
      if (r.finishers >= G.finishersToEnd) {
        await flushLogs();
        ended = await R.endRaid(raid.raidId, 'finished');
      }
    }
    if (ended) await getStore().del(K.nonce(raid.raidId, id));

    res.json({
      nonce: ended ? null : nextNonce,
      accepted: { taps: r.accTaps, jumps: r.accJumps },
      gainedCm: r.gained, distanceCm: r.distanceCm, power: r.power, mult: r.mult,
      buffUntil: r.buffUntil > now ? r.buffUntil : 0, items: r.items,
      finished: r.finishMs !== null, finishMs: r.finishMs, rank: r.rank,
      serverNow: now, raceMs: nowRace, bottles: r.bottles, nearby: r.nearby,
      lane: r.lane, stunUntil: r.stunUntil, hit: r.hit, obstacles: r.obstacles,
    });
  });

  app.post('/api/attack/skill', requireAuth(), async (req, res) => {
    const raid = await activeRaidOrThrow();
    await consumeNonce(raid, req.user, req.body?.nonce);
    const skill = req.body?.skill;
    if (!SKILLS.includes(skill)) throw new HttpError(400, 'invalid_input', 'สกิลไม่ถูกต้อง');
    const store = getStore();
    const id = req.user.id;

    const charged = await store.getDel(K.charge(raid.raidId, id, skill));
    if (!charged) {
      await flag(raid.raidId, req.user, 'skill_without_charge', { skill });
      throw new HttpError(403, 'no_charge', 'ยังไม่ได้ชาร์จ Power x2 ตอบควิซให้ถูกก่อน', { nonce: await issueNonce(raid.raidId, id) });
    }

    // Power x2 เก็บใน Redis ด้วย TTL (ห้ามเก็บใน process) ใช้ซ้ำขณะยังทำงานอยู่ = เริ่มนับเวลาใหม่ (ไม่ซ้อนตัวคูณ)
    const until = Date.now() + G.powerX2Sec * 1000;
    await store.set(K.buff(raid.raidId, id), String(until), { ex: G.powerX2Sec });
    logRow(raid, req.user, 'power', 1, 0);
    await store.publish(K.CHANNEL, { type: 'power_x2', raidId: raid.raidId, empId: id, name: req.user.name, skill, mult: G.powerX2Mult, until });
    res.json({ nonce: await issueNonce(raid.raidId, id), skill, mult: G.powerX2Mult, buffUntil: until });
  });

  return finalize(app);
}

function start(port) {
  const server = listen(buildApp(), port, 'attack-service');
  const timer = setInterval(flushLogs, 1000);
  return {
    server,
    close: async () => {
      clearInterval(timer);
      await new Promise((r) => server.close(r));
      await flushLogs();
    },
  };
}

module.exports = { buildApp, start, flushLogs };
