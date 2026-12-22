import type { BottleType } from '../skills';
import { DEFAULT_AVATAR, drawRunner } from '../avatar';

// ฉากวิ่งบนมือถือแบบ 2D มองด้านข้าง (Blueprint ข้อ 5.1): นักวิ่งอยู่ซ้ายจอ ฉากหลังเลื่อนตามระยะ ขวดไหลมาจากขวา
// วาดด้วย Canvas 2D อย่างเดียว ให้มือถือรุ่นเก่าไม่หนืด
// camera = วิดีโอกล้องหลังเป็นฉากหลัง (canvas โปร่งใสทับ), plain = ไม่ใช้กล้อง
export type StageMode = 'camera' | 'plain';
export interface StageBottle { id: number; type: BottleType; t: number }
/** นักวิ่งคนอื่นที่อยู่ใกล้ (จาก Server ทุกครั้งที่ส่งการกด) วาดเป็นเงาจาง ๆ บนลู่ */
export interface StageRunner { id: number; distanceCm: number; avatar: string; name: string }

const RUNNER_X = 0.2; // ตำแหน่งนักวิ่ง (สัดส่วนความกว้างจอ)
const GROUND_Y = 0.52; // พื้นสนาม (สัดส่วนความสูงจอ) อยู่เหนือปุ่มด้านล่าง ไม่ให้นิ้วบังขวด
const PX_PER_M = 34; // ฉากหลังเลื่อน 34 px ต่อ 1 เมตร
const PICK_PX = 56;
const GHOST_SCALE = 0.8; // เงาของคนอื่นเล็กกว่าและอยู่ลู่ด้านใน
const GHOST_ALPHA = 0.5; // แตะห่างจากขวดไม่เกินนี้ถือว่าโดน
const BOTTLE: Record<BottleType, { body: string; cap: string; label?: string }> = {
  water: { body: '#4fc3ff', cap: '#1565c0', label: '#ffffff' },
  empty: { body: 'rgba(215,222,232,.55)', cap: '#8a8f98' },
  beer: { body: '#b8741a', cap: '#d4af37', label: '#2e7d32' },
};

export class RunStage {
  private canvas = document.createElement('canvas');
  private ctx = this.canvas.getContext('2d')!;
  private video?: HTMLVideoElement;
  private resizeObs?: ResizeObserver;
  private raf = 0;
  private w = 0;
  private h = 0;
  private bottles = new Map<number, StageBottle>();
  private popping = new Map<number, { b: StageBottle; x: number; y: number; at: number }>();
  private pos = new Map<number, { x: number; y: number }>(); // ตำแหน่งบนจอล่าสุด (ใช้ตอนแตะ)
  private distanceM = 0;
  private lastDistanceM = 0;
  private speed = 0; // ม./วินาที (แอนิเมชันขา)
  private phase = 0;
  private jumpT = 0;
  private boost = 0;
  private x2 = false;
  private power = 3;
  private lastFrame = performance.now();
  private raceNow = () => 0;
  private travelMs = 2000;
  private trackM = 200;
  private avatar = DEFAULT_AVATAR;
  // นักวิ่งที่อยู่ใกล้: เก็บเป็น "ห่างจากเราเท่าไร" ตามค่าของ Server (offsetM) แล้ววาดเทียบกับตำแหน่งที่เราเห็นบนจอ
  // ตำแหน่งของเราบนจอนำหน้าค่าใน Server (รวมการกดที่ยังไม่ได้ส่ง) ถ้าเทียบระยะของคนอื่นกับจอตรง ๆ
  // คนที่วิ่งเท่ากันจะดูช้ากว่าเราตลอด (ช้าประมาณรอบการส่ง 1 วินาที)
  private ghosts = new Map<number, StageRunner & { offsetM: number; shownOffM: number; lastM: number; speed: number; phase: number }>();

  private constructor(private container: HTMLElement, private mode: StageMode) {}

  static async create(container: HTMLElement, mode: StageMode) {
    const s = new RunStage(container, mode);
    await s.init();
    return s;
  }

