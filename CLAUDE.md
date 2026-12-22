# AR Monster Run: แข่งวิ่งกดมือกลางออฟฟิศ

เกมแข่งวิ่ง**รายบุคคล** บนมือถือ: พนักงานสแกน QR บนจอทีวีที่โถงกลาง พิมพ์ชื่อ แล้วกดปุ่ม "วิ่ง" กับ "กระโดด" รัว ๆ แตะขวดน้ำที่ไหลเข้ามาเพื่อเพิ่ม Power หลบขวดเปล่า/ขวดเบียร์ แตะขวดพลัง ⚡ เพื่อได้ Power ×2 จอทีวีแสดงลู่วิ่งของทุกคนแบบเรียลไทม์ ครบ 10 คนถึงเส้นชัยหรือหมดเวลา = จบรอบ Top 3 ได้รางวัล

โฟลเดอร์นี้ ("AR Monster Raid - Copy") แยกออกมาจากเกมตีบอส AR Monster Raid **ทุกอย่างแยกจากเกมเดิม** (DB, Redis prefix, พอร์ต, user/โฟลเดอร์บน VM, โดเมน) ห้ามชี้กลับไปที่ของเดิม

## เอกสารอ้างอิง (Source of truth)

ถ้าโค้ดกับเอกสารไม่ตรงกัน ให้ยึดเอกสาร (ยกเว้นข้อที่ตัดสินใจแล้วด้านล่างซึ่งแก้ในเอกสารแล้ว)
- `Dev Design and Scope/ar_monster_run_technical_blueprint_ubuntu_nginx_pm2_edition.html`: Blueprint v2.0 (ข้อ 1–9) กติกา, ค่าสมดุล, สถาปัตยกรรม, API, Redis/DB, ความปลอดภัย, VM, แผนงาน R0–R5
- `Dev Design and Scope/AR Monster Run Flowcharts.html`: flow การเล่น, สถาปัตยกรรม, deploy, backup
- `Dev Design and Scope/AR Monster Run UX-UI.html`: UX/UI (หลักการ, หน้าจอ, token, คอมโพเนนต์, feedback, ฉาก 3D) ภาพฉาก 3D เป็นภาพจริงจากตัววาด (base64 ในไฟล์) ถ้าแก้ฉากให้ถ่ายภาพใหม่
- `Dev Design and Scope/AR Monster Run Manual.html`: คู่มือใช้งานสำหรับทีมจัดงาน (ผู้ดูแล, ตั้งจอทีวี, วิธีเล่น, สรุปผล, แก้ปัญหา) ไม่มีรหัส/key ในไฟล์ ถ้าแก้ UI หรือกติกาให้แก้คู่มือนี้ด้วย

