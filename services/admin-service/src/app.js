'use strict';
// Backoffice Service :3025 (admin เท่านั้น): ตั้งค่าสนาม (ตาราง bosses เดิม), ควิซ, เริ่ม/หยุดรอบแข่ง, สรุปอันดับ
// สนาม: max_hp = ความยาวสนาม (เมตร), time_limit_sec = เวลาแข่ง
const {
  createApp, finalize, listen, db, getStore, keys: K, raid: R, requireAuth,
  intField, strField, HttpError, log, SKILLS, race, config,
} = require('@ar-raid/shared');

const URL_RE = /^(\/[\w\-./]+|https:\/\/[\w\-.:/%?=&]+)$/;

function trackInput(b = {}) {
  const url = (v, name) => {
    const s = strField(v, name, { max: 500 });
    if (!URL_RE.test(s)) throw new HttpError(400, 'invalid_input', `${name} ต้องเป็น path (/assets/...) หรือ https://`);
    return s;
  };
  return {
    name: strField(b.name, 'ชื่อสนาม', { max: 100 }),
    description: b.description ? strField(b.description, 'คำอธิบาย', { max: 1000 }) : null,
    trackM: intField(b.trackM, 'ความยาวสนาม (เมตร)', { min: 10, max: 100000 }),
    timeLimitSec: intField(b.timeLimitSec, 'เวลาแข่ง (วินาที)', { min: 30, max: 3600 }),
    modelUrl: url(b.modelUrl ?? '/assets/boss/runner.glb', 'ไฟล์โมเดลนักวิ่ง (.glb)'),
    mindUrl: url(b.mindUrl ?? '/assets/targets/boss.mind', 'ไฟล์ป้าย (.mind)'),
    rewardText: b.rewardText ? strField(b.rewardText, 'รางวัล', { max: 300 }) : null,
    // ความถี่ขวด: ห่างกันเฉลี่ยกี่ ms (ว่าง = ค่า BOTTLE_GAP_MS ใน .env)
    bottleGapMs: b.bottleGapMs === undefined || b.bottleGapMs === null || b.bottleGapMs === ''
      ? null : intField(b.bottleGapMs, 'ความถี่ขวด (ms)', { min: 800, max: 20000 }),
  };
}

function quizInput(q = {}) {
  if (!Array.isArray(q.choices) || q.choices.length < 2 || q.choices.length > 6) {
    throw new HttpError(400, 'invalid_input', 'ต้องมีตัวเลือก 2–6 ข้อ');
  }
  const choices = q.choices.map((c, i) => strField(c, `ตัวเลือกที่ ${i + 1}`, { max: 200 }));
  const skill = q.skill ?? 'power';
  if (!SKILLS.includes(skill)) throw new HttpError(400, 'invalid_input', `skill ต้องเป็น ${SKILLS.join(', ')}`);
  return {
    question: strField(q.question, 'คำถาม', { max: 500 }),
    choices,
    answerIndex: intField(q.answerIndex, 'เฉลย', { min: 0, max: choices.length - 1 }),
    skill,
    isActive: q.isActive === undefined ? true : !!q.isActive,
  };
}

const trackRow = (b) => ({
  id: b.id, name: b.name, description: b.description, trackM: Number(b.max_hp), timeLimitSec: b.time_limit_sec,
  modelUrl: b.model_url, mindUrl: b.mind_url, rewardText: b.reward_text, updatedAt: b.updated_at,
  bottleGapMs: b.bottle_gap_ms, defaultBottleGapMs: config.game.bottleGapMs,
});
const quizRow = (q) => ({
  id: q.id, question: q.question, choices: q.choices, answerIndex: q.answer_index, skill: q.skill, isActive: q.is_active,
});

