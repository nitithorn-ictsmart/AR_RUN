import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { type Skill } from '../skills';
import { api, ApiError, fmt, fmtTime, session, type User } from '../api';
import { fmtRace, raceNowOf, useNow, useRaidStatus } from '../useRaidStatus';
import Login from './Login';

// ตาราง bosses เดิม = สนามแข่ง (trackM = ความยาวเป็นเมตร)
interface Track { id: number; name: string; description: string | null; trackM: number; timeLimitSec: number; modelUrl: string; mindUrl: string; rewardText: string | null; bottleGapMs: number | null; defaultBottleGapMs?: number }
interface Flag { id: number; reason: string; meta: Record<string, unknown> | null; created_at: string; player_name: string | null; employee_id: number }
interface Quiz { id: number; question: string; choices: string[]; answerIndex: number; skill: Skill; isActive: boolean }
interface RaidHistory { id: number; status: string; track_m: number; started_at: string; ended_at: string | null; track_name: string }
interface RankRow { rank: number; name: string; distanceM: number; finishMs: number | null; taps: number; jumps: number; water: number; empty: number; beer: number; powerX2: number; hits: number }
interface Summary {
  raid: { id: number; trackName: string; status: string; trackM: number; startedAt: string; endedAt: string | null; rewardText: string | null };
  totals: { players: number; finishers: number };
  quiz: { attempts: number; correct: number };
  cheat: { flags: number; flagged_players: number };
  ranking: RankRow[];
}

const FLAG_TH: Record<string, string> = {
  tap_rate_exceeded: 'กดเร็วเกินเพดาน', cap_sustained: 'ชนเพดานต่อเนื่องนาน', bad_nonce: 'nonce ผิด/ใช้ซ้ำ',
  bottle_before_visible: 'แตะขวดก่อนเข้าจอ', perfect_bottles: 'เก็บน้ำแม่นเกินมนุษย์', t_backwards: 'เวลา event ย้อนกลับ',
  skill_without_charge: 'ใช้ Power ×2 โดยไม่ชาร์จ',
};
const STATUS_TH: Record<string, string> = { running: 'กำลังแข่ง', paused: 'หยุดชั่วคราว', finished: 'จบ', stopped: 'สิ้นสุด', idle: 'ว่าง' };

export default function Admin() {
  const [user, setUser] = useState<User | null>(() => session.get('admin')?.user ?? null);
  const [tab, setTab] = useState<'raid' | 'tracks' | 'quizzes'>('raid');
  if (!user) return <Login role="admin" onDone={setUser} />;
  const logout = () => { session.clear('admin'); setUser(null); };
  return (
    <div className="admin">
      <nav className="admin-nav">
        <b>🏃 Run Admin</b>
        {(['raid', 'tracks', 'quizzes'] as const).map((t) => (
          <button key={t} className={`tab ${tab === t ? 'active' : ''}`} onClick={() => setTab(t)}>
            {{ raid: 'ควบคุมการแข่ง', tracks: 'สนาม', quizzes: 'ควิซ' }[t]}
          </button>
        ))}
        <span className="spacer" />
        <a href="/tv" target="_blank" rel="noreferrer">เปิดจอทีวี ↗</a>
        <button className="btn link small" onClick={logout}>ออก ({user.code})</button>
      </nav>
      <div className="admin-body">
        {tab === 'raid' && <RaidPanel onAuthError={logout} />}
        {tab === 'tracks' && <TrackPanel />}
        {tab === 'quizzes' && <QuizPanel />}
      </div>
    </div>
  );
}

function useAsync() {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const run = useCallback(async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    setBusy(true); setError('');
    try { return await fn(); } catch (e) { setError(e instanceof Error ? e.message : 'ผิดพลาด'); } finally { setBusy(false); }
  }, []);
  return { error, busy, run, setError };
}

const resultOf = (r: { distanceM: number; finishMs: number | null }) => (r.finishMs != null ? `🏁 ${fmtRace(r.finishMs)}` : `${r.distanceM.toFixed(1)} ม.`);

