import { api, ApiError } from './api';
import type { BottleType, Skill } from './skills';

export interface Bottle { id: number; type: BottleType; t: number } // t = เวลาแข่ง (ms) ที่ขวดถึงตัวนักวิ่ง
export interface RunRules {
  tapCm: number; jumpCm: number; sendEveryMs: number; maxTapsPerRequest: number; maxTapsPerSec: number; maxJumpsPerSec: number;
  powerStart: number; powerMax: number; powerStep: number; maxSpeedMult: number;
  powerX2Mult: number; powerX2Sec: number; bottleTravelMs: number; bottleEffect: Record<BottleType, number>;
  jumpAirMs: number; jumpGraceMs: number; obstacleSetbackCm: number; obstacleStunMs: number; laneChangeGapMs: number;
}
/** low = กระโดด 1 ครั้ง, high = กระโดด 2 ครั้ง, wall = ต้องอยู่ลู่ที่โล่ง (lane) */
export type ObstacleType = 'low' | 'high' | 'wall';
export interface Obstacle { id: number; type: ObstacleType; lane: number; cm: number }
export interface ObstacleHit { id: number; type: ObstacleType; cm: number; lostCm: number }
export interface NearbyRunner { id: number; distanceCm: number; avatar: string; name: string; lane: number }
export interface RunState { distanceCm: number; power: number; buffUntil: number; finished: boolean; finishMs: number | null; rank: number | null }
interface SessionRes {
  nonce: string; trackName: string; trackM: number; durationMs: number; serverNow: number; raceMs: number;
  rules: RunRules; state: RunState; bottles: Bottle[]; lane: number; obstacles: Obstacle[];
}
interface ItemResult { id: number; ok: boolean; type?: BottleType; delta?: number; reason?: string }
interface TapRes {
  nonce: string | null; gainedCm: number; distanceCm: number; power: number; mult: number; buffUntil: number;
  items: ItemResult[]; finished: boolean; finishMs: number | null; rank: number | null; serverNow: number; raceMs: number; bottles: Bottle[];
  nearby?: NearbyRunner[]; lane: number; stunUntil: number; hit: ObstacleHit | null; obstacles: Obstacle[];
}
interface SkillRes { nonce: string; mult: number; buffUntil: number }

export interface RunCallbacks {
  onState: (s: RunState) => void;
  onItems?: (items: ItemResult[]) => void;
  onHit?: (hit: { type: ObstacleType; lostCm: number }) => void; // ชนสิ่งกีดขวาง (ทำนายเอง หรือ Server แจ้ง)
  onFinish?: (s: RunState) => void;
  onEnded: (reason: string) => void;
  onError: (message: string) => void;
}

const MAX_EVENTS = 30; // ตรงกับ attack-service
const MAX_JUMP_EVENTS = 12;
const IDLE_REFRESH_MS = 2000; // ไม่มีการกดเลยก็ยังขอสถานะ/ขวดชุดใหม่เป็นระยะ

