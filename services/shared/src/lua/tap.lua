-- AR Monster Run: ประมวลผลชุดกด 1 ชุดแบบ atomic ใน Lua ครั้งเดียว (Blueprint ข้อ 4.2)
-- Redis รัน script ทีละตัว จึงไม่ race ระหว่าง Run Service 2 instance และไม่มี state ในหน่วยความจำของ process
-- ต้องรันได้ทั้ง Redis (Lua 5.1) และตัวจำลองบน dev (fengari, Lua 5.3):
--   แปลงตัวเลขเป็นสตริงด้วย fmt() เท่านั้น (5.3 พิมพ์ 7.0 แต่ 5.1 พิมพ์ 7) ใช้ %.0f ไม่ใช่ %d เพราะเวลา ms เกิน
--   จำนวนเต็ม 32 บิตของ fengari และไม่ใช้ cjson
--
-- KEYS: 1 nonce, 2 p (HASH สถานะผู้เล่น), 3 buff (Power x2), 4 bottles (ZSET), 5 got (SET), 6 dist (ZSET), 7 finish (ZSET),
--       8 names (HASH), 9 avatars (HASH) ใช้ส่งนักวิ่งที่อยู่ใกล้ให้มือถือวาด
-- ARGV: 1 nonce, 2 nonce ใหม่, 3 nonceTtl, 4 now (ms), 5 nowRace (ms), 6 taps, 7 jumps, 8 trackCm, 9 stateTtl,
--       10 maxTapsPerSec, 11 maxJumpsPerSec, 12 maxTapsPerRequest, 13 sendEveryMs, 14 tapCm, 15 jumpCm,
--       16 powerStart, 17 powerMax, 18 powerStep, 19 maxSpeedMult, 20 x2Mult, 21 travelMs, 22 toleranceMs,
--       23 lookaheadMs, 24 playerId, 25 จำนวน events, 26.. คู่ (id, t) ของ event collect
-- ผลของขวดอยู่ในชื่อ member ของ ZSET ("id:type" คะแนน = tHit) Client ส่งประเภทมาเองไม่ได้

local function fmt(x)
  local v = math.floor(x)
  if v == 0 then return '0' end -- กัน "-0"
  return string.format('%.0f', v)
end
local function num(x, d)
  local v = tonumber(x)
  if v == nil then return d end
  return v
end

local kNonce, kP, kBuff, kBottles, kGot, kDist, kFinish = KEYS[1], KEYS[2], KEYS[3], KEYS[4], KEYS[5], KEYS[6], KEYS[7]
local kNames, kAvatars = KEYS[8], KEYS[9]
local unpack = unpack or table.unpack -- 5.1 / 5.3
local NEAR = 3 -- นักวิ่งที่อยู่ใกล้: ข้างหน้าและข้างหลังฝั่งละกี่คน
local now, nowRace = num(ARGV[4], 0), num(ARGV[5], 0)
local taps, jumps, trackCm, stateTtl = num(ARGV[6], 0), num(ARGV[7], 0), num(ARGV[8], 0), ARGV[9]
local maxTaps, maxJumps, maxReq, sendEvery = num(ARGV[10], 10), num(ARGV[11], 3), num(ARGV[12], 30), num(ARGV[13], 1000)
local tapCm, jumpCm = num(ARGV[14], 30), num(ARGV[15], 40)
local pStart, pMax, pStep, maxMult, x2Mult = num(ARGV[16], 3), num(ARGV[17], 5), num(ARGV[18], 0.2), num(ARGV[19], 3), num(ARGV[20], 2)
local travel, tol, lookahead = num(ARGV[21], 2000), num(ARGV[22], 400), num(ARGV[23], 5000)
local pid, nEvents = ARGV[24], num(ARGV[25], 0)
local EFFECT = { water = 1, empty = -1, beer = -2 }