## กติกา (สรุป, ค่าทั้งหมดปรับใน `.env` ดู `.env.example`)
- สนาม 200 ม. เวลา 120 วินาที (ตั้งต่อสนามใน /admin) จบเมื่อถึงเส้นชัยครบ `FINISHERS_TO_END`=10 คน หรือหมดเวลา อันดับ = เวลาถึงเส้นชัย แล้วตามด้วยระยะ
- **วิ่งอัตโนมัติ** (23 ธ.ค.): เริ่มรอบแล้วนักวิ่งวิ่งเบา ๆ เอง `AUTO_RUN_MPS`=1 ม./วินาที (0 = ปิด) นับที่ Server ใน `tap.lua` ตามเวลาที่ผ่านไปตั้งแต่ชุดก่อน (ไม่เกิน 5 วินาที/ชุด (sendEvery × 5)) × ตัวคูณ Power/×2 สะดุดแล้วไม่ได้ระยะ client จึงต้องส่ง /tap ทุก `TAP_SEND_EVERY_MS` แม้ไม่ได้กด ปุ่มวิ่ง/กระโดดเร่งเพิ่มจากนี้ (log ลง `run` รวมส่วนอัตโนมัติ)
- **รูปทรงสนาม** (23 ธ.ค.): `bosses.shape` = `straight` | `scurve` | `oval` | `zigzag` ตั้งที่ /admin (มีภาพตัวอย่าง) **แสดงผลอย่างเดียว** Server/`tap.lua`/ระยะ/อันดับ/สิ่งกีดขวาง/ลู่ ไม่รู้เรื่องโค้ง (ส่ง `shape` ไปกับ `raid:current`, session, snapshot, `race_start`) มือถือ `RunStage.xAt()` เลื่อนลู่ตามโค้งสะสม + ตัวเอน + ฉากหลังไหล | ทีวีสนามทางเลี้ยววาด**แผนที่สนามมองจากบน**แทนลู่ 10 ลู่ (`TvStage.drawMap`) | ช่วงโค้งอยู่ที่ `web/src/ar/curves.ts` ค่า shape ต้องตรงกับ `race.TRACK_SHAPES` และ CHECK ใน `schema.sql`
- ปุ่มวิ่ง 0.3 ม./ครั้ง, ปุ่มกระโดด 0.4 ม./ครั้ง รวมสองปุ่มไม่เกิน 10 ครั้ง/วินาที กระโดดไม่เกิน 3 ครั้ง/วินาที (ส่วนเกินนับเป็นก้าววิ่ง) ไม่เกิน 30 ครั้ง/request เพดานเป็นแบบ floor + ยกเศษเวลาไปชุดถัดไป
- Power Level 0–5 เริ่ม 3 ตัวคูณความเร็ว = max(0.1, 1 + (level − 3) × 0.2) ขวดน้ำ +1, ขวดเปล่า −1, ขวดเบียร์ −2
- ขวดโผล่ที่ขอบฟ้าของฉาก 3D (ไกล 36 ม.) แล้ววิ่งเข้าหานักวิ่ง **เร็วกว่าฉากหลังอย่างน้อย 2 เท่า** ตลอดรอบ (ความหมายของ "×2" ในสเปก: 36 ม. ใน 2 วินาที = 18 ม./วินาที เทียบนักวิ่ง 2–7 ม./วินาที เดิมไหลจากขวาในฉาก 2D) เวลาไหลถึงตัว `BOTTLE_TRAVEL_MS` ระยะห่างเฉลี่ย `BOTTLE_GAP_MS` (ตั้งต่อสนามได้ `bottle_gap_ms`) สัดส่วน `BOTTLE_MIX`=50/30/20/5 (น้ำ/เปล่า/เบียร์/พลัง) ตารางขวดสุ่มครั้งเดียวตอนเริ่มรอบ (ทุกคนเจอชุดเดียวกัน) client ได้เห็นล่วงหน้าแค่ `lookahead`
- สิ่งกีดขวาง (22 ธ.ค.): วางตาม**ระยะบนสนาม** ห่างเฉลี่ย `OBSTACLE_GAP_M`=18 ม. (0 = ปิด) เริ่มที่ 30 ม. โล่งก่อนเส้นชัย 15 ม. สัดส่วน `OBSTACLE_MIX`=40/30/30 สุ่มครั้งเดียวตอนเริ่มรอบ (ZSET `obstacles`) | `low` รั้วเตี้ย = กระโดด ≥1 ครั้ง, `high` รั้วสูง = กระโดด ≥2 ครั้งใน `JUMP_AIR_MS`=700 ms ก่อนข้าม (หรือไม่เกิน `JUMP_GRACE_MS`=250 หลังข้าม), `wall` กำแพง = ต้องอยู่ลู่ที่โล่งตอนข้าม (กระโดดไม่พ้น) | ผู้เล่นมี 3 ลู่ (-1/0/1) เปลี่ยนทีละช่อง ถี่สุด `LANE_CHANGE_GAP_MS`=150 (ส่วนเกินทิ้ง) | ชน = ถอย `OBSTACLE_SETBACK_M`=2 ม. + สะดุด `OBSTACLE_STUN_MS`=1000 ms (กดไม่ได้ระยะ ส่วนของชุดหลังจุดชนถูกทิ้ง) ต้องข้ามใหม่ | ขวด: แตะเก็บได้ทุกลู่ (ลู่ของขวดเป็นแค่ภาพ) | Server ตัดสินใน `tap.lua` จากเวลาที่ระยะข้ามจุดนั้น (interpolate) + event `jump`/`lane` ที่ client ส่งพร้อมเวลาแข่ง client ทำนายชนบนจอด้วยกติกาเดียวกัน (`runClient.judge`) แต่ Server ชี้ขาด
- Power ×2 (23 ธ.ค.: เอาควิซออกแล้ว): **ขวดพลัง ⚡** (`power`) ในตารางขวด สัดส่วน 5% = แตะแล้วได้ ×2 ทันที นาน `POWER_X2_SEC`=8 วินาที (แตะซ้ำต่อเวลา ไม่ซ้อนตัวคูณ) ตัวคูณรวมไม่เกิน 3 ไม่เปลี่ยน Power Level ลู่ของขวดเป็นแค่ภาพ
- กันโกง (cheat_flags): `tap_rate_exceeded`, `cap_sustained` (ชนเพดาน 20 ชุดติด), `bad_nonce`, `bottle_before_visible`, `perfect_bottles` (เก็บน้ำติด 25 ใบ เฉลี่ยตอบสนอง < 150 ms), `t_backwards`

## สถาปัตยกรรม

`Cloudflare → tunnel บนเครื่อง 192.168.100.100 → Nginx 192.168.100.88:8082 → Node.js 5 services (PM2 user arrun) → PostgreSQL 192.168.100.99:5433 (DB ar_run) / Redis 127.0.0.1:6379 (prefix run:)`

| Path | Service (PM2) | Port | หน้าที่ |
|---|---|---|---|
| `/` | React + TS build | – | Nginx เสิร์ฟจาก `/var/www/ar-run/dist` |
| `/api/auth/*` | auth-service (`run-auth`) | 3021 | ผู้เล่นเข้าด้วยชื่อ, admin ล็อกอิน, JWT |
| `/api/boss/*` | boss-service (`run-course`) | 3022 | สนามปัจจุบัน |
| `/api/attack/*` | attack-service (`run-run`, cluster ×2) | 3023 | session/tap ทุก tap = Lua script 1 ครั้ง |
| `/api/raid-status` | raid-status-service (`run-status`, instance เดียว) | 3024 | WebSocket ไปจอทีวี |
| `/api/admin/*` | admin-service (`run-admin`) | 3025 | สนาม, เริ่ม/หยุด/สิ้นสุดรอบ, สรุปผล, flags |

ชื่อ path/ตาราง/service ภายในยังเป็นของเดิม (`boss`, `attack`, `raid`, `bosses` = สนาม, `max_hp` = ความยาวสนาม (ม.), `damage_logs.damage` = ระยะ (ซม.) หรือเวลาถึงเส้นชัย) ตั้งใจไม่เปลี่ยนเพื่อลดงาน แพ็กเกจ workspace ยังชื่อ `@ar-raid/*`

