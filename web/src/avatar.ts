// ตัวละครของผู้เล่น: "สีผิว-สีเสื้อ-หมวก" เช่น "1-3-2"
// จำนวนตัวเลือกต้องตรงกับ AVATAR_RE ใน services/shared/src/avatar.js (ผิว 0–3, เสื้อ 0–7, หมวก 0–5)
// วาดด้วย Canvas 2D ใช้ทั้งฉากวิ่งบนมือถือ (RunStage), ตัวเลือกตอนเข้าเล่น และจอทีวี (รูป data URL)

export const SKINS = ['#ffe0c2', '#ffc58f', '#d9955f', '#8d5a3b'];
export const SHIRTS = ['#ff4d6d', '#3d8bff', '#3ddc97', '#ffb020', '#a66bff', '#ff7ad9', '#20c9c9', '#f2f2f2'];
export const HATS = ['คาดผม', 'แก๊ป', 'ไหมพรม', 'หูแมว', 'มงกุฎ', 'ผมฟู'];
export const DEFAULT_AVATAR = '0-0-0';
const AVATAR_RE = /^[0-3]-[0-7]-[0-5]$/;

export interface Avatar { skin: number; shirt: number; hat: number }

export function parseAvatar(v: string | null | undefined): Avatar {
  const [skin, shirt, hat] = (v && AVATAR_RE.test(v) ? v : DEFAULT_AVATAR).split('-').map(Number);
  return { skin, shirt, hat };
}
export const avatarKey = (a: Avatar) => `${a.skin}-${a.shirt}-${a.hat}`;
export function randomAvatar(): string {
  const r = (n: number) => Math.floor(Math.random() * n);
  return avatarKey({ skin: r(SKINS.length), shirt: r(SHIRTS.length), hat: r(HATS.length) });
}

/** ทำสีให้เข้มลง (ใช้กับแขน/ขาข้างหลัง) */
function shade(hex: string, k = 0.78) {
  const n = parseInt(hex.slice(1), 16);
  const c = (s: number) => Math.round(((n >> s) & 255) * k);
  return `rgb(${c(16)},${c(8)},${c(0)})`;
}

export interface RunnerPose {
  phase: number; // มุมแกว่งแขนขา (เรเดียน)
  swing: number; // 0–1 แกว่งมากแค่ไหน
  x2?: boolean; // ออร่าทอง Power ×2
  aura?: number; // 0–1 ออร่าฟ้าตาม Power
}

