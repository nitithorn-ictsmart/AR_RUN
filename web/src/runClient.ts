import { api, ApiError } from './api';
import type { BottleType, Skill } from './skills';

export interface Bottle { id: number; type: BottleType; t: number } // t = เวลาแข่ง (ms) ที่ขวดถึงตัวนักวิ่ง
export interface RunRules {
  tapCm: number; jumpCm: number; sendEveryMs: number; maxTapsPerRequest: number; maxTapsPerSec: number; maxJumpsPerSec: number;
  powerStart: number; powerMax: number; powerStep: number; maxSpeedMult: number;
  powerX2Mult: number; powerX2Sec: number; bottleTravelMs: number; bottleEffect: Record<BottleType, number>;
}
export interface NearbyRunner { id: number; distanceCm: number; avatar: string; name: string }
export interface RunState { distanceCm: number; power: number; buffUntil: number; finished: boolean; finishMs: number | null; rank: number | null }
interface SessionRes {
  nonce: string; trackName: string; trackM: number; durationMs: number; serverNow: number; raceMs: number;
  rules: RunRules; state: RunState; bottles: Bottle[];
}
interface ItemResult { id: number; ok: boolean; type?: BottleType; delta?: number; reason?: string }
interface TapRes {
  nonce: string | null; gainedCm: number; distanceCm: number; power: number; mult: number; buffUntil: number;
  items: ItemResult[]; finished: boolean; finishMs: number | null; rank: number | null; serverNow: number; raceMs: number; bottles: Bottle[];
  nearby?: NearbyRunner[];
}
interface SkillRes { nonce: string; mult: number; buffUntil: number }

export interface RunCallbacks {
  onState: (s: RunState) => void;
  onItems?: (items: ItemResult[]) => void;
  onFinish?: (s: RunState) => void;
  onEnded: (reason: string) => void;
  onError: (message: string) => void;
}

const MAX_EVENTS = 10;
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
  private anchor = { raceMs: 0, localAt: 0, running: false };
  private clockOffset = 0; // serverNow - Date.now()
  private nonce: string | null = null;
  private pendingTaps = 0;
  private pendingJumps = 0;
  private pendingEvents: { type: 'collect'; id: number; t: number; delta: number }[] = [];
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
    const p = this.pendingEvents.reduce((acc, e) => acc + e.delta, this.state.power);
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
    const jumps = Math.min(this.pendingJumps, Math.ceil((r.sendEveryMs / 1000) * r.maxJumpsPerSec));
    const taps = this.pendingTaps + (this.pendingJumps - jumps);
    const pending = (taps * r.tapCm + jumps * r.jumpCm) * this.speedMult();
    return Math.min(this.trackM * 100, this.state.distanceCm + pending);
  }

  /** ระยะที่แสดงบนจอ: lerp เข้าหาค่าที่ทำนาย (เรียกทุกเฟรม) */
  displayCm() {
    const target = this.predictedCm();
    const now = performance.now();
    const dt = this.shownAt ? Math.min(0.1, (now - this.shownAt) / 1000) : 1;
    this.shownAt = now;
    this.shownCm += (target - this.shownCm) * Math.min(1, dt * 8);
    if (Math.abs(target - this.shownCm) < 0.5) this.shownCm = target;
    return this.shownCm;
  }

  run() { if (this.canPress()) this.pendingTaps = Math.min(this.pendingTaps + 1, this.rules.maxTapsPerRequest * 2); }
  jump() { if (this.canPress()) this.pendingJumps = Math.min(this.pendingJumps + 1, this.rules.maxTapsPerRequest * 2); }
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
    const nonce = this.nonce;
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
        const r = await api<TapRes>('/api/attack/tap', {
          body: { nonce, taps, jumps, events: events.map(({ type, id, t }) => ({ type, id, t })) }, as: 'player',
        });
        this.nonce = r.nonce;
        const wasFinished = this.finished;
        this.state = { distanceCm: r.distanceCm, power: r.power, buffUntil: r.buffUntil, finished: r.finished, finishMs: r.finishMs, rank: r.rank };
        this.sync(r.serverNow, r.raceMs, r.bottles);
        this.nearby = r.nearby ?? [];
        if (r.items.length) this.cb.onItems?.(r.items);
        this.cb.onState(this.state);
        if (!wasFinished && this.finished) this.cb.onFinish?.(this.state);
      }
      if (!this.nonce) { this.stop(); this.cb.onEnded('finished'); }
    } catch (err) {
      skill?.resolve(null);
      await this.recover(err);
    } finally {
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