| สิ่งที่แยกจากเกมเดิม | AR Monster Run | เกมเดิม (ห้ามแตะ) |
|---|---|---|
| DB | `ar_run` / user `run_app` (สร้างด้วย `db/create-run-db.sql` โดย postgres) | `raid_db` |
| Redis | ทุก key/channel นำหน้า `REDIS_PREFIX=run:` (บังคับ, ใส่ที่ `services/shared/src/keys.js` ที่เดียว) | ไม่มี prefix |
| พอร์ต | 3021–3025, Nginx 8082, Vite dev 5175 | 3011–3015, 8080, 5174 |
| VM | user `arrun`, `/opt/ar-run`, `/var/www/ar-run`, PM2 `run-*`, Nginx `run_*`, backup `/var/backups/ar-run` cron 02:20 | `arraid`, `/opt/ar-raid`, `raid_*` |
| โดเมน | `ar-run.ictsmart.co.th` | `ar-raid.ictsmart.co.th` |

`assertConfig()` ไม่ยอม start ถ้า `DB_NAME=raid_db` หรือไม่มี `REDIS_PREFIX`

### VM `toshiba-vm` (admin@192.168.100.88, Ubuntu 26.04, 2 vCPU / 3.3 GB) ใช้ร่วมกับระบบอื่น
- ห้ามแก้/ปิด (สำรวจ 21 ธ.ค.): PM2 ของ admin = todo-list (:3000) + bookshop (:3001) / PM2 ของ `arraid` = เกมเดิม (3011–3015, Nginx :8080) / Nginx :80, :8081 / PostgreSQL 18 ของเครื่อง :5432 / Redis :6379 (เกมเดิมใช้ key ไม่มี prefix) / **scan-notifier-v5** (`node server/build/server.cjs` ของ admin, cron เฝ้าทุกนาที + backup 02:00, ต่อ PG `toshiba_cloud_db` ที่ .99:5433, Telegram, Gmail SMTP, ตั้ง `PORT=8080` สำหรับ webhook)
- ⚠️ พอร์ต 8080 ชนกันอยู่แล้วก่อน Run (ไม่ใช่ของเรา): Nginx ของเกมเดิมถือ 8080 อยู่ webhook ของ scan-notifier จึงเปิดพอร์ตไม่ได้ (21 ธ.ค. หลังรีบูต) Run ใช้ 8082 ไม่เกี่ยว ห้ามแก้เองโดยไม่ถามผู้ใช้
- **ห้ามติดตั้ง cloudflared บน VM** (tunnel `ubuntu-server` รันบน .100 ใช้ร่วมกับ bingo/consent/ar-raid) ต้องเพิ่ม public hostname `ar-run…` → `http://192.168.100.88:8082` ที่ tunnel นั้น
- sudo ต้องใส่รหัส → ผู้ใช้รัน `infra/setup-ar-run.sh` เอง (ไม่ติดตั้งแพ็กเกจ ใช้ node/pm2/nginx/redis/pg_dump ที่มีแล้ว, UFW เปิด 8082 เฉพาะจาก .100)
- Redis ตัวเดียวกับเกมเดิม (แยกด้วย prefix) PostgreSQL ใช้ตัวที่ .99:5433 (PG 17.6) ต้องเพิ่ม `pg_hba.conf` สำหรับ `ar_run`/`run_app`

### กฎสำคัญ (ห้ามละเมิด)
- ระยะ, Power, ขวด, อันดับ คำนวณที่ Server เท่านั้น client ส่งได้แค่ จำนวนกด + id ขวดที่แตะ + เวลาแข่งที่แตะ
- ทุก action ต้องมี JWT + nonce ใช้ครั้งเดียว (chain, 1 คน 1 chain)
- `/tap` ทำทั้งหมดใน Lua script เดียว (`services/shared/src/lua/tap.lua`) ไม่เก็บ state ใน process (attack-service รัน 2 instance) PostgreSQL เก็บ log อย่างเดียว (batch insert ทุก 1 วินาที)
- ส่งข้อมูลไปจอทีวีผ่าน Redis Pub/Sub
- Parameterized query ทุกครั้ง, secret อยู่ใน `.env` (chmod 600), CORS เฉพาะโดเมนบริษัท, HTTPS เท่านั้น (กล้องมือถือต้องใช้)
- **ห้าม hardcode** รหัสผ่าน/secret/host/IP/URL ของ API ฝั่ง web เรียก `/api/...` แบบ relative tests อ่าน `ADMIN_*` จาก `.env`
- **โค้ดเรียบง่าย**: ไม่เพิ่ม endpoint/feature/library ที่ไม่มีใครใช้
- **กันข้อมูลรั่ว**: build ไม่มี source map, `.gitignore` กัน `.env*`/`*.csv`/`*.backup`/`*.pem`, deploy ไม่ส่ง `.env`, 5xx ไม่ส่ง stack, nginx log แค่ path, เทียบ TV key ด้วย timingSafeEqual

## Lua (`tap.lua`) ต้องรันได้ทั้ง Redis (Lua 5.1) และ fengari (Lua 5.3 บน dev)
- production: ioredis `defineCommand` (EVALSHA) | dev ไม่มี Redis: in-memory adapter รัน `.lua` ไฟล์เดียวกันผ่าน **fengari** (devDependency, `services/shared/src/lua-dev.js` จำลอง `redis.call`) → smoke บน dev ทดสอบ Lua จริง
- ตัวเลขแปลงเป็น string ผ่าน `fmt()` (`%.0f`) เท่านั้น (fengari integer 32 บิต), ไม่ใช้ cjson, คืนข้อมูลเป็น string ต่อกัน
- แก้ `.lua` แล้วต้อง restart dev server (cache source) ⚠️ **ยังไม่ได้ทดสอบกับ Redis จริง** (ทดสอบตอน R5 บน VM)

## API (path เดิม, 🔒 = `Authorization: Bearer <token>`)

