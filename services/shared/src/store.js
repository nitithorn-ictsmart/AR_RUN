'use strict';
// Store สำหรับ state เรียลไทม์: ใช้ Redis ใน production และ in-memory ตอน dev
// in-memory ใช้ได้เฉพาะตอนรันทุก service ใน process เดียว (npm run dev) ห้ามใช้กับ PM2 cluster
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { config } = require('./config');
const log = require('./logger');

// Lua script อยู่ใน src/lua/{name}.lua (ใช้ไฟล์เดียวกันทั้ง Redis จริงและตัวจำลองบน dev)
const luaCache = new Map();
const luaSource = (name) => {
  if (!luaCache.has(name)) luaCache.set(name, fs.readFileSync(path.join(__dirname, 'lua', `${name}.lua`), 'utf8'));
  return luaCache.get(name);
};

function createRedisStore(url) {
  const Redis = require('ioredis');
  const client = new Redis(url, { maxRetriesPerRequest: 3 });
  let sub;
  const handlers = new Map();
  client.on('error', (err) => log.error('redis error', { err: err.message }));

  return {
    kind: 'redis',
    get: (k) => client.get(k),
    async set(k, v, { ex, nx } = {}) {
      const args = [k, v];
      if (ex) args.push('EX', ex);
      if (nx) args.push('NX');
      return (await client.set(...args)) === 'OK';
    },
    mGet: (keys) => client.mget(...keys),
    getDel: (k) => client.getdel(k),
    // คืนจำนวนที่เพิ่มได้จริง (0 = มีอยู่แล้ว) ใช้กันแตะขวดเดิมซ้ำแบบ atomic
    async sAdd(k, m, ex) { const r = await client.multi().sadd(k, String(m)).expire(k, ex).exec(); return Number(r[0][1]); },
    sMembers: (k) => client.smembers(k),
    del: (...k) => client.del(...k),
    incr: (k) => client.incr(k),
    expire: (k, s) => client.expire(k, s),
    zIncrBy: (k, n, m) => client.zincrby(k, n, m),
    async zTop(k, n) {
      const r = await client.zrevrange(k, 0, n - 1, 'WITHSCORES');
      const out = [];
      for (let i = 0; i < r.length; i += 2) out.push({ member: r[i], score: Number(r[i + 1]) });
      return out;
    },
    zCard: (k) => client.zcard(k),
    async zScore(k, m) { const v = await client.zscore(k, String(m)); return v === null ? null : Number(v); },
    // nx = เพิ่มเฉพาะถ้ายังไม่มี member นี้ คืน true ถ้าเพิ่มได้
    async zAdd(k, score, m, { nx } = {}) { return (await (nx ? client.zadd(k, 'NX', score, String(m)) : client.zadd(k, score, String(m)))) === 1; },
    async zRangeAsc(k, start, stop) {
      const r = await client.zrange(k, start, stop, 'WITHSCORES');
      const out = [];
      for (let i = 0; i < r.length; i += 2) out.push({ member: r[i], score: Number(r[i + 1]) });
      return out;
    },
    zRevRank: (k, m) => client.zrevrank(k, String(m)),
    zRank: (k, m) => client.zrank(k, String(m)),
    zCount: (k, min, max) => client.zcount(k, min, max),
    // [{member, score}] เพิ่มทีละหลายตัว (ตารางขวดของรอบ)
    zAddMany: (k, items) => (items.length ? client.zadd(k, ...items.flatMap((x) => [x.score, String(x.member)])) : 0),
    async zRangeByScore(k, min, max) {
      const r = await client.zrangebyscore(k, min, max, 'WITHSCORES');
      const out = [];
      for (let i = 0; i < r.length; i += 2) out.push({ member: r[i], score: Number(r[i + 1]) });
      return out;
    },
    // รัน src/lua/{name}.lua แบบ atomic (EVALSHA ผ่าน defineCommand ของ ioredis)
    runLua(name, keys, args) {
      const cmd = `lua_${name}`;
      if (!client[cmd]) client.defineCommand(cmd, { numberOfKeys: keys.length, lua: luaSource(name) });
      return client[cmd](...keys, ...args.map(String));
    },
    hSet: (k, f, v) => client.hset(k, f, v),
    hDel: (k, ...f) => client.hdel(k, ...f),
    hmGet: (k, fields) => (fields.length ? client.hmget(k, ...fields) : []),
    publish: (ch, obj) => client.publish(ch, JSON.stringify(obj)),
    async subscribe(ch, fn) {
      if (!sub) {
        sub = client.duplicate();
        sub.on('message', (c, msg) => {
          for (const h of handlers.get(c) || []) {
            try { h(JSON.parse(msg)); } catch (err) { log.error('subscriber error', { err: err.message }); }
          }
        });
      }
      if (!handlers.has(ch)) { handlers.set(ch, []); await sub.subscribe(ch); }
      handlers.get(ch).push(fn);
    },
    async quit() { await client.quit(); if (sub) await sub.quit(); },
  };
}