async function raidSummary(raidId) {
  const [raid, players, quiz, flags] = await Promise.all([
    db.query(`SELECT r.*, b.name AS track_name, b.reward_text FROM raids r JOIN bosses b ON b.id = r.boss_id WHERE r.id = $1`, [raidId]),
    // ผู้เล่นไม่ได้อยู่ในตาราง employees: ใช้ชื่อที่บันทึกไว้ในแต่ละแถวของ log
    // อันดับ: ถึงเส้นชัยก่อน (เวลาน้อย) มาก่อน แล้วตามด้วยระยะที่วิ่งได้
    db.query(`SELECT employee_id, MAX(player_name) AS player_name,
                     COALESCE(SUM(damage) FILTER (WHERE kind IN ('run', 'jump')), 0)::bigint - COALESCE(SUM(damage) FILTER (WHERE kind = 'hit'), 0)::bigint AS distance_cm,
                     MIN(damage) FILTER (WHERE kind = 'finish') AS finish_ms,
                     COALESCE(SUM(hits) FILTER (WHERE kind = 'run'), 0)::int AS taps,
                     COALESCE(SUM(hits) FILTER (WHERE kind = 'jump'), 0)::int AS jumps,
                     COUNT(*) FILTER (WHERE kind = 'water')::int AS water,
                     COUNT(*) FILTER (WHERE kind = 'empty')::int AS empty,
                     COUNT(*) FILTER (WHERE kind = 'beer')::int AS beer,
                     COUNT(*) FILTER (WHERE kind = 'power')::int AS power_x2,
                     COUNT(*) FILTER (WHERE kind = 'hit')::int AS hits
                FROM damage_logs WHERE raid_id = $1
               GROUP BY employee_id
               ORDER BY finish_ms ASC NULLS LAST, distance_cm DESC LIMIT 500`, [raidId]),
    db.query(`SELECT COUNT(*)::int AS attempts, COUNT(*) FILTER (WHERE is_correct)::int AS correct
                FROM quiz_attempts WHERE raid_id = $1`, [raidId]),
    db.query(`SELECT COUNT(*)::int AS flags, COUNT(DISTINCT employee_id)::int AS flagged_players
                FROM cheat_flags WHERE raid_id = $1`, [raidId]),
  ]);
  if (!raid.rows[0]) throw new HttpError(404, 'not_found', 'ไม่พบรอบนี้');
  const r = raid.rows[0];
  const ranking = players.rows.map((p, i) => ({
    rank: i + 1, name: p.player_name || `#${p.employee_id}`,
    distanceM: Number(p.distance_cm) / 100, finishMs: p.finish_ms === null ? null : Number(p.finish_ms),
    taps: p.taps, jumps: p.jumps, water: p.water, empty: p.empty, beer: p.beer, powerX2: p.power_x2, hits: p.hits,
  }));
  return {
    raid: {
      id: r.id, trackId: r.boss_id, trackName: r.track_name, rewardText: r.reward_text, status: r.status,
      trackM: Number(r.max_hp), startedAt: r.started_at, endsAt: r.ends_at, endedAt: r.ended_at,
    },
    totals: { players: ranking.length, finishers: ranking.filter((p) => p.finishMs !== null).length },
    quiz: quiz.rows[0],
    cheat: flags.rows[0],
    ranking,
  };
}

