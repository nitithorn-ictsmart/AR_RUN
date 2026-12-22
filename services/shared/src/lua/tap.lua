-- AR Monster Run: ประมวลผลชุดกด 1 ชุดแบบ atomic ใน Lua ครั้งเดียว (Blueprint ข้อ 4.2)
-- Redis รัน script ทีละตัว จึงไม่ race ระหว่าง Run Service 2 instance และไม่มี state ในหน่วยความจำของ process
-- ต้องรันได้ทั้ง Redis (Lua 5.1) และตัวจำลองบน dev (fengari, Lua 5.3):
--   แปลงตัวเลขเป็นสตริงด้วย fmt() เท่านั้น (5.3 พิมพ์ 7.0 แต่ 5.1 พิมพ์ 7) ใช้ %.0f ไม่ใช่ %d เพราะเวลา ms เกิน
--   จำนวนเต็ม 32 บิตของ fengari และไม่ใช้ cjson
--
-- KEYS: 1 nonce, 2 p (HASH สถานะผู้เล่น), 3 buff (Power x2), 4 bottles (ZSET), 5 got (SET), 6 dist (ZSET), 7 finish (ZSET),
--       8 names (HASH), 9 avatars (HASH) ใช้ส่งนักวิ่งที่อยู่ใกล้ให้มือถือวาด, 10 obstacles (ZSET), 11 lanes (HASH)
-- ARGV: 1 nonce, 2 nonce ใหม่, 3 nonceTtl, 4 now (ms), 5 nowRace (ms), 6 taps, 7 jumps, 8 trackCm, 9 stateTtl,
--       10 maxTapsPerSec, 11 maxJumpsPerSec, 12 maxTapsPerRequest, 13 sendEveryMs, 14 tapCm, 15 jumpCm,
--       16 powerStart, 17 powerMax, 18 powerStep, 19 maxSpeedMult, 20 x2Mult, 21 travelMs, 22 toleranceMs,
--       23 lookaheadMs, 24 playerId, 25 ถอยหลังเมื่อชน (ซม.), 26 สะดุดนาน (ms), 27 กระโดดลอยนาน (ms),
--       28 เปลี่ยนลู่ถี่สุด (ms), 29 มองสิ่งกีดขวางล่วงหน้า (ซม.), 30 กระโดดหลังข้ามจุดแล้วยังนับ (ms), 31 Power x2 นานกี่ ms,
--       32 วิ่งอัตโนมัติ (ซม./วินาที, 0 = ปิด), 33 จำนวน events, 34.. สามตัวต่อ event (kind, ค่า, t)
--       kind: c = แตะขวด (ค่า = id), j = กระโดด, l = เปลี่ยนลู่ (ค่า = ลู่ปลายทาง -1/0/1 ขยับได้ทีละช่อง)
-- สิ่งกีดขวางอยู่ใน ZSET (member "id:type:lane" คะแนน = ระยะ ซม.) ตอนระยะข้ามจุดนั้นในชุดนี้จะคำนวณเวลาที่ข้าม แล้วเช็กว่า
--   ณ เวลานั้นอยู่ลู่ไหน / กระโดดไว้กี่ครั้งใน JUMP_AIR_MS ก่อนข้าม (หรือ JUMP_GRACE_MS หลังข้าม เผื่อภาพบนจอช้ากว่า Server): low ต้องกระโดด ≥ 1, high ≥ 2, wall ต้องอยู่ลู่ที่โล่ง
--   ไม่ผ่าน = ถอยกลับไปก่อนสิ่งกีดขวาง setback แล้วกดไม่มีผลช่วงสะดุด (ส่วนของชุดหลังจุดชนถูกทิ้ง)
-- ขวดพลัง (type power): แตะแล้ว Power x2 นาน x2Ms นับจากเวลาที่แตะ (บัฟเก็บใน kBuff = เวลาหมด ms + TTL)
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
local kNames, kAvatars, kObst, kLanes = KEYS[8], KEYS[9], KEYS[10], KEYS[11]
local unpack = unpack or table.unpack -- 5.1 / 5.3
local NEAR = 3 -- นักวิ่งที่อยู่ใกล้: ข้างหน้าและข้างหลังฝั่งละกี่คน
local now, nowRace = num(ARGV[4], 0), num(ARGV[5], 0)
local taps, jumps, trackCm, stateTtl = num(ARGV[6], 0), num(ARGV[7], 0), num(ARGV[8], 0), ARGV[9]
local maxTaps, maxJumps, maxReq, sendEvery = num(ARGV[10], 10), num(ARGV[11], 3), num(ARGV[12], 30), num(ARGV[13], 1000)
local tapCm, jumpCm = num(ARGV[14], 30), num(ARGV[15], 40)
local pStart, pMax, pStep, maxMult, x2Mult = num(ARGV[16], 3), num(ARGV[17], 5), num(ARGV[18], 0.2), num(ARGV[19], 3), num(ARGV[20], 2)
local travel, tol, lookahead = num(ARGV[21], 2000), num(ARGV[22], 400), num(ARGV[23], 5000)
local pid = ARGV[24]
local setbackCm, stunMs, airMs, laneGap, obstLook = num(ARGV[25], 200), num(ARGV[26], 1000), num(ARGV[27], 700), num(ARGV[28], 150), num(ARGV[29], 4500)
local graceMs = num(ARGV[30], 250)
local x2Ms = num(ARGV[31], 8000)
local autoCps = num(ARGV[32], 0)
local nEvents = num(ARGV[33], 0)
local EV = 34 -- ตำแหน่งแรกของ events ใน ARGV
local EFFECT = { water = 1, empty = -1, beer = -2, power = 0 } -- ขวดพลัง ⚡ ไม่เปลี่ยน Power Level แต่ให้ Power x2