function createMemoryStore() {
  const kv = new Map(); // key -> { v, exp }
  const zsets = new Map();
  const hashes = new Map();
  const sets = new Map();
  const bus = new EventEmitter();
  bus.setMaxListeners(100);

  const alive = (k) => {
    const e = kv.get(k);
    if (!e) return undefined;
    if (e.exp && e.exp <= Date.now()) { kv.delete(k); return undefined; }
    return e;
  };
  const getZ = (k) => { if (!zsets.has(k)) zsets.set(k, new Map()); return zsets.get(k); };
  // เรียงแบบเดียวกับ Redis: คะแนนน้อยไปมาก ถ้าเท่ากันเรียงตาม member
  const sortedAsc = (k) => [...(zsets.get(k) || new Map())].sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : 1));

  // คำสั่งแบบ Redis (synchronous) ให้ Lua ที่รันด้วย fengari เรียกผ่าน redis.call: รองรับเฉพาะที่ script ใช้
  const zFmt = (v) => String(v);
  const zBound = (b) => {
    const t = String(b);
    if (t === '-inf') return { v: -Infinity, ex: false };
    if (t === '+inf') return { v: Infinity, ex: false };
    return t.startsWith('(') ? { v: Number(t.slice(1)), ex: true } : { v: Number(t), ex: false };
  };
  const inRange = (v, lo, hi) => (lo.ex ? v > lo.v : v >= lo.v) && (hi.ex ? v < hi.v : v <= hi.v);
  const getH = (k) => { if (!hashes.has(k)) hashes.set(k, new Map()); return hashes.get(k); };
  const redisCmd = {
    GET: (k) => alive(k)?.v ?? null,
    SET(k, v, ...o) {
      const up = o.map((x) => String(x).toUpperCase());
      const ex = up.indexOf('EX');
      if (up.includes('NX') && alive(k)) return null;
      kv.set(k, { v: String(v), exp: ex >= 0 ? Date.now() + Number(o[ex + 1]) * 1000 : 0 });
      return 'OK';
    },
    DEL: (...ks) => ks.reduce((n, k) => n + (kv.delete(k) | zsets.delete(k) | hashes.delete(k) | sets.delete(k)), 0),
    EXPIRE: (k, sec) => { const e = alive(k); if (e) e.exp = Date.now() + Number(sec) * 1000; return 1; }, // set/hash: ไม่หมดอายุใน dev
    HMGET: (k, ...f) => f.map((x) => hashes.get(k)?.get(String(x)) ?? null),
    HSET(k, ...fv) { const h = getH(k); let n = 0; for (let i = 0; i < fv.length; i += 2) { n += h.has(fv[i]) ? 0 : 1; h.set(fv[i], String(fv[i + 1])); } return n; },
    SADD(k, ...m) {
      if (!sets.has(k)) sets.set(k, new Set());
      const set = sets.get(k);
      let n = 0;
      for (const x of m) if (!set.has(String(x))) { set.add(String(x)); n++; }
      return n;
    },
    ZSCORE: (k, m) => { const v = zsets.get(k)?.get(String(m)); return v === undefined ? null : zFmt(v); },
    ZINCRBY: (k, n, m) => { const z = getZ(k); const v = (z.get(String(m)) || 0) + Number(n); z.set(String(m), v); return zFmt(v); },
    ZADD(k, ...a) {
      const nx = String(a[0]).toUpperCase() === 'NX';
      if (nx) a = a.slice(1);
      const z = getZ(k);
      let n = 0;
      for (let i = 0; i < a.length; i += 2) {
        const m = String(a[i + 1]);
        if (nx && z.has(m)) continue;
        if (!z.has(m)) n++;
        z.set(m, Number(a[i]));
      }
      return n;
    },
    ZCARD: (k) => zsets.get(k)?.size || 0,
    ZRANK: (k, m) => { const i = sortedAsc(k).findIndex(([x]) => x === String(m)); return i < 0 ? null : i; },
    ZREVRANK: (k, m) => { const i = sortedAsc(k).reverse().findIndex(([x]) => x === String(m)); return i < 0 ? null : i; },
    ZRANGE(k, start, stop) {
      const all = sortedAsc(k);
      const a = Number(start) < 0 ? all.length + Number(start) : Number(start);
      const b = Number(stop) < 0 ? all.length + Number(stop) : Number(stop);
      return all.slice(Math.max(0, a), b + 1).map(([m]) => m);
    },
    ZREVRANGE(k, start, stop, withScores) {
      const all = sortedAsc(k).reverse();
      const a = Number(start) < 0 ? all.length + Number(start) : Number(start);
      const b = Number(stop) < 0 ? all.length + Number(stop) : Number(stop);
      const list = all.slice(Math.max(0, a), b + 1);
      return String(withScores || '').toUpperCase() === 'WITHSCORES' ? list.flatMap(([m, v]) => [m, zFmt(v)]) : list.map(([m]) => m);
    },
    ZRANGEBYSCORE(k, min, max, ...o) {
      const up = o.map((x) => String(x).toUpperCase());
      const lo = zBound(min), hi = zBound(max);
      let list = sortedAsc(k).filter(([, v]) => inRange(v, lo, hi));
      const li = up.indexOf('LIMIT');
      if (li >= 0) list = list.slice(Number(o[li + 1]), Number(o[li + 1]) + Number(o[li + 2]));
      return up.includes('WITHSCORES') ? list.flatMap(([m, v]) => [m, zFmt(v)]) : list.map(([m]) => m);
    },
  };

  return {
    kind: 'memory',
    // รัน Lua ไฟล์เดียวกับ production ด้วย fengari (Lua VM ที่เขียนด้วย JS, devDependency) ให้ทดสอบ script จริงบน dev ได้
    async runLua(name, keys, args) {
      return require('./lua-dev').runLua(luaSource(name), keys, args.map(String), (c, a) => {
        const fn = redisCmd[c.toUpperCase()];
        if (!fn) throw new Error(`คำสั่ง ${c} ยังไม่รองรับในตัวจำลอง`);
        return fn(...a);
      });
    },
    async zAddMany(k, items) { return redisCmd.ZADD(k, ...items.flatMap((x) => [x.score, x.member])); },
    async zRangeByScore(k, min, max) {
      const flat = redisCmd.ZRANGEBYSCORE(k, min, max, 'WITHSCORES');
      const out = [];
      for (let i = 0; i < flat.length; i += 2) out.push({ member: flat[i], score: Number(flat[i + 1]) });
      return out;
    },
    async get(k) { return alive(k)?.v ?? null; },
    async set(k, v, { ex, nx } = {}) {
      if (nx && alive(k)) return false;
      kv.set(k, { v: String(v), exp: ex ? Date.now() + ex * 1000 : 0 });
      return true;
    },
    async mGet(keys) { return keys.map((k) => alive(k)?.v ?? null); },
    async sAdd(k, m) {
      if (!sets.has(k)) sets.set(k, new Set());
      const set = sets.get(k);
      if (set.has(String(m))) return 0;
      set.add(String(m));
      return 1;
    },
    async sMembers(k) { return [...(sets.get(k) || [])]; },
    async getDel(k) { const e = alive(k); kv.delete(k); return e?.v ?? null; },
    async del(...keys) { let n = 0; for (const k of keys) n += kv.delete(k) | zsets.delete(k) | hashes.delete(k) | sets.delete(k); return n; },
    async incr(k) {
      const e = alive(k);
      const v = (e ? Number(e.v) : 0) + 1;
      kv.set(k, { v: String(v), exp: e?.exp || 0 });
      return v;
    },
    async expire(k, s) { const e = alive(k); if (e) e.exp = Date.now() + s * 1000; return e ? 1 : 0; },
    async zIncrBy(k, n, m) { const z = getZ(k); const v = (z.get(String(m)) || 0) + Number(n); z.set(String(m), v); return v; },
    async zTop(k, n) {
      return [...(zsets.get(k) || new Map())].sort((a, b) => b[1] - a[1]).slice(0, n).map(([member, score]) => ({ member, score }));
    },
    async zCard(k) { return zsets.get(k)?.size || 0; },
    async zScore(k, m) { return zsets.get(k)?.get(String(m)) ?? null; },
    async zAdd(k, score, m, { nx } = {}) {
      const z = getZ(k);
      if (nx && z.has(String(m))) return false;
      const isNew = !z.has(String(m));
      z.set(String(m), Number(score));
      return isNew;
    },
    async zRangeAsc(k, start, stop) {
      const all = sortedAsc(k);
      return all.slice(start, stop < 0 ? all.length + stop + 1 : stop + 1).map(([member, score]) => ({ member, score }));
    },
    async zRevRank(k, m) { const i = sortedAsc(k).reverse().findIndex(([x]) => x === String(m)); return i < 0 ? null : i; },
    async zRank(k, m) { const i = sortedAsc(k).findIndex(([x]) => x === String(m)); return i < 0 ? null : i; },
    async zCount(k, min, max) {
      // รูปแบบเดียวกับ Redis: '-inf' / '+inf' / ตัวเลข / '(ตัวเลข' = ไม่รวมค่านั้น
      const bound = (b) => {
        const s = String(b);
        if (s === '-inf') return { v: -Infinity, ex: false };
        if (s === '+inf') return { v: Infinity, ex: false };
        return s.startsWith('(') ? { v: Number(s.slice(1)), ex: true } : { v: Number(s), ex: false };
      };
      const lo = bound(min);
      const hi = bound(max);
      let n = 0;
      for (const v of (zsets.get(k) || new Map()).values()) {
        if ((lo.ex ? v > lo.v : v >= lo.v) && (hi.ex ? v < hi.v : v <= hi.v)) n++;
      }
      return n;
    },
    async hDel(k, ...f) { const h = hashes.get(k); let n = 0; for (const x of f) n += h?.delete(String(x)) ? 1 : 0; return n; },
    async hSet(k, f, v) { if (!hashes.has(k)) hashes.set(k, new Map()); hashes.get(k).set(String(f), String(v)); return 1; },
    async hmGet(k, fields) { const h = hashes.get(k); return fields.map((f) => h?.get(String(f)) ?? null); },
    async publish(ch, obj) { setImmediate(() => bus.emit(ch, JSON.parse(JSON.stringify(obj)))); return 1; },
    async subscribe(ch, fn) { bus.on(ch, fn); },
    async quit() {},
  };
}

let store;
function getStore() {
  if (!store) {
    store = config.redisUrl ? createRedisStore(config.redisUrl) : createMemoryStore();
    if (store.kind === 'memory') log.warn('ใช้ in-memory store (dev only) ต้องรันผ่าน npm run dev');
  }
  return store;
}

module.exports = { getStore, createMemoryStore };
