-- AR Monster Run schema (PostgreSQL 16+). รันซ้ำได้ (idempotent) ใช้กับ DB ar_run เท่านั้น (ไม่ใช่ raid_db ของเกมเดิม)
-- PostgreSQL เก็บข้อมูลหลัก + log ส่วนระยะ/อันดับแบบเรียลไทม์อยู่ใน Redis
-- ชื่อตารางยังเป็นของเกมเดิมเพื่อลดการแก้โค้ด: bosses = สนามวิ่ง (max_hp = ความยาวสนาม เมตร), raids = รอบแข่ง

CREATE TABLE IF NOT EXISTS employees (
  id             SERIAL PRIMARY KEY,
  employee_code  VARCHAR(32)  NOT NULL UNIQUE,
  display_name   VARCHAR(100) NOT NULL,
  department     VARCHAR(100),
  role           VARCHAR(16)  NOT NULL DEFAULT 'player' CHECK (role IN ('player', 'admin')),
  password_hash  TEXT,                       -- บังคับเฉพาะ admin (scrypt)
  is_active      BOOLEAN      NOT NULL DEFAULT TRUE,
  created_at     TIMESTAMPTZ  NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS bosses (
  id              SERIAL PRIMARY KEY,
  name            VARCHAR(100) NOT NULL,
  description     TEXT,
  max_hp          BIGINT       NOT NULL CHECK (max_hp > 0),
  time_limit_sec  INTEGER      NOT NULL DEFAULT 600 CHECK (time_limit_sec > 0),
  model_url       TEXT         NOT NULL,     -- .glb
  mind_url        TEXT         NOT NULL,     -- MindAR target .mind
  reward_text     TEXT,
  created_at      TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ  NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS quizzes (
  id            SERIAL PRIMARY KEY,
  question      TEXT        NOT NULL,
  choices       JSONB       NOT NULL CHECK (jsonb_typeof(choices) = 'array' AND jsonb_array_length(choices) BETWEEN 2 AND 6),
  answer_index  SMALLINT    NOT NULL CHECK (answer_index >= 0),
  skill         VARCHAR(16) NOT NULL DEFAULT 'power' CHECK (skill IN ('power')),
  is_active     BOOLEAN     NOT NULL DEFAULT TRUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS raids (
  id          SERIAL PRIMARY KEY,
  boss_id     INTEGER     NOT NULL REFERENCES bosses(id),
  status      VARCHAR(16) NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'finished', 'stopped')),
  max_hp      BIGINT      NOT NULL,          -- ความยาวสนามของรอบนี้ (เมตร)
  started_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  ends_at     TIMESTAMPTZ NOT NULL,
  ended_at    TIMESTAMPTZ,
  final_hp    BIGINT                         -- ไม่ใช้แล้ว (เกมเดิม)
);
-- มี raid ที่ running ได้ครั้งละ 1 รอบเท่านั้น
CREATE UNIQUE INDEX IF NOT EXISTS raids_one_running ON raids ((status)) WHERE status = 'running';

CREATE TABLE IF NOT EXISTS damage_logs (
  id           BIGSERIAL PRIMARY KEY,
  raid_id      INTEGER     NOT NULL REFERENCES raids(id),
  employee_id  INTEGER     NOT NULL,          -- id ผู้เล่น (จาก Redis ไม่มีในตาราง employees) หรือ admin
  player_name  VARCHAR(60),
  kind         VARCHAR(16) NOT NULL CHECK (kind IN ('run', 'jump', 'hit', 'water', 'empty', 'beer', 'power', 'finish')),
  hits         INTEGER     NOT NULL DEFAULT 1 CHECK (hits > 0),   -- จำนวนครั้งที่กด (run/jump) หรือ 1
  damage       INTEGER     NOT NULL CHECK (damage >= 0),          -- run/jump = ซม.ที่ได้, finish = เวลาแข่งที่ถึง (ms), อื่น ๆ = 0
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS damage_logs_raid_emp ON damage_logs (raid_id, employee_id);

CREATE TABLE IF NOT EXISTS quiz_attempts (
  id           BIGSERIAL PRIMARY KEY,
  raid_id      INTEGER     NOT NULL REFERENCES raids(id),
  employee_id  INTEGER     NOT NULL,
  player_name  VARCHAR(60),
  quiz_id      INTEGER     NOT NULL REFERENCES quizzes(id),
  is_correct   BOOLEAN     NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS quiz_attempts_raid_emp ON quiz_attempts (raid_id, employee_id);

CREATE TABLE IF NOT EXISTS cheat_flags (
  id           BIGSERIAL PRIMARY KEY,
  raid_id      INTEGER     REFERENCES raids(id),
  employee_id  INTEGER,
  player_name  VARCHAR(60),
  reason       VARCHAR(64) NOT NULL,
  meta         JSONB,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS cheat_flags_raid ON cheat_flags (raid_id);

-- v1.2 ผู้เล่นเข้าด้วยการพิมพ์ชื่อ และไม่ถูกบันทึกลงตาราง employees (ชื่อห้ามซ้ำ จองไว้ใน Redis)
-- log ระหว่างเล่นเก็บชื่อไว้ในแต่ละแถว (player_name) แทนการ JOIN employees รันซ้ำได้ ไม่ลบ log เดิม
ALTER TABLE damage_logs   ADD COLUMN IF NOT EXISTS player_name VARCHAR(60);
ALTER TABLE quiz_attempts ADD COLUMN IF NOT EXISTS player_name VARCHAR(60);
ALTER TABLE cheat_flags   ADD COLUMN IF NOT EXISTS player_name VARCHAR(60);
ALTER TABLE damage_logs   DROP CONSTRAINT IF EXISTS damage_logs_employee_id_fkey;
ALTER TABLE quiz_attempts DROP CONSTRAINT IF EXISTS quiz_attempts_employee_id_fkey;
ALTER TABLE cheat_flags   DROP CONSTRAINT IF EXISTS cheat_flags_employee_id_fkey;
-- log เก่าที่ยังไม่มีชื่อ: เติมจาก employees (ก่อนลบผู้เล่นชั่วคราวด้านล่าง)
UPDATE damage_logs d   SET player_name = e.display_name FROM employees e WHERE e.id = d.employee_id AND d.player_name IS NULL;
UPDATE quiz_attempts q SET player_name = e.display_name FROM employees e WHERE e.id = q.employee_id AND q.player_name IS NULL;
UPDATE cheat_flags f   SET player_name = e.display_name FROM employees e WHERE e.id = f.employee_id AND f.player_name IS NULL;
-- ยกเลิกแนวทางเดิม (เก็บผู้เล่นที่เข้าด้วยชื่อใน employees.name_key): ลบแถวเหล่านั้นและคอลัมน์
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'employees' AND column_name = 'name_key') THEN
    DELETE FROM employees WHERE name_key IS NOT NULL;
    ALTER TABLE employees DROP COLUMN name_key;
  END IF;
END $$;

-- v2.0 เกมแข่งวิ่ง (Blueprint ข้อ 6): สกิลเดียว power, log ชนิดใหม่, รอบจบเป็น finished/stopped รันซ้ำได้
-- DB ar_run สร้างใหม่สำหรับเกมนี้ (ไม่มี log ของเกมตีบอส) ถ้ามีแถวชนิดเก่าค้างอยู่ คำสั่ง ADD CONSTRAINT จะล้มเพื่อเตือน
ALTER TABLE quizzes DROP CONSTRAINT IF EXISTS quizzes_skill_check;
UPDATE quizzes SET skill = 'power' WHERE skill <> 'power';
ALTER TABLE quizzes ALTER COLUMN skill SET DEFAULT 'power';
ALTER TABLE quizzes ADD CONSTRAINT quizzes_skill_check CHECK (skill IN ('power'));
ALTER TABLE damage_logs DROP CONSTRAINT IF EXISTS damage_logs_kind_check;
ALTER TABLE damage_logs ADD CONSTRAINT damage_logs_kind_check CHECK (kind IN ('run', 'jump', 'hit', 'water', 'empty', 'beer', 'power', 'finish'));
ALTER TABLE raids DROP CONSTRAINT IF EXISTS raids_status_check;
ALTER TABLE raids ADD CONSTRAINT raids_status_check CHECK (status IN ('running', 'finished', 'stopped'));

-- ความถี่ขวดของแต่ละสนาม (ms เฉลี่ยระหว่างขวด) NULL = ใช้ BOTTLE_GAP_MS ใน .env (Blueprint ข้อ 5.1 ฟอร์มสนาม)
ALTER TABLE bosses ADD COLUMN IF NOT EXISTS bottle_gap_ms INTEGER CHECK (bottle_gap_ms IS NULL OR bottle_gap_ms BETWEEN 800 AND 20000);