-- 1) nonce ใช้ได้ครั้งเดียว: ผิด = ทิ้ง chain ทั้งเส้น
local expected = redis.call('GET', kNonce)
if (not expected) or expected ~= ARGV[1] then
  redis.call('DEL', kNonce)
  if expected then return { 'bad_nonce', 1 } end
  return { 'bad_nonce', 0 }
end
redis.call('SET', kNonce, ARGV[2], 'EX', ARGV[3])

-- 2) สถานะของผู้เล่น
local p = redis.call('HMGET', kP, 'power', 'last', 'lastT', 'capRun', 'wStreak', 'wReact', 'lane', 'laneT', 'stun', 'j1', 'j2')
local power = num(p[1], pStart)
local last = num(p[2], now - sendEvery)
local lastT = num(p[3], 0)
local capRun, wStreak, wReact = num(p[4], 0), num(p[5], 0), num(p[6], 0)
local lane, laneT, stunUntil = num(p[7], 0), num(p[8], -100000), num(p[9], 0)
local NONE = -100000
local jumpTimes = { num(p[11], NONE), num(p[10], NONE) } -- กระโดดล่าสุด 2 ครั้งจากชุดก่อน (เก่า → ใหม่)
local lanePts = {} -- การเปลี่ยนลู่ในชุดนี้ { t, lane } เรียงตามเวลา
local startLane = lane
-- เครือข่ายมือถือสะดุดได้ (ชุดมาห่างกัน 2–5 วินาที): นับเวลาให้สูงสุด 5 ชุดปกติ (sendEvery × 5) ไม่ใช่แค่ 2 วินาที ไม่งั้นระยะและการกดช่วงที่เครือข่ายช้าหายไป
local elapsed = math.min(math.max(now - last, 0), sendEvery * 5)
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
local buffUntil0 = num(redis.call('GET', kBuff), 0) -- Power x2 ก่อนชุดนี้
local buffUntil = buffUntil0
local events = {}
local backwards = false
local prevRaw = -1
for i = 0, nEvents - 1 do
  local kind = ARGV[EV + i * 3]
  local id = num(ARGV[EV + i * 3 + 1], 0)
  local raw = num(ARGV[EV + i * 3 + 2], nowRace)
  if raw < prevRaw or raw + tol < lastT then backwards = true end
  prevRaw = raw
  events[#events + 1] = { kind = kind, id = id, seq = i, t = math.min(nowRace, math.max(winStart, raw)) }
end
if backwards then flags[#flags + 1] = 't_backwards' end
table.sort(events, function(a, b) if a.t ~= b.t then return a.t < b.t end return a.seq < b.seq end)

local items = {}
local changes = {}
local maxT = lastT
for _, ev in ipairs(events) do
  if ev.t > maxT then maxT = ev.t end
  if ev.kind == 'j' then
    jumpTimes[#jumpTimes + 1] = ev.t
  elseif ev.kind == 'l' then
    -- เปลี่ยนลู่ทีละช่อง และไม่ถี่เกิน laneGap (ส่วนเกินทิ้งเฉย ๆ)
    local target = math.max(-1, math.min(1, math.floor(ev.id)))
    if target ~= lane and ev.t - laneT >= laneGap then
      lane = lane + (target > lane and 1 or -1)
      laneT = ev.t
      lanePts[#lanePts + 1] = { t = ev.t, lane = lane }
    end
  elseif ev.kind == 'c' then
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
    if btype == 'power' then
      local untilWall = now - (nowRace - ev.t) + x2Ms
      if untilWall > buffUntil then buffUntil = untilWall end
      changes[#changes + 1] = { t = ev.t, x2on = true }
    else
      changes[#changes + 1] = { t = ev.t, delta = delta }
    end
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
  end -- if ev.kind
end
if #events > 0 then redis.call('EXPIRE', kGot, stateTtl) end

-- 4) ระยะ: กระจายการกดเท่า ๆ กันตลอดช่วงเวลาของชุด แต่ละช่วงย่อยใช้ Power Level / Power x2 ที่มีผลในช่วงนั้น
local x2 = buffUntil0 > now - elapsed
if buffUntil > now - elapsed then
  local endRace = nowRace - (now - buffUntil) -- เวลาแข่งที่บัฟหมด
  if endRace < nowRace then changes[#changes + 1] = { t = math.max(winStart, endRace), x2off = true } end
end
if buffUntil > buffUntil0 then redis.call('SET', kBuff, fmt(buffUntil), 'EX', fmt(math.max(1, math.ceil((buffUntil - now) / 1000)))) end
table.sort(changes, function(a, b) return a.t < b.t end)

local function mult(level, on)
  local m = math.max(0.1, 1 + (level - pStart) * pStep)
  if on then m = m * x2Mult end
  return math.min(maxMult, m)
end

-- วิ่งอัตโนมัติ: นักวิ่งวิ่งเบา ๆ เองตามเวลาที่ผ่านไป (ไม่ต้องกด) ปุ่มวิ่ง/กระโดดเพิ่มความเร็วจากตรงนี้ ตัวคูณ Power/x2 ใช้กับทั้งหมด สะดุดแล้วไม่ได้ระยะ
local autoCm = autoCps * elapsed / 1000
local base = accTaps * tapCm + accJumps * jumpCm + autoCm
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
  local sStart, sLen = prev, tEnd - prev
  if stunUntil > sStart then -- สะดุดอยู่: ส่วนของช่วงนี้ก่อน stunUntil ไม่ได้ระยะ
    if sLen > 0 then
      local live = math.max(0, tEnd - math.max(sStart, stunUntil))
      c = c * live / sLen
      sStart, sLen = tEnd - live, live
    elseif stunUntil > tEnd then
      c = 0
    end
  end
  slices[#slices + 1] = { sStart, sLen, c }
  cm = cm + c
  prev = tEnd
  if pt then
    if pt.x2off then x2 = false elseif pt.x2on then x2 = true else level = math.min(pMax, math.max(0, level + pt.delta)) end
  end
end

-- เวลาแข่งที่ระยะสะสมในชุดนี้ถึง need ซม. (interpolate ตามช่วงย่อย)
local function timeAtCm(need)
  local acc = 0
  for _, s in ipairs(slices) do
    if s[3] > 0 and acc + s[3] >= need then return s[1] + (need - acc) / s[3] * s[2] end
    acc = acc + s[3]
  end
  return nowRace
end
local function laneAt(t)
  local l = startLane
  for _, pt in ipairs(lanePts) do if pt.t <= t then l = pt.lane end end
  return l
end
local function jumpsBefore(t)
  local n = 0
  for _, jt in ipairs(jumpTimes) do if jt <= t + graceMs and jt >= t - airMs then n = n + 1 end end
  return n
end

-- 5) เพิ่มระยะ (ไม่เกินเส้นชัย) สิ่งกีดขวาง และเส้นชัย: ZADD NX เวลาที่ข้ามเส้นชัย
local fin = redis.call('ZSCORE', kFinish, pid)
local before = num(redis.call('ZSCORE', kDist, pid), 0)
local gained, lostCm, finishMs, newFinish = 0, 0, -1, 0
local hit = nil
if fin then
  finishMs = num(fin, 0)
else
  local need = trackCm - before
  -- สิ่งกีดขวางที่ข้ามในชุดนี้ (ตัวแรกที่ไม่ผ่านเป็นตัวที่ชน)
  if cm > 0 then
    local obs = redis.call('ZRANGEBYSCORE', kObst, '(' .. fmt(before), fmt(before + math.min(cm, need)), 'WITHSCORES')
    for j = 1, #obs, 2 do
      local oid, otype, olane = string.match(obs[j], '^(%d+):(%a+):(-?%d+)$')
      local oCm = num(obs[j + 1], 0)
      local tc = timeAtCm(oCm - before)
      local passed
      if otype == 'wall' then passed = (laneAt(tc) == tonumber(olane))
      elseif otype == 'high' then passed = jumpsBefore(tc) >= 2
      else passed = jumpsBefore(tc) >= 1 end
      if not passed then hit = { id = oid, type = otype, cm = oCm, t = tc }; break end
    end
  end
  if hit then
    local back = math.max(0, hit.cm - setbackCm)
    lostCm = hit.cm - back
    gained = back - before -- อาจติดลบ (ถอยหลัง)
    stunUntil = hit.t + stunMs
    redis.call('ZINCRBY', kDist, fmt(gained), pid)
  else
    if base > 0 and cm >= need then gained = math.max(0, need) else gained = math.max(0, math.min(math.floor(cm), need)) end
    if gained > 0 then redis.call('ZINCRBY', kDist, fmt(gained), pid) end
    if base > 0 and cm >= need then
      finishMs = math.floor(timeAtCm(need))
      if redis.call('ZADD', kFinish, 'NX', fmt(finishMs), pid) == 1 then
        newFinish = 1
      else
        finishMs = num(redis.call('ZSCORE', kFinish, pid), finishMs)
      end
    end
  end
end
local distanceCm = before + gained

-- 6) บันทึกสถานะ อันดับ และขวดช่วงถัดไป
local nJ = #jumpTimes
redis.call('HSET', kP, 'power', fmt(level), 'last', fmt(now - carryMs), 'lastT', fmt(maxT), 'capRun', fmt(capRun), 'wStreak', fmt(wStreak), 'wReact', fmt(wReact),
  'lane', fmt(lane), 'laneT', fmt(laneT), 'stun', fmt(stunUntil), 'j1', fmt(jumpTimes[nJ] or NONE), 'j2', fmt(jumpTimes[nJ - 1] or NONE))
redis.call('EXPIRE', kP, stateTtl)
redis.call('HSET', kLanes, pid, fmt(lane))
redis.call('EXPIRE', kLanes, stateTtl)
local rank
if finishMs >= 0 then rank = redis.call('ZRANK', kFinish, pid) else rank = redis.call('ZREVRANK', kDist, pid) end
if rank then rank = rank + 1 else rank = 0 end
local finishers = redis.call('ZCARD', kFinish)
local win = redis.call('ZRANGEBYSCORE', kBottles, fmt(nowRace - 500), fmt(nowRace + travel + lookahead), 'WITHSCORES')
local bottles = {}
for j = 1, #win, 2 do bottles[#bottles + 1] = win[j] .. ':' .. win[j + 1] end

-- สิ่งกีดขวางข้างหน้า (และที่เพิ่งผ่าน) "id:type:lane:ซม." ให้ client วาด
local ow = redis.call('ZRANGEBYSCORE', kObst, fmt(distanceCm - 500), fmt(distanceCm + obstLook), 'WITHSCORES')
local obstacles = {}
for j = 1, #ow, 2 do obstacles[#obstacles + 1] = ow[j] .. ':' .. fmt(num(ow[j + 1], 0)) end

-- 7) นักวิ่งที่อยู่ใกล้ (เรียงตามระยะ) ไว้วาดเป็นเงาบนฉากของมือถือ: "id|ซม.|ตัวละคร|ลู่|ชื่อ"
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
    local ln = redis.call('HMGET', kLanes, unpack(ids))
    for j = 1, #ids do
      near[#near + 1] = ids[j] .. '|' .. fmt(num(cms[j], 0)) .. '|' .. (av[j] or '') .. '|' .. fmt(num(ln[j], 0)) .. '|' .. (nm[j] or '')
    end
  end
end

local x2Now = buffUntil > now
return {
  'ok', accTaps, accJumps, gained, distanceCm, level, buffUntil, finishMs, newFinish, rank, finishers,
  table.concat(items, ','), table.concat(flags, ','), table.concat(bottles, ','), fmt(mult(level, x2Now) * 100),
  table.concat(near, ','),
  fmt(lane), fmt(stunUntil), hit and (hit.id .. '|' .. hit.type .. '|' .. fmt(hit.cm) .. '|' .. fmt(lostCm)) or '', table.concat(obstacles, ','),
  fmt(gained + lostCm), fmt(autoCm),
}
