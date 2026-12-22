'use strict';
// Track Service :3022: ข้อมูลสนาม/รอบแข่งปัจจุบัน
const {
  createApp, finalize, listen, db, raid: R, requireAuth,
  race,
} = require('@ar-raid/shared');

async function currentBossView() {
  const raid = await R.getCurrentRaid();
  if (raid) return { ...raid, active: R.isActive(raid), raceMs: race.raceMs(raid), serverTime: Date.now() };
  // ยังไม่เริ่มแข่ง: ส่งสนามล่าสุดไปให้หน้าเล่นโหลดไว้ก่อน
  const { rows } = await db.query(
    `SELECT id, name, description, max_hp, shape, time_limit_sec, model_url, mind_url, reward_text
       FROM bosses ORDER BY updated_at DESC LIMIT 1`,
  );
  const b = rows[0];
  if (!b) return { status: 'idle', active: false, serverTime: Date.now() };
  return {
    status: 'idle', active: false, serverTime: Date.now(),
    trackId: b.id, name: b.name, description: b.description, trackM: Number(b.max_hp), shape: b.shape,
    timeLimitSec: b.time_limit_sec, modelUrl: b.model_url, mindUrl: b.mind_url, rewardText: b.reward_text,
  };
}

function buildApp() {
  const app = createApp('boss');

  app.get('/api/boss/current', requireAuth(), async (_req, res) => {
    res.json(await currentBossView());
  });

  return finalize(app);
}

function start(port) {
  const server = listen(buildApp(), port, 'boss-service');
  return { server, close: () => new Promise((r) => server.close(r)) };
}

module.exports = { buildApp, start, currentBossView };
