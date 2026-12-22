'use strict';
// ตัวละครของผู้เล่น: "สีผิว-สีเสื้อ-หมวก" เช่น "1-3-2" (รูปร่างและสีวาดฝั่ง web: web/src/avatar.ts ต้องมีจำนวนตัวเลือกตรงกัน)
// Server เก็บเป็นข้อความสั้นที่ตรวจรูปแบบแล้วเท่านั้น ไม่รับค่าอื่นจาก client
const AVATAR_RE = /^[0-3]-[0-7]-[0-5]$/;
const DEFAULT_AVATAR = '0-0-0';

const normalizeAvatar = (v) => (typeof v === 'string' && AVATAR_RE.test(v) ? v : DEFAULT_AVATAR);

module.exports = { AVATAR_RE, DEFAULT_AVATAR, normalizeAvatar };
