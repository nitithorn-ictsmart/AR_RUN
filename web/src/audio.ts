// เสียงประกอบ: เอฟเฟกต์ใช้ Web Audio API, เพลงพื้นหลังใช้ <audio> วนซ้ำ (ไม่ใช้ library)
// เบราว์เซอร์ไม่ให้เล่นเสียงจนกว่าผู้ใช้จะแตะ → เรียก unlock() ตอนกดปุ่ม (มือถือ: ปุ่มเริ่มเล่น, ทีวี: ปุ่ม "แตะเพื่อเปิดเสียง")
const BASE = '/assets/audio/';

export type Sfx = 'tap' | 'critical' | 'ultimate' | 'overdrive' | 'rally' | 'ready' | 'right' | 'wrong';
export type Jingle = 'victory' | 'fail';
export type Track = 'main' | 'climax';
const BUFFERS: (Sfx | Jingle)[] = ['tap', 'critical', 'ultimate', 'overdrive', 'rally', 'ready', 'right', 'wrong', 'victory', 'fail'];
const FILE: Record<Sfx | Jingle | Track, string> = {
  tap: 'sfx-tap', critical: 'sfx-critical', ultimate: 'sfx-ultimate', overdrive: 'sfx-overdrive', rally: 'sfx-rally',
  ready: 'sfx-ready', right: 'sfx-right', wrong: 'sfx-wrong',
  victory: 'victory', fail: 'fail', main: 'bgm-main', climax: 'bgm-climax',
};
const MUSIC_VOLUME = 0.5;

export interface AudioPrefs { sfx: boolean; music: boolean }

export class GameAudio {
  prefs: AudioPrefs;
  private ctx?: AudioContext;
  private buffers = new Map<string, AudioBuffer>();
  private tracks = new Map<Track, HTMLAudioElement>();
  private current: Track | null = null;
  private loading?: Promise<void>;

  // storageKey แยกต่อหน้า (play/tv) defaults = ค่าเริ่มต้นเมื่อผู้ใช้ยังไม่เคยตั้ง
  constructor(private storageKey: string, defaults: AudioPrefs) {
    let saved: Partial<AudioPrefs> = {};
    try { saved = JSON.parse(localStorage.getItem(storageKey) ?? '{}'); } catch { /* ใช้ค่าเริ่มต้น */ }
    this.prefs = { sfx: saved.sfx ?? defaults.sfx, music: saved.music ?? defaults.music };
  }

  /** เรียกตอนผู้ใช้แตะ (หรือจอทีวีที่เปิดสิทธิ์ autoplay ไว้) คืน true ถ้าเสียงพร้อมเล่น */
  async unlock(): Promise<boolean> {
    try {
      this.ctx ??= new AudioContext();
      if (this.ctx.state !== 'running') await this.ctx.resume();
    } catch { return false; }
    if (this.ctx.state !== 'running') return false;
    this.loading ??= this.preload();
    void this.applyMusic();
    return true;
  }

  private async preload() {
    await Promise.all(BUFFERS.map(async (name) => {
      try {
        const res = await fetch(`${BASE}${FILE[name]}.mp3`);
        this.buffers.set(name, await this.ctx!.decodeAudioData(await res.arrayBuffer()));
      } catch { /* โหลดไม่ได้ก็แค่เงียบ เกมเล่นต่อได้ */ }
    }));
  }

  play(name: Sfx | Jingle, volume = 1, rate = 1) {
    const buf = this.buffers.get(name);
    if (!this.ctx || !buf || this.ctx.state !== 'running' || !(this.prefs.sfx || name === 'victory' || name === 'fail')) return;
    const src = this.ctx.createBufferSource();
    const gain = this.ctx.createGain();
    src.buffer = buf;
    src.playbackRate.value = rate;
    gain.gain.value = volume;
    src.connect(gain).connect(this.ctx.destination);
    src.start();
  }

  /** เปลี่ยนเพลงพื้นหลัง (null = หยุด) เฟดเสียงสลับกัน */
  music(track: Track | null) {
    this.current = track;
    void this.applyMusic();
  }

  setPrefs(p: Partial<AudioPrefs>) {
    this.prefs = { ...this.prefs, ...p };
    try { localStorage.setItem(this.storageKey, JSON.stringify(this.prefs)); } catch { /* ไม่เป็นไร */ }
    void this.applyMusic();
  }

  private el(track: Track) {
    let a = this.tracks.get(track);
    if (!a) {
      a = new Audio(`${BASE}${FILE[track]}.mp3`);
      a.loop = true;
      a.preload = 'auto';
      a.volume = 0;
      this.tracks.set(track, a);
    }
    return a;
  }

  private async applyMusic() {
    if (!this.ctx || this.ctx.state !== 'running') return; // ยังไม่ได้แตะ: รอ unlock()
    const want = this.prefs.music ? this.current : null;
    for (const t of ['main', 'climax'] as Track[]) {
      if (t === want) {
        const a = this.el(t);
        try { await a.play(); } catch { continue; }
        fade(a, MUSIC_VOLUME, 800);
      } else if (this.tracks.has(t)) {
        const a = this.tracks.get(t)!;
        fade(a, 0, 800, () => a.pause());
      }
    }
  }
}

function fade(a: HTMLAudioElement, to: number, ms: number, done?: () => void) {
  const from = a.volume, steps = 16;
  let i = 0;
  const t = setInterval(() => {
    a.volume = Math.max(0, Math.min(1, from + ((to - from) * ++i) / steps));
    if (i >= steps) { clearInterval(t); done?.(); }
  }, ms / steps);
}