| Method | Path | Body / คำตอบ |
|---|---|---|
| POST | `/api/auth/join` | `{name, deviceKey, avatar?}` → token (`avatar` = `"ผิว-เสื้อ-หมวก"` 0–3/0–7/0–5 เก็บใน JWT `av`, 400 `invalid_avatar`) (409 `name_taken`, 400 `invalid_name`) ชื่อจองใน Redis `PLAYER_NAME_TTL_HOURS` |
| POST | `/api/auth/login` | `{employeeCode, password}` เฉพาะ admin |
| GET | `/api/auth/me` 🔒 | |
| GET | `/api/boss/current` 🔒 | สนามปัจจุบัน |
| POST | `/api/attack/session` 🔒 | → `{nonce, raidId, trackName, trackM, durationMs, endsAt, serverNow, raceMs, rules, state:{distanceCm, power, buffUntil, finishMs, finished, rank}, bottles:[{id,type,t}]}` |
| POST | `/api/attack/tap` 🔒 | `{nonce, taps, jumps, events:[{type:'collect', id, t} \| {type:'jump', t} \| {type:'lane', lane (-1..1), t}]}` (`t` = เวลาแข่ง ms ไม่เกิน 30 events) → `{nonce (null = รอบจบ), accepted:{taps,jumps}, gainedCm (สุทธิ ติดลบได้เมื่อชน), lane, stunUntil (เวลาแข่ง ms), hit:{id,type,cm,lostCm}\|null, obstacles:[{id,type,lane,cm}] (ข้างหน้า `OBSTACLE_LOOKAHEAD_M`=45 ม.), distanceCm, power, mult, buffUntil, items:[{id, ok, type, delta} \| {id, ok:false, reason: missed/duplicate/not_visible/unknown}], finished, finishMs, rank, serverNow, raceMs, bottles, nearby:[{id, distanceCm, avatar, name, lane}]}` (nearby = ข้างหน้า/ข้างหลังฝั่งละ 3 คน วาดเป็นเงาบนมือถือ) |
| GET | `/api/raid-status` | สถานะแบบ HTTP |
| WS | `/api/raid-status/ws?key=TV_DISPLAY_KEY` | snapshot ทุก 250 ms: `top` (Top 10 พร้อม `avatar`, `power`, `x2`), `spread` (10 ช่วง), `finishers`, `raceMs` + event `race_start`, `finish`, `power_x2`, `raid_pause`, `raid_resume`, `race_end {status, podium}` |
| GET/POST, PUT `:id` | `/api/admin/bosses` 🔒 | สนาม `{name, trackM, timeLimitSec, rewardText, bottleGapMs?}` |
| GET | `/api/admin/raid` 🔒 | |
| POST | `/api/admin/raid/start {trackId}` `/pause` `/resume` `/stop` 🔒 | pause หยุดนาฬิกาแข่ง, stop = สิ้นสุด (`stopped`) |
| GET | `/api/admin/raids/:id/summary` `/flags` 🔒 | สรุป `ranking` (เรียงเวลาถึงเส้นชัย แล้วระยะ) / รายการต้องสงสัย |

### Redis keys (ทุกตัวมี prefix `run:`, นิยามใน `keys.js`)
`raid:current` (JSON), `raid:events` (channel), `raid:{id}:dist` / `:finish` (ZSET), `:names` / `:avatars` / `:lanes` (HASH), `:obstacles` (ZSET member `id:type:lane` score = ซม.), `:bottles` (ZSET member `id:type` score = tHit), `:p:{pid}` (HASH power/last/lastT/capRun/wStreak/wReact/lane/laneT/stun/j1/j2), `:got:{pid}` (SET), `:buff:{pid}` (until ms + TTL), `:nonce:{pid}`, `:names`, `:ending`, `player:seq`, `player:name:{ชื่อ}`, `login:fail:{code}`, `flag:{pid}:{reason}`

### damage_logs.kind
`run` / `jump` (damage = ซม.ก่อนหักตอนชน, hits = จำนวนกด), `hit` (ชนสิ่งกีดขวาง damage = ซม.ที่ถอย), `water` / `empty` / `beer` (แตะขวดที่มีผล), `power` (แตะขวดพลัง ⚡ ได้ ×2), `finish` (damage = เวลาแข่ง ms) ผลรวม run+jump−hit ใน log = ระยะใน Redis พอดี

## โครงสร้างโปรเจกต์

```
services/shared/src/   config, keys (Redis key ที่เดียว), store (redis + in-memory), race.js (นาฬิกาแข่ง, ตารางขวด, Power, อันดับ),
                       raid.js (สถานะรอบ, endRaid), lua/tap.lua, lua-dev.js (fengari), skills.js, avatar.js, db, jwt, logger
services/{auth,boss,attack,raid-status,admin}-service/src/app.js
web/src/               pages/{Login,Play,Tv,Admin}.tsx, ar/curves.ts (รูปทรงสนาม ทางตรง/ทางเลี้ยว), ar/RunStage.ts (มือถือ: 3D หลอกตาด้วย Canvas 2D มองจากหลังนักวิ่ง ลู่ 3 ช่อง ขวด สิ่งกีดขวาง เงาคนใกล้ ๆ ในลู่จริง),
                       ar/TvStage.ts (ทีวี: ลู่ Top 10 แบบ 3D มองเฉียง อันดับ 1 ลู่หน้าสุด),
                       avatar.ts (วาดตัวละครมุมข้าง `drawRunner` + มุมหลัง `drawRunnerBack` ตัวเลือกต้องตรงกับ avatar.js),
                       runClient.ts (nonce chain, รวมการกดส่งทุก sendEveryMs, ทำนาย/ไล่ระยะที่แสดง), useRaidStatus.ts, audio.ts, Qr.tsx
web/public/assets/audio  เสียง CC0 (ดู LICENSE.md)
db/                    create-run-db.sql, schema.sql (รันซ้ำได้), seed.sql (สนาม), seed-dev.sql (ข้อมูลปลอม dev)
scripts/               db-init, dev-all, db-reset-game-data
infra/                 nginx/ar-run, ecosystem.config.cjs, setup-ar-run.sh, backup-ar-run.sh, deploy.sh (ล็อก exit 1)
tests/unit.js          ไม่แตะ DB/Redis: avatar + JWT + nearby ใน tap.lua ผ่าน fengari (`npm run test:unit` รันได้เสมอ)
tests/smoke.js         ทดสอบ API ครบ flow (~70 ข้อ รวมจบรอบอัตโนมัติ 10 คน) ⚠️ สร้างข้อมูลทดสอบใน DB
tests/load/raid-load.js  N คนวิ่ง + แตะขวด + bot, ตรวจระยะตรงกัน 3 แหล่ง (client / Redis / damage_logs)
```