function RaidPanel({ onAuthError }: { onAuthError: () => void }) {
  const token = session.get('admin')?.token ?? '';
  const { snap, connected, clockOffset } = useRaidStatus(`token=${encodeURIComponent(token)}`);
  const now = useNow(250);
  const [tracks, setTracks] = useState<Track[]>([]);
  const [trackId, setTrackId] = useState<number>(0);
  const [history, setHistory] = useState<RaidHistory[]>([]);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [flags, setFlags] = useState<Flag[]>([]);
  const { error, busy, run } = useAsync();

  const refresh = useCallback(async () => {
    try {
      const [t, r] = await Promise.all([
        api<Track[]>('/api/admin/bosses', { as: 'admin' }),
        api<{ history: RaidHistory[] }>('/api/admin/raid', { as: 'admin' }),
      ]);
      setTracks(t);
      setTrackId((id) => id || t[0]?.id || 0);
      setHistory(r.history);
    } catch (e) { if (e instanceof ApiError && e.status === 401) onAuthError(); }
  }, [onAuthError]);
  useEffect(() => { void refresh(); }, [refresh, snap?.status]);

  const running = snap?.status === 'running';
  const paused = snap?.status === 'paused';
  const live = running || paused; // มีรอบค้างอยู่ ต้องสิ้นสุดก่อนจึงเริ่มรอบใหม่ได้
  const start = () => run(async () => { await api('/api/admin/raid/start', { body: { trackId }, as: 'admin' }); await refresh(); });
  const pause = () => run(async () => { await api('/api/admin/raid/pause', { method: 'POST', as: 'admin' }); await refresh(); });
  const resume = () => run(async () => { await api('/api/admin/raid/resume', { method: 'POST', as: 'admin' }); await refresh(); });
  const stop = () => {
    if (!confirm('สิ้นสุดการแข่งรอบนี้เลย? ผลจะถูกบันทึกเป็น "สิ้นสุด" แข่งต่อไม่ได้ และต้องเริ่มรอบใหม่')) return;
    void run(async () => { await api('/api/admin/raid/stop', { method: 'POST', as: 'admin' }); await refresh(); });
  };
  const [summaryState, setSummaryState] = useState<{ id: number; error?: string } | null>(null);
  const openSummary = async (id: number) => {
    setSummary(null); setFlags([]); setSummaryState({ id });
    try {
      const [sm, fl] = await Promise.all([
        api<Summary>(`/api/admin/raids/${id}/summary`, { as: 'admin' }),
        api<Flag[]>(`/api/admin/raids/${id}/flags`, { as: 'admin' }),
      ]);
      setSummary(sm); setFlags(fl);
    }
    catch (e) {
      if (e instanceof ApiError && e.status === 401) { onAuthError(); return; }
      setSummaryState({ id, error: e instanceof Error ? e.message : 'โหลดสรุปผลไม่สำเร็จ' });
    }
  };
  const closeSummary = () => { setSummary(null); setSummaryState(null); };
  useEffect(() => {
    if (!summaryState) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') closeSummary(); };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [summaryState]);

  function exportCsv(s: Summary) {
    const rows = [
      ['อันดับ', 'ชื่อ', 'ระยะ (ม.)', 'เวลาเข้าเส้นชัย (วินาที)', 'กดวิ่ง', 'กดกระโดด', 'ขวดน้ำ', 'ขวดเปล่า', 'ขวดเบียร์', 'Power x2', 'ชนสิ่งกีดขวาง'],
      ...s.ranking.map((t) => [t.rank, t.name, t.distanceM, t.finishMs == null ? '' : (t.finishMs / 1000).toFixed(2), t.taps, t.jumps, t.water, t.empty, t.beer, t.powerX2, t.hits]),
    ];
    const csv = '\uFEFF' + rows.map((r) => r.map((c) => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    a.download = `run-${s.raid.id}-ranking.csv`;
    a.click();
  }

  const remaining = Math.max(0, (snap?.durationMs ?? 0) - raceNowOf(snap ?? null, now, clockOffset));
  const lead = snap?.top?.[0];
  return (
    <div className="grid2">
      <section className="card">
        <h2>สถานะปัจจุบัน <span className={`dot ${connected ? 'ok' : ''}`} /></h2>
        {snap && snap.status !== 'idle' ? (
          <>
            <p><b>{snap.trackName}</b> ({snap.trackM} ม.) <span className={`badge ${snap.status}`}>{STATUS_TH[snap.status]}</span></p>
            <div className="hpbar progress-admin"><div className="fill" style={{ width: `${lead ? Math.min(100, (lead.distanceM / (snap.trackM || 1)) * 100) : 0}%` }} /><span>ผู้นำ {lead ? `${lead.name} ${lead.distanceM.toFixed(1)} ม.` : '—'}</span></div>
            <p>เวลาเหลือ {live ? fmtTime(remaining) : '—'} · นักวิ่ง {fmt(snap.players ?? 0)} คน · ถึงเส้นชัย {snap.finishers ?? 0}/{snap.finishersToEnd ?? '-'}</p>
          </>
        ) : <p className="muted">ยังไม่มีการแข่ง</p>}
        <hr />
        <label>เลือกสนาม
          <select value={trackId} onChange={(e) => setTrackId(Number(e.target.value))} disabled={live}>
            {tracks.map((t) => <option key={t.id} value={t.id}>{t.name} — {fmt(t.trackM)} ม. / {t.timeLimitSec} วินาที</option>)}
          </select>
        </label>
        <div className="row">
          <button className="btn primary" disabled={busy || live || !trackId} onClick={start}>▶ เริ่มแข่ง</button>
          {paused
            ? <button className="btn primary" disabled={busy} onClick={resume}>⏵ ดำเนินการต่อ</button>
            : <button className="btn" disabled={busy || !running} onClick={pause}>⏸ หยุดชั่วคราว</button>}
          <button className="btn danger" disabled={busy || !live} onClick={stop}>⏹ สิ้นสุด</button>
        </div>
        <p className="muted small">รอบจบเองเมื่อหมดเวลา หรือมีคนถึงเส้นชัยครบ {snap?.finishersToEnd ?? 'FINISHERS_TO_END'} คน</p>
        {error && <div className="error">{error}</div>}
      </section>

      <section className="card">
        <h2>อันดับสด (Top 10)</h2>
        <table><tbody>
          {(snap?.top ?? []).map((t) => <tr key={t.empId}><td>{t.rank}</td><td>{t.name}</td><td className="num">{resultOf(t)}</td></tr>)}
        </tbody></table>
      </section>

      <section className="card wide">
        <h2>ประวัติการแข่ง</h2>
        <table>
          <thead><tr><th>#</th><th>สนาม</th><th>ผล</th><th>ระยะ</th><th>เริ่ม</th><th /></tr></thead>
          <tbody>
            {history.map((h) => (
              <tr key={h.id}>
                <td>{h.id}</td><td>{h.track_name}</td>
                <td><span className={`badge ${h.status}`}>{STATUS_TH[h.status] ?? h.status}</span></td>
                <td className="num">{fmt(h.track_m)} ม.</td>
                <td>{new Date(h.started_at).toLocaleString('th-TH')}</td>
                <td><button className="btn link small" onClick={() => openSummary(h.id)}>สรุปผล</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {summaryState && (
        <div className="modal" onClick={closeSummary}>
          <section className="card" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
            <button className="btn link modal-close" onClick={closeSummary} aria-label="ปิด">✕</button>
            {!summary ? (
              summaryState.error
                ? <><h2>สรุปผลรอบ #{summaryState.id}</h2><div className="error">{summaryState.error}</div></>
                : <p className="muted">กำลังโหลดสรุปผลรอบ #{summaryState.id}…</p>
            ) : (<>
              <h2>สรุปผลรอบ #{summary.raid.id}: {summary.raid.trackName} ({summary.raid.trackM} ม.) <span className={`badge ${summary.raid.status}`}>{STATUS_TH[summary.raid.status]}</span></h2>
              <div className="stats">
                <div><b>{fmt(summary.totals.players)}</b><span>นักวิ่ง</span></div>
                <div><b>{fmt(summary.totals.finishers)}</b><span>ถึงเส้นชัย</span></div>
                <div><b>{summary.quiz.correct}/{summary.quiz.attempts}</b><span>ควิซถูก</span></div>
                <div><b>{summary.cheat.flags}</b><span>ธงโกง ({summary.cheat.flagged_players} คน)</span></div>
              </div>
              {summary.raid.rewardText && <p>🎁 รางวัล: {summary.raid.rewardText}</p>}
              <h3>อันดับ <button className="btn link small" onClick={() => exportCsv(summary)}>ดาวน์โหลด CSV</button></h3>
              <table>
                <thead><tr><th>#</th><th>ชื่อ</th><th>ผล</th><th>วิ่ง</th><th>กระโดด</th><th>💧</th><th>🫙</th><th>🍺</th><th>⚡</th><th>🚧</th></tr></thead>
                <tbody>{summary.ranking.map((t) => (
                  <tr key={t.rank}><td>{t.rank}</td><td>{t.name}</td><td className="num">{resultOf(t)}</td>
                    <td className="num">{fmt(t.taps)}</td><td className="num">{fmt(t.jumps)}</td>
                    <td className="num">{t.water}</td><td className="num">{t.empty}</td><td className="num">{t.beer}</td><td className="num">{t.powerX2}</td><td className="num">{t.hits}</td></tr>
                ))}</tbody>
              </table>
              <h3>รายการต้องสงสัย ({flags.length})</h3>
              {flags.length ? (
                <table>
                  <thead><tr><th>เวลา</th><th>ชื่อ</th><th>เหตุผล</th></tr></thead>
                  <tbody>{flags.slice(0, 200).map((f) => (
                    <tr key={f.id}><td>{new Date(f.created_at).toLocaleTimeString('th-TH')}</td><td>{f.player_name ?? `#${f.employee_id}`}</td>
                      <td>{FLAG_TH[f.reason] ?? f.reason}</td></tr>
                  ))}</tbody>
                </table>
              ) : <p className="muted">ไม่มี</p>}
            </>)}
          </section>
        </div>
      )}
    </div>
  );
}

const emptyTrack: Omit<Track, 'id'> = { name: '', description: '', trackM: 200, timeLimitSec: 120, modelUrl: '/assets/boss/runner.glb', mindUrl: '/assets/targets/boss.mind', rewardText: '', bottleGapMs: null };

function TrackPanel() {
  const [list, setList] = useState<Track[]>([]);
  const [edit, setEdit] = useState<(Omit<Track, 'id'> & { id?: number }) | null>(null);
  const { error, busy, run } = useAsync();
  const load = useCallback(() => run(async () => setList(await api<Track[]>('/api/admin/bosses', { as: 'admin' }))), [run]);
  useEffect(() => { void load(); }, [load]);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!edit) return;
    const { id, defaultBottleGapMs: _d, ...body } = edit;
    const ok = await run(async () => {
      await api(id ? `/api/admin/bosses/${id}` : '/api/admin/bosses', { method: id ? 'PUT' : 'POST', body, as: 'admin' });
      return true;
    });
    if (ok) { setEdit(null); void load(); }
  }
  const set = (k: keyof Track, v: string | number | null) => setEdit((b) => (b ? { ...b, [k]: v } : b));

  return (
    <div className="grid2">
      <section className="card">
        <h2>สนามทั้งหมด <button className="btn small" onClick={() => setEdit({ ...emptyTrack })}>+ เพิ่ม</button></h2>
        <table><tbody>
          {list.map((t) => (
            <tr key={t.id}><td>{t.id}</td><td>{t.name}</td><td className="num">{fmt(t.trackM)} ม.</td><td>{t.timeLimitSec} วินาที</td>
              <td className="muted">ขวดทุก ~{((t.bottleGapMs ?? t.defaultBottleGapMs ?? 2500) / 1000).toFixed(1)} วิ</td>
              <td><button className="btn link small" onClick={() => setEdit({ ...t, description: t.description ?? '', rewardText: t.rewardText ?? '' })}>แก้ไข</button></td></tr>
          ))}
        </tbody></table>
      </section>
      {edit && (
        <form className="card" onSubmit={save}>
          <h2>{edit.id ? `แก้ไขสนาม #${edit.id}` : 'เพิ่มสนาม'}</h2>
          <label>ชื่อ<input value={edit.name} onChange={(e) => set('name', e.target.value)} required maxLength={100} /></label>
          <label>คำอธิบาย<textarea value={edit.description ?? ''} onChange={(e) => set('description', e.target.value)} maxLength={1000} /></label>
          <div className="row">
            <label>ความยาวสนาม (เมตร)<input type="number" min={10} max={100000} value={edit.trackM} onChange={(e) => set('trackM', Number(e.target.value))} required /></label>
            <label>เวลาแข่ง (วินาที)<input type="number" min={30} max={3600} value={edit.timeLimitSec} onChange={(e) => set('timeLimitSec', Number(e.target.value))} required /></label>
          </div>
          <label>ความถี่ขวด (วินาทีเฉลี่ยระหว่างขวด, ว่าง = ค่าตั้งต้น {((edit.defaultBottleGapMs ?? 2500) / 1000).toFixed(1)})
            <input type="number" min={0.8} max={20} step={0.1} value={edit.bottleGapMs == null ? '' : edit.bottleGapMs / 1000}
              onChange={(e) => set('bottleGapMs', e.target.value === '' ? null : Math.round(Number(e.target.value) * 1000))} /></label>
          <p className="muted small">แนะนำ 200 ม. / 120 วินาที: คนทั่วไป ~7 ครั้ง/วินาที (วิ่ง 0.3 ม. + กระโดด 0.4 ม.) ≈ 2.3 ม./วินาที ถึงเส้นชัยราว 87 วินาที ปรับหลังซ้อม (Blueprint 1.2.1)</p>
          <label>รางวัล<input value={edit.rewardText ?? ''} onChange={(e) => set('rewardText', e.target.value)} maxLength={300} /></label>
          {error && <div className="error">{error}</div>}
          <div className="row"><button className="btn primary" disabled={busy}>บันทึก</button><button type="button" className="btn" onClick={() => setEdit(null)}>ยกเลิก</button></div>
        </form>
      )}
    </div>
  );
}

const emptyQuiz: Omit<Quiz, 'id'> = { question: '', choices: ['', '', '', ''], answerIndex: 0, skill: 'power', isActive: true };

function QuizPanel() {
  const [list, setList] = useState<Quiz[]>([]);
  const [edit, setEdit] = useState<(Omit<Quiz, 'id'> & { id?: number }) | null>(null);
  const { error, busy, run } = useAsync();
  const load = useCallback(() => run(async () => setList(await api<Quiz[]>('/api/admin/quizzes', { as: 'admin' }))), [run]);
  useEffect(() => { void load(); }, [load]);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!edit) return;
    const { id, ...rest } = edit;
    const kept = rest.choices.map((c, i) => ({ c: c.trim(), i })).filter((x) => x.c);
    const answerIndex = kept.findIndex((x) => x.i === rest.answerIndex);
    const ok = await run(async () => {
      if (answerIndex < 0) throw new Error('ตัวเลือกที่เป็นเฉลยต้องไม่ว่าง');
      await api(id ? `/api/admin/quizzes/${id}` : '/api/admin/quizzes', {
        method: id ? 'PUT' : 'POST', body: { ...rest, choices: kept.map((x) => x.c), answerIndex }, as: 'admin',
      });
      return true;
    });
    if (ok) { setEdit(null); void load(); }
  }
  const toggle = (q: Quiz) => run(async () => {
    await api(`/api/admin/quizzes/${q.id}`, { method: 'PUT', body: { ...q, isActive: !q.isActive }, as: 'admin' });
    await load();
  });

  return (
    <div className="grid2">
      <section className="card">
        <h2>คลังควิซ <button className="btn small" onClick={() => setEdit({ ...emptyQuiz, choices: ['', '', '', ''] })}>+ เพิ่ม</button></h2>
        <table><tbody>
          {list.map((q) => (
            <tr key={q.id} className={q.isActive ? '' : 'inactive'}>
              <td>{q.id}</td><td>{q.question}<div className="muted small">เฉลย: {q.choices[q.answerIndex]}</div></td>
                            <td><button className="btn link small" onClick={() => setEdit({ ...q })}>แก้ไข</button>
                <button className="btn link small" onClick={() => toggle(q)}>{q.isActive ? 'ปิด' : 'เปิด'}</button></td>
            </tr>
          ))}
        </tbody></table>
      </section>
      {edit && (
        <form className="card" onSubmit={save}>
          <h2>{edit.id ? `แก้ไขควิซ #${edit.id}` : 'เพิ่มควิซ'}</h2>
          <label>คำถาม<textarea value={edit.question} onChange={(e) => setEdit({ ...edit, question: e.target.value })} required maxLength={500} /></label>
          {edit.choices.map((c, i) => (
            <label key={i} className="choice-row">
              <input type="radio" name="ans" checked={edit.answerIndex === i} onChange={() => setEdit({ ...edit, answerIndex: i })} />
              <input value={c} placeholder={`ตัวเลือก ${i + 1}`} maxLength={200}
                onChange={(e) => setEdit({ ...edit, choices: edit.choices.map((x, j) => (j === i ? e.target.value : x)) })} />
            </label>
          ))}
          <p className="muted small">เลือกวงกลมหน้าคำตอบที่ถูก (ใส่ได้ 2–6 ตัวเลือก ช่องว่างจะถูกตัดออก)</p>
          <p className="muted small">ตอบถูก = ได้ชาร์จ Power ×2 (ทุกข้อใช้สกิลเดียวกัน)</p>
          {error && <div className="error">{error}</div>}
          <div className="row"><button className="btn primary" disabled={busy}>บันทึก</button><button type="button" className="btn" onClick={() => setEdit(null)}>ยกเลิก</button></div>
        </form>
      )}
    </div>
  );
}