// ส่งการวิ่งตาม nonce chain: ส่งได้ทีละคำขอ, รวมการกด 2 ปุ่ม + การแตะขวดเป็นชุดทุก sendEveryMs, สกิลได้ลำดับก่อน
// ทุกอย่างที่แสดงก่อน Server ตอบเป็นแค่การทำนาย ค่าจริงมาจาก Server เสมอ
export class RunClient {
  rules!: RunRules;
  trackM = 0;
  durationMs = 0;
  state: RunState = { distanceCm: 0, power: 3, buffUntil: 0, finished: false, finishMs: null, rank: null };
  private shownCm = 0; // ระยะที่แสดงจริง (เลื่อนนุ่ม ๆ เข้าหาค่าที่ทำนาย ไม่ดีดกลับทันทีเมื่อ Server แก้ค่า)
  private shownAt = 0;
  bottles = new Map<number, Bottle>();
  taken = new Set<number>(); // ขวดที่แตะแล้ว (ซ่อนทันที)
  nearby: NearbyRunner[] = []; // นักวิ่งที่อยู่ใกล้ (ข้างหน้า/ข้างหลัง) จากคำตอบ /tap ล่าสุด
  obstacles = new Map<number, Obstacle>(); // สิ่งกีดขวางที่ Server ส่งมา (ข้างหน้าไม่เกิน OBSTACLE_LOOKAHEAD_M)
  lane = 0; // ลู่ของเรา (-1, 0, 1) เปลี่ยนที่เครื่องทันที แล้วส่งให้ Server ตัดสินตอนข้ามสิ่งกีดขวาง
  private laneT = -1e9;
  private jumpTimes: number[] = []; // เวลาแข่งที่กดกระโดดล่าสุด ไว้ทำนายว่าข้ามสิ่งกีดขวางได้ไหม
  private stunUntil = 0; // เวลาแข่งที่สะดุดจนถึง
  private cleared = new Set<number>(); // สิ่งกีดขวางที่ตัดสินบนจอแล้ว (ผ่านหรือชน) ไม่ตัดสินซ้ำ
  private lastHit = { id: 0, at: 0 }; // ชนล่าสุดที่แสดงไปแล้ว (ไม่แจ้งซ้ำตอน Server ยืนยัน)
  private hold: { cm: number; at: number } | null = null; // ชนแล้ว: ห้ามทำนายเลยจุดนี้จนกว่า Server จะตอบชุดที่ส่งหลังชน
  private sentAt = 0;
  private anchor = { raceMs: 0, localAt: 0, running: false };
  private clockOffset = 0; // serverNow - Date.now()
  private nonce: string | null = null;
  private pendingTaps = 0;
  private pendingJumps = 0;
  private inflightTaps = 0; // ส่งไปแล้วแต่ Server ยังไม่ตอบ: ยังต้องนับในระยะทำนาย ไม่งั้นระยะถอยหลังทุกครั้งที่ส่ง
  private inflightJumps = 0;
  private pendingEvents: ({ type: 'collect'; id: number; t: number; delta: number } | { type: 'jump'; t: number } | { type: 'lane'; lane: number; t: number })[] = [];
  private skillQueue: { skill: Skill; resolve: (r: SkillRes | null) => void }[] = [];
  private busy = false;
  private stopped = false;
  private needSession = false;
  private lastSend = 0;
  private timer?: ReturnType<typeof setInterval>;

  constructor(private cb: RunCallbacks) {}

  async start() {
    this.stopped = false;
    await this.openSession();
    this.timer = setInterval(() => void this.pump(), 50);
  }

  stop() {
    this.stopped = true;
    clearInterval(this.timer);
    for (const q of this.skillQueue) q.resolve(null);
    this.skillQueue = [];
  }

  /** เวลาแข่งปัจจุบันโดยประมาณ (ms) ใช้วางตำแหน่งขวด */
  raceNow() {
    if (!this.anchor.running) return this.anchor.raceMs;
    return Math.min(this.durationMs, this.anchor.raceMs + (Date.now() - this.anchor.localAt));
  }

  serverNow() { return Date.now() + this.clockOffset; }

  get finished() { return this.state.finished; }

  /** Power Level ที่ทำนายรวมขวดที่แตะแล้วแต่ยังไม่ได้ส่ง */
  predictedPower() {
    const p = this.pendingEvents.reduce((acc, e) => acc + (e.type === 'collect' ? e.delta : 0), this.state.power);
    return Math.min(this.rules?.powerMax ?? 5, Math.max(0, p));
  }

  speedMult() {
    if (!this.rules) return 1;
    const r = this.rules;
    const x2 = this.state.buffUntil > this.serverNow() ? r.powerX2Mult : 1;
    return Math.min(r.maxSpeedMult, Math.max(0.1, 1 + (this.predictedPower() - r.powerStart) * r.powerStep) * x2);
  }