-- 1) nonce ใช้ได้ครั้งเดียว: ผิด = ทิ้ง chain ทั้งเส้น
local expected = redis.call('GET', kNonce)
if (not expected) or expected ~= ARGV[1] then
  redis.call('DEL', kNonce)
  if expected then return { 'bad_nonce', 1 } end
  return { 'bad_nonce', 0 }
end
redis.call('SET', kNonce, ARGV[2], 'EX', ARGV[3])

-- 2) สถานะของผู้เล่น
local p = redis.call('HMGET', kP, 'power', 'last', 'lastT', 'capRun', 'wStreak', 'wReact')
local power = num(p[1], pStart)
local last = num(p[2], now - sendEvery)
local lastT = num(p[3], 0)
local capRun, wStreak, wReact = num(p[4], 0), num(p[5], 0), num(p[6], 0)
local elapsed = math.min(math.max(now - last, 0), 2000)
local winStart = math.max(0, nowRace - elapsed)
local flags = {}

-- เพดานตามเวลาจริงตั้งแต่ชุดก่อน: รวมสองปุ่ม และกระโดดแยก (ส่วนเกินของกระโดดนับเป็นก้าววิ่ง)
-- ใช้ floor แล้วยกเศษเวลาที่ยังไม่ได้ใช้ไปชุดถัดไป (เก็บใน last) ไม่ปัดขึ้น ไม่อย่างนั้นบอทที่ส่งถี่ ๆ ได้เกินเพดาน
local humanMax = math.floor(elapsed / 1000 * maxTaps + 1e-9)
local jumpMax = math.floor(elapsed / 1000 * maxJumps + 0.5)
local total = taps + jumps
local accTotal = math.min(total, humanMax, maxReq)
local accJumps = math.min(jumps, jumpMax, accTotal)
local accTaps = math.min(taps + (jumps - accJumps), accTotal - accJumps)
-- ชนเพดาน: เศษเวลาที่เหลือ (< 1 ครั้ง) ยกไปชุดถัดไป | ไม่ชนเพดาน: ไม่ยก (กดน้อยกว่าเพดานอยู่แล้ว)
local carryMs = 0
if maxTaps > 0 and accTotal >= humanMax then carryMs = math.max(0, elapsed - humanMax * 1000 / maxTaps) end
if total > humanMax + 3 or total > maxReq then flags[#flags + 1] = 'tap_rate_exceeded' end
if total > 0 and total >= humanMax then capRun = capRun + 1 else capRun = 0 end
if capRun >= 20 then flags[#flags + 1] = 'cap_sustained'; capRun = 0 end -- ชนเพดานต่อเนื่อง ~20 วินาที

-- 3) event แตะขวด: เรียงตามเวลา บีบ t ให้อยู่ในช่วงของชุดนี้ (ไม่เชื่อ t ตรง ๆ)
local events = {}
local backwards = false
local prevRaw = -1
for i = 0, nEvents - 1 do
  local id = num(ARGV[26 + i * 2], 0)
  local raw = num(ARGV[27 + i * 2], nowRace)
  if raw < prevRaw or raw + tol < lastT then backwards = true end
  prevRaw = raw
  events[#events + 1] = { id = id, t = math.min(nowRace, math.max(winStart, raw)) }
end
if backwards then flags[#flags + 1] = 't_backwards' end
table.sort(events, function(a, b) return a.t < b.t end)

local items = {}
local changes = {}
local maxT = lastT
for _, ev in ipairs(events) do
  if ev.t > maxT then maxT = ev.t end
  -- ขวดที่แตะได้ ณ เวลา t: ถึงตัวแล้วไม่เกิน tol และเข้าจอแล้ว (tHit - travel <= t + tol)
  local cand = redis.call('ZRANGEBYSCORE', kBottles, fmt(ev.t - tol), fmt(ev.t + travel + tol), 'WITHSCORES')
  local btype, tHit = nil, 0
  for j = 1, #cand, 2 do
    local sep = string.find(cand[j], ':', 1, true)
    if sep and tonumber(string.sub(cand[j], 1, sep - 1)) == ev.id then
      btype = string.sub(cand[j], sep + 1)
      tHit = num(cand[j + 1], 0)
    end
  end
  if not btype then
    -- ไม่อยู่ในช่วงที่แตะได้: ถ้าเป็นขวดที่ยังไม่เข้าจอตามเวลาของ Server = รู้ตารางล่วงหน้า (บอท)
    -- id ขวดเรียงตามเวลา: id >= ขวดใบถัดไปที่ยังไม่เข้าจอ และไม่เกินใบสุดท้ายของรอบ = ขวดจริงที่ยังมองไม่เห็น
    local nextB = redis.call('ZRANGEBYSCORE', kBottles, '(' .. fmt(nowRace + travel + tol), '+inf', 'LIMIT', 0, 1)
    local lastB = redis.call('ZRANGE', kBottles, -1, -1)
    local sep = nextB[1] and string.find(nextB[1], ':', 1, true)
    local sepL = lastB[1] and string.find(lastB[1], ':', 1, true)
    if (not sepL) or ev.id > num(string.sub(lastB[1], 1, sepL - 1), 0) or ev.id < 1 then
      items[#items + 1] = fmt(ev.id) .. '|0|unknown'
    elseif sep and ev.id >= num(string.sub(nextB[1], 1, sep - 1), 0) then
      items[#items + 1] = fmt(ev.id) .. '|0|not_visible'
      flags[#flags + 1] = 'bottle_before_visible'
    else
      items[#items + 1] = fmt(ev.id) .. '|0|missed'
    end
  elseif redis.call('SADD', kGot, fmt(ev.id)) == 0 then
    items[#items + 1] = fmt(ev.id) .. '|0|duplicate'
  else
    local delta = EFFECT[btype] or 0
    changes[#changes + 1] = { t = ev.t, delta = delta }
    items[#items + 1] = fmt(ev.id) .. '|1|' .. btype .. '|' .. fmt(delta)
    -- เก็บน้ำถูกติดกันเร็วเกินมนุษย์ (เฉลี่ยน้อยกว่า 150ms หลังขวดเข้าจอ) = สงสัยบอท
    if btype == 'water' then
      wStreak = wStreak + 1
      wReact = wReact + math.max(0, ev.t - (tHit - travel))
      if wStreak >= 25 then
        if wReact / wStreak < 150 then flags[#flags + 1] = 'perfect_bottles' end
        wStreak, wReact = 0, 0
      end
    else
      wStreak, wReact = 0, 0
    end
  end
end
if #events > 0 then redis.call('EXPIRE', kGot, stateTtl) end

-- 4) ระยะ: กระจายการกดเท่า ๆ กันตลอดช่วงเวลาของชุด แต่ละช่วงย่อยใช้ Power Level / Power x2 ที่มีผลในช่วงนั้น
local buffUntil = num(redis.call('GET', kBuff), 0)
local x2 = buffUntil > now - elapsed
if x2 then
  local endRace = nowRace - (now - buffUntil) -- เวลาแข่งที่บัฟหมด
  if endRace < nowRace then changes[#changes + 1] = { t = math.max(winStart, endRace), x2off = true } end
end
table.sort(changes, function(a, b) return a.t < b.t end)

local function mult(level, on)
  local m = math.max(0.1, 1 + (level - pStart) * pStep)
  if on then m = m * x2Mult end
  return math.min(maxMult, m)
end

local base = accTaps * tapCm + accJumps * jumpCm
local span = nowRace - winStart
local level, prev, cm = power, winStart, 0
local slices = {}
for i = 1, #changes + 1 do
  local pt = changes[i]
  local tEnd = nowRace
  if pt then tEnd = pt.t end
  local frac
  if span > 0 then frac = (tEnd - prev) / span elseif pt then frac = 0 else frac = 1 end
  local c = frac * base * mult(level, x2)
  slices[#slices + 1] = { prev, tEnd - prev, c }
  cm = cm + c
  prev = tEnd
  if pt then
    if pt.x2off then x2 = false else level = math.min(pMax, math.max(0, level + pt.delta)) end
  end
end

-- 5) เพิ่มระยะ (ไม่เกินเส้นชัย) และเส้นชัย: interpolate เวลาที่ข้ามภายในชุด แล้ว ZADD NX
local fin = redis.call('ZSCORE', kFinish, pid)
local before = num(redis.call('ZSCORE', kDist, pid), 0)
local gained, finishMs, newFinish = 0, -1, 0
if fin then
  finishMs = num(fin, 0)
else
  local need = trackCm - before
  if base > 0 and cm >= need then gained = math.max(0, need) else gained = math.max(0, math.min(math.floor(cm), need)) end
  if gained > 0 then redis.call('ZINCRBY', kDist, fmt(gained), pid) end
  if base > 0 and cm >= need then
    local acc = 0
    finishMs = nowRace
    for _, s in ipairs(slices) do
      if s[3] > 0 and acc + s[3] >= need then
        finishMs = s[1] + (need - acc) / s[3] * s[2]
        break
      end
      acc = acc + s[3]
    end
    finishMs = math.floor(finishMs)
    if redis.call('ZADD', kFinish, 'NX', fmt(finishMs), pid) == 1 then
      newFinish = 1
    else
      finishMs = num(redis.call('ZSCORE', kFinish, pid), finishMs)
    end
  end
end
local distanceCm = before + gained

-- 6) บันทึกสถานะ อันดับ และขวดช่วงถัดไป
redis.call('HSET', kP, 'power', fmt(level), 'last', fmt(now - carryMs), 'lastT', fmt(maxT), 'capRun', fmt(capRun), 'wStreak', fmt(wStreak), 'wReact', fmt(wReact))
redis.call('EXPIRE', kP, stateTtl)
local rank
if finishMs >= 0 then rank = redis.call('ZRANK', kFinish, pid) else rank = redis.call('ZREVRANK', kDist, pid) end
if rank then rank = rank + 1 else rank = 0 end
local finishers = redis.call('ZCARD', kFinish)
local win = redis.call('ZRANGEBYSCORE', kBottles, fmt(nowRace - 500), fmt(nowRace + travel + lookahead), 'WITHSCORES')
local bottles = {}
for j = 1, #win, 2 do bottles[#bottles + 1] = win[j] .. ':' .. win[j + 1] end

-- 7) นักวิ่งที่อยู่ใกล้ (เรียงตามระยะ) ไว้วาดเป็นเงาบนฉากของมือถือ: "id|ซม.|ตัวละคร|ชื่อ"
-- ชื่อผ่าน NAME_RE ของ auth แล้ว (ไม่มี | หรือ ,)
local near = {}
local myR = redis.call('ZREVRANK', kDist, pid)
if myR then
  local list = redis.call('ZREVRANGE', kDist, fmt(math.max(0, myR - NEAR)), fmt(myR + NEAR), 'WITHSCORES')
  local ids, cms = {}, {}
  for j = 1, #list, 2 do
    if list[j] ~= pid then ids[#ids + 1] = list[j]; cms[#cms + 1] = list[j + 1] end
  end
  if #ids > 0 then
    local nm = redis.call('HMGET', kNames, unpack(ids))
    local av = redis.call('HMGET', kAvatars, unpack(ids))
    for j = 1, #ids do
      near[#near + 1] = ids[j] .. '|' .. fmt(num(cms[j], 0)) .. '|' .. (av[j] or '') .. '|' .. (nm[j] or '')
    end
  end
end

local x2Now = buffUntil > now
return {
  'ok', accTaps, accJumps, gained, distanceCm, level, buffUntil, finishMs, newFinish, rank, finishers,
  table.concat(items, ','), table.concat(flags, ','), table.concat(bottles, ','), fmt(mult(level, x2Now) * 100),
  table.concat(near, ','),
}
