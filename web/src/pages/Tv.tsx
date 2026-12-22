import { useCallback, useEffect, useRef, useState } from 'react';
import Qr from '../Qr';
import { fmt, fmtTime } from '../api';
import { fmtRace, raceNowOf, useNow, useRaidStatus, type PodiumEntry, type RaceEvent } from '../useRaidStatus';
import { GameAudio } from '../audio';
import { avatarImage } from '../avatar';

// จอทีวีเล่นเพลงหลัก (ต่อลำโพงโถงกลาง) ถ้าเบราว์เซอร์ไม่ให้เล่นเอง จะมีปุ่ม "แตะเพื่อเปิดเสียง" ครั้งเดียว
// หรือเปิด Chrome แบบ kiosk ด้วย --autoplay-policy=no-user-gesture-required
const audio = new GameAudio('run.audio.tv', { sfx: true, music: true });
const MEDAL = ['🥇', '🥈', '🥉'];

// จอทีวีกลางออฟฟิศ: /tv?key=TV_DISPLAY_KEY
export default function Tv() {
  const key = new URLSearchParams(location.search).get('key') ?? '';
  const [events, setEvents] = useState<{ id: number; text: string; cls: string }[]>([]);
  const [podium, setPodium] = useState<PodiumEntry[] | null>(null);
  const id = useRef(0);
  const [soundReady, setSoundReady] = useState(false);
  const [musicOn, setMusicOn] = useState(audio.prefs.music);
  useEffect(() => { void audio.unlock().then(setSoundReady); }, []);

  const push = useCallback((text: string, cls = '') => {
    const n = ++id.current;
    setEvents((e) => [{ id: n, text, cls }, ...e].slice(0, 6));
  }, []);

  const onEvent = useCallback((e: RaceEvent) => {
    if (e.type === 'race_start') { setEvents([]); setPodium(null); push(`🏁 เปิดสนาม ${e.trackName} ${e.trackM} ม.!`); audio.play('ready'); }
    if (e.type === 'finish') {
      push(`${MEDAL[e.rank - 1] ?? '🏁'} ${e.name} เข้าเส้นชัยอันดับ ${e.rank} · ${fmtRace(e.timeMs)}`, e.rank <= 3 ? 'top' : 'finish');
      if (e.rank <= 3) audio.play('right', 0.8);
    }
    if (e.type === 'power_x2') { push(`⚡ ${e.name} ใช้ Power ×${e.mult}!`, 'power'); audio.play('overdrive', 0.4); }
    if (e.type === 'raid_resume') push('▶ แข่งต่อ!');
    if (e.type === 'race_end') { setPodium(e.podium); audio.play('victory'); }
  }, [push]);

  const { snap, connected, clockOffset } = useRaidStatus(`key=${encodeURIComponent(key)}`, onEvent);
  const now = useNow(100);

  const status = snap?.status ?? 'idle';
  const paused = status === 'paused';
  const trackM = snap?.trackM ?? 1;
  const raceNow = raceNowOf(snap, now, clockOffset);
  const remaining = Math.max(0, (snap?.durationMs ?? 0) - raceNow);
  const joinUrl = `${location.origin}/play`;
  const top = snap?.top ?? [];
  const leaderPct = top[0] ? top[0].distanceM / trackM : 0;
  const spread = snap?.spread ?? [];
  const spreadMax = Math.max(1, ...spread);
  // เพลงช่วงท้าย: ผู้นำวิ่งได้ ≥ 80% หรือเหลือเวลา ≤ 30 วินาที
  const track = status !== 'running' ? null : (leaderPct >= 0.8 || remaining <= 30000) ? 'climax' : 'main';
  useEffect(() => { audio.music(track); }, [track, soundReady]);
  const finalPodium = podium ?? top.slice(0, 3).map((t) => ({ rank: t.rank, id: t.empId, name: t.name, distanceCm: t.distanceM * 100, finishMs: t.finishMs }));

  return (
    <div className={`tv ${status}`}>
      {!connected && <div className="tv-offline">กำลังเชื่อมต่อเซิร์ฟเวอร์…</div>}
      {!soundReady && <button className="tv-sound" onClick={() => void audio.unlock().then(setSoundReady)}>🔊 แตะเพื่อเปิดเสียง</button>}
      {soundReady && (
        <button className="tv-audio" title="เปิด/ปิดเพลง" onClick={() => { audio.setPrefs({ music: !audio.prefs.music }); setMusicOn(audio.prefs.music); }}>
          {musicOn ? '🎵' : '🔇'}
        </button>
      )}

      {status === 'idle' ? (
        <div className="tv-idle">
          <div className="tv-logo">🏃</div>
          <h1>AR Monster Run</h1>
          <p>แข่งวิ่งด้วยนิ้ว ใครถึงเส้นชัยก่อนชนะ!</p>
          <Qr text={joinUrl} className="tv-qr big" />
          <p className="tv-join">สแกน QR หรือเข้า <b>{joinUrl}</b> แล้วพิมพ์ชื่อเข้าเล่น</p>
        </div>
      ) : (
        <>
          <header className="tv-head">
            <h1>🏁 {snap?.trackName} <small className="muted">{trackM} ม.</small></h1>
            <div className={`tv-timer ${status === 'running' && remaining < 15000 ? 'warn' : ''}`}>
              {status === 'running' || paused ? fmtTime(remaining) : '00:00'}
            </div>
          </header>

          {top[0]?.finishMs != null && status === 'running' && (
            <div className="tv-winner">🏆 ผู้ชนะ: <b>{top[0].name}</b> · {fmtRace(top[0].finishMs)} — ถึงเส้นชัยแล้ว {snap?.finishers}/{snap?.finishersToEnd} คน</div>
          )}
          <main className="tv-main">
            <section className="tv-top tv-lanes">
              {top.map((t) => {
                const pct = Math.min(100, (t.distanceM / trackM) * 100);
                return (
                  <div key={t.empId} className={`lane r${t.rank} ${t.finishMs != null ? 'done' : ''}`}>
                    <span className="rank">{MEDAL[t.rank - 1] ?? t.rank}</span>
                    <span className="name">{t.name}<small className={`pw ${t.x2 ? 'x2' : ''}`} title="Power Level">{t.x2 ? '⚡×2' : ''} {'▮'.repeat(t.power)}{'▯'.repeat(Math.max(0, 5 - t.power))}</small></span>
                    <div className="lane-track">
                      <div className="lane-fill" style={{ width: `${pct}%` }} />
                      <span className="lane-runner" style={{ left: `${pct}%` }}>{t.finishMs != null ? '🏁' : <img src={avatarImage(t.avatar ?? '')} alt="" />}</span>
                    </div>
                    <span className="dist">{t.finishMs != null ? fmtRace(t.finishMs) : `${t.distanceM.toFixed(1)} ม.`}</span>
                  </div>
                );
              })}
              {!top.length && <p className="muted">ยังไม่มีใครลงสนาม มาเป็นคนแรก!</p>}
            </section>
            <section className="tv-side">
              <div className="tv-stats">
                <div className="tv-stat"><b>{fmt(snap?.players ?? 0)}</b><span>นักวิ่ง</span></div>
                <div className="tv-stat"><b>{snap?.finishers ?? 0}<small>/{snap?.finishersToEnd ?? 10}</small></b><span>ถึงเส้นชัย</span></div>
              </div>
              <div className="spread" title="จำนวนคนในแต่ละช่วงของสนาม">
                {spread.map((n, i) => (
                  <div key={i} className="spread-col"><div style={{ height: `${(n / spreadMax) * 100}%` }} /><small>{n || ''}</small></div>
                ))}
              </div>
              <div className="spread-axis"><span>0</span><span>{Math.round(trackM / 2)} ม.</span><span>🏁</span></div>
              {snap?.rewardText && <div className="tv-reward">🎁 {snap.rewardText}</div>}
              <div className="tv-events">
                {events.map((e) => <div key={e.id} className={`ev ${e.cls}`}>{e.text}</div>)}
              </div>
              <div className="tv-joinbox">
                <Qr text={joinUrl} className="tv-qr" />
                <div className="tv-join small">ร่วมแข่ง! สแกน QR หรือเข้า <b>{joinUrl}</b> แล้วพิมพ์ชื่อ</div>
              </div>
            </section>
          </main>

          {paused && (
            <div className="tv-result paused">
              <h1>⏸ หยุดชั่วคราว</h1>
              <p>เวลาที่เหลือ <b>{fmtTime(remaining)}</b></p>
              <p>รอผู้ดูแลดำเนินการต่อ</p>
            </div>
          )}
          {(status === 'finished' || status === 'stopped') && (
            <div className="tv-result victory">
              <h1>{status === 'stopped' ? '⏹ สิ้นสุดการแข่ง' : '🏆 จบการแข่ง!'}</h1>
              <ol className="podium tv-podium">
                {finalPodium.map((p) => (
                  <li key={p.id} className={`r${p.rank}`}>
                    <span>{MEDAL[p.rank - 1] ?? p.rank}</span>
                    <span className="name">{p.name}</span>
                    <span>{p.finishMs != null ? fmtRace(p.finishMs) : `${(p.distanceCm / 100).toFixed(1)} ม.`}</span>
                  </li>
                ))}
              </ol>
              {snap?.rewardText && <p className="reward">🎁 {snap.rewardText}</p>}
            </div>
          )}
        </>
      )}
    </div>
  );
}