  /** ระยะที่ทำนาย = ระยะจริงจาก Server + การกดที่ยังไม่ได้ส่ง (กระโดดเกินเพดานคิดเป็นก้าววิ่ง, ไม่เกินเส้นชัย) */
  predictedCm() {
    if (!this.rules || this.finished) return this.state.distanceCm;
    const r = this.rules;
    const cap = Math.ceil((r.sendEveryMs / 1000) * r.maxJumpsPerSec); // กระโดดเกินเพดานนับเป็นก้าววิ่ง (คิดแยกชุดที่กำลังส่งกับชุดที่ค้าง)
    const baseCm = (t: number, j: number) => { const jj = Math.min(j, cap); return (t + (j - jj)) * r.tapCm + jj * r.jumpCm; };
    const pending = (baseCm(this.pendingTaps, this.pendingJumps) + baseCm(this.inflightTaps, this.inflightJumps)) * this.speedMult();
    const cm = Math.min(this.trackM * 100, this.state.distanceCm + pending);
    return this.hold ? Math.min(cm, this.hold.cm) : cm;
  }

  stunned() { return this.raceNow() < this.stunUntil; }

  /** ตัดสินสิ่งกีดขวางที่ภาพบนจอเพิ่งวิ่งผ่าน ด้วยกติกาเดียวกับ Server (Server ตัดสินจริงอีกครั้ง) */
  private judge(fromCm: number, toCm: number) {
    const r = this.rules;
    for (const o of [...this.obstacles.values()].sort((a, b) => a.cm - b.cm)) {
      if (o.cm <= fromCm || o.cm > toCm || o.cm <= this.state.distanceCm || this.cleared.has(o.id)) continue;
      this.cleared.add(o.id);
      const t = this.raceNow();
      const jumps = this.jumpTimes.filter((j) => j <= t + r.jumpGraceMs && j >= t - r.jumpAirMs).length;
      const ok = o.type === 'wall' ? this.lane === o.lane : jumps >= (o.type === 'high' ? 2 : 1);
      if (ok) continue;
      this.shownCm = Math.max(0, o.cm - r.obstacleSetbackCm);
      this.stunUntil = t + r.obstacleStunMs;
      this.hold = { cm: this.shownCm, at: Date.now() };
      this.lastHit = { id: o.id, at: Date.now() };
      this.cleared.delete(o.id); // ถอยแล้วต้องข้ามอีกรอบ
      this.pendingTaps = 0;
      this.pendingJumps = 0;
      this.cb.onHit?.({ type: o.type, lostCm: r.obstacleSetbackCm });
      return;
    }
  }

  /** ระยะที่แสดงบนจอ: lerp เข้าหาค่าที่ทำนาย (เรียกทุกเฟรม) */
  displayCm() {
    const target = this.predictedCm();
    const now = performance.now();
    const dt = this.shownAt ? Math.min(0.1, (now - this.shownAt) / 1000) : 1;
    this.shownAt = now;
    const from = this.shownCm;
    this.shownCm += (target - this.shownCm) * Math.min(1, dt * 8);
    if (Math.abs(target - this.shownCm) < 0.5) this.shownCm = target;
    if (this.rules && !this.finished) this.judge(from, this.shownCm);
    return this.shownCm;
  }

  run() { if (this.canPress() && !this.stunned()) this.pendingTaps = Math.min(this.pendingTaps + 1, this.rules.maxTapsPerRequest * 2); }
  jump() {
    if (!this.canPress() || this.stunned()) return;
    this.pendingJumps = Math.min(this.pendingJumps + 1, this.rules.maxTapsPerRequest * 2);
    const t = Math.round(this.raceNow());
    this.jumpTimes = [...this.jumpTimes.slice(-5), t];
    if (this.pendingEvents.filter((e) => e.type === 'jump').length < MAX_JUMP_EVENTS) this.pendingEvents.push({ type: 'jump', t });
  }
  /** เปลี่ยนลู่ทีละช่อง (dir = -1 ซ้าย, 1 ขวา) คืน true ถ้าเปลี่ยนได้ */
  changeLane(dir: -1 | 1): boolean {
    const t = Math.round(this.raceNow());
    const target = Math.max(-1, Math.min(1, this.lane + dir));
    if (!this.canPress() || target === this.lane || t - this.laneT < this.rules.laneChangeGapMs || this.pendingEvents.length >= MAX_EVENTS) return false;
    this.lane = target;
    this.laneT = t;
    this.pendingEvents.push({ type: 'lane', lane: target, t });
    return true;
  }
  private canPress() { return !this.stopped && !!this.rules && !this.finished && this.anchor.running; }

