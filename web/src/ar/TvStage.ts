import { drawRunner } from '../avatar';
import { fmtRace, type TopEntry } from '../useRaidStatus';

// ลู่ Top 10 บนจอทีวีแบบ 3D หลอกตา (Canvas 2D): มองสนามเฉียงจากด้านหน้า ลู่ 10 ลู่เรียงลึกเข้าไป
// อันดับ 1 อยู่ลู่หน้าสุด (ใหญ่สุด อ่านง่ายสุด) วิ่งจากซ้ายไปเส้นชัยด้านขวา
// แซงกันแล้วนักวิ่งเลื่อนข้ามลู่นุ่ม ๆ ชื่อ/ระยะอยู่คอลัมน์ซ้าย/ขวา ขนาดตัวอักษรย่อตามความลึกเล็กน้อยเท่านั้น (ต้องอ่านจากไกลได้)
const LANES = 10;
const BACK_SCALE = 0.72; // ลู่หลังสุดย่อเหลือเท่านี้ของลู่หน้าสุด
const DZ = (1 / BACK_SCALE - 1) / LANES; // ความลึกต่อลู่ (scale = 1 / (1 + DZ × ลู่))
const MEDAL = ['🥇', '🥈', '🥉'];

/** row/p = ลู่และระยะ (0–1) ที่แสดงอยู่ เลื่อนเข้าหา target/targetP จาก snapshot ล่าสุด */
interface Runner { e: TopEntry; row: number; target: number; p: number; targetP: number; lastP: number; speed: number; phase: number }

export class TvStage {
  private canvas = document.createElement('canvas');
  private ctx = this.canvas.getContext('2d')!;
  private resizeObs: ResizeObserver;
  private raf = 0;
  private w = 0;
  private h = 0;
  private trackM = 1;
  private runners = new Map<number, Runner>();
  private lastFrame = performance.now();

