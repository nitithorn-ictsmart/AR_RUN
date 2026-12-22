import { useCallback, useEffect, useRef, useState, type PointerEvent } from 'react';
import { api, ApiError, fmtTime, session, type User } from '../api';
import { RunClient, type RunState } from '../runClient';
import { avatarImage } from '../avatar';
import { GameAudio } from '../audio';
import { BOTTLE_LABEL, SKILL_HINT, SKILL_LABEL, type Skill } from '../skills';
import { RunStage, type StageMode } from '../ar/RunStage';
import { fmtRace, useNow, useRaidStatus, type PodiumEntry, type RaceEvent } from '../useRaidStatus';
import Login from './Login';

interface TrackInfo {
  status: string; active: boolean; raidId?: number; name?: string; description?: string;
  trackM?: number; durationMs?: number; rewardText?: string;
}
interface Quiz { quizId: number; question: string; choices: string[]; skill: Skill; answerWithinSec: number }
interface Floater { id: number; x: number; y: number; text: string; cls: string }

// มือถือ: เปิดเอฟเฟกต์ ปิดเพลงพื้นหลังเป็นค่าเริ่มต้น (คนเกือบ 300 คนอยู่ห้องเดียวกัน) เพลงหลักเล่นที่จอทีวี
const audio = new GameAudio('run.audio.play', { sfx: true, music: false });
const BOTTLE_ICON = { water: '💧', empty: '🫙', beer: '🍺' } as const;

export default function Play() {
  const [user, setUser] = useState<User | null>(() => session.get('player')?.user ?? null);
  if (!user) return <Login role="player" onDone={setUser} />;
  return <Game user={user} onLogout={() => { session.clear('player'); setUser(null); }} />;
}

