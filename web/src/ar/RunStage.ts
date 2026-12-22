import type { BottleType } from '../bottles';
import { DEFAULT_AVATAR, drawRunnerBack } from '../avatar';
import { curvatureAt, type TrackShape } from './curves';

// ฉากวิ่งบนมือถือแบบ 3D หลอกตา (pseudo-3D) วาดด้วย Canvas 2D อย่างเดียว ไม่ใช้ไลบรารี 3D ให้มือถือรุ่นเก่าไม่หนืด
// กล้องอยู่ด้านหลังนักวิ่ง ลู่วิ่งพุ่งไปหาเส้นขอบฟ้า ขวดและคู่แข่งข้างหน้าวิ่งเข้าหาเราจากไกล ๆ แล้วขยายขึ้นเมื่อเข้าใกล้
// perspective: ของที่อยู่ข้างหน้าเรา d เมตร ย่อเหลือ s = CAM_M / (CAM_M + d) เท่า และอยู่สูงขึ้นไปทางขอบฟ้า
// camera = วิดีโอกล้องหลังเป็นฉากหลัง (วาดเฉพาะลู่แบบโปร่งแสงทับ), plain = ไม่ใช้กล้อง (ท้องฟ้า สนามหญ้า ต้นไม้ ตึก)
export type StageMode = 'camera' | 'plain';
export interface StageBottle { id: number; type: BottleType; t: number }
/** นักวิ่งคนอื่นที่อยู่ใกล้ (จาก Server ทุกครั้งที่ส่งการกด) วาดเป็นเงาจาง ๆ บนลู่ */
export interface StageRunner { id: number; distanceCm: number; avatar: string; name: string; lane: number }
/** สิ่งกีดขวางบนลู่: low/high ขวางทั้งลู่ (กระโดด 1 / 2 ครั้ง) wall ขวางทุกลู่ยกเว้น lane ที่โล่ง */
export interface StageObstacle { id: number; type: 'low' | 'high' | 'wall'; lane: number; cm: number }

const HORIZON_Y = 0.27; // เส้นขอบฟ้า (สัดส่วนความสูงจอ) ใต้ HUD ด้านบน
const FOOT_Y = 0.64; // เท้านักวิ่งของเรา อยู่เหนือปุ่มด้านล่าง ไม่ให้นิ้วบังขวด
const CAM_M = 7; // กล้องอยู่หลังนักวิ่งกี่เมตร (ยิ่งน้อย perspective ยิ่งแรง)
const VIEW_M = 36; // ขวดโผล่ที่ระยะนี้ข้างหน้า แล้ววิ่งเข้าหาเราภายใน BOTTLE_TRAVEL_MS (36 ม. / 2 วิ เร็วกว่าฉากหลังหลายเท่า)
const FAR_M = 70; // วาดลู่ไกลสุดเท่านี้ (ไกลกว่านั้นจางเข้าขอบฟ้า)
const TRACK_HALF = 0.46; // ครึ่งความกว้างลู่ตรงเท้าเรา (สัดส่วนความกว้างจอ)
const TILE_M = 4; // แถบสีบนลู่สลับทุก 4 ม. ให้เห็นว่ากำลังวิ่ง
const RUNNER_SCALE = 1.2;
const LANE_W = 2 / 3; // ระยะห่างระหว่างช่อง (หน่วยความกว้างลู่ -1..1 แบ่ง 3 ช่อง)
const PICK_PX = 56; // แตะห่างจากขวดไม่เกินนี้ถือว่าโดน
const GHOST_ALPHA = 0.55;
const CURVE_MAX = 0.035; // ความโค้งสูงสุดที่วาด (เรเดียน/เมตร) โค้งแรงกว่านี้ (เช่น วนกลับ) วาดเท่านี้ ไม่ให้ลู่หลุดจอ
const CURVE_GAIN = 0.15; // ความแรงของการเลื่อนลู่ซ้าย/ขวาบนจอ
const BOTTLE: Record<BottleType, { body: string; cap: string; label?: string }> = {
  water: { body: '#4fc3ff', cap: '#1565c0', label: '#ffffff' },
  empty: { body: 'rgba(215,222,232,.55)', cap: '#8a8f98' },
  beer: { body: '#b8741a', cap: '#d4af37', label: '#2e7d32' },
  power: { body: '#ffd21f', cap: '#ff8a00', label: '#7a3d00' },
};

