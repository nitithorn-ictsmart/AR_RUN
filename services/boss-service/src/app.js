'use strict';
// Track & Quiz Service :3022: ข้อมูลสนาม/รอบแข่ง และควิซชาร์จ Power x2 (ตรวจคำตอบที่ Server)
const {
  createApp, finalize, listen, db, getStore, keys: K, raid: R, requireAuth,
  intField, HttpError, config, SKILLS, race,
} = require('@ar-raid/shared');

const QUIZ_ANSWER_TTL_SEC = 60;
const QUIZ_SEEN_TTL_SEC = 6 * 3600;

// สุ่มควิซ 1 ข้อ (จำกัดตามสกิลถ้าระบุ) โดยไม่ซ้ำข้อที่ผู้เล่นคนนี้เจอแล้วในรอบนี้ ถ้าเจอครบแล้วเริ่มวนใหม่
async function pickQuiz(raidId, empId, skill) {
  const store = getStore();
  const seenKey = K.quizSeen(raidId, empId);
  const query = (seen) => db.query(
    `SELECT id, question, choices, skill FROM quizzes
      WHERE is_active AND ($1::varchar IS NULL OR skill = $1) AND id <> ALL($2::int[])
      ORDER BY random() LIMIT 1`,
    [skill, seen],
  );
  let { rows } = await query((await store.sMembers(seenKey)).map(Number));
  if (!rows[0]) {
    await store.del(seenKey);
    ({ rows } = await query([]));
  }
  if (rows[0]) await store.sAdd(seenKey, rows[0].id, QUIZ_SEEN_TTL_SEC);
  return rows[0];
}

async function currentBossView() {
  const raid = await R.getCurrentRaid();
  if (raid) return { ...raid, active: R.isActive(raid), raceMs: race.raceMs(raid), serverTime: Date.now() };
  // ยังไม่เริ่มแข่ง: ส่งสนามล่าสุดไปให้หน้าเล่นโหลดไว้ก่อน
  const { rows } = await db.query(
    `SELECT id, name, description, max_hp, time_limit_sec, model_url, mind_url, reward_text
       FROM bosses ORDER BY updated_at DESC LIMIT 1`,
  );
  const b = rows[0];
  if (!b) return { status: 'idle', active: false, serverTime: Date.now() };
  return {
    status: 'idle', active: false, serverTime: Date.now(),
    trackId: b.id, name: b.name, description: b.description, trackM: Number(b.max_hp),
    timeLimitSec: b.time_limit_sec, modelUrl: b.model_url, mindUrl: b.mind_url, rewardText: b.reward_text,
  };
}

function buildApp() {
  const app = createApp('boss');

  app.get('/api/boss/current', requireAuth(), async (_req, res) => {
    res.json(await currentBossView());
  });

  // ขอควิซ 1 ข้อ (มี cooldown) และไม่ส่งเฉลยไปให้ client
  app.get('/api/boss/quiz', requireAuth(), async (req, res) => {
    const raid = await R.getCurrentRaid();
    if (!R.isActive(raid)) throw new HttpError(409, 'raid_not_active', 'ยังไม่เริ่มการแข่ง');
    const skill = req.query.skill ?? null; // ไม่ระบุ = สุ่มจากทุกข้อ (ตอนนี้มีสกิลเดียวคือ power)
    if (skill !== null && !SKILLS.includes(skill)) throw new HttpError(400, 'invalid_input', 'สกิลไม่ถูกต้อง');
    const store = getStore();
    const cd = config.game.quizCooldownSec;
    if (!(await store.set(K.quizCooldown(req.user.id), '1', { nx: true, ex: cd }))) {
      throw new HttpError(429, 'quiz_cooldown', 'รอสักครู่ก่อนชาร์จ Power x2 ครั้งถัดไป', { retryAfterSec: cd });
    }
    const q = await pickQuiz(raid.raidId, req.user.id, skill);
    if (!q) throw new HttpError(404, 'no_quiz', 'ยังไม่มีคำถามสำหรับสกิลนี้');
    await store.set(K.quizPending(req.user.id), `${raid.raidId}:${q.id}`, { ex: QUIZ_ANSWER_TTL_SEC });
    res.json({ quizId: q.id, question: q.question, choices: q.choices, skill: q.skill, answerWithinSec: QUIZ_ANSWER_TTL_SEC });
  });

  // ตรวจคำตอบ ถ้าถูกจะได้ charge ของ Power x2 ใช้ได้ 1 ครั้งที่ attack-service
  app.post('/api/boss/quiz/answer', requireAuth(), async (req, res) => {
    const quizId = intField(req.body?.quizId, 'quizId', { min: 1 });
    const answerIndex = intField(req.body?.answerIndex, 'answerIndex', { min: 0, max: 5 });
    const store = getStore();
    const pending = await store.getDel(K.quizPending(req.user.id));
    const [raidId, pendingQuiz] = (pending || '').split(':').map(Number);
    if (!pending || pendingQuiz !== quizId) {
      throw new HttpError(409, 'quiz_expired', 'คำถามหมดเวลาแล้ว ลองชาร์จใหม่อีกครั้ง');
    }
    const raid = await R.getCurrentRaid();
    if (!R.isActive(raid) || raid.raidId !== raidId) throw new HttpError(409, 'raid_not_active', 'การแข่งจบแล้ว');

    const { rows } = await db.query(`SELECT answer_index, skill FROM quizzes WHERE id = $1`, [quizId]);
    if (!rows[0]) throw new HttpError(404, 'no_quiz', 'ไม่พบคำถาม');
    const correct = rows[0].answer_index === answerIndex;
    await db.query(
      `INSERT INTO quiz_attempts (raid_id, employee_id, player_name, quiz_id, is_correct) VALUES ($1, $2, $3, $4, $5)`,
      [raidId, req.user.id, req.user.name, quizId, correct],
    );
    if (correct) {
      await store.set(K.charge(raidId, req.user.id, rows[0].skill), '1', { ex: config.game.chargeTtlSec });
    }
    res.json({ correct, correctIndex: rows[0].answer_index, skill: rows[0].skill, charged: correct, chargeTtlSec: config.game.chargeTtlSec });
  });

  return finalize(app);
}

function start(port) {
  const server = listen(buildApp(), port, 'boss-service');
  return { server, close: () => new Promise((r) => server.close(r)) };
}

module.exports = { buildApp, start, currentBossView };