function buildApp() {
  const app = createApp('admin');
  app.use('/api/admin', requireAuth('admin'));

  // ---------- Tracks (path เดิม /bosses เพื่อไม่ต้องแก้ Nginx/สิทธิ์) ----------
  app.get('/api/admin/bosses', async (_req, res) => {
    const { rows } = await db.query(`SELECT * FROM bosses ORDER BY id`);
    res.json(rows.map(trackRow));
  });
  app.post('/api/admin/bosses', async (req, res) => {
    const b = trackInput(req.body);
    const { rows } = await db.query(
      `INSERT INTO bosses (name, description, max_hp, time_limit_sec, model_url, mind_url, reward_text, bottle_gap_ms)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [b.name, b.description, b.trackM, b.timeLimitSec, b.modelUrl, b.mindUrl, b.rewardText, b.bottleGapMs],
    );
    res.status(201).json(trackRow(rows[0]));
  });
  app.put('/api/admin/bosses/:id', async (req, res) => {
    const id = intField(req.params.id, 'id', { min: 1 });
    const b = trackInput(req.body);
    const { rows } = await db.query(
      `UPDATE bosses SET name=$2, description=$3, max_hp=$4, time_limit_sec=$5, model_url=$6, mind_url=$7,
              reward_text=$8, bottle_gap_ms=$9, updated_at=now() WHERE id=$1 RETURNING *`,
      [id, b.name, b.description, b.trackM, b.timeLimitSec, b.modelUrl, b.mindUrl, b.rewardText, b.bottleGapMs],
    );
    if (!rows[0]) throw new HttpError(404, 'not_found', 'ไม่พบสนาม');
    res.json(trackRow(rows[0]));
  });

  // ---------- Quizzes ----------
  app.get('/api/admin/quizzes', async (_req, res) => {
    const { rows } = await db.query(`SELECT * FROM quizzes ORDER BY id`);
    res.json(rows.map(quizRow));
  });
  app.post('/api/admin/quizzes', async (req, res) => {
    const q = quizInput(req.body);
    const { rows } = await db.query(
      `INSERT INTO quizzes (question, choices, answer_index, skill, is_active) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [q.question, JSON.stringify(q.choices), q.answerIndex, q.skill, q.isActive],
    );
    res.status(201).json(quizRow(rows[0]));
  });
  app.put('/api/admin/quizzes/:id', async (req, res) => {
    const id = intField(req.params.id, 'id', { min: 1 });
    const q = quizInput(req.body);
    const { rows } = await db.query(
      `UPDATE quizzes SET question=$2, choices=$3, answer_index=$4, skill=$5, is_active=$6 WHERE id=$1 RETURNING *`,
      [id, q.question, JSON.stringify(q.choices), q.answerIndex, q.skill, q.isActive],
    );
    if (!rows[0]) throw new HttpError(404, 'not_found', 'ไม่พบคำถาม');
    res.json(quizRow(rows[0]));
  });
  // ไม่มีการลบควิซ: ปิดใช้งานด้วย isActive=false แทน เพื่อเก็บ quiz_attempts ไว้

  // ---------- Raid control ----------
  app.get('/api/admin/raid', async (_req, res) => {
    const current = await R.getCurrentRaid();
    const store = getStore();
    const live = current && {
      ...current,
      active: R.isActive(current),
      raceMs: race.raceMs(current),
      players: await store.zCard(K.dist(current.raidId)),
      finishers: await store.zCard(K.finish(current.raidId)),
      top: await race.standings(current.raidId, 10),
    };
    const { rows } = await db.query(
      `SELECT r.id, r.status, r.max_hp AS track_m, r.started_at, r.ended_at, b.name AS track_name
         FROM raids r JOIN bosses b ON b.id = r.boss_id ORDER BY r.id DESC LIMIT 20`,
    );
    res.json({ current: live, history: rows.map((r) => ({ ...r, track_m: Number(r.track_m) })) });
  });

  app.post('/api/admin/raid/start', async (req, res) => {
    const trackId = intField(req.body?.trackId ?? req.body?.bossId, 'trackId', { min: 1 });
    const store = getStore();
    const existing = await R.getCurrentRaid();
    if (existing && existing.status === 'paused') {
      throw new HttpError(409, 'raid_paused', 'มีรอบแข่งที่หยุดชั่วคราวอยู่ ต้องดำเนินการต่อหรือสิ้นสุดก่อน');
    }
    if (existing && existing.status === 'running') {
      if (R.isActive(existing)) throw new HttpError(409, 'raid_running', 'มีรอบแข่งกำลังเล่นอยู่ ต้องสิ้นสุดก่อน');
      await R.endRaid(existing.raidId, 'finished'); // หมดเวลาแล้วแต่ยังไม่ถูกปิด
    }
    const { rows: tracks } = await db.query(`SELECT * FROM bosses WHERE id = $1`, [trackId]);
    const b = tracks[0];
    if (!b) throw new HttpError(404, 'not_found', 'ไม่พบสนาม');

    let raidRow;
    try {
      ({ rows: [raidRow] } = await db.query(
        `INSERT INTO raids (boss_id, status, max_hp, ends_at)
         VALUES ($1, 'running', $2, now() + make_interval(secs => $3)) RETURNING *`,
        [b.id, b.max_hp, b.time_limit_sec],
      ));
    } catch (err) {
      if (err.code === '23505') throw new HttpError(409, 'raid_running', 'มีรอบแข่งกำลังเล่นอยู่ (ในฐานข้อมูล) ต้องหยุดก่อน');
      throw err;
    }

    const raid = {
      raidId: raidRow.id, trackId: b.id, name: b.name, description: b.description,
      trackM: Number(b.max_hp), modelUrl: b.model_url, mindUrl: b.mind_url, rewardText: b.reward_text,
      timeLimitSec: b.time_limit_sec, durationMs: b.time_limit_sec * 1000, finishersToEnd: config.game.finishersToEnd,
      status: 'running',
      startedAt: new Date(raidRow.started_at).getTime(), endsAt: new Date(raidRow.ends_at).getTime(),
    };
    // ตารางขวดของทั้งรอบ (ZSET) สร้างครั้งเดียว ต้องเขียนก่อน current (ผู้เล่นที่เข้ามาทันทีต้องเห็นขวด)
    // key ทุกตัวผูกกับเลขรอบใหม่ จึงไม่มีค่าของรอบเก่าค้าง (ของรอบเก่าหมดอายุเองตาม TTL)
    await race.saveBottles(raid.raidId, race.generateBottles(raid.durationMs, b.bottle_gap_ms || config.game.bottleGapMs), config.game.stateTtlSec);
    await race.saveObstacles(raid.raidId, race.generateObstacles(raid.trackM), config.game.stateTtlSec);
    await store.set(K.current, JSON.stringify(raid));
    await store.publish(K.CHANNEL, { type: 'race_start', raidId: raid.raidId, trackName: raid.name, trackM: raid.trackM, endsAt: raid.endsAt });
    log.info('raid started', { raidId: raid.raidId, trackId: b.id, by: req.user.code });
    res.status(201).json(raid);
  });

  // หยุดชั่วคราว (เก็บเวลาที่เหลือ) → /resume ดำเนินการต่อ | /stop = สิ้นสุดรอบนี้ (บันทึกเป็น 'stopped') แล้วเริ่มรอบใหม่ด้วย /start
  app.post('/api/admin/raid/pause', async (req, res) => {
    const raid = await R.getCurrentRaid();
    if (!raid || !R.isActive(raid)) throw new HttpError(409, 'raid_not_active', 'ไม่มีรอบแข่งที่กำลังเล่น');
    if (!(await R.pauseRaid(raid.raidId))) throw new HttpError(409, 'raid_not_active', 'ไม่มีรอบแข่งที่กำลังเล่น');
    log.info('raid pause requested', { raidId: raid.raidId, by: req.user.code });
    res.json({ ok: true, raidId: raid.raidId });
  });

  app.post('/api/admin/raid/resume', async (req, res) => {
    const raid = await R.getCurrentRaid();
    if (!raid || raid.status !== 'paused') throw new HttpError(409, 'raid_not_paused', 'ไม่มีรอบแข่งที่หยุดชั่วคราว');
    if (!(await R.resumeRaid(raid.raidId))) throw new HttpError(409, 'raid_not_paused', 'ไม่มีรอบแข่งที่หยุดชั่วคราว');
    log.info('raid resume requested', { raidId: raid.raidId, by: req.user.code });
    res.json({ ok: true, raidId: raid.raidId });
  });

  app.post('/api/admin/raid/stop', async (req, res) => {
    const raid = await R.getCurrentRaid();
    if (!raid || (raid.status !== 'running' && raid.status !== 'paused')) throw new HttpError(409, 'raid_not_active', 'ไม่มีรอบแข่งที่กำลังเล่น');
    await R.endRaid(raid.raidId, 'stopped');
    log.info('raid stopped', { raidId: raid.raidId, by: req.user.code });
    res.json({ ok: true, raidId: raid.raidId });
  });

  app.get('/api/admin/raids/:id/summary', async (req, res) => {
    res.json(await raidSummary(intField(req.params.id, 'id', { min: 1 })));
  });

  app.get('/api/admin/raids/:id/flags', async (req, res) => {
    const id = intField(req.params.id, 'id', { min: 1 });
    const { rows } = await db.query(
      `SELECT f.id, f.reason, f.meta, f.created_at, f.employee_id, f.player_name
         FROM cheat_flags f
        WHERE f.raid_id = $1 ORDER BY f.id DESC LIMIT 500`, [id],
    );
    res.json(rows);
  });

  return finalize(app);
}

function start(port) {
  const server = listen(buildApp(), port, 'admin-service');
  return { server, close: () => new Promise((r) => server.close(r)) };
}

module.exports = { buildApp, start, raidSummary };