  /** แตะขวด: คืนผลที่ทำนายไว้ (Server ตัดสินจริงอีกครั้ง) */
  collect(b: Bottle): number | null {
    if (!this.canPress() || this.taken.has(b.id) || this.pendingEvents.length >= MAX_EVENTS) return null;
    this.taken.add(b.id);
    const delta = this.rules.bottleEffect[b.type] ?? 0;
    this.pendingEvents.push({ type: 'collect', id: b.id, t: Math.round(this.raceNow()), delta });
    return delta;
  }

  useSkill(skill: Skill): Promise<SkillRes | null> {
    return new Promise((resolve) => this.skillQueue.push({ skill, resolve }));
  }

  /** ผู้ดูแลหยุดชั่วคราว/ดำเนินการต่อ (มาจาก WebSocket) */
  setRunning(running: boolean, raceMs?: number) {
    this.anchor = { raceMs: raceMs ?? this.raceNow(), localAt: Date.now(), running };
    if (running) this.needSession = !this.nonce;
  }

  private syncObstacles(list: Obstacle[], distanceCm: number) {
    for (const o of list) this.obstacles.set(o.id, o);
    for (const [id, o] of this.obstacles) if (o.cm < distanceCm - 1000) { this.obstacles.delete(id); this.cleared.delete(id); }
  }

  private sync(serverNow: number, raceMs: number, bottles: Bottle[]) {
    this.clockOffset = serverNow - Date.now();
    this.anchor = { raceMs, localAt: Date.now(), running: true };
    for (const b of bottles) this.bottles.set(b.id, b);
    // ลบขวดที่ผ่านไปนานแล้วออก
    for (const [id, b] of this.bottles) if (b.t < raceMs - 3000) { this.bottles.delete(id); this.taken.delete(id); }
  }

  private async openSession() {
    const s = await api<SessionRes>('/api/attack/session', { method: 'POST', as: 'player' });
    this.nonce = s.nonce;
    this.rules = s.rules;
    this.trackM = s.trackM;
    this.durationMs = s.durationMs;
    this.state = s.state;
    this.lane = s.lane;
    this.hold = null;
    this.syncObstacles(s.obstacles, s.state.distanceCm);
    if (!this.shownAt) this.shownCm = s.state.distanceCm;
    this.sync(s.serverNow, s.raceMs, s.bottles);
    this.cb.onState(this.state);
  }