ตัด three.js / MindAR / โหมดสแกนป้าย / ไฟล์ `.mind` `.glb` ออกแล้ว (ฉากเป็น 3D หลอกตาด้วย Canvas 2D ไม่ใช้ไลบรารี 3D ตั้งใจเพื่อให้มือถือรุ่นเก่าไม่หนืด) ข้อห้ามอัปเกรด three ของเกมเดิมจึงไม่เกี่ยวแล้ว (field `model_url`/`mind_url` ยังอยู่ใน DB แต่ไม่ได้ใช้)

## เครื่อง Dev (Windows, ไม่มี Redis/Docker/WSL)
- Node 26 บนเครื่อง แต่ production ใช้ **Node 22** ห้ามใช้ API ที่มีเฉพาะ Node 26
- `.env` ของ dev: `DB_NAME=ar_run`, `REDIS_PREFIX=run:`, ไม่ตั้ง `REDIS_URL` (ใช้ in-memory, instance เดียว ห้ามใช้ใน production)
- คำสั่ง (root): `npm run db:init` (schema + seed + seed-dev + admin จาก `.env`), `npm run dev` (5 service ใน process เดียว), `npm run test:unit` (ไม่แตะ DB รันได้เสมอ), `npm run test:smoke`, `npm run test:load -- --players 300 --seconds 60 [--bots 5] [--base https://...]`, `npm run db:reset-game -- --yes` (ล้างผลการเล่น + สนามทดสอบ ไม่ reset เลขรอบ เพื่อไม่ให้ชนกับ key รอบเก่าใน Redis)
- in-memory store หายเมื่อ restart แต่ DB ยังมีรอบ `running` ค้าง → ถ้า smoke ฟ้อง "เริ่มรอบแข่ง" ให้ `db:reset-game -- --yes`
- Web: `cd web && npm install --ignore-scripts` แล้ว `npx vite --port 5175` → https://localhost:5175 (proxy ไป 3021–3025), `npm run build`
- loopback ของเครื่องนี้รับได้ ~300–400 req/s ตัวเลข load test บนเครื่องนี้ใช้อ้างอิงไม่ได้ ต้องวัดบน VM จากเครื่องอื่น ห้ามยิง load ใส่ DB ระหว่างมีงานจริง