/** ลู่ 3 ช่อง: ช่องที่ -1, 0, 1 (ขวดเลือกช่องจาก id ทุกคนเห็นตรงกัน, เราและคนอื่นอยู่ลู่ตามที่เลือกจริง) */
const laneOf = (id: number) => (((id % 3) + 3) % 3) - 1;

export class RunStage {
  private canvas = document.createElement('canvas');
  private ctx = this.canvas.getContext('2d')!;
  private video?: HTMLVideoElement;
  private resizeObs?: ResizeObserver;
  private raf = 0;
  private w = 0;
  private h = 0;
  private bottles = new Map<number, StageBottle>();
  private popping = new Map<number, { b: StageBottle; x: number; y: number; scale: number; at: number }>();
  private pos = new Map<number, { x: number; y: number; scale: number }>(); // ตำแหน่งบนจอล่าสุด (ใช้ตอนแตะ)
  private distanceM = 0;
  private lastDistanceM = 0;
  private speed = 0; // ม./วินาที (แอนิเมชันขา)
  private phase = 0;
  private jumpT = 0;
  private jumpDur = 0.5;
  private jumpH = 46;
  private lane = 0;
  private laneShown = 0;
  private stumbleT = 0;
  private obstacles: StageObstacle[] = [];
  private boost = 0;
  private x2 = false;
  private power = 3;
  private lastFrame = performance.now();
  private raceNow = () => 0;
  private travelMs = 2000;
  private trackM = 200;
  private shape: TrackShape = 'straight';
  private curveTab = new Float32Array(FAR_M + 12); // เมตรที่ลู่เลื่อนไปทางขวา ณ ที่ไกลจากเรา d เมตร (โค้งสะสม)
  private curveHere = 0; // ความโค้งตรงตัวเรา (วาดตัวเอน/ฉากหลังเลื่อน)
  private bgX = 0;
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

  configure(opts: { raceNow: () => number; travelMs: number; trackM: number; avatar?: string; shape?: TrackShape }) {
    this.shape = opts.shape ?? 'straight';
    if (opts.avatar) this.avatar = opts.avatar;
    this.raceNow = opts.raceNow;
    this.travelMs = opts.travelMs;
    this.trackM = opts.trackM;
  }