function Game({ user, onLogout }: { user: User; onLogout: () => void }) {
  const token = session.get('player')?.token ?? '';
  const [track, setTrack] = useState<TrackInfo | null>(null);
  const [phase, setPhase] = useState<'lobby' | 'starting' | 'playing'>('lobby');
  const [mode, setMode] = useState<StageMode>('camera');
  const [state, setState] = useState<RunState | null>(null);
  const [ended, setEnded] = useState<{ status: string; podium: PodiumEntry[] } | null>(null);
  const [toast, setToast] = useState('');
  const [feed, setFeed] = useState<string[]>([]);
  const [floaters, setFloaters] = useState<Floater[]>([]);
  const [quiz, setQuiz] = useState<Quiz | null>(null);
  const [quizResult, setQuizResult] = useState<{ correct: boolean; correctIndex: number; picked: number } | null>(null);
  const [quizCooldownUntil, setQuizCooldownUntil] = useState(0);
  const [chargeUntil, setChargeUntil] = useState(0); // Power ×2 ชาร์จแล้ว ใช้ได้ถึง (เวลาเครื่อง)
  const [stageError, setStageError] = useState('');
  const [audioPrefs, setAudioPrefs] = useState(audio.prefs);
  const [pressed, setPressed] = useState<'run' | 'jump' | null>(null);

  const stageEl = useRef<HTMLDivElement>(null);
  const stage = useRef<RunStage | null>(null);
  const client = useRef<RunClient | null>(null);
  const floaterId = useRef(0);
  const now = useNow(100);

  const showToast = useCallback((t: string) => {
    setToast(t);
    setTimeout(() => setToast((cur) => (cur === t ? '' : cur)), 2500);
  }, []);

  const float = useCallback((x: number, y: number, text: string, cls = '', ms = 800) => {
    const id = ++floaterId.current;
    setFloaters((f) => [...f.slice(-15), { id, x, y, text, cls }]);
    setTimeout(() => setFloaters((f) => f.filter((v) => v.id !== id)), ms);
  }, []);

  const loadTrack = useCallback(async () => {
    try {
      const t = await api<TrackInfo>('/api/boss/current', { as: 'player' });
      setTrack(t);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) onLogout();
    }
  }, [onLogout]);
  useEffect(() => { void loadTrack(); }, [loadTrack]);

  const stopGame = useCallback(() => {
    client.current?.stop();
    client.current = null;
    stage.current?.dispose();
    stage.current = null;
  }, []);
  useEffect(() => stopGame, [stopGame]);

  // วาดฉากทุกเฟรม: ระยะที่แสดง + ขวดที่รู้จัก
  useEffect(() => {
    if (phase !== 'playing') return;
    let raf = 0;
    const loop = () => {
      const c = client.current, s = stage.current;
      if (c && s) {
        s.setDistance(c.displayCm() / 100);
        s.setPower(c.predictedPower(), c.state.buffUntil > c.serverNow());
        s.syncBottles([...c.bottles.values()], c.taken);
        s.setObstacles([...c.obstacles.values()]);
        s.setLane(c.lane);
        s.setNearby(c.nearby, c.state.distanceCm);
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [phase]);

  const onEvent = useCallback((e: RaceEvent) => {
    if (e.type === 'race_start') {
      setEnded(null); setState(null); setChargeUntil(0); setFeed([]); setPhase('lobby'); stopGame(); void loadTrack();
      showToast(`🏁 เปิดสนาม ${e.trackName} แล้ว!`);
    } else if (e.type === 'finish') {
      setFeed((f) => [`🏁 ${e.name} เข้าเส้นชัยอันดับ ${e.rank} (${fmtRace(e.timeMs)})`, ...f].slice(0, 3));
    } else if (e.type === 'raid_pause') {
      client.current?.setRunning(false);
      void loadTrack();
    } else if (e.type === 'raid_resume') {
      client.current?.setRunning(true);
      void loadTrack();
      showToast('▶ แข่งต่อ!');
    } else if (e.type === 'race_end') {
      setEnded({ status: e.status, podium: e.podium });
      const mine = e.podium.find((p) => p.id === user.id);
      audio.play(mine ? 'victory' : 'fail', 0.8);
      audio.music(null);
      stopGame();
      setPhase('lobby');
    }
  }, [loadTrack, showToast, stopGame, user.id]);

  const { snap, connected } = useRaidStatus(`token=${encodeURIComponent(token)}`, onEvent);

  async function startGame(m: StageMode) {
    if (!track?.active || !stageEl.current) return;
    void audio.unlock(); // ต้องเรียกตอนผู้ใช้กดปุ่ม ไม่งั้นเบราว์เซอร์ไม่ให้เล่นเสียง
    setMode(m);
    setStageError('');
    setPhase('starting');
    try {
      stage.current = await RunStage.create(stageEl.current, m);
      const c = new RunClient({
        onState: setState,
        onHit: ({ type, lostCm }) => {
          stage.current?.stumble();
          audio.play('wrong', 0.8);
          navigator.vibrate?.([40, 30, 80]);
          showToast(`${type === 'wall' ? '🧱 ชนกำแพง!' : '🚧 ชนรั้ว!'} ถอย ${(lostCm / 100).toFixed(0)} ม.`);
        },
        onItems: (items) => {
          for (const it of items) if (!it.ok && it.reason === 'missed') float(innerWidth / 2, innerHeight * 0.45, 'ไม่ทัน', 'miss');
        },
        onFinish: (s) => {
          audio.play('victory', 0.9);
          navigator.vibrate?.([60, 40, 120]);
          showToast(`🏁 ถึงเส้นชัย! อันดับ ${s.rank ?? '-'} เวลา ${fmtRace(s.finishMs ?? 0)}`);
        },
        onEnded: (reason) => { if (reason === 'logged_out') onLogout(); else void loadTrack(); },
        onError: showToast,
      });
      await c.start();
      stage.current.configure({ raceNow: () => c.raceNow(), travelMs: c.rules.bottleTravelMs, trackM: c.trackM, avatar: user.avatar });
      client.current = c;
      setPhase('playing');
      audio.play('ready');
      audio.music('main');
    } catch (err) {
      stopGame();
      setPhase('lobby');
      const msg = err instanceof ApiError ? err.message
        : m !== 'plain' ? 'เปิดกล้องไม่ได้ กรุณาอนุญาตการใช้กล้อง หรือเลือกโหมดไม่ใช้กล้อง' : 'โหลดฉากไม่สำเร็จ';
      setStageError(msg);
    }
  }

  function toggleAudio(k: 'sfx' | 'music') {
    audio.setPrefs({ [k]: !audio.prefs[k] });
    setAudioPrefs(audio.prefs);
    void audio.unlock();
    if (k === 'music' && audio.prefs.music && phase === 'playing') audio.music('main');
  }

  function press(kind: 'run' | 'jump', e: PointerEvent<HTMLButtonElement>) {
    e.preventDefault();
    const c = client.current;
    if (!c) return;
    if (kind === 'run') c.run(); else if (!c.stunned()) { c.jump(); stage.current?.jump(); }
    setPressed(kind);
    // เสียงก้าว (เบา) / กระโดด (สูงกว่า)
    audio.play('tap', kind === 'jump' ? 0.45 : 0.3, kind === 'jump' ? 1.5 : 0.85 + Math.random() * 0.2);
    navigator.vibrate?.(6);
  }

  // ปัดซ้าย/ขวาบนฉาก = เปลี่ยนลู่ | แตะเฉย ๆ = เก็บขวดที่อยู่ใกล้จุดแตะ (Server ตรวจซ้ำว่าขวดอยู่บนจอจริงตามเวลาแข่ง)
  const swipeStart = useRef<{ x: number; y: number } | null>(null);
  function onStageDown(e: PointerEvent<HTMLDivElement>) { swipeStart.current = { x: e.clientX, y: e.clientY }; }
  function onStageUp(e: PointerEvent<HTMLDivElement>) {
    const st = swipeStart.current;
    swipeStart.current = null;
    if (!st) return;
    const dx = e.clientX - st.x, dy = e.clientY - st.y;
    if (Math.abs(dx) >= 36 && Math.abs(dx) > Math.abs(dy) * 1.5) changeLane(dx > 0 ? 1 : -1);
    else if (Math.hypot(dx, dy) < 16) onStageTap(e);
  }
  function changeLane(dir: -1 | 1) {
    if (client.current?.changeLane(dir)) { audio.play('tap', 0.3, 1.2); navigator.vibrate?.(8); }
  }
  // คีย์ลูกศร/A/D เปลี่ยนลู่ (ไว้ลองบนคอมพิวเตอร์)
  useEffect(() => {
    if (phase !== 'playing') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft' || e.key === 'a') changeLane(-1);
      else if (e.key === 'ArrowRight' || e.key === 'd') changeLane(1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [phase]);

  function onStageTap(e: PointerEvent<HTMLDivElement>) {
    const c = client.current, s = stage.current;
    if (!c || !s) return;
    const b = s.pick(e.clientX, e.clientY);
    if (!b) return;
    const delta = c.collect(b);
    if (delta === null) return;
    s.collected(b.id);
    const good = delta > 0;
    float(e.clientX, e.clientY, `${BOTTLE_ICON[b.type]} Power ${good ? '+' : ''}${delta}`, good ? 'good' : 'bad');
    audio.play(good ? 'right' : 'wrong', 0.7);
    navigator.vibrate?.(good ? 15 : [30, 30, 30]);
    if (!good) showToast(`โดน${BOTTLE_LABEL[b.type]}! ช้าลง`);
  }

  async function openQuiz() {
    try {
      setQuizResult(null);
      setQuiz(await api<Quiz>('/api/boss/quiz?skill=power', { as: 'player' }));
      audio.play('quiz');
    } catch (err) {
      if (err instanceof ApiError && err.code === 'quiz_cooldown') {
        setQuizCooldownUntil(Date.now() + Number(err.body.retryAfterSec || 15) * 1000);
      }
      showToast(err instanceof Error ? err.message : 'โหลดคำถามไม่สำเร็จ');
    }
  }

  async function answer(i: number) {
    if (!quiz || quizResult) return;
    try {
      const r = await api<{ correct: boolean; correctIndex: number; chargeTtlSec: number }>(
        '/api/boss/quiz/answer', { body: { quizId: quiz.quizId, answerIndex: i }, as: 'player' });
      setQuizResult({ correct: r.correct, correctIndex: r.correctIndex, picked: i });
      audio.play(r.correct ? 'right' : 'wrong');
      setQuizCooldownUntil(Date.now() + 15000);
      if (r.correct) setChargeUntil(Date.now() + r.chargeTtlSec * 1000);
      setTimeout(() => { setQuiz(null); setQuizResult(null); }, r.correct ? 1000 : 2000);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'ส่งคำตอบไม่สำเร็จ');
      setQuiz(null);
    }
  }

  async function firePower() {
    const c = client.current;
    if (!c || chargeUntil < Date.now()) return;
    setChargeUntil(0);
    const r = await c.useSkill('power');
    if (r) {
      stage.current?.powerFx();
      audio.play('overdrive');
      float(innerWidth / 2, innerHeight * 0.35, `⚡ ×${r.mult}`, 'skill', 1400);
    }
  }

  const c = client.current;
  const trackM = c?.trackM || snap?.trackM || track?.trackM || 0;
  const distM = c ? c.displayCm() / 100 : (state?.distanceCm ?? 0) / 100;
  const pct = trackM ? Math.min(100, (distM / trackM) * 100) : 0;
  const paused = snap?.status === 'paused';
  const durationMs = c?.durationMs || snap?.durationMs || track?.durationMs || 0;
  const raceNow = c ? c.raceNow() : snap?.raceMs ?? 0;
  const remaining = Math.max(0, durationMs - raceNow);
  const power = c?.predictedPower() ?? state?.power ?? 3;
  const powerMax = c?.rules?.powerMax ?? 5;
  const x2Left = c ? Math.max(0, (state?.buffUntil ?? 0) - c.serverNow()) : 0;
  const mult = c?.speedMult() ?? 1;
  const finished = !!state?.finished;
  // มินิแมพ: ตำแหน่งของ Top 3 กับตัวเองบนสนาม
  const mapDots = (snap?.top ?? []).slice(0, 3).filter((t) => t.empId !== user.id);
  const quizCd = Math.max(0, quizCooldownUntil - now);
  const charged = chargeUntil > now;
  const playing = phase === 'playing';

  return (
    <div className="play run">
      <div ref={stageEl} className={`stage ${playing || phase === 'starting' ? 'on' : ''} ${mode}`} onPointerDown={onStageDown} onPointerUp={onStageUp} />

      {/* HUD */}
      <div className="hud">
        <div className="hud-top">
          <span className="boss-name">{track?.name ?? snap?.trackName ?? '—'}</span>
          <span className={`timer ${remaining < 15000 && !paused ? 'warn' : ''}`}>{track?.active || paused ? fmtTime(remaining) : ''}</span>
        </div>
        <div className="progress">
          <div className="fill" style={{ width: `${pct}%` }} />
          <span>{distM.toFixed(1)} / {trackM} ม.</span>
        </div>
        <div className="minimap" title="ตำแหน่งบนสนาม">
          {mapDots.map((t) => <i key={t.empId} className={`r${t.rank}`} style={{ left: `${Math.min(100, (t.distanceM / (trackM || 1)) * 100)}%` }} title={`${t.rank}. ${t.name}`} />)}
          <b style={{ left: `${pct}%` }} />
          <span>🏁</span>
        </div>
        <div className="hud-sub">
          <span className="power" title="Power Level">
            {Array.from({ length: powerMax }, (_, i) => <i key={i} className={i < power ? 'on' : ''} />)}
            <b>×{mult.toFixed(1)}</b>
          </span>
          <span>{state?.rank ? `อันดับ ${state.rank}` : ''}{snap?.players ? ` / ${snap.players}` : ''}</span>
          <span className="audio-btns">
            <button onClick={() => toggleAudio('sfx')} title="เอฟเฟกต์เสียง">{audioPrefs.sfx ? '🔊' : '🔇'}</button>
            <button onClick={() => toggleAudio('music')} title="เพลงพื้นหลัง" className={audioPrefs.music ? 'on' : ''}>🎵</button>
          </span>
          <span className={`dot ${connected ? 'ok' : ''}`} title={connected ? 'เชื่อมต่อแล้ว' : 'กำลังเชื่อมต่อ'} />
        </div>
        {x2Left > 0 && <div className="buffs"><span className="buff power">⚡ Power ×2 {Math.ceil(x2Left / 1000)}s</span></div>}
        <div className="feed">{feed.map((f, i) => <div key={i}>{f}</div>)}</div>
      </div>

      {playing && !finished && <div className="bottle-hint">แตะ 💧 เพิ่มพลัง · ปัดซ้าย/ขวา เปลี่ยนลู่ · 🦘 กระโดดรั้ว (สูง = 2 ครั้ง)</div>}
      {floaters.map((f) => <div key={f.id} className={`floater ${f.cls}`} style={{ left: f.x, top: f.y }}>{f.text}</div>)}

      {/* ปุ่มควบคุม: ซ้าย = กระโดด, ขวา = วิ่ง, กลาง = Power ×2 */}
      {playing && (
        <div className="controls">
          <button className={`btn pad jump ${pressed === 'jump' ? 'hit' : ''}`} disabled={finished || paused}
            onPointerDown={(e) => press('jump', e)} onPointerUp={() => setPressed(null)} onPointerLeave={() => setPressed(null)}
            onContextMenu={(e) => e.preventDefault()}>
            🦘<small>กระโดด</small>
          </button>
          <button className={`btn skill-btn power ${charged ? 'ready' : ''}`} title={SKILL_HINT.power}
            disabled={finished || paused || (charged ? false : quizCd > 0 || !!quiz)}
            onClick={() => (charged ? firePower() : openQuiz())}>
            <span>{SKILL_LABEL.power}</span>
            <small>{charged ? `พร้อมใช้ · ${Math.ceil((chargeUntil - now) / 1000)}s` : quizCd > 0 ? `ชาร์จได้ใน ${Math.ceil(quizCd / 1000)}s` : '❓ ตอบควิซ'}</small>
          </button>
          <button className={`btn pad runbtn ${pressed === 'run' ? 'hit' : ''}`} disabled={finished || paused}
            onPointerDown={(e) => press('run', e)} onPointerUp={() => setPressed(null)} onPointerLeave={() => setPressed(null)}
            onContextMenu={(e) => e.preventDefault()}>
            🏃<small>วิ่ง</small>
          </button>
        </div>
      )}

      {playing && finished && !ended && (
        <div className="finish-banner">
          🏁 ถึงเส้นชัย! อันดับ <b>{state?.rank ?? '-'}</b> · {fmtRace(state?.finishMs ?? 0)}
          <div className="small muted">รอคนอื่นเข้าเส้นชัย ดูผลบนจอทีวีได้เลย</div>
        </div>
      )}

      {/* Lobby */}
      {phase !== 'playing' && !ended && !paused && (
        <div className="overlay">
          <div className="card">
            <img className="lobby-avatar" src={avatarImage(user.avatar ?? '')} alt="ตัวละครของคุณ" />
            {track?.active ? (
              <>
                <h2>{track.name} เปิดแล้ว!</h2>
                <p className="muted">วิ่ง {track.trackM} ม. ใครถึงเส้นชัยก่อนชนะ</p>
                {track.rewardText && <p>🎁 รางวัล: {track.rewardText}</p>}
                <ul className="howto">
                  <li>🏃 กดปุ่ม <b>วิ่ง</b> / 🦘 <b>กระโดด</b> รัว ๆ เพื่อไปข้างหน้า</li>
                  <li>💧 แตะขวดน้ำ = Power +1 (เร็วขึ้น)</li>
                  <li>🫙 ขวดเปล่า −1 · 🍺 ขวดเบียร์ −2 อย่าเผลอแตะ!</li>
                  <li>🚧 รั้วเตี้ย 🦘 กระโดด 1 ครั้ง · รั้วสูง กระโดด 2 ครั้งติดกัน</li>
                  <li>🧱 กำแพงกระโดดไม่พ้น ปัดซ้าย/ขวาไปลู่ที่โล่ง · ชนแล้วถอยและสะดุด</li>
                  <li>⚡ ตอบควิซถูก ได้ Power ×2 ชั่วคราว</li>
                </ul>
                {stageError && <div className="error">{stageError}</div>}
                <button className="btn primary big" disabled={phase === 'starting'} onClick={() => startGame('camera')}>
                  {phase === 'starting' ? 'กำลังเตรียมสนาม…' : '🏁 ลงสนาม'}
                </button>
                <button className="btn link" disabled={phase === 'starting'} onClick={() => startGame('plain')}>
                  เล่นแบบไม่ใช้กล้อง
                </button>
              </>
            ) : (
              <>
                <h2>รอผู้ดูแลเปิดสนาม…</h2>
                <p className="muted">หน้านี้จะอัปเดตเองเมื่อการแข่งเริ่ม</p>
              </>
            )}
            <p className="muted small">🔔 ถ้าไม่ได้ยินเสียง ให้ปิดโหมดเงียบของมือถือ</p>
            <button className="btn link small" onClick={onLogout}>ไม่ใช่ {user.name}? เปลี่ยนชื่อ / ตัวละคร</button>
          </div>
        </div>
      )}

      {/* หยุดชั่วคราว (ผู้ดูแลกด): นาฬิกาแข่งหยุด กลับมาเล่นต่อเองเมื่อดำเนินการต่อ */}
      {paused && !ended && (
        <div className="overlay">
          <div className="card">
            <div className="logo">⏸</div>
            <h2>หยุดการแข่งชั่วคราว</h2>
            <p className="muted">ระยะและ Power ของคุณยังอยู่ครบ รอผู้ดูแลกดดำเนินการต่อ</p>
            <p>เวลาที่เหลือ <b>{fmtTime(snap?.remainingMs ?? remaining)}</b></p>
          </div>
        </div>
      )}

      {/* จบรอบ */}
      {ended && (
        <div className="overlay">
          <div className="card end">
            <h1>{ended.status === 'stopped' ? '⏹ สิ้นสุดการแข่ง' : '🏁 จบการแข่ง!'}</h1>
            <ol className="podium">
              {ended.podium.map((p) => (
                <li key={p.id} className={`r${p.rank} ${p.id === user.id ? 'me' : ''}`}>
                  <span>{['🥇', '🥈', '🥉'][p.rank - 1] ?? p.rank}</span>
                  <span className="name">{p.name}</span>
                  <span>{p.finishMs != null ? fmtRace(p.finishMs) : `${(p.distanceCm / 100).toFixed(1)} ม.`}</span>
                </li>
              ))}
            </ol>
            <p>คุณ: {state?.finishMs != null ? `ถึงเส้นชัย ${fmtRace(state.finishMs)}` : `วิ่งได้ ${((state?.distanceCm ?? 0) / 100).toFixed(1)} ม.`}
              {state?.rank ? ` · อันดับ ${state.rank}` : ''}</p>
            {track?.rewardText && <p className="muted">🎁 {track.rewardText}</p>}
            <p className="muted">รอรอบถัดไปได้เลย</p>
            <button className="btn link small" onClick={onLogout}>ไม่ใช่ {user.name}? เปลี่ยนชื่อ / ตัวละคร</button>
          </div>
        </div>
      )}

      {/* ควิซ (ไม่หยุดเวลา: ตอบเร็วได้เปรียบ) */}
      {quiz && (
        <div className="overlay">
          <div className="card quiz-card">
            <div className="muted">ตอบถูกได้ {SKILL_LABEL[quiz.skill]} · {SKILL_HINT[quiz.skill]}</div>
            <h3>{quiz.question}</h3>
            <div className="choices">
              {quiz.choices.map((ch, i) => (
                <button key={i} onClick={() => answer(i)} disabled={!!quizResult}
                  className={`btn choice ${quizResult ? (i === quizResult.correctIndex ? 'correct' : i === quizResult.picked ? 'wrong' : '') : ''}`}>
                  {ch}
                </button>
              ))}
            </div>
            {quizResult && <div className={quizResult.correct ? 'ok-text' : 'error'}>{quizResult.correct ? 'ถูกต้อง! กด Power ×2 ได้เลย' : 'ผิด ลองใหม่รอบหน้า'}</div>}
            {!quizResult && <button className="btn link small" onClick={() => setQuiz(null)}>ปิด (กลับไปวิ่ง)</button>}
          </div>
        </div>
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
