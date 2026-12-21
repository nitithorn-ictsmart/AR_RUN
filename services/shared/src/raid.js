'use strict';
// state ของ raid ปัจจุบัน ใช้ร่วมกันระหว่าง attack / raid-status / admin
const { getStore } = require('./store');
const K = require('./keys');
const db = require('./db');
const log = require('./logger');
const { standings } = require('./race');

async function getCurrentRaid() {
  const raw = await getStore().get(K.current);
  return raw ? JSON.parse(raw) : null;
}

function isActive(raid, now = Date.now()) {
  return !!raid && raid.status === 'running' && now < raid.endsAt;
}

// จบรอบได้ครั้งเดียว (lock ด้วย SET NX) status: finished (หมดเวลา / มีคนถึงเส้นชัยครบ) | stopped (admin สั่ง)
async function endRaid(raidId, status) {
  const store = getStore();
  if (!(await store.set(K.ending(raidId), status, { nx: true, ex: 3600 }))) return false;

  await db.query(`UPDATE raids SET status = $2, ended_at = now() WHERE id = $1 AND status = 'running'`, [raidId, status]);

  const raid = await getCurrentRaid();
  if (raid && raid.raidId === raidId) {
    // เก็บเวลาแข่งตอนจบไว้ ไม่ให้นาฬิกาเดินต่อหลังจบ
    raid.remainingMs = raid.status === 'paused' ? raid.remainingMs : Math.max(0, raid.endsAt - Date.now());
    raid.status = status;
    raid.endedAt = Date.now();
    await store.set(K.current, JSON.stringify(raid));
  }
  const podium = await standings(raidId, 3);
  await store.publish(K.CHANNEL, { type: 'race_end', raidId, status, podium });
  log.info('raid ended', { raidId, status, winner: podium[0]?.name });
  return true;
}

// หยุดชั่วคราว: เก็บเวลาที่เหลือไว้ แล้วหยุดรับการแตะ (ระยะ/Power/บัฟยังอยู่ใน Redis ตามเดิม)
// ใน PostgreSQL raid ยังเป็น 'running' เพื่อให้มี raid ที่ยังไม่จบได้แค่รอบเดียว (raids_one_running)
async function pauseRaid(raidId) {
  const raid = await getCurrentRaid();
  if (!raid || raid.raidId !== raidId || !isActive(raid)) return false;
  raid.status = 'paused';
  raid.remainingMs = Math.max(0, raid.endsAt - Date.now());
  raid.pausedAt = Date.now();
  await getStore().set(K.current, JSON.stringify(raid));
  await getStore().publish(K.CHANNEL, { type: 'raid_pause', raidId, remainingMs: raid.remainingMs });
  log.info('raid paused', { raidId, remainingMs: raid.remainingMs });
  return true;
}

async function resumeRaid(raidId) {
  const raid = await getCurrentRaid();
  if (!raid || raid.raidId !== raidId || raid.status !== 'paused') return false;
  raid.endsAt = Date.now() + (raid.remainingMs || 0);
  raid.status = 'running';
  delete raid.remainingMs;
  delete raid.pausedAt;
  await db.query(`UPDATE raids SET ends_at = $2 WHERE id = $1 AND status = 'running'`, [raidId, new Date(raid.endsAt)]);
  await getStore().set(K.current, JSON.stringify(raid));
  await getStore().publish(K.CHANNEL, { type: 'raid_resume', raidId, endsAt: raid.endsAt });
  log.info('raid resumed', { raidId, endsAt: raid.endsAt });
  return true;
}

module.exports = { getCurrentRaid, isActive, endRaid, pauseRaid, resumeRaid };