  private async pump() {
    if (this.busy || this.stopped) return;
    if (!this.nonce) {
      // เปิด session ใหม่ไม่สำเร็จ (เน็ตหลุด / หยุดชั่วคราว): ลองใหม่ทุก 2 วินาที
      if (this.needSession && Date.now() - this.lastSend > 2000) {
        this.busy = true;
        this.lastSend = Date.now();
        try { await this.openSession(); this.needSession = false; } catch (e) {
          if (e instanceof ApiError && e.code === 'raid_not_active' && e.body.status !== 'paused') { this.stop(); this.cb.onEnded('ended'); }
        } finally { this.busy = false; }
      }
      return;
    }
    const skill = this.skillQueue.shift();
    const hasWork = this.pendingTaps + this.pendingJumps + this.pendingEvents.length > 0;
    const since = Date.now() - this.lastSend;
    if (!skill && !(hasWork && since >= this.rules.sendEveryMs) && since < IDLE_REFRESH_MS) return;

    this.busy = true;
    this.lastSend = Date.now();
    this.sentAt = this.lastSend;
    const nonce = this.nonce;
    const sent = this.sentAt;
    this.nonce = null;
    try {
      if (skill) {
        const r = await api<SkillRes>('/api/attack/skill', { body: { nonce, skill: skill.skill }, as: 'player' });
        this.nonce = r.nonce;
        this.state = { ...this.state, buffUntil: r.buffUntil };
        skill.resolve(r);
        this.cb.onState(this.state);
      } else {
        const max = this.rules.maxTapsPerRequest;
        const taps = Math.min(this.pendingTaps, max);
        const jumps = Math.min(this.pendingJumps, max - taps);
        const events = this.pendingEvents.splice(0, MAX_EVENTS);
        this.pendingTaps -= taps;
        this.pendingJumps -= jumps;
        this.inflightTaps = taps;
        this.inflightJumps = jumps;
        const r = await api<TapRes>('/api/attack/tap', {
          body: { nonce, taps, jumps, events: events.map((e) => (e.type === 'collect' ? { type: e.type, id: e.id, t: e.t } : e)) }, as: 'player',
        });
        this.nonce = r.nonce;
        const wasFinished = this.finished;
        this.state = { distanceCm: r.distanceCm, power: r.power, buffUntil: r.buffUntil, finished: r.finished, finishMs: r.finishMs, rank: r.rank };
        this.sync(r.serverNow, r.raceMs, r.bottles);
        this.nearby = r.nearby ?? [];
        this.stunUntil = Math.max(this.stunUntil, r.stunUntil);
        this.syncObstacles(r.obstacles, r.distanceCm);
        if (this.hold && this.hold.at < sent) this.hold = null; // Server ตัดสินชุดที่ส่งหลังชนแล้ว
        if (r.hit) { // Server ตัดสินว่าชน: ถ้าบนจอยังไม่ได้แสดงว่าชน แจ้งตอนนี้
          if (this.lastHit.id !== r.hit.id || Date.now() - this.lastHit.at > 3000) this.cb.onHit?.({ type: r.hit.type, lostCm: r.hit.lostCm });
          this.lastHit = { id: r.hit.id, at: Date.now() };
          this.cleared.delete(r.hit.id);
        }
        if (r.items.length) this.cb.onItems?.(r.items);
        this.cb.onState(this.state);
        if (!wasFinished && this.finished) this.cb.onFinish?.(this.state);
      }
      if (!this.nonce) { this.stop(); this.cb.onEnded('finished'); }
    } catch (err) {
      skill?.resolve(null);
      await this.recover(err);
    } finally {
      this.inflightTaps = 0;
      this.inflightJumps = 0;
      this.busy = false;
    }
  }

  private async recover(err: unknown) {
    const e = err instanceof ApiError ? err : new ApiError(0, 'unknown', 'เกิดข้อผิดพลาด');
    if (e.code === 'raid_not_active' && e.body.status === 'paused') {
      // ผู้ดูแลหยุดชั่วคราว: ทิ้งการกดที่ค้างไว้ แล้วรอเปิด session ใหม่เมื่อดำเนินการต่อ
      this.pendingTaps = 0;
      this.pendingJumps = 0;
      this.anchor = { ...this.anchor, running: false };
      this.needSession = true;
      return;
    }
    if (e.code === 'raid_not_active') { this.stop(); this.cb.onEnded(String(e.body.status || 'ended')); return; }
    if (e.code === 'no_charge' && typeof e.body.nonce === 'string') {
      this.nonce = e.body.nonce;
      this.cb.onError(e.message);
      return;
    }
    if (e.status === 401) { this.stop(); this.cb.onEnded('logged_out'); return; }
    if (e.status !== 409) this.cb.onError(e.message);
    // bad_nonce / เน็ตหลุด / 429: รอเล็กน้อยแล้วเปิด session ใหม่
    await new Promise((r) => setTimeout(r, e.status === 429 ? 1000 : 600));
    if (this.stopped) return;
    try { await this.openSession(); } catch (e2) {
      if (e2 instanceof ApiError && e2.code === 'raid_not_active' && e2.body.status !== 'paused') { this.stop(); this.cb.onEnded('ended'); }
      else this.needSession = true;
    }
  }
}
