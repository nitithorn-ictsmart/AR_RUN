import { useEffect, useRef, useState } from 'react';
import type { Skill } from './skills';

export type RaceStatus = 'idle' | 'running' | 'paused' | 'finished' | 'stopped';
export interface TopEntry { rank: number; empId: number; name: string; avatar?: string; distanceM: number; finishMs: number | null; power: number; x2: boolean; stunned?: boolean }
export interface PodiumEntry { rank: number; id: number; name: string; distanceCm: number; finishMs: number | null }
export interface Snapshot {
  type: 'snapshot';
  status: RaceStatus;
  raidId?: number;
  trackName?: string;
  rewardText?: string;
  trackM?: number;
  durationMs?: number;
  startedAt?: number;
  endsAt?: number;
  remainingMs?: number; // มีเฉพาะตอนหยุดชั่วคราว/จบแล้ว
  raceMs?: number; // เวลาแข่งที่ผ่านไป (ไม่นับช่วงหยุด) ณ serverTime
  players?: number;
  finishers?: number;
  finishersToEnd?: number;
  spread?: number[]; // จำนวนคนในแต่ละช่วงของสนาม (10 ช่วง)
  top?: TopEntry[];
  serverTime: number;
}
export type RaceEvent =
  | { type: 'race_start'; raidId: number; trackName: string; trackM: number; endsAt: number }
  | { type: 'raid_pause'; raidId: number; remainingMs: number }
  | { type: 'raid_resume'; raidId: number; endsAt: number }
  | { type: 'race_end'; raidId: number; status: RaceStatus; podium: PodiumEntry[] }
  | { type: 'finish'; raidId: number; empId: number; name: string; rank: number; timeMs: number }
  | { type: 'power_x2'; raidId: number; empId: number; name: string; skill: Skill; mult: number; until: number };

// ต่อ WebSocket ไปที่ raid-status พร้อม reconnect อัตโนมัติ
// clockOffset = serverTime - Date.now() ใช้นับเวลาถอยหลังให้ตรงกับ server
export function useRaidStatus(query: string | null, onEvent?: (e: RaceEvent) => void) {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [connected, setConnected] = useState(false);
  const [clockOffset, setClockOffset] = useState(0);
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;

  useEffect(() => {
    if (query === null) return;
    let ws: WebSocket | null = null;
    let retry = 0;
    let timer: ReturnType<typeof setTimeout>;
    let closed = false;

    const connect = () => {
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      ws = new WebSocket(`${proto}://${location.host}/api/raid-status/ws?${query}`);
      ws.onopen = () => { retry = 0; setConnected(true); };
      ws.onmessage = (m) => {
        const msg = JSON.parse(m.data);
        if (msg.serverTime) setClockOffset(msg.serverTime - Date.now());
        if (msg.type === 'snapshot') setSnap(msg);
        else if (msg.type !== 'clock') onEventRef.current?.(msg);
      };
      ws.onclose = () => {
        setConnected(false);
        if (closed) return;
        timer = setTimeout(connect, Math.min(1000 * 2 ** retry++, 10000));
      };
      ws.onerror = () => ws?.close();
    };
    connect();
    return () => { closed = true; clearTimeout(timer); ws?.close(); };
  }, [query]);

  return { snap, connected, clockOffset };
}

// นาฬิกาที่ render ใหม่ทุก ~250ms
export function useNow(intervalMs = 250) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

// เวลาแข่งปัจจุบันจาก snapshot (เดินต่อเฉพาะตอน running)
export function raceNowOf(snap: Snapshot | null, now: number, clockOffset: number) {
  if (!snap || snap.raceMs === undefined) return 0;
  if (snap.status !== 'running') return snap.raceMs;
  return Math.min(snap.durationMs ?? Infinity, snap.raceMs + (now + clockOffset - snap.serverTime));
}

export const fmtRace = (ms: number) => `${(ms / 1000).toFixed(2)} วิ`;
