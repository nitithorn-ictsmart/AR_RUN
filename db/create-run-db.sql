-- สร้างฐานข้อมูลและ user ของ AR Monster Run แยกจาก raid_db ของเกมเดิม (รันครั้งเดียวด้วย superuser)
-- ขั้นที่ 1: รันที่ฐาน postgres (สร้าง role + database):
--   psql -h <DB_HOST> -p <DB_PORT> -U postgres -d postgres -v app_pass="'รหัสผ่านใหม่'" -f db/create-run-db.sql
-- ขั้นที่ 2: สร้างตารางด้วย  npm run db:init  (ใช้ DB_USER=postgres ใน .env ของเครื่อง dev)
-- ขั้นที่ 3: รันไฟล์นี้ซ้ำอีกครั้งหลัง db:init เพื่อให้สิทธิ์ run_app ครอบคลุมตารางที่เพิ่งสร้าง (รันซ้ำได้)
-- แล้วแก้ .env บน VM: DB_USER=run_app, DB_PASSWORD=<รหัสผ่านใหม่>, DB_NAME=ar_run
-- หมายเหตุ: db-init และ db:reset-game ต้องรันด้วย postgres หรือ owner ของตาราง ไม่ใช่ run_app

SELECT 'CREATE ROLE run_app LOGIN'
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'run_app')\gexec
ALTER ROLE run_app WITH PASSWORD :app_pass;

SELECT 'CREATE DATABASE ar_run'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'ar_run')\gexec

\connect ar_run

REVOKE ALL ON DATABASE ar_run FROM PUBLIC;
GRANT CONNECT ON DATABASE ar_run TO run_app;
GRANT USAGE ON SCHEMA public TO run_app;
GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO run_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO run_app;
-- ไม่ให้สิทธิ์ DELETE/TRUNCATE (เฉพาะสคริปต์ล้างข้อมูลซึ่งรันด้วย postgres)
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE ON TABLES TO run_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO run_app;