/** วาดนักวิ่งหันขวา เท้าอยู่ที่ (x, footY) ความสูงราว 100 px ที่ scale 1 */
export function drawRunner(ctx: CanvasRenderingContext2D, x: number, footY: number, avatar: string, pose: RunnerPose) {
  const a = parseAvatar(avatar);
  const skin = SKINS[a.skin], shirt = SHIRTS[a.shirt];
  const s = Math.sin(pose.phase) * pose.swing;
  const hipY = footY - 34, shoulderY = hipY - 30;
  const hx = x + 8, hy = shoulderY - 12; // ศีรษะ
  ctx.save();
  if (pose.x2 || (pose.aura ?? 0) > 0) {
    ctx.fillStyle = pose.x2 ? 'rgba(255,212,0,.28)' : `rgba(53,224,255,${0.24 * (pose.aura ?? 0)})`;
    ctx.beginPath(); ctx.ellipse(x, hipY - 8, 30, 46, 0, 0, Math.PI * 2); ctx.fill();
  }
  ctx.lineCap = 'round';
  ctx.lineWidth = 7;
  const limb = (ax: number, ay: number, angle: number, len: number, color: string) => {
    ctx.strokeStyle = color;
    ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(ax + Math.sin(angle) * len, ay + Math.cos(angle) * len); ctx.stroke();
  };
  limb(x, hipY, -s * 0.9, 34, shade(skin)); // ขาหลัง
  limb(x, shoulderY + 4, s * 1.1, 24, shade(skin)); // แขนหลัง
  ctx.strokeStyle = shirt; ctx.lineWidth = 12;
  ctx.beginPath(); ctx.moveTo(x, hipY); ctx.lineTo(x + 5, shoulderY); ctx.stroke(); // ลำตัวโน้มไปข้างหน้า
  ctx.lineWidth = 7;
  limb(x, hipY, s * 0.9, 34, skin); // ขาหน้า
  limb(x + 4, shoulderY + 4, -s * 1.1, 24, skin); // แขนหน้า
  ctx.fillStyle = skin;
  ctx.beginPath(); ctx.arc(hx, hy, 10, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#1f2440'; ctx.fillRect(hx + 4, hy - 2, 2.5, 3); // ตา
  drawHat(ctx, a.hat, hx, hy, shirt);
  ctx.restore();
}

function drawHat(ctx: CanvasRenderingContext2D, hat: number, hx: number, hy: number, shirt: string) {
  ctx.fillStyle = '#1f2440';
  switch (hat) {
    case 1: // แก๊ป: ทรงครึ่งวงกลม + ปีกยื่นไปข้างหน้า
      ctx.fillStyle = shirt;
      ctx.beginPath(); ctx.arc(hx, hy - 3, 10.5, Math.PI, 0); ctx.fill();
      ctx.fillRect(hx, hy - 4, 16, 3.5);
      break;
    case 2: // ไหมพรม: ทรงสูง + ปอม
      ctx.fillStyle = shirt;
      ctx.beginPath(); ctx.arc(hx, hy - 2, 11, Math.PI, 0); ctx.fill();
      ctx.fillStyle = '#ffffffdd'; ctx.fillRect(hx - 11, hy - 4, 22, 4);
      ctx.beginPath(); ctx.arc(hx, hy - 14, 4, 0, Math.PI * 2); ctx.fill();
      break;
    case 3: // หูแมว
      ctx.beginPath(); ctx.arc(hx, hy - 3, 10.5, Math.PI, 0); ctx.fill();
      for (const dx of [-7, 5]) {
        ctx.beginPath(); ctx.moveTo(hx + dx - 4, hy - 9); ctx.lineTo(hx + dx + 1, hy - 19); ctx.lineTo(hx + dx + 6, hy - 9); ctx.fill();
      }
      break;
    case 4: // มงกุฎ
      ctx.fillStyle = '#1f2440'; ctx.beginPath(); ctx.arc(hx, hy - 3, 10.5, Math.PI, 0); ctx.fill();
      ctx.fillStyle = '#ffcc33';
      ctx.beginPath();
      ctx.moveTo(hx - 9, hy - 8); ctx.lineTo(hx - 9, hy - 19); ctx.lineTo(hx - 4.5, hy - 13); ctx.lineTo(hx, hy - 21);
      ctx.lineTo(hx + 4.5, hy - 13); ctx.lineTo(hx + 9, hy - 19); ctx.lineTo(hx + 9, hy - 8); ctx.closePath(); ctx.fill();
      break;
    case 5: // ผมฟู: วงกลมเล็กหลายวง
      for (const [dx, dy] of [[-8, -4], [-4, -10], [3, -11], [9, -6], [-10, 2]]) {
        ctx.beginPath(); ctx.arc(hx + dx, hy + dy, 5.5, 0, Math.PI * 2); ctx.fill();
      }
      break;
    default: // คาดผม
      ctx.beginPath(); ctx.arc(hx, hy - 3, 10.5, Math.PI, 0); ctx.fill();
      ctx.fillStyle = shirt; ctx.fillRect(hx - 10, hy - 6, 20, 4);
  }
}

const HAIR = '#1f2440';

/** วาดนักวิ่งมองจากด้านหลัง (ฉาก 3D บนมือถือ: กล้องอยู่หลังนักวิ่ง) เท้าอยู่ที่ (x, footY) สูงราว 100 px ที่ scale 1 */
export function drawRunnerBack(ctx: CanvasRenderingContext2D, x: number, footY: number, avatar: string, pose: RunnerPose) {
  const a = parseAvatar(avatar);
  const skin = SKINS[a.skin], shirt = SHIRTS[a.shirt];
  const sway = Math.sin(pose.phase) * 2 * pose.swing; // ลำตัวโยกซ้ายขวาตามจังหวะก้าว
  const hipY = footY - 36, shoulderY = hipY - 30;
  const hx = x + sway, hy = shoulderY - 12;
  ctx.save();
  if (pose.x2 || (pose.aura ?? 0) > 0) {
    ctx.fillStyle = pose.x2 ? 'rgba(255,212,0,.28)' : `rgba(53,224,255,${0.24 * (pose.aura ?? 0)})`;
    ctx.beginPath(); ctx.ellipse(x, hipY - 10, 34, 50, 0, 0, Math.PI * 2); ctx.fill();
  }
  ctx.lineCap = 'round';
  // ขา: ข้างที่ก้าวไปข้างหน้าดูสั้นลงและเท้ายกขึ้น (มองจากด้านหลัง)
  for (const side of [-1, 1]) {
    const fwd = Math.max(0, Math.sin(pose.phase + (side > 0 ? Math.PI : 0))) * pose.swing;
    const fx = x + side * 7, fy = footY - fwd * 14;
    ctx.strokeStyle = '#2a2f55'; ctx.lineWidth = 9; // กางเกงขาสั้น
    ctx.beginPath(); ctx.moveTo(x + side * 6 + sway * 0.5, hipY); ctx.lineTo(x + side * 6.5, hipY + 12); ctx.stroke();
    ctx.strokeStyle = skin; ctx.lineWidth = 7;
    ctx.beginPath(); ctx.moveTo(x + side * 6.5, hipY + 10); ctx.lineTo(fx, fy - 4); ctx.stroke();
    ctx.fillStyle = '#f2f2f2'; // รองเท้า (เห็นพื้นรองเท้าตอนยกเท้า)
    ctx.beginPath(); ctx.ellipse(fx, fy - 2, 5, 3 + fwd * 2, 0, 0, Math.PI * 2); ctx.fill();
  }
  // แขน: แกว่งสลับกับขา
  for (const side of [-1, 1]) {
    const up = Math.sin(pose.phase + (side > 0 ? 0 : Math.PI)) * pose.swing;
    ctx.strokeStyle = shade(skin); ctx.lineWidth = 6;
    ctx.beginPath(); ctx.moveTo(hx + side * 11, shoulderY + 4); ctx.lineTo(hx + side * 16, shoulderY + 20 - up * 9); ctx.stroke();
  }
  // ลำตัว (เสื้อ)
  ctx.fillStyle = shirt;
  ctx.beginPath();
  ctx.moveTo(x - 11, hipY + 2); ctx.lineTo(hx - 13, shoulderY + 6); ctx.quadraticCurveTo(hx - 13, shoulderY, hx - 7, shoulderY);
  ctx.lineTo(hx + 7, shoulderY); ctx.quadraticCurveTo(hx + 13, shoulderY, hx + 13, shoulderY + 6); ctx.lineTo(x + 11, hipY + 2);
  ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#ffffff30'; ctx.fillRect(hx - 1, shoulderY + 4, 2, hipY - shoulderY - 4); // ตะเข็บกลางหลัง
  // ศีรษะ: จากด้านหลังเห็นผมเป็นส่วนใหญ่ + หูสองข้าง
  ctx.fillStyle = skin;
  ctx.fillRect(hx - 3, shoulderY - 4, 6, 5); // คอ
  ctx.beginPath(); ctx.arc(hx - 10, hy + 1, 2.5, 0, Math.PI * 2); ctx.arc(hx + 10, hy + 1, 2.5, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = HAIR;
  ctx.beginPath(); ctx.arc(hx, hy, 10, 0, Math.PI * 2); ctx.fill();
  drawHatBack(ctx, a.hat, hx, hy, shirt);
  ctx.restore();
}

function drawHatBack(ctx: CanvasRenderingContext2D, hat: number, hx: number, hy: number, shirt: string) {
  switch (hat) {
    case 1: // แก๊ป: ทรงโดม + ช่องสายรัดด้านหลัง
      ctx.fillStyle = shirt; ctx.beginPath(); ctx.arc(hx, hy - 1, 10.5, Math.PI, 0); ctx.fill();
      ctx.fillStyle = HAIR; ctx.fillRect(hx - 3, hy - 3, 6, 2.5);
      break;
    case 2: // ไหมพรม: โดมสูง + ขอบพับ + ปอม
      ctx.fillStyle = shirt; ctx.beginPath(); ctx.arc(hx, hy - 1, 11, Math.PI, 0); ctx.fill();
      ctx.fillStyle = '#ffffffdd'; ctx.fillRect(hx - 11, hy - 3, 22, 4);
      ctx.beginPath(); ctx.arc(hx, hy - 13, 4, 0, Math.PI * 2); ctx.fill();
      break;
    case 3: // หูแมว
      ctx.fillStyle = HAIR;
      for (const dx of [-7, 7]) {
        ctx.beginPath(); ctx.moveTo(hx + dx - 5, hy - 6); ctx.lineTo(hx + dx, hy - 17); ctx.lineTo(hx + dx + 5, hy - 6); ctx.fill();
      }
      break;
    case 4: // มงกุฎ
      ctx.fillStyle = '#ffcc33';
      ctx.beginPath();
      ctx.moveTo(hx - 9, hy - 7); ctx.lineTo(hx - 9, hy - 18); ctx.lineTo(hx - 4.5, hy - 12); ctx.lineTo(hx, hy - 20);
      ctx.lineTo(hx + 4.5, hy - 12); ctx.lineTo(hx + 9, hy - 18); ctx.lineTo(hx + 9, hy - 7); ctx.closePath(); ctx.fill();
      break;
    case 5: // ผมฟู
      ctx.fillStyle = HAIR;
      for (const [dx, dy] of [[-8, -4], [-4, -10], [4, -10], [8, -4], [-10, 3], [10, 3], [0, -6]]) {
        ctx.beginPath(); ctx.arc(hx + dx, hy + dy, 5.5, 0, Math.PI * 2); ctx.fill();
      }
      break;
    default: // คาดผม
      ctx.fillStyle = shirt; ctx.fillRect(hx - 10, hy - 5, 20, 4);
  }
}

// รูปนิ่ง (ใช้กับ <img>) แคชไว้ต่อตัวละคร: จอทีวีวาดซ้ำทุก 250 ms ไม่ต้องสร้างใหม่
const imgCache = new Map<string, string>();
export function avatarImage(avatar: string): string {
  const key = avatarKey(parseAvatar(avatar));
  let url = imgCache.get(key);
  if (!url) {
    const c = document.createElement('canvas');
    c.width = 120; c.height = 150;
    const ctx = c.getContext('2d')!;
    ctx.scale(1.2, 1.2);
    drawRunner(ctx, 45, 118, key, { phase: 1.1, swing: 0.9 });
    url = c.toDataURL();
    imgCache.set(key, url);
  }
  return url;
}
