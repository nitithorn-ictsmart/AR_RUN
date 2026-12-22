'use strict';
// Realtime Race Broadcast :3024: ส่งอันดับ Top 10, การกระจายของผู้เล่นบนสนาม, เวลา ไปจอทีวีและมือถือ
//   WS   /api/raid-status/ws?key=TV_DISPLAY_KEY | ?token=JWT   (เบราว์เซอร์ตั้ง header ให้ WebSocket ไม่ได้)
//   GET  /api/raid-status  + Authorization: Bearer JWT        (snapshot ครั้งเดียว)
// nginx ปิด access_log ของ path นี้ไว้ เพื่อไม่ให้ key/token ใน query ไปค้างอยู่ใน log
// อ่าน snapshot จาก Redis ทุก BROADCAST_MS และส่งเฉพาะเมื่อข้อมูลเปลี่ยน ส่วน event (race_start/finish/power_x2/race_end) ส่งทันที
// service นี้ (instance เดียว) ทำหน้าที่ตัดจบรอบเมื่อหมดเวลาด้วย
const crypto = require('node:crypto');
const { WebSocketServer } = require('ws');
const {
  createApp, finalize, listen, getStore, keys: K, raid: R, race, verifyToken, bearer, config, log, HttpError,
} = require('@ar-raid/shared');

const TOP_N = 10;
const sameSecret = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

// dev ที่ไม่ได้ตั้ง TV_DISPLAY_KEY = เปิดดูได้ (production บังคับตั้งใน assertConfig)
function authorized(key, token) {
  if (!config.tvDisplayKey || (key && sameSecret(key, config.tvDisplayKey))) return true;
  if (!token) return false;
  try { verifyToken(token); return true; } catch { return false; }
}

const SPREAD_BUCKETS = 10; // แบ่งสนามเป็น 10 ช่วง นับจำนวนคนในแต่ละช่วง (จุดเล็ก ๆ บนจอทีวี) ไม่ต้องส่งทั้ง 300 คน

async function buildSnapshot() {
  const store = getStore();
  const raid = await R.getCurrentRaid();
  if (!raid) return { type: 'snapshot', status: 'idle', serverTime: Date.now() };
  const trackCm = raid.trackM * 100;
  const step = trackCm / SPREAD_BUCKETS;
  const nowRace = race.raceMs(raid);
  const [top, players, finishers, spread] = await Promise.all([
    race.standings(raid.raidId, TOP_N).then((list) => Promise.all(list.map(async (t) => {
      // Power Level + Power x2 + สะดุด (ชนสิ่งกีดขวาง) ของ Top 10 อ่าน 2 key ต่อคน ไม่ส่งของทั้ง 300 คน
      const [[power, stun], buff] = await Promise.all([store.hmGet(K.player(raid.raidId, t.id), ['power', 'stun']), store.get(K.buff(raid.raidId, t.id))]);
      return { ...t, power: power === null ? config.game.powerStart : Number(power), x2: Number(buff) > Date.now(), stunned: Number(stun) > nowRace };
    }))),
    store.zCard(K.dist(raid.raidId)),
    store.zCard(K.finish(raid.raidId)),
    Promise.all(Array.from({ length: SPREAD_BUCKETS }, (_, i) => store.zCount(
      K.dist(raid.raidId), i === 0 ? '-inf' : `(${Math.round(i * step)}`, i === SPREAD_BUCKETS - 1 ? '+inf' : Math.round((i + 1) * step),
    ))),
  ]);
  return {
    type: 'snapshot',
    raidId: raid.raidId,
    status: raid.status,
    trackName: raid.name,
    rewardText: raid.rewardText,
    trackM: raid.trackM,
    shape: raid.shape || 'straight',
    durationMs: raid.durationMs,
    startedAt: raid.startedAt,
    endsAt: raid.endsAt,
    remainingMs: raid.status === 'running' ? undefined : raid.remainingMs, // ตอนหยุด/จบ endsAt ใช้ไม่ได้
    raceMs: nowRace,
    players,
    finishers,
    finishersToEnd: raid.finishersToEnd,
    spread,
    top: top.map((t) => ({ rank: t.rank, empId: t.id, name: t.name, avatar: t.avatar, distanceM: t.distanceCm / 100, finishMs: t.finishMs, power: t.power, x2: t.x2, stunned: t.stunned })),
    serverTime: Date.now(),
  };
}

function buildApp() {
  const app = createApp('raid-status');

  app.get('/api/raid-status', async (req, res) => {
    if (!authorized(null, bearer(req))) throw new HttpError(401, 'unauthorized', 'ไม่มีสิทธิ์ดูสถานะ');
    res.json(await buildSnapshot());
  });

  return finalize(app);
}

function start(port) {
  const server = listen(buildApp(), port, 'raid-status-service');
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 });
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname !== '/api/raid-status/ws' || !authorized(url.searchParams.get('key'), url.searchParams.get('token'))) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      return socket.destroy();
    }
    wss.handleUpgrade(req, socket, head, async (ws) => {
      ws.isAlive = true;
      ws.on('pong', () => { ws.isAlive = true; });
      ws.on('message', () => {}); // ไม่รับคำสั่งจาก client
      ws.send(JSON.stringify(await buildSnapshot()));
    });
  });

  const broadcast = (obj) => {
    const msg = JSON.stringify(obj);
    for (const ws of wss.clients) if (ws.readyState === 1) ws.send(msg);
  };

  // event จาก attack/admin ส่งต่อทันที
  getStore().subscribe(K.CHANNEL, (evt) => broadcast(evt));

  // ticker: ส่ง snapshot เมื่อเปลี่ยน + ตัดจบ raid เมื่อหมดเวลา
  let lastSig = '';
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      const raid = await R.getCurrentRaid();
      if (raid && raid.status === 'running' && Date.now() >= raid.endsAt) {
        await R.endRaid(raid.raidId, 'finished');
      }
      const snap = await buildSnapshot();
      const { serverTime, raceMs, ...rest } = snap; // เวลาเดินทุก tick ไม่นับเป็นการเปลี่ยนแปลง
      const sig = JSON.stringify(rest);
      if (sig !== lastSig) { lastSig = sig; broadcast(snap); }
    } catch (err) {
      log.error('tick failed', { err: err.message });
    } finally {
      busy = false;
    }
  };
  const ticker = setInterval(tick, config.game.broadcastMs);
  // ส่งเวลาให้ client sync นาฬิกาทุก 5 วินาที แม้ข้อมูลจะไม่เปลี่ยน
  const clock = setInterval(() => broadcast({ type: 'clock', serverTime: Date.now() }), 5000);
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) { ws.terminate(); continue; }
      ws.isAlive = false;
      ws.ping();
    }
  }, 30000);

  return {
    server,
    close: async () => {
      clearInterval(ticker); clearInterval(clock); clearInterval(heartbeat);
      for (const ws of wss.clients) ws.terminate();
      server.closeAllConnections?.();
      await new Promise((r) => server.close(r));
    },
  };
}

module.exports = { buildApp, start, buildSnapshot };
