'use strict';
// Redis key ทั้งหมดอยู่ที่นี่ที่เดียว ทุก key/channel นำหน้าด้วย REDIS_PREFIX (เช่น "run:") ดู Blueprint ข้อ 4.3
const { config } = require('./config');

const P = config.redisPrefix;
const keys = {
  CHANNEL: 'raid:events',
  current: 'raid:current', // JSON ของ raid ที่กำลังเล่น
  dist: (raidId) => `raid:${raidId}:dist`, // ZSET playerId -> ระยะที่วิ่งได้ (ซม.)
  finish: (raidId) => `raid:${raidId}:finish`, // ZSET playerId -> เวลาแข่งตอนถึงเส้นชัย (ms) น้อย = ถึงก่อน
  bottles: (raidId) => `raid:${raidId}:bottles`, // ZSET ตารางขวด member "id:type" คะแนน = tHit (สร้างตอนเริ่ม อ่านอย่างเดียว)
  // HASH สถานะผู้เล่นในรอบ: power, last (เวลาชุดล่าสุด), lastT, ตัวนับกันโกง (capRun, wStreak, wReact) เขียนโดย lua/tap.lua
  player: (raidId, empId) => `raid:${raidId}:p:${empId}`,
  obstacles: (raidId) => `raid:${raidId}:obstacles`, // ZSET ตารางสิ่งกีดขวาง member "id:type:lane" คะแนน = ระยะ (ซม.) สร้างตอนเริ่ม อ่านอย่างเดียว
  lanes: (raidId) => `raid:${raidId}:lanes`, // HASH employeeId -> ลู่ปัจจุบัน (-1, 0, 1) ให้คนอื่นวาดเงาถูกลู่
  got: (raidId, empId) => `raid:${raidId}:got:${empId}`, // SET id ขวดที่ผู้เล่นแตะไปแล้ว (แตะได้ขวดละครั้ง)
  names: (raidId) => `raid:${raidId}:names`, // HASH employeeId -> display name
  avatars: (raidId) => `raid:${raidId}:avatars`, // HASH employeeId -> ตัวละคร "ผิว-เสื้อ-หมวก" (avatar.js)
  ending: (raidId) => `raid:${raidId}:ending`, // lock กันจบ raid ซ้ำ
  // nonce ปัจจุบันของผู้เล่น 1 คนมีได้ทีละ 1 ค่า: ใช้แล้วหมดไป, ขอ session ใหม่จะทำให้ chain เก่าใช้ไม่ได้
  nonce: (raidId, empId) => `raid:${raidId}:nonce:${empId}`,
  flagOnce: (empId, reason) => `flag:${empId}:${reason}`,
  loginFail: (code) => `login:fail:${code}`,
  quizPending: (empId) => `quiz:pending:${empId}`,
  quizCooldown: (empId) => `quiz:cd:${empId}`,
  charge: (raidId, empId, skill) => `raid:${raidId}:charge:${empId}:${skill}`,
  // Power x2: ค่า = เวลาหมดฤทธิ์ (ms) และมี TTL เท่ากัน
  buff: (raidId, empId) => `raid:${raidId}:buff:${empId}`,
  // ผู้เล่นไม่ได้อยู่ใน PostgreSQL: id มาจากตัวนับ และชื่อถูกจองไว้ใน Redis (ห้ามซ้ำ)
  playerSeq: 'player:seq',
  playerName: (nameKey) => `player:name:${nameKey}`, // ค่า = "id:sha256(deviceKey)"
  quizSeen: (raidId, empId) => `raid:${raidId}:quizseen:${empId}`, // SET ของ quiz id ที่คนนี้เจอแล้ว
};

// ใส่ prefix ให้ทุกค่า: string ต่อหน้าตรง ๆ, function ครอบผลลัพธ์
module.exports = Object.fromEntries(
  Object.entries(keys).map(([name, v]) => [name, typeof v === 'function' ? (...a) => P + v(...a) : P + v]),
);
