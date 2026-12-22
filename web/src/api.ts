// fetch wrapper + เก็บ session แยกของผู้เล่นและ admin
export type Role = 'player' | 'admin';
export interface User { id: number; code: string; name: string; department?: string; role: Role; avatar?: string }

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public body: Record<string, unknown> = {}) {
    super(message);
  }
}

const key = (role: Role) => `run.${role}`;

// ผู้เล่นเก็บ token ใน sessionStorage: รีเฟรชกลางเกมยังเล่นต่อได้ แต่ปิดแท็บแล้วเปิดใหม่ต้องกรอกชื่อใหม่
// admin เก็บใน localStorage (เปิดหน้าหลังบ้านค้างไว้ได้)
try { localStorage.removeItem(key('player')); } catch { /* ล้าง token ผู้เล่นแบบเก่าที่เคยเก็บใน localStorage */ }
const store = (role: Role) => (role === 'player' ? sessionStorage : localStorage);
export const session = {
  get(role: Role): { token: string; user: User } | null {
    try { return JSON.parse(store(role).getItem(key(role)) || 'null'); } catch { return null; }
  },
  set(role: Role, token: string, user: User) { store(role).setItem(key(role), JSON.stringify({ token, user })); },
  clear(role: Role) { store(role).removeItem(key(role)); },
};

export async function api<T = unknown>(
  path: string,
  opts: { method?: string; body?: unknown; as?: Role } = {},
): Promise<T> {
  const s = opts.as ? session.get(opts.as) : null;
  let res: Response;
  try {
    res = await fetch(path, {
      method: opts.method || (opts.body ? 'POST' : 'GET'),
      headers: {
        ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(s ? { Authorization: `Bearer ${s.token}` } : {}),
      },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
  } catch {
    throw new ApiError(0, 'network', 'เชื่อมต่อไม่ได้ ตรวจสอบสัญญาณอินเทอร์เน็ต');
  }
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  let body: Record<string, unknown> = {};
  try { body = text ? JSON.parse(text) : {}; } catch { /* non-JSON (เช่น Nginx 429/502) */ }
  if (!res.ok) {
    if (res.status === 401 && opts.as && body.error === 'invalid_token') session.clear(opts.as);
    const fallback = res.status === 429 ? 'แตะเร็วเกินไป ช้าลงนิดนึง' : res.status >= 500 ? 'ระบบขัดข้อง กรุณาลองใหม่' : 'เกิดข้อผิดพลาด';
    throw new ApiError(res.status, String(body.error || `http_${res.status}`), String(body.message || fallback), body);
  }
  return body as T;
}

export const fmt = (n: number) => Math.round(n).toLocaleString('th-TH');

export function fmtTime(ms: number) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}