  private async init() {
    if (this.mode === 'camera') await this.startCameraBackground(); // ไม่ได้สิทธิ์กล้อง → throw
    Object.assign(this.canvas.style, { position: 'absolute', inset: '0', width: '100%', height: '100%' });
    this.container.appendChild(this.canvas);
    const resize = () => {
      const dpr = Math.min(devicePixelRatio || 1, 2);
      this.w = this.container.clientWidth;
      this.h = this.container.clientHeight;
      this.canvas.width = Math.round(this.w * dpr);
      this.canvas.height = Math.round(this.h * dpr);
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    this.resizeObs = new ResizeObserver(resize);
    this.resizeObs.observe(this.container);
    const loop = () => { this.frame(); this.raf = requestAnimationFrame(loop); };
    this.raf = requestAnimationFrame(loop);
  }

  private async startCameraBackground() {
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.setAttribute('playsinline', ''); // iOS Safari
    Object.assign(video.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', objectFit: 'cover' });
    video.srcObject = stream;
    this.container.appendChild(video);
    this.video = video;
    await video.play();
  }

  configure(opts: { raceNow: () => number; travelMs: number; trackM: number; avatar?: string }) {
    if (opts.avatar) this.avatar = opts.avatar;
    this.raceNow = opts.raceNow;
    this.travelMs = opts.travelMs;
    this.trackM = opts.trackM;
  }

  /** ระยะที่แสดง (เมตร) */
  setDistance(m: number) { this.distanceM = m; }
  setPower(level: number, x2: boolean) { this.power = level; this.x2 = x2; }

  /** นักวิ่งที่อยู่ใกล้ชุดล่าสุดจาก Server + ระยะของเราใน Server จากคำตอบเดียวกัน (คนที่ไม่อยู่ในชุดแล้วหายไป) */
  setNearby(list: StageRunner[], myServerCm: number) {
    const seen = new Set<number>();
    for (const r of list) {
      seen.add(r.id);
      const offsetM = (r.distanceCm - myServerCm) / 100;
      const g = this.ghosts.get(r.id);
      if (g) Object.assign(g, r, { offsetM });
      else this.ghosts.set(r.id, { ...r, offsetM, shownOffM: offsetM, lastM: this.distanceM + offsetM, speed: 0, phase: r.id });
    }
    for (const id of this.ghosts.keys()) if (!seen.has(id)) this.ghosts.delete(id);
  }

  /** ขวดที่รู้จักทั้งหมด (จาก Server) ไม่รวมที่แตะไปแล้ว */
  syncBottles(list: StageBottle[], taken: Set<number>) {
    this.bottles.clear();
    for (const b of list) if (!taken.has(b.id)) this.bottles.set(b.id, b);
  }

  /** หาขวดที่แตะโดนจากพิกัดหน้าจอ */
  pick(clientX: number, clientY: number): StageBottle | null {
    const rect = this.canvas.getBoundingClientRect();
    const x = clientX - rect.left, y = clientY - rect.top;
    let best: StageBottle | null = null;
    let bestD = PICK_PX;
    for (const [id, p] of this.pos) {
      const b = this.bottles.get(id);
      if (!b) continue;
      const d = Math.hypot(p.x - x, p.y - y);
      if (d < bestD) { best = b; bestD = d; }
    }
    return best;
  }

  /** แตะเก็บแล้ว: เด้งขึ้นแล้วหายไป */
  collected(id: number) {
    const b = this.bottles.get(id);
    const p = this.pos.get(id);
    if (b && p) this.popping.set(id, { b, x: p.x, y: p.y, at: performance.now() });
    this.bottles.delete(id);
  }

  jump() { if (this.jumpT <= 0) this.jumpT = 0.42; }
  powerFx() { this.boost = 1.2; }

  private frame() {
    const now = performance.now();
    const dt = Math.min((now - this.lastFrame) / 1000, 0.05);
    this.lastFrame = now;
    const inst = dt > 0 ? (this.distanceM - this.lastDistanceM) / dt : 0;
    this.lastDistanceM = this.distanceM;
    this.speed += (Math.max(0, Math.min(inst, 15)) - this.speed) * Math.min(1, dt * 4);
    this.phase += dt * (3 + this.speed * 3.2);
    if (this.jumpT > 0) this.jumpT = Math.max(0, this.jumpT - dt);
    if (this.boost > 0) this.boost = Math.max(0, this.boost - dt);

    const { ctx, w, h } = this;
    const gy = h * GROUND_Y;
    const rx = w * RUNNER_X;
    const scroll = this.distanceM * PX_PER_M;
    ctx.clearRect(0, 0, w, h);

    // ฉากหลัง (เฉพาะโหมดไม่ใช้กล้อง): ท้องฟ้า + ตึกเลื่อนช้า (parallax)
    if (this.mode === 'plain') {
      const sky = ctx.createLinearGradient(0, 0, 0, gy);
      sky.addColorStop(0, '#0f2a52'); sky.addColorStop(1, '#3a6ea5');
      ctx.fillStyle = sky; ctx.fillRect(0, 0, w, gy);
      ctx.fillStyle = '#ffffff18';
      for (let i = 0; i < 12; i++) {
        const bw = 60 + ((i * 37) % 50), bh = 60 + ((i * 53) % 110);
        const x = ((i * 97 - scroll * 0.25) % (w + 200) + w + 200) % (w + 200) - 100;
        ctx.fillRect(x, gy - bh, bw, bh);
      }
      ctx.fillStyle = '#2f7d4a'; ctx.fillRect(0, gy + 46, w, h - gy - 46);
    }

    // ลู่วิ่ง: แถบสีอิฐ + เส้นขอบ + ป้ายระยะทุก 10 ม.
    ctx.fillStyle = this.mode === 'camera' ? 'rgba(181,72,47,.72)' : '#b5482f';
    ctx.fillRect(0, gy - 6, w, 52);
    ctx.fillStyle = '#ffffffcc';
    ctx.fillRect(0, gy - 6, w, 3); ctx.fillRect(0, gy + 43, w, 3);
    ctx.font = 'bold 12px system-ui, sans-serif';
    ctx.textAlign = 'center';
    const firstM = Math.floor((this.distanceM - rx / PX_PER_M) / 10) * 10;
    for (let m = firstM; m <= this.distanceM + (w - rx) / PX_PER_M + 10; m += 10) {
      if (m < 0 || m > this.trackM) continue;
      const x = rx + (m - this.distanceM) * PX_PER_M;
      ctx.fillStyle = '#ffffff55'; ctx.fillRect(x - 1, gy - 6, 2, 52);
      ctx.fillStyle = '#fff'; ctx.fillText(`${m}`, x, gy + 62);
    }
    // ขีดเลื่อนบนลู่ ให้เห็นว่ากำลังวิ่ง
    ctx.fillStyle = '#ffffff30';
    for (let x = -((scroll % 40) + 40); x < w; x += 40) ctx.fillRect(x, gy + 19, 18, 3);

    // เส้นชัย
    const fx = rx + (this.trackM - this.distanceM) * PX_PER_M;
    if (fx < w + 20) {
      for (let i = 0; i < 13; i++) for (let j = 0; j < 2; j++) {
        ctx.fillStyle = (i + j) % 2 ? '#111' : '#fff';
        ctx.fillRect(fx + j * 8, gy - 6 + i * 4, 8, 4);
      }
      ctx.fillStyle = '#fff'; ctx.font = 'bold 16px system-ui, sans-serif'; ctx.fillText('🏁', fx + 8, gy - 14);
    }

    // นักวิ่งคนอื่นที่อยู่ใกล้: เงาจาง ๆ บนลู่ด้านใน พร้อมชื่อ
    ctx.font = 'bold 11px system-ui, sans-serif';
    for (const g of this.ghosts.values()) {
      g.shownOffM += (g.offsetM - g.shownOffM) * Math.min(1, dt * 3);
      const shownM = Math.min(this.trackM, this.distanceM + g.shownOffM);
      const v = dt > 0 ? (shownM - g.lastM) / dt : 0;
      g.lastM = shownM;
      g.speed += (Math.max(0, Math.min(v, 15)) - g.speed) * Math.min(1, dt * 4);
      g.phase += dt * (3 + g.speed * 3.2);
      const x = rx + (shownM - this.distanceM) * PX_PER_M;
      if (x < -40 || x > w + 40) continue;
      ctx.save();
      ctx.globalAlpha = GHOST_ALPHA;
      ctx.translate(x, gy + 8);
      ctx.scale(GHOST_SCALE, GHOST_SCALE);
      drawRunner(ctx, 0, 0, g.avatar, { phase: g.phase, swing: Math.min(1, 0.2 + g.speed / 5) });
      ctx.restore();
      ctx.fillStyle = '#ffffffcc';
      ctx.fillText(g.name, x + 4, gy + 8 - 104 * GHOST_SCALE);
    }

    // เส้นความเร็วตอน Power x2
    if (this.x2 || this.boost > 0) {
      ctx.strokeStyle = this.x2 ? 'rgba(255,212,0,.55)' : 'rgba(255,255,255,.4)';
      ctx.lineWidth = 2;
      for (let i = 0; i < 8; i++) {
        const y = gy - 120 + ((i * 29 + now / 7) % 130);
        const x = ((i * 113 - now * 0.9) % w + w) % w;
        ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + 40, y); ctx.stroke();
      }
    }

    // ขวด: ถึงตัวนักวิ่งเมื่อ raceNow = t เห็นบนจอตั้งแต่ t - travelMs (ไหลมาจากขวา)
    const race = this.raceNow();
    this.pos.clear();
    for (const b of this.bottles.values()) {
      const k = (b.t - race) / this.travelMs; // 1 = ขอบขวา, 0 = ถึงตัว
      if (k > 1.02 || k < -0.35) continue;
      const x = rx + k * (w - rx - 24);
      const y = gy - 34 + Math.sin((now / 300) + b.id) * 3;
      this.pos.set(b.id, { x, y });
      this.drawBottle(b.type, x, y, 1);
    }
    for (const [id, p] of this.popping) {
      const a = (now - p.at) / 450;
      if (a >= 1) { this.popping.delete(id); continue; }
      this.drawBottle(p.b.type, p.x, p.y - a * 60, 1 - a, 1 + a * 0.6);
    }

    // นักวิ่ง
    const jumpY = this.jumpT > 0 ? Math.sin((1 - this.jumpT / 0.42) * Math.PI) * 46 : 0;
    this.drawRunner(rx, gy + 20 - jumpY);
  }

  private drawBottle(type: BottleType, x: number, y: number, alpha: number, scale = 1) {
    const { ctx } = this;
    const c = BOTTLE[type];
    ctx.save();
    ctx.globalAlpha = Math.max(0, alpha);
    ctx.translate(x, y);
    ctx.scale(scale, scale);
    // วงใต้ขวด: เขียว = เก็บ, แดง = อย่าแตะ
    ctx.strokeStyle = type === 'water' ? '#3ddc97' : '#ff4d6d';
    ctx.lineWidth = 3;
    ctx.beginPath(); ctx.ellipse(0, 26, 20, 6, 0, 0, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = c.body;
    ctx.strokeStyle = '#0006'; ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(-11, 24); ctx.lineTo(-11, -4); ctx.quadraticCurveTo(-11, -12, -5, -16); ctx.lineTo(-5, -24);
    ctx.lineTo(5, -24); ctx.lineTo(5, -16); ctx.quadraticCurveTo(11, -12, 11, -4); ctx.lineTo(11, 24); ctx.closePath();
    ctx.fill(); ctx.stroke();
    ctx.fillStyle = c.cap; ctx.fillRect(-6, -30, 12, 7);
    if (c.label) { ctx.fillStyle = c.label; ctx.fillRect(-11, 2, 22, 10); }
    if (type === 'water') { ctx.fillStyle = '#1565c0'; ctx.font = 'bold 9px system-ui'; ctx.textAlign = 'center'; ctx.fillText('H₂O', 0, 10); }
    ctx.restore();
  }

  private drawRunner(x: number, footY: number) {
    const { ctx } = this;
    ctx.fillStyle = '#0005'; // เงา
    ctx.beginPath(); ctx.ellipse(x, this.h * GROUND_Y + 22, 18, 4, 0, 0, Math.PI * 2); ctx.fill();
    drawRunner(ctx, x, footY, this.avatar, {
      phase: this.phase, swing: Math.min(1, 0.2 + this.speed / 5), x2: this.x2, aura: Math.max(0, (this.power - 3) / 2),
    });
  }

  dispose() {
    cancelAnimationFrame(this.raf);
    this.resizeObs?.disconnect();
    this.canvas.remove();
    const stream = this.video?.srcObject as MediaStream | null;
    stream?.getTracks().forEach((t) => t.stop());
    this.video?.remove();
  }
}