  /** ระยะที่แสดง (เมตร) */
  setDistance(m: number) { this.distanceM = m; }
  setPower(level: number, x2: boolean) { this.power = level; this.x2 = x2; }
  setLane(lane: number) { this.lane = lane; }
  setObstacles(list: StageObstacle[]) { this.obstacles = list; }
  /** ชนสิ่งกีดขวาง: จอวูบแดง ตัวสั่น */
  stumble() { this.stumbleT = 0.9; }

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
    if (b && p) this.popping.set(id, { b, x: p.x, y: p.y, scale: p.scale, at: performance.now() });
    this.bottles.delete(id);
  }

  /** กระโดดครั้งแรก = เตี้ย, กดซ้ำตอนลอยอยู่ = สูงขึ้น (ผ่านรั้วสูง) */
  jump() {
    if (this.jumpT > 0) { this.jumpH = 84; this.jumpDur = 0.62; this.jumpT = this.jumpDur * 0.55; } else { this.jumpH = 46; this.jumpDur = 0.5; this.jumpT = this.jumpDur; }
  }
  powerFx() { this.boost = 1.2; }

  // ---------- perspective ----------
  /** ของที่อยู่ข้างหน้าเรา d เมตร ย่อเหลือกี่เท่า (1 = ตรงเท้าเรา, > 1 = เลยเราไปแล้ว ใกล้กล้อง) */
  private scaleAt(dM: number) { return CAM_M / (CAM_M + Math.max(dM, -CAM_M * 0.55)); }
  private yAt(s: number) { return this.h * HORIZON_Y + this.h * (FOOT_Y - HORIZON_Y) * s; }
  /** lateral: -1 = ขอบซ้ายของลู่, 1 = ขอบขวา */
  private xAt(lateral: number, s: number) {
    // ทางเลี้ยว: ของที่อยู่ไกลกว่าเราเลื่อนไปตามโค้งสะสม (d หาจาก s)
    let off = 0;
    if (this.shape !== 'straight' && s < 1) {
      const d = Math.min(this.curveTab.length - 1.001, CAM_M * (1 / s - 1));
      const i = Math.floor(d), f = d - i;
      off = (this.curveTab[i] * (1 - f) + this.curveTab[i + 1] * f) * s * this.w * CURVE_GAIN;
    }
    return this.w / 2 + off + lateral * this.w * TRACK_HALF * s;
  }
  /** ตารางโค้งสะสมข้างหน้า: heading(u) = ∫ความโค้ง, เลื่อน(d) = ∫heading (ทำทุกเฟรมเมื่อเป็นทางเลี้ยว) */
  private buildCurveTab() {
    let head = 0, off = 0;
    this.curveTab[0] = 0;
    for (let i = 1; i < this.curveTab.length; i++) {
      head += Math.max(-CURVE_MAX, Math.min(CURVE_MAX, curvatureAt(this.shape, this.trackM, this.distanceM + i - 0.5)));
      off += head;
      this.curveTab[i] = off;
    }
  }
  /** ขวดไกล ๆ ไม่ย่อเล็กจนแตะไม่ได้ */
  private bottleScale(s: number) { return 0.45 + 0.55 * Math.min(s, 1.6); }

  private frame() {
    const now = performance.now();
    const dt = Math.min((now - this.lastFrame) / 1000, 0.05);
    this.lastFrame = now;
    const inst = dt > 0 ? (this.distanceM - this.lastDistanceM) / dt : 0;
    this.lastDistanceM = this.distanceM;
    this.speed += (Math.max(0, Math.min(inst, 15)) - this.speed) * Math.min(1, dt * 4);
    this.phase += dt * (3 + this.speed * 3.2);
    if (this.jumpT > 0) this.jumpT = Math.max(0, this.jumpT - dt);
    if (this.stumbleT > 0) this.stumbleT = Math.max(0, this.stumbleT - dt);
    this.laneShown += (this.lane - this.laneShown) * Math.min(1, dt * 12);
    if (this.boost > 0) this.boost = Math.max(0, this.boost - dt);

    const { ctx, w, h } = this;
    if (this.shape !== 'straight') {
      this.buildCurveTab();
      this.curveHere = Math.max(-CURVE_MAX, Math.min(CURVE_MAX, curvatureAt(this.shape, this.trackM, this.distanceM)));
      this.bgX -= this.curveHere * this.speed * dt * w * 1.6; // ฉากหลังไหลสวนทางโค้ง
    } else this.curveHere = 0;
    ctx.clearRect(0, 0, w, h);
    if (this.mode === 'plain') this.drawSky();
    this.drawTrack();
    if (this.mode === 'plain') this.drawScenery();
    this.drawFinish();

    // นักวิ่ง ขวด และเงาคนอื่น เรียงจากไกลไปใกล้ (ของที่ใกล้กล้องทับของที่ไกล)
    const items: { s: number; draw: () => void }[] = [];
    this.collectBottles(items, now);
    this.collectObstacles(items);
    this.collectGhosts(items, dt);
    items.push({ s: 1, draw: () => this.drawMe() });
    items.sort((a, b) => a.s - b.s);
    for (const it of items) it.draw();

    for (const [id, p] of this.popping) {
      const a = (now - p.at) / 450;
      if (a >= 1) { this.popping.delete(id); continue; }
      this.drawBottle(p.b.type, p.x, p.y - a * 60, 1 - a, p.scale * (1 + a * 0.6));
    }
    if (this.x2 || this.boost > 0) this.drawSpeedLines(now);
    if (this.stumbleT > 0) { // จอวูบแดงตอนชน
      ctx.fillStyle = `rgba(255,60,60,${(this.stumbleT / 0.9) * 0.35})`;
      ctx.fillRect(0, 0, w, h);
    }
  }

  private drawSky() {
    const { ctx, w, h } = this;
    const hy = h * HORIZON_Y;
    const sky = ctx.createLinearGradient(0, 0, 0, hy);
    sky.addColorStop(0, '#0f2a52'); sky.addColorStop(1, '#5b8fc7');
    ctx.fillStyle = sky; ctx.fillRect(0, 0, w, hy);
    // ตึกไกล ๆ ที่ขอบฟ้า (ไม่ขยับ เหมือนอยู่ไกลมาก)
    ctx.fillStyle = '#ffffff1c';
    for (let i = 0; i < 14; i++) {
      const bw = w * (0.05 + ((i * 37) % 5) * 0.012), bh = h * (0.02 + ((i * 53) % 7) * 0.008);
      const span = w * 1.05, bx = (((i / 14) * span + this.bgX) % span + span) % span;
      ctx.fillRect(bx - bw / 2, hy - bh, bw, bh);
    }
    const grass = ctx.createLinearGradient(0, hy, 0, h);
    grass.addColorStop(0, '#24603a'); grass.addColorStop(1, '#3a9a5a');
    ctx.fillStyle = grass; ctx.fillRect(0, hy, w, h - hy);
  }

  /** ลู่วิ่ง: แถบสีสลับทุก TILE_M เมตร + ขอบแดงขาว + เส้นแบ่งช่อง + ป้ายระยะทุก 10 ม. */
  private drawTrack() {
    const { ctx, w, h } = this;
    const cam = this.mode === 'camera';
    const quad = (l1: number, l2: number, s1: number, s2: number) => {
      ctx.beginPath();
      ctx.moveTo(this.xAt(l1, s1), this.yAt(s1)); ctx.lineTo(this.xAt(l2, s1), this.yAt(s1));
      ctx.lineTo(this.xAt(l2, s2), this.yAt(s2)); ctx.lineTo(this.xAt(l1, s2), this.yAt(s2));
      ctx.closePath(); ctx.fill();
    };
    const first = Math.floor((this.distanceM - CAM_M * 0.55) / TILE_M) * TILE_M;
    for (let m = first; m < this.distanceM + FAR_M; m += TILE_M) {
      const s1 = this.scaleAt(m - this.distanceM), s2 = this.scaleAt(m + TILE_M - this.distanceM);
      const odd = Math.round(m / TILE_M) % 2 !== 0;
      ctx.fillStyle = cam ? (odd ? 'rgba(163,63,41,.6)' : 'rgba(181,72,47,.6)') : (odd ? '#a33f29' : '#b5482f');
      quad(-1, 1, s1, s2);
      ctx.fillStyle = odd ? '#e8384f' : '#ffffff'; // ขอบลู่
      quad(-1.07, -1, s1, s2); quad(1, 1.07, s1, s2);
      if (!odd) { // เส้นประแบ่งช่อง
        ctx.fillStyle = '#ffffffb0';
        quad(-1 / 3 - 0.012, -1 / 3 + 0.012, s1, s2); quad(1 / 3 - 0.012, 1 / 3 + 0.012, s1, s2);
      }
    }
    // ป้ายระยะทุก 10 ม.
    ctx.textAlign = 'right';
    for (let m = Math.ceil((this.distanceM - 2) / 10) * 10; m < this.distanceM + VIEW_M; m += 10) {
      if (m <= 0 || m >= this.trackM) continue;
      const s = this.scaleAt(m - this.distanceM), y = this.yAt(s);
      ctx.fillStyle = '#ffffff99'; ctx.fillRect(this.xAt(-1, s), y - 1, this.xAt(1, s) - this.xAt(-1, s), Math.max(1, 3 * s));
      ctx.fillStyle = '#fff'; ctx.font = `bold ${Math.max(9, 16 * s)}px system-ui, sans-serif`;
      ctx.fillText(`${m}`, this.xAt(-1.12, s), y + 4 * s);
    }
    // หมอกที่ขอบฟ้า: ลู่ไกล ๆ ค่อย ๆ จางหาย
    const hy = h * HORIZON_Y;
    const fog = ctx.createLinearGradient(0, hy, 0, hy + h * 0.06);
    fog.addColorStop(0, cam ? 'rgba(0,0,0,.35)' : '#5b8fc7'); fog.addColorStop(1, cam ? 'rgba(0,0,0,0)' : '#5b8fc700');
    ctx.fillStyle = fog; ctx.fillRect(0, hy - 1, w, h * 0.06);
  }

  /** ต้นไม้ เสาไฟ ตึก สองข้างทาง (ตำแหน่งตายตัวตามระยะ ทุกคนเห็นเหมือนกัน) วิ่งผ่านเราไปเรื่อย ๆ */
  private drawScenery() {
    const { ctx } = this;
    const GAP = 9;
    const list: { m: number; side: number; kind: number }[] = [];
    for (let m = Math.floor((this.distanceM - 3) / GAP) * GAP; m < this.distanceM + FAR_M; m += GAP) {
      const j = Math.round(m / GAP);
      list.push({ m, side: j % 2 ? 1 : -1, kind: ((j * 7) % 5 + 5) % 5 });
    }
    list.sort((a, b) => b.m - a.m); // ไกลก่อน
    for (const o of list) {
      const s = this.scaleAt(o.m - this.distanceM), y = this.yAt(s);
      if (y > this.h + 40) continue;
      const x = this.xAt(o.side * (1.45 + (o.kind % 3) * 0.18), s);
      if (o.kind <= 1) { // ต้นไม้
        ctx.fillStyle = '#6b4423'; ctx.fillRect(x - 4 * s, y - 40 * s, 8 * s, 40 * s);
        ctx.fillStyle = o.kind ? '#2e8b57' : '#3aa564';
        ctx.beginPath(); ctx.arc(x, y - 52 * s, 26 * s, 0, Math.PI * 2); ctx.fill();
      } else if (o.kind === 2) { // เสาไฟ
        ctx.fillStyle = '#9aa0b5'; ctx.fillRect(x - 2 * s, y - 90 * s, 4 * s, 90 * s);
        ctx.fillStyle = '#ffe9a8'; ctx.beginPath(); ctx.arc(x - o.side * 10 * s, y - 90 * s, 6 * s, 0, Math.PI * 2); ctx.fill();
      } else { // ตึก
        const bw = 70 * s, bh = (70 + o.kind * 30) * s, bx = x - bw / 2;
        ctx.fillStyle = o.kind === 3 ? '#3b4a6b' : '#4a3b6b'; ctx.fillRect(bx, y - bh, bw, bh);
        ctx.fillStyle = '#ffe9a855';
        for (let r = 0; r < 3; r++) for (let c = 0; c < 2; c++) ctx.fillRect(bx + (12 + c * 30) * s, y - bh + (12 + r * 24) * s, 16 * s, 12 * s);
      }
    }
  }

  /** เส้นชัย: แถบหมากรุกขวางลู่ + ซุ้มประตู */
  private drawFinish() {
    const d = this.trackM - this.distanceM;
    if (d > FAR_M || d < -CAM_M * 0.5) return;
    const { ctx } = this;
    const s1 = this.scaleAt(d), s2 = this.scaleAt(d + 1.2);
    const y1 = this.yAt(s1), y2 = this.yAt(s2);
    const N = 12;
    for (let i = 0; i < N; i++) for (let r = 0; r < 2; r++) {
      ctx.fillStyle = (i + r) % 2 ? '#111' : '#fff';
      const l1 = -1 + (2 * i) / N, l2 = -1 + (2 * (i + 1)) / N;
      const ya = r ? (y1 + y2) / 2 : y1, yb = r ? y2 : (y1 + y2) / 2, sa = r ? (s1 + s2) / 2 : s1, sb = r ? s2 : (s1 + s2) / 2;
      ctx.beginPath();
      ctx.moveTo(this.xAt(l1, sa), ya); ctx.lineTo(this.xAt(l2, sa), ya); ctx.lineTo(this.xAt(l2, sb), yb); ctx.lineTo(this.xAt(l1, sb), yb);
      ctx.closePath(); ctx.fill();
    }
    // ซุ้ม: เสาสองข้าง + ป้ายด้านบน
    const top = y1 - 150 * s1, xl = this.xAt(-1.12, s1), xr = this.xAt(1.12, s1);
    ctx.fillStyle = '#e8e8f0';
    ctx.fillRect(xl - 5 * s1, top, 10 * s1, y1 - top); ctx.fillRect(xr - 5 * s1, top, 10 * s1, y1 - top);
    ctx.fillStyle = '#ff4d6d'; ctx.fillRect(xl - 5 * s1, top - 26 * s1, xr - xl + 10 * s1, 30 * s1);
    ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.font = `900 ${Math.max(8, 20 * s1)}px system-ui, sans-serif`;
    ctx.fillText('🏁 FINISH 🏁', (xl + xr) / 2, top - 4 * s1);
  }

  private collectBottles(items: { s: number; draw: () => void }[], now: number) {
    const race = this.raceNow();
    this.pos.clear();
    for (const b of this.bottles.values()) {
      const k = (b.t - race) / this.travelMs; // 1 = เพิ่งโผล่ไกล ๆ, 0 = ถึงตัวเรา, < 0 = เลยไปแล้ว
      if (k > 1 || k < -0.35) continue;
      const s = k >= 0 ? this.scaleAt(k * VIEW_M) : 1 - k * 2.6;
      const alpha = k > 0.9 ? (1 - k) / 0.1 : k < 0 ? 1 + k / 0.35 : 1;
      const scale = this.bottleScale(s);
      const x = this.xAt(laneOf(b.id) * LANE_W, s);
      const y = this.yAt(s) - 26 * scale + Math.sin(now / 300 + b.id) * 3 * scale;
      if (k >= 0) this.pos.set(b.id, { x, y, scale }); // แตะได้เฉพาะขวดที่ยังไม่เลยเราไป
      items.push({ s, draw: () => this.drawBottle(b.type, x, y, alpha, scale) });
    }
  }

  private collectObstacles(items: { s: number; draw: () => void }[]) {
    for (const o of this.obstacles) {
      const d = o.cm / 100 - this.distanceM;
      if (d > VIEW_M * 1.5 || d < -CAM_M * 0.5) continue;
      const s = this.scaleAt(d);
      items.push({ s, draw: () => this.drawObstacle(o, s) });
    }
  }

  /** รั้วเตี้ย/สูง: เสา 2 ต้น + คานลายเหลืองดำ ขวางทั้งลู่ | กำแพง: บล็อกอิฐทุกลู่ยกเว้นลู่โล่ง (มีแสงเขียวที่พื้น) */
  private drawObstacle(o: StageObstacle, s: number) {
    const { ctx } = this;
    const y = this.yAt(s);
    if (o.type === 'wall') {
      for (const l of [-1, 0, 1]) {
        const x1 = this.xAt(l * LANE_W - LANE_W * 0.45, s), x2 = this.xAt(l * LANE_W + LANE_W * 0.45, s), wd = x2 - x1;
        if (l === o.lane) { // ลู่โล่ง: แสงเขียวบอกทางหนี
          const glow = ctx.createLinearGradient(0, y - 92 * s, 0, y);
          glow.addColorStop(0, 'rgba(61,220,151,0)'); glow.addColorStop(1, 'rgba(61,220,151,.5)');
          ctx.fillStyle = glow; ctx.fillRect(x1, y - 92 * s, wd, 92 * s);
          ctx.fillStyle = 'rgba(61,220,151,.85)'; ctx.fillRect(x1, y - 4 * s, wd, 8 * s);
          continue;
        }
        const hgt = 92 * s;
        ctx.fillStyle = '#9c4a3a'; ctx.fillRect(x1, y - hgt, wd, hgt);
        ctx.fillStyle = '#b85c49'; ctx.fillRect(x1, y - hgt, wd, 9 * s); // ขอบบน
        ctx.strokeStyle = '#6e2f24'; ctx.lineWidth = Math.max(1, 2 * s);
        for (let r = 1; r < 5; r++) { // แนวอิฐ
          const yy = y - hgt + (hgt / 5) * r;
          ctx.beginPath(); ctx.moveTo(x1, yy); ctx.lineTo(x2, yy); ctx.stroke();
          for (let c = (r % 2) * 0.5 + 0.5; c < 3; c += 1) { const xx = x1 + (wd / 3) * c; ctx.beginPath(); ctx.moveTo(xx, yy - hgt / 5); ctx.lineTo(xx, yy); ctx.stroke(); }
        }
        ctx.strokeStyle = '#4a1d16'; ctx.strokeRect(x1, y - hgt, wd, hgt);
      }
      return;
    }
    const xl = this.xAt(-1.04, s), xr = this.xAt(1.04, s);
    const hgt = (o.type === 'high' ? 96 : 40) * s;
    ctx.fillStyle = '#e8e8f0';
    ctx.fillRect(xl - 4 * s, y - hgt - 6 * s, 8 * s, hgt + 6 * s); ctx.fillRect(xr - 4 * s, y - hgt - 6 * s, 8 * s, hgt + 6 * s);
    const bars = o.type === 'high' ? [hgt, hgt * 0.5] : [hgt];
    for (const by of bars) { // คานลายเหลืองดำ
      const thick = 11 * s, seg = 16 * s;
      for (let x = xl; x < xr; x += seg) {
        ctx.fillStyle = Math.round((x - xl) / seg) % 2 ? '#1b1b1b' : '#ffd400';
        ctx.fillRect(x, y - by, Math.min(seg, xr - x), thick);
      }
    }
    if (o.type === 'high') { // ป้ายบอกว่าต้องกระโดด 2 ครั้ง
      ctx.fillStyle = '#ff4d6d'; ctx.font = `900 ${Math.max(10, 20 * s)}px system-ui, sans-serif`; ctx.textAlign = 'center';
      ctx.fillText('🦘🦘', (xl + xr) / 2, y - hgt - 12 * s);
    }
    ctx.fillStyle = '#0004'; ctx.fillRect(xl, y - 2 * s, xr - xl, 4 * s); // เงาบนพื้น
  }

  private collectGhosts(items: { s: number; draw: () => void }[], dt: number) {
    for (const g of this.ghosts.values()) {
      g.shownOffM += (g.offsetM - g.shownOffM) * Math.min(1, dt * 3);
      const shownM = Math.min(this.trackM, this.distanceM + g.shownOffM);
      const v = dt > 0 ? (shownM - g.lastM) / dt : 0;
      g.lastM = shownM;
      g.speed += (Math.max(0, Math.min(v, 15)) - g.speed) * Math.min(1, dt * 4);
      g.phase += dt * (3 + g.speed * 3.2);
      const d = shownM - this.distanceM;
      if (d > VIEW_M * 1.5 || d < -CAM_M * 0.45) continue; // ไกลเกินมองเห็น หรืออยู่ข้างหลังกล้อง
      const s = this.scaleAt(d);
      const x = this.xAt(g.lane * LANE_W, s), y = this.yAt(s);
      items.push({
        s,
        draw: () => {
          const { ctx } = this;
          ctx.save();
          ctx.globalAlpha = GHOST_ALPHA;
          ctx.translate(x, y); ctx.scale(RUNNER_SCALE * s, RUNNER_SCALE * s);
          drawRunnerBack(ctx, 0, 0, g.avatar, { phase: g.phase, swing: Math.min(1, 0.2 + g.speed / 5) });
          ctx.restore();
          if (s > 0.3) { // ป้ายชื่อเฉพาะคนที่ใกล้พอจะอ่านออก
            ctx.font = `bold ${Math.max(10, 13 * s)}px system-ui, sans-serif`; ctx.textAlign = 'center';
            const ty = y - 112 * RUNNER_SCALE * s, tw = ctx.measureText(g.name).width + 10;
            ctx.fillStyle = '#0008'; ctx.fillRect(x - tw / 2, ty - 12 * Math.max(1, s), tw, 16 * Math.max(1, s));
            ctx.fillStyle = '#fff'; ctx.fillText(g.name, x, ty);
          }
        },
      });
    }
  }

  private drawMe() {
    const { ctx, h } = this;
    const x = this.xAt(this.laneShown * LANE_W, 1), footY = h * FOOT_Y;
    const jumpY = this.jumpT > 0 ? Math.sin((1 - this.jumpT / this.jumpDur) * Math.PI) * this.jumpH * RUNNER_SCALE : 0;
    ctx.fillStyle = '#0006'; // เงาบนพื้น (เล็กลงเมื่อกระโดด)
    ctx.beginPath(); ctx.ellipse(x, footY, 22 * RUNNER_SCALE * (1 - jumpY / 200), 6 * RUNNER_SCALE, 0, 0, Math.PI * 2); ctx.fill();
    ctx.save();
    ctx.translate(x, footY - jumpY); ctx.scale(RUNNER_SCALE, RUNNER_SCALE);
    ctx.rotate(this.curveHere * 6); // เอนตามโค้ง
    if (this.stumbleT > 0) ctx.rotate(Math.sin(this.stumbleT * 40) * 0.12 * (this.stumbleT / 0.9)); // ตัวเซ
    drawRunnerBack(ctx, 0, 0, this.avatar, {
      phase: this.phase, swing: Math.min(1, 0.2 + this.speed / 5), x2: this.x2, aura: Math.max(0, (this.power - 3) / 2),
    });
    ctx.restore();
  }

  /** เส้นความเร็วพุ่งออกจากจุดขอบฟ้า ตอน Power x2 */
  private drawSpeedLines(now: number) {
    const { ctx, w, h } = this;
    const cx = w / 2, cy = h * HORIZON_Y;
    ctx.strokeStyle = this.x2 ? 'rgba(255,212,0,.6)' : 'rgba(255,255,255,.45)';
    ctx.lineWidth = 2;
    for (let i = 0; i < 14; i++) {
      const ang = Math.PI * (0.05 + 0.9 * ((i * 0.618) % 1)); // ครึ่งล่าง กระจายสม่ำเสมอ
      const r = ((now / 600 + i * 0.37) % 1) * Math.max(w, h) * 0.8 + w * 0.15;
      const dx = Math.cos(ang), dy = Math.sin(ang) * 0.9;
      ctx.globalAlpha = 1 - r / (Math.max(w, h) * 0.95);
      ctx.beginPath(); ctx.moveTo(cx + dx * r, cy + dy * r); ctx.lineTo(cx + dx * (r + 40), cy + dy * (r + 40)); ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  private drawBottle(type: BottleType, x: number, y: number, alpha: number, scale = 1) {
    const { ctx } = this;
    const c = BOTTLE[type];
    ctx.save();
    ctx.globalAlpha = Math.max(0, alpha);
    ctx.translate(x, y);
    ctx.scale(scale, scale);
    if (type === 'power') { // เรืองแสงด้วยวงไล่สี (ถูกกว่า shadowBlur มากบนมือถือ)
      const g = ctx.createRadialGradient(0, 0, 4, 0, 0, 34);
      g.addColorStop(0, 'rgba(255,225,77,.55)'); g.addColorStop(1, 'rgba(255,225,77,0)');
      ctx.fillStyle = g; ctx.fillRect(-34, -34, 68, 68);
    }
    // วงใต้ขวด: เขียว = เก็บ, แดง = อย่าแตะ
    ctx.strokeStyle = type === 'water' || type === 'power' ? '#3ddc97' : '#ff4d6d';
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
    if (type === 'power') { ctx.font = 'bold 13px system-ui'; ctx.textAlign = 'center'; ctx.fillText('⚡', 0, 11); }
    ctx.restore();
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