## สถานะ (22 ธ.ค. 2026)
- [x] **R0 แยกสภาพแวดล้อม**: DB `ar_run` สร้างแล้ว (`db:init` ผ่าน), prefix/พอร์ต/ชื่อแยกครบ
- [x] **R1 Core Server**: Lua tap, ขวด ZSET, Power/×2, อันดับ, จบรอบอัตโนมัติ, flags → `npm run test:smoke` ผ่านทั้งหมด (fengari)
- [x] **R2 มือถือ** (`/play`): เข้าด้วยชื่อ → ล็อบบี้ → โหมดกล้อง/ไม่ใช้กล้อง, ปุ่มวิ่ง/กระโดด, แตะขวด (⚡ → ×2), minimap, โพเดียม
- [x] **R3 จอทีวี + Admin**: ลู่ Top 10 พร้อม Power/×2, กระจายระยะ, QR, โพเดียม | Admin: สนาม (รวมความถี่ขวด), ควบคุมรอบ, สรุปผล + รายการต้องสงสัย + CSV → E2E headless Chrome ผ่าน ไม่มี console error
- [x] **R4 ทดสอบบน dev**: load test เขียนใหม่ (40 คน: ระยะตรง 3 แหล่ง, bot ถูกจำกัด ≤ 10 ครั้ง/วินาที, ไม่มี 5xx) ⏳ ยังต้อง: load 300 คนบน VM (Redis จริง), มือถือ iOS/Android จริง, ฟังเสียง
- [x] **R5 Deploy** (21 ธ.ค.): **ออนไลน์ที่ https://ar-run.ictsmart.co.th** (tunnel `ubuntu-server` บน .100 → `http://192.168.100.88:8082`) DB user `run_app` (SELECT/INSERT/UPDATE), admin production `RUNADMIN` (รหัสอยู่ใน `/opt/ar-run/.env` อ่านด้วย `ssh toshiba-vm sudo -n -u arrun cat /opt/ar-run/.env`), setup แล้ว (user arrun, Nginx :8082, UFW 8082 เฉพาะ .100, cron 02:20, `pm2-arrun.service`) smoke ผ่านบน VM กับ Redis จริง และผ่านโดเมนจริง (รวม WS ผ่าน Cloudflare, smoke รอ 429 ของ Nginx แล้วลองใหม่) load 100 คนบน VM: 112 req/s, p50 22 ms, p95 650 ms, ระยะตรง 3 แหล่ง, bot ≈ 9.1/วินาที, ไม่มี 5xx ✅ **ล้างข้อมูลทดสอบแล้ว (17:00)**: รอบ/log ทั้งหมด, สนามทดสอบ, ผู้เล่นปลอม 300 คน, `ADMIN001` (`.env` ของ dev ยังเป็น ADMIN001 ล็อกอินไม่ได้แล้ว ตั้งใจ เพราะ DB ใช้ร่วมกับ production), Redis `run:*` (เก็บ `run:player:seq`) เหลือ: `RUNADMIN`, สนามหลัก 200 ม. + สนามซ้อม 100 ม., ควิซ 30 ข้อ ⚠️ **ห้ามรัน `db:init` / `test:smoke` / `test:load` ใส่ DB นี้อีก** ถ้าจำเป็นให้ล้างซ้ำด้วยขั้นตอนเดียวกัน ⏳ เหลือ: มือถือ iOS/Android จริง, ซ้อมจริง 50–100 คน, load 300 คนจากเครื่องอื่นตอนที่ระบบอื่นบน VM ไม่ใช้งาน, แก้ควิซเป็นเรื่องของบริษัท
- [x] **ตัวละคร + เงานักวิ่งใกล้ ๆ** (22 ธ.ค., commit `4d11fb5`, deploy + push แล้ว): เลือกสีผิว/เสื้อ/หมวกตอนเข้าเล่น, `/tap` ส่ง `nearby` (ข้างหน้า/ข้างหลังฝั่งละ 3 คน) มือถือวาดเป็นเงาจาง ๆ พร้อมชื่อ, จอทีวีแสดงตัวละครบนลู่ → `test:unit` ผ่าน, `nearby` ใน `tap.lua` ทดสอบกับ Redis จริงบน VM แล้ว (key ชั่วคราว ลบแล้ว), ข้อตรวจใหม่ใน smoke ยังไม่ได้รัน ⏳ ยังไม่ได้ดูเงาคนอื่น/ตัวละครบนทีวีกับมือถือจริงหลายเครื่อง | ผู้เล่นที่ยังไม่กดเลยยังไม่อยู่ใน `dist` จึงยังไม่ขึ้นเป็นเงาบนจอคนอื่น
- **ข้อมูล production (22 ธ.ค. ~09:45)**: ลบรอบ #21, #22 (ลองเล่นตอนเช้า) แล้ว ไม่มีผลการเล่นเหลือ (raids/damage_logs/cheat_flags = 0) และไม่มี `run:raid:*` ใน Redis (ไม่มี `run:raid:current` = ไม่มีรอบ, จอทีวีเป็นหน้ารอ) รอบถัดไปได้เลข #23 ชื่อผู้เล่นที่จองไว้ยังอยู่
- **วิธีล้างรอบเดียวบน production** (`run_app` ลบไม่ได้ / `db:reset-game` ล้างทุกรอบ): สั่ง stop รอบก่อน (/admin หรือ `POST /api/admin/raid/stop` ที่ 127.0.0.1:3025 บน VM ด้วย `ADMIN_CODE`/`ADMIN_PASSWORD` ใน `/opt/ar-run/.env`) → จากเครื่อง dev (`.env` ต่อ `ar_run` ด้วย `postgres`) ใน transaction: `DELETE FROM damage_logs/cheat_flags WHERE raid_id=$1` แล้ว `DELETE FROM raids WHERE id=$1` → บน VM: `redis-cli --scan --pattern "run:raid:{id}:*" | xargs -r redis-cli DEL` และถ้า `run:raid:current` ยังชี้รอบนั้น ให้ `DEL run:raid:current`
- ก่อน deploy ให้เช็กว่ามีรอบแข่งอยู่ไหม: `ssh toshiba-vm 'redis-cli GET run:raid:current'` (reload PM2 ไม่ทำให้ state หาย เพราะ state อยู่ใน Redis แต่ผู้เล่นจะสะดุดสั้น ๆ)
- [x] **ตรวจโค้ดทั้งระบบ** (22 ธ.ค., commit `5646fe6`, deploy + push แล้ว) 3 ข้อผ่าน: ไม่มี secret/URL ในโค้ด (ทุกค่ามาจาก `.env`, web เรียก `/api` แบบ relative, `.env` ไม่เคยเข้า git history) | โค้ดเรียบง่าย (ทุก route มีคนใช้, ลบ `clampPower`/`powerMult`/web `SKILLS` ที่ไม่ได้ใช้) | กันรั่ว (ไม่มี `.map` บนเว็บจริง, `/.env` `/.git` ได้แค่หน้า SPA, 5xx ไม่ส่ง stack, CORS ปฏิเสธโดเมนอื่น, SQL parameterized, scrypt + timingSafeEqual, `/api/admin` ต้องเป็น admin ทุกเส้น, `.env` บน VM 600, backup 700) ข้อยกเว้นที่ยอมรับ: IP `.100` ใน `infra/nginx/ar-run` (Nginx อ่าน `.env` ไม่ได้, ไม่ใช่ความลับ)
- [x] **แก้อาการดูไม่เรียลไทม์** (22 ธ.ค., commit `e5b3a65`, deploy + push แล้ว) สาเหตุ: มือถือรวมการกดส่งทุก `TAP_SEND_EVERY_MS`=1000 → (1) มือถือ: ตำแหน่งเราบนจอเป็นค่าทำนาย (นำหน้า Server) แต่ของคนอื่นเป็นค่า Server (ช้ากว่า) คนวิ่งเท่ากันจึงเห็นอีกฝ่ายตามหลัง 2–4 ม. เสมอ แก้: `RunStage.setNearby(list, myServerCm)` วางเงาตาม "ระยะห่างตามค่าใน Server" (คนอื่น − เรา จากคำตอบ /tap เดียวกัน) แล้ววาดเทียบตำแหน่งบนจอ (2) ทีวี: ระยะขยับทีละ 1 วินาทีแต่ transition 0.3 วินาที → กระตุก แก้: `.lane-fill` / `.lane-runner` transition 1s linear ⏳ ยังไม่ได้ยืนยันกับมือถือจริง 2 เครื่อง | ถ้ายังช้า: ลด `TAP_SEND_EVERY_MS` เป็น 500 ใน `.env` บน VM ได้ แต่ request เพิ่มเท่าตัว (ควร load test ก่อน)
- [x] **ฉาก 3D หลอกตา (แบบ B)** (22 ธ.ค., commit `610d68a`, deploy + push แล้ว: deploy เฉพาะเว็บ = build ที่เครื่อง dev → แตกใส่ `/var/www/ar-run/dist.new` ด้วย user arrun → สลับเป็น `dist` (ของเดิมเก็บไว้ที่ `dist.old`) ไม่ต้อง reload PM2) มือถือ: กล้องอยู่หลังนักวิ่ง ย่อของตามระยะ `s = CAM_M/(CAM_M+d)` ลู่ 3 ช่อง ขวดเลือกช่องจาก id เงาคนอื่นช่องซ้าย/ขวา ต้นไม้/ตึก/เสาไฟข้างทาง ซุ้มเส้นชัย | ทีวี: สนามมองเฉียง 10 ลู่ อันดับ 1 ลู่หน้าสุด แซงแล้วย้ายลู่ ชื่อ/Power ซ้าย ระยะ/เวลาขวา (แทนลู่ DOM เดิม) | API ของ RunStage เหมือนเดิม Play.tsx ไม่ต้องแก้ ฝั่ง server ไม่แก้ | ทดสอบ: tsc + build ผ่าน, ภาพจาก headless Chrome ด้วยข้อมูลตัวอย่าง ⏳ ยังไม่ได้วัดความลื่นบนมือถือรุ่นเก่า/ทีวีจริง และยังไม่ได้ลองโหมดกล้องบนเครื่องจริง | คนที่ตามหลังเกิน ~3 ม. อยู่หลังกล้อง (เห็นใน minimap)
- [x] **สิ่งกีดขวาง + เปลี่ยนลู่** (22 ธ.ค., commit `88dd43a`, migrate DB (เพิ่ม `hit` ใน CHECK) + deploy Server/เว็บ + push แล้ว, `tap.lua` ใหม่ทดสอบกับ Redis จริงบน VM แล้วด้วย prefix ชั่วคราว ลบแล้ว, Server เก่าสำรองที่ `/opt/ar-run/services.bak`) ฝั่ง Server: `tap.lua` (event j/l, ข้ามจุด → เช็กลู่/กระโดด, ชน = ถอย+สะดุด), `race.generateObstacles`, admin start เขียนตาราง, raid-status ส่ง `stunned` ให้ทีวีวาด 💥, สรุปผลหัก `hit` + คอลัมน์ 🚧 | ฝั่ง client: `runClient` (ปุ่ม ◀ ▶/คีย์ ←→, ทำนายชน), `RunStage` (วาดรั้ว/กำแพง, กระโดดสูง/เตี้ย, จอแดงตอนชน) | ทดสอบ: `npm test` (30 ข้อ รวมรั้ว/กำแพง/ลู่/สะดุด/จำกระโดดข้ามชุดผ่าน fengari) + ยิง API จริงกับ in-memory store ผ่าน | เอกสาร HTML ทั้ง 4 ไฟล์อัปเดตแล้ว (UX-UI ถ่ายภาพใหม่) (migrate ทำแล้ว: ถ้าสร้าง DB ใหม่ schema.sql มีค่า `hit` ให้เอง ถ้าแก้ค่า kind อีกต้องรันเฉพาะ ALTER CHECK ด้วย `postgres` ก่อน deploy ห้าม `db:init` ทั้งชุด ไม่งั้น INSERT log พังทั้งชุด) | ⏳ รอบ #27 ค้างหยุดชั่วคราวอยู่ตอน deploy (ไม่มีตารางสิ่งกีดขวาง = รอบนี้ไม่มีสิ่งกีดขวาง รอบใหม่ถึงจะมี) | ⏳ smoke/load ยังไม่มีข้อตรวจสิ่งกีดขวาง และ load test ควรตั้ง `OBSTACLE_GAP_M=0` (บอทไม่หลบ ติดที่รั้วแรก) | ⏳ ยังไม่ได้ลองบนมือถือจริง (ปัด, ความรู้สึกจังหวะกระโดด) ค่าสมดุลปรับใน `.env` หลังซ้อม | ยังไม่มีธงโกงเฉพาะสิ่งกีดขวาง (บอทส่ง event ตรงเวลาผ่านได้)
- [x] **เอาควิซออก + ขวดพลัง ⚡** (23 ธ.ค.): ลบควิซทั้งหมด (ฝั่งเว็บ/Server/DB: `/api/boss/quiz*`, `/api/attack/skill`, `/api/admin/quizzes`, ตาราง `quizzes`/`quiz_attempts`, flag `skill_without_charge`, เสียง quiz) Power ×2 ได้จากขวดพลังที่สุ่มในตารางขวด (`tap.lua` ARGV 31 = x2Ms, event collect ของ `power` ตั้ง `buff:{pid}` + จุดเปลี่ยน x2on ตามเวลาแตะ) deploy Server + เว็บแล้ว (commit `82d8220`, `tap.lua` ใหม่ผ่านบน Redis จริงด้วย prefix ชั่วคราว ลบแล้ว, Server เก่าสำรองที่ `/opt/ar-run/services.bak`) และ **ลบตาราง `quizzes`/`quiz_attempts` ใน DB จริงแล้ว** (23 ธ.ค. ด้วย `postgres` สำรองควิซ 30 ข้อ + ประวัติตอบ 4 แถว ไว้ที่ไฟล์ `quiz-backup-2026-12-22.backup` ในโฟลเดอร์โปรเจกต์ที่เครื่อง dev ถูก .gitignore) `schema.sql` มี DROP TABLE IF EXISTS ให้เอง ⚠️ prod `.env` ถ้าตั้ง `BOTTLE_MIX` เป็น 3 ค่า ต้องเพิ่มค่าที่ 4 ไม่งั้นไม่มีขวดพลัง | ⏳ prod `.env` ไม่ได้ตั้ง `BOTTLE_MIX` (ใช้ค่าตั้งต้น 4 ค่า) | ⏳ ยังไม่ได้ลองขวดพลังบนมือถือจริง (ภาพฉากใน UX-UI ถ่ายใหม่แล้วมีขวดพลัง ⚡ ส่วนภาพทีวีไม่เปลี่ยน)
- [x] **ปุ่มเปลี่ยนลู่ + วิ่งอัตโนมัติ** (23 ธ.ค.): เลิกปัดจอ ใช้ปุ่ม ◀ (ซ้าย เหนือปุ่มกระโดด) / ▶ (ขวา เหนือปุ่มวิ่ง) กดทันทีที่แตะ (`pointerdown`) แตะบนฉาก = เก็บขวด | วิ่งอัตโนมัติ `AUTO_RUN_MPS`=1: `tap.lua` ARGV 32 = ซม./วินาที (nEvents ย้ายเป็น 33, events เริ่ม 34, คืน `autoCm` เป็นช่องสุดท้าย) client ทำนายด้วย `autoFrom` + ส่ง /tap ทุก 1 วินาทีแม้ไม่ได้กด ผลต่อสมดุล: ระยะเฉลี่ยเพิ่มขึ้น (กดเต็ม ≈ 4 ม./วินาที จาก 3) รอบอาจสั้นลง ปรับ `AUTO_RUN_MPS` หลังซ้อม | **deploy Server + เว็บ + push แล้ว (23 ธ.ค.)** `tap.lua` ใหม่ผ่านบน Redis จริงบน VM (prefix ชั่วคราว ลบแล้ว) Server เก่าสำรองที่ `/opt/ar-run/services.bak` เว็บเก่าที่ `dist.old` | ทดสอบ: `npm test` ผ่าน (รวม 4 ข้อใหม่ของวิ่งอัตโนมัติ) ⏳ `smoke.js` ยังคาดระยะแบบไม่มีวิ่งอัตโนมัติ (ตั้ง `AUTO_RUN_MPS=0` ตอนรัน) ⏳ ยังไม่ได้ลองบนมือถือจริง (ตำแหน่งปุ่มซ้าย/ขวา)
- [x] **ทางเลี้ยว (ภาพอย่างเดียว)** (23 ธ.ค. **migrate DB + deploy Server/เว็บ + push แล้ว**): migrate ทำแล้วด้วย `ALTER TABLE bosses ADD COLUMN IF NOT EXISTS shape ... CHECK (...)` (บรรทัดท้าย `db/schema.sql`) ด้วย `postgres` ทีละคำสั่ง (ถ้าสร้าง DB ใหม่ `schema.sql` มีให้เอง ห้าม `db:init` ทั้งชุดกับ DB นี้) | ทดสอบ: tsc + build + `npm test` ผ่าน, ภาพจาก headless Chrome (มือถือ S-curve, ทีวีแผนที่รูปไข่) ⏳ ยังไม่ได้ลองบนมือถือจริง (ความลื่นของฉากโค้ง, ค่า `CURVE_GAIN`/`CURVE_MAX` ปรับใน `RunStage.ts`) unit test ครอบ shape แล้ว (ตรงกัน Server/เว็บ/schema + เรขาคณิตเส้นทาง) ⏳ smoke ยังไม่มี | 🐞 แก้บั๊ก (commit `Fix damage_logs hits CHECK`): วิ่งอัตโนมัติทำให้ชุดที่ไม่ได้กดเลยบันทึก `run` hits=0 ชน CHECK `hits > 0` flush log ล้ม → ตอนนี้บันทึก hits ขั้นต่ำ 1 (จำนวนกดในสรุปผลอาจเกินได้ ≤ 1/วินาทีที่ไม่ได้กด) ⚠️ log ของรอบที่เล่นระหว่าง deploy วิ่งอัตโนมัติจนถึงแก้บั๊กอาจไม่ครบ (ไม่มีรอบจริงเกิดในช่วงนั้น) ควรเช็ก log run-service ตอนซ้อมรอบแรก
- ⚠️ **ข้อแนะนำค้าง**: `.env` ของ dev ต่อ `ar_run` ด้วย `postgres` (superuser ของทั้งเครื่อง .99 ซึ่งมี DB ระบบอื่นด้วย) ควรให้เจ้าของรหัส postgres สร้าง role แยกที่ DELETE ได้เฉพาะตารางของ `ar_run` ไว้ใช้ล้างข้อมูลแทน
- ⏳ งานเนื้อหา: ปรับค่าสมดุลหลังซ้อม 50–100 คน (รวมสัดส่วนขวดพลัง/ความยาว ×2)
- Git: `origin` = https://github.com/nitithorn-ictsmart/AR_RUN.git (branch main) | remote `old-raid` = repo ของเกมเดิม **ห้าม push ไป old-raid**
