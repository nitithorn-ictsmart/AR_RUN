import { useState, type FormEvent } from 'react';
import { api, ApiError, session, type Role, type User } from '../api';
import { HATS, SHIRTS, SKINS, avatarImage, avatarKey, parseAvatar, randomAvatar, type Avatar } from '../avatar';

const LAST_NAME_KEY = 'run.lastName'; // จำชื่อล่าสุดไว้เติมในช่องให้ ผู้เล่นยังต้องกดเข้าเองทุกครั้ง
const AVATAR_KEY = 'run.avatar'; // ตัวละครล่าสุด (ครั้งแรกสุ่มให้)
const DEVICE_KEY = 'run.deviceKey'; // ค่าสุ่มประจำเบราว์เซอร์: เครื่องเดิมกลับมาใช้ชื่อเดิมได้ เครื่องอื่นใช้ชื่อนี้ไม่ได้

function deviceKey() {
  let k = localStorage.getItem(DEVICE_KEY);
  if (!k) {
    const b = new Uint8Array(24);
    crypto.getRandomValues(b);
    k = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
    localStorage.setItem(DEVICE_KEY, k);
  }
  return k;
}

export default function Login({ role, onDone }: { role: Role; onDone: (u: User) => void }) {
  return role === 'admin' ? <AdminLogin onDone={onDone} /> : <PlayerJoin onDone={onDone} />;
}

// ผู้เล่น: พิมพ์ชื่อแล้วเข้าเล่น (ชื่อเดิม = คนเดิม ระยะที่วิ่งได้ต่อกัน)
function PlayerJoin({ onDone }: { onDone: (u: User) => void }) {
  const [name, setName] = useState(() => localStorage.getItem(LAST_NAME_KEY) ?? '');
  const [avatar, setAvatar] = useState<Avatar>(() => parseAvatar(localStorage.getItem(AVATAR_KEY) ?? randomAvatar()));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pick = (k: keyof Avatar, v: number) => setAvatar((a) => ({ ...a, [k]: v }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const av = avatarKey(avatar);
      const r = await api<{ token: string; user: User }>('/api/auth/join', { body: { name: name.trim(), deviceKey: deviceKey(), avatar: av } });
      session.set('player', r.token, r.user);
      try { localStorage.setItem(LAST_NAME_KEY, r.user.name); localStorage.setItem(AVATAR_KEY, av); } catch { /* ไม่เป็นไร */ }
      onDone(r.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'เข้าเล่นไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="center-screen">
      <form className="card login" onSubmit={submit}>
        <h1>AR Monster Run</h1>
        <p className="muted">แข่งวิ่งด้วยนิ้ว — ใครถึงเส้นชัยก่อนชนะ!</p>
        <label>
          ชื่อของคุณ
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="เช่น ต้น ฝ่ายขาย" autoComplete="nickname"
            required minLength={2} maxLength={30} autoFocus />
        </label>
        <p className="muted small">ชื่อนี้จะขึ้นบนจอทีวีและตารางอันดับ ห้ามซ้ำกับคนอื่น (เช่น เติมแผนกต่อท้าย) เครื่องนี้กลับมาใช้ชื่อเดิมได้</p>
        <div className="avatar-pick">
          <img src={avatarImage(avatarKey(avatar))} alt="ตัวละครของคุณ" />
          <div>
            <div className="swatches" role="radiogroup" aria-label="สีผิว">
              {SKINS.map((c, i) => <button key={c} type="button" role="radio" aria-checked={avatar.skin === i} aria-label={`สีผิว ${i + 1}`}
                className={avatar.skin === i ? 'on' : ''} style={{ background: c }} onClick={() => pick('skin', i)} />)}
            </div>
            <div className="swatches" role="radiogroup" aria-label="สีเสื้อ">
              {SHIRTS.map((c, i) => <button key={c} type="button" role="radio" aria-checked={avatar.shirt === i} aria-label={`สีเสื้อ ${i + 1}`}
                className={avatar.shirt === i ? 'on' : ''} style={{ background: c }} onClick={() => pick('shirt', i)} />)}
            </div>
            <div className="swatches hats" role="radiogroup" aria-label="หมวก">
              {HATS.map((h, i) => <button key={h} type="button" role="radio" aria-checked={avatar.hat === i}
                className={avatar.hat === i ? 'on' : ''} onClick={() => pick('hat', i)}>{h}</button>)}
            </div>
            <button type="button" className="btn link small" onClick={() => setAvatar(parseAvatar(randomAvatar()))}>🎲 สุ่ม</button>
          </div>
        </div>
        {error && <div className="error">{error}</div>}
        <button className="btn primary" disabled={busy}>{busy ? 'กำลังเข้า…' : '🏃 เข้าเล่น'}</button>
      </form>
    </div>
  );
}

function AdminLogin({ onDone }: { onDone: (u: User) => void }) {
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const r = await api<{ token: string; user: User }>('/api/auth/login', { body: { employeeCode: code.trim(), password } });
      if (r.user.role !== 'admin') throw new ApiError(403, 'forbidden', 'บัญชีนี้ไม่ใช่ผู้ดูแล');
      session.set('admin', r.token, r.user);
      onDone(r.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'เข้าสู่ระบบไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="center-screen">
      <form className="card login" onSubmit={submit}>
        <div className="logo">🏃</div>
        <h1>AR Monster Run</h1>
        <p className="muted">ระบบหลังบ้าน</p>
        <label>
          รหัสผู้ดูแล
          <input value={code} onChange={(e) => setCode(e.target.value)} autoComplete="username"
            autoCapitalize="characters" required maxLength={32} autoFocus />
        </label>
        <label>
          รหัสผ่าน
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
        </label>
        {error && <div className="error">{error}</div>}
        <button className="btn primary" disabled={busy}>{busy ? 'กำลังเข้าสู่ระบบ…' : 'เข้าสู่ระบบ'}</button>
      </form>
    </div>
  );
}