  constructor(container: HTMLElement) {
    Object.assign(this.canvas.style, { position: 'absolute', inset: '0', width: '100%', height: '100%' });
    container.appendChild(this.canvas);
    const resize = () => {
      const dpr = Math.min(devicePixelRatio || 1, 2);
      this.w = container.clientWidth;
      this.h = container.clientHeight;
      this.canvas.width = Math.round(this.w * dpr);
      this.canvas.height = Math.round(this.h * dpr);
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    this.resizeObs = new ResizeObserver(resize);
    this.resizeObs.observe(container);
    const loop = () => { this.frame(); this.raf = requestAnimationFrame(loop); };
    this.raf = requestAnimationFrame(loop);
  }

  /** Top 10 ล่าสุดจาก snapshot (เรียงตามอันดับแล้ว) */
  setTop(top: TopEntry[], trackM: number) {
    this.trackM = trackM || 1;
    const seen = new Set<number>();
    top.slice(0, LANES).forEach((e, i) => {
      seen.add(e.empId);
      const p = e.finishMs != null ? 1 : Math.min(1, e.distanceM / this.trackM);
      const r = this.runners.get(e.empId);
      if (r) Object.assign(r, { e, target: i, targetP: p });
      else this.runners.set(e.empId, { e, row: i, target: i, p, targetP: p, lastP: p, speed: 0, phase: e.empId });
    });
    for (const id of this.runners.keys()) if (!seen.has(id)) this.runners.delete(id);
  }

  // ---------- perspective ----------
  private scaleOf(row: number) { return 1 / (1 + DZ * row); }
  /** พื้นสนาม: ลู่หน้าสุด (scale 1) ล่างสุดของ canvas ลู่หลังสุดอยู่ด้านบน เส้นขอบฟ้าอยู่สูงเหนือ canvas */
  private yOf(s: number) {
    const front = this.h * 0.97, back = this.h * 0.16;
    const hy = (back - BACK_SCALE * front) / (1 - BACK_SCALE);
    return hy + (front - hy) * s;
  }
  private trackL() { return this.w * 0.24; }
  private trackR() { return this.w * 0.86; }
  /** p = 0 เส้นเริ่ม, 1 = เส้นชัย ที่ความลึก s (ลู่ย่อเข้าหากึ่งกลาง) */
  private xOf(p: number, s: number) {
    const cx = (this.trackL() + this.trackR()) / 2, half = (this.trackR() - this.trackL()) / 2;
    return cx + (p * 2 - 1) * half * s;
  }

  private frame() {
    const now = performance.now();
    const dt = Math.min((now - this.lastFrame) / 1000, 0.05);
    this.lastFrame = now;
    const { ctx, w, h } = this;
    ctx.clearRect(0, 0, w, h);
    if (!w || !h) return;
    this.drawGround();

    // ระยะจาก snapshot ขยับทีละชุดทุก ~1 วินาที (มือถือส่งการกดเป็นชุด) → เลื่อนนุ่ม ๆ ไม่กระตุก
    for (const r of this.runners.values()) {
      r.row += (r.target - r.row) * Math.min(1, dt * 4);
      r.p += (r.targetP - r.p) * Math.min(1, dt * 2);
      const v = dt > 0 ? ((r.p - r.lastP) * this.trackM) / dt : 0;
      r.lastP = r.p;
      r.speed += (Math.max(0, Math.min(v, 15)) - r.speed) * Math.min(1, dt * 3);
      r.phase += dt * (3 + r.speed * 3.2);
    }
    // วาดลู่หลังก่อน ลู่หน้าทับ
    const list = [...this.runners.values()].sort((a, b) => b.row - a.row);
    for (const r of list) this.drawLaneFill(r);
    this.drawFinishFlag();
    for (const r of list) this.drawRunnerAt(r);
    for (const r of list) this.drawLabels(r);
  }

  private quad(p1: number, p2: number, s1: number, s2: number) {
    const { ctx } = this;
    ctx.beginPath();
    ctx.moveTo(this.xOf(p1, s1), this.yOf(s1)); ctx.lineTo(this.xOf(p2, s1), this.yOf(s1));
    ctx.lineTo(this.xOf(p2, s2), this.yOf(s2)); ctx.lineTo(this.xOf(p1, s2), this.yOf(s2));
    ctx.closePath(); ctx.fill();
  }

  /** ลู่ 10 ลู่ + เส้นแบ่ง + ป้ายระยะ + อัฒจันทร์ด้านหลัง */
  private drawGround() {
    const { ctx } = this;
    const sBack = this.scaleOf(LANES);
    // อัฒจันทร์ + ป้ายชื่อเกมด้านหลังลู่
    const yb = this.yOf(sBack);
    ctx.fillStyle = '#1b1f3a';
    ctx.fillRect(this.xOf(-0.06, sBack), yb - this.h * 0.09, this.xOf(1.06, sBack) - this.xOf(-0.06, sBack), this.h * 0.09);
    const crowd = ['#ff4d6d', '#ffcc33', '#35e0ff', '#3ddc97', '#a66bff', '#f2f2f2'];
    for (let i = 0; i < 70; i++) {
      const p = -0.04 + (i / 70) * 1.08;
      ctx.fillStyle = crowd[(i * 7) % crowd.length];
      ctx.beginPath(); ctx.arc(this.xOf(p, sBack), yb - this.h * (0.065 - (i % 2) * 0.025), this.h * 0.009, 0, Math.PI * 2); ctx.fill();
    }
    ctx.fillStyle = '#ff4d6d';
    ctx.fillRect(this.xOf(-0.06, sBack), yb - this.h * 0.025, this.xOf(1.06, sBack) - this.xOf(-0.06, sBack), this.h * 0.025);
    ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.font = `900 ${this.h * 0.02}px system-ui, sans-serif`;
    ctx.fillText('AR MONSTER RUN', this.xOf(0.5, sBack), yb - this.h * 0.006);
    // ลู่
    for (let i = LANES - 1; i >= 0; i--) {
      const s1 = this.scaleOf(i), s2 = this.scaleOf(i + 1);
      ctx.fillStyle = i % 2 ? '#a33f29' : '#b5482f';
      this.quad(-0.03, 1.03, s1, s2);
      ctx.fillStyle = '#ffffff55'; // เส้นแบ่งลู่
      ctx.fillRect(this.xOf(-0.03, s2), this.yOf(s2) - 1, this.xOf(1.03, s2) - this.xOf(-0.03, s2), 2);
    }
    ctx.fillStyle = '#ffffffcc';
    ctx.fillRect(this.xOf(-0.03, 1), this.yOf(1) - 1, this.xOf(1.03, 1) - this.xOf(-0.03, 1), 3);
    // เส้นเริ่ม + ขีดระยะทุก 10% ของสนาม
    for (let k = 0; k < 10; k++) {
      ctx.fillStyle = k ? '#ffffff22' : '#ffffffcc';
      const p = k / 10, sF = 1, sB = sBack;
      ctx.beginPath();
      ctx.moveTo(this.xOf(p, sF) - 1.5, this.yOf(sF)); ctx.lineTo(this.xOf(p, sF) + 1.5, this.yOf(sF));
      ctx.lineTo(this.xOf(p, sB) + 1.5, this.yOf(sB)); ctx.lineTo(this.xOf(p, sB) - 1.5, this.yOf(sB));
      ctx.closePath(); ctx.fill();
    }
    // เส้นชัย: ลายหมากรุก 2 คอลัมน์ ตลอดแนวลู่
    for (let i = 0; i < LANES * 2; i++) for (let c = 0; c < 2; c++) {
      ctx.fillStyle = (i + c) % 2 ? '#111' : '#fff';
      const s1 = this.scaleOf(i / 2), s2 = this.scaleOf((i + 1) / 2);
      this.quad(1 + c * 0.012, 1 + (c + 1) * 0.012, s1, s2);
    }
  }

  /** แถบสีตามหลังนักวิ่ง (ระยะที่วิ่งมาแล้ว) */
  private drawLaneFill(r: Runner) {
    const s1 = this.scaleOf(r.row), s2 = this.scaleOf(r.row + 1);
    this.ctx.fillStyle = r.e.finishMs != null ? '#ffcc3366' : '#3ddc9740';
    this.quad(0, r.p, s1, s2);
  }

  /** ธง 🏁 ที่ปลายเส้นชัยด้านหลัง */
  private drawFinishFlag() {
    const sB = this.scaleOf(LANES);
    const x = this.xOf(1.012, sB), y = this.yOf(sB);
    this.ctx.fillStyle = '#e8e8f0'; this.ctx.fillRect(x - 2, y - this.h * 0.12, 4, this.h * 0.12);
    this.ctx.font = `${this.h * 0.06}px system-ui, sans-serif`; this.ctx.textAlign = 'left';
    this.ctx.fillText('🏁', x - this.h * 0.008, y - this.h * 0.1);
  }

  private drawRunnerAt(r: Runner) {
    const { ctx } = this;
    const s = this.scaleOf(r.row + 0.5);
    const bandH = this.yOf(this.scaleOf(r.row)) - this.yOf(this.scaleOf(r.row + 1));
    const x = this.xOf(r.p, s), foot = this.yOf(s) + bandH * 0.3;
    const k = (this.h * 0.22 * s) / 100; // ตัวละครสูง ~22% ของ canvas ที่ลู่หน้าสุด
    ctx.fillStyle = '#0005';
    ctx.beginPath(); ctx.ellipse(x, foot, 22 * k, 6 * k, 0, 0, Math.PI * 2); ctx.fill();
    ctx.save();
    ctx.translate(x, foot); ctx.scale(k, k);
    if (r.e.stunned) ctx.rotate(Math.sin(performance.now() / 60) * 0.1); // ชนสิ่งกีดขวาง: ตัวเซ
    const done = r.e.finishMs != null;
    drawRunner(ctx, 0, 0, r.e.avatar ?? '', {
      phase: done ? 0 : r.phase, swing: done ? 0.15 : Math.min(1, 0.25 + r.speed / 4), x2: r.e.x2, aura: Math.max(0, (r.e.power - 3) / 2),
    });
    ctx.restore();
    if (r.e.stunned) { ctx.font = `${38 * k}px system-ui, sans-serif`; ctx.textAlign = 'center'; ctx.fillText('💥', x, foot - 90 * k); }
  }

  /** คอลัมน์ซ้าย: อันดับ ชื่อ Power | คอลัมน์ขวา: ระยะหรือเวลาเข้าเส้นชัย */
  private drawLabels(r: Runner) {
    const { ctx, w } = this;
    const s = this.scaleOf(r.row + 0.5), y = this.yOf(s);
    const f = this.h * 0.042 * (0.82 + 0.18 * s);
    const rank = r.e.rank;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center'; ctx.font = `900 ${f}px system-ui, sans-serif`; ctx.fillStyle = '#fff';
    ctx.fillText(MEDAL[rank - 1] ?? String(rank), w * 0.025, y);
    ctx.textAlign = 'left'; ctx.font = `800 ${f * 0.9}px "Noto Sans Thai", system-ui, sans-serif`;
    ctx.fillStyle = rank === 1 ? '#ffcc33' : '#eef0ff';
    ctx.fillText(this.fit(r.e.name, w * 0.17), w * 0.055, y - f * 0.25);
    ctx.font = `${r.e.x2 ? 800 : 400} ${f * 0.5}px system-ui, sans-serif`;
    ctx.fillStyle = r.e.x2 ? '#ffd400' : '#35e0ff';
    ctx.fillText(`${r.e.x2 ? '⚡×2 ' : ''}${'▮'.repeat(r.e.power)}${'▯'.repeat(Math.max(0, 5 - r.e.power))}`, w * 0.055, y + f * 0.45);
    ctx.textAlign = 'right'; ctx.font = `800 ${f * 0.85}px system-ui, sans-serif`; ctx.fillStyle = '#ffcc33';
    ctx.fillText(r.e.finishMs != null ? `🏁 ${fmtRace(r.e.finishMs)}` : `${r.e.distanceM.toFixed(1)} ม.`, w * 0.995, y);
    ctx.textBaseline = 'alphabetic';
  }

  private fit(text: string, maxW: number) {
    if (this.ctx.measureText(text).width <= maxW) return text;
    let t = text;
    while (t.length > 1 && this.ctx.measureText(`${t}…`).width > maxW) t = t.slice(0, -1);
    return `${t}…`;
  }

  dispose() {
    cancelAnimationFrame(this.raf);
    this.resizeObs.disconnect();
    this.canvas.remove();
  }
}
