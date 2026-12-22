-- สนามวิ่งเริ่มต้น (ใช้ได้ทั้ง dev และ production รันซ้ำได้) บัญชี admin สร้างโดย scripts/db-init.js
-- ผู้เล่นเข้าด้วยชื่อ (ไม่อยู่ใน DB) ส่วนพนักงานปลอมสำหรับ dev อยู่ใน seed-dev.sql

-- สนามวิ่ง (ตาราง bosses เดิม: max_hp = ความยาวสนาม เมตร) ค่าตั้งต้น Blueprint ข้อ 6.3: 200 ม. / 120 วินาที
INSERT INTO bosses (id, name, description, max_hp, time_limit_sec, model_url, mind_url, reward_text)
VALUES (1, 'สนามหลัก 200 ม.', 'วิ่งให้ถึงเส้นชัยก่อนใคร! แตะขวดน้ำเพิ่มพลัง ระวังขวดเปล่าและขวดเบียร์', 200, 120,
        '/assets/boss/runner.glb', '/assets/targets/boss.mind', 'รางวัล Top 3')
ON CONFLICT (id) DO NOTHING;
SELECT setval('bosses_id_seq', GREATEST((SELECT MAX(id) FROM bosses), 1));

-- สนามสั้นไว้ซ้อม/ทดสอบกลุ่มเล็ก รันซ้ำได้ (เช็กจากชื่อ)
INSERT INTO bosses (name, description, max_hp, time_limit_sec, model_url, mind_url, reward_text)
SELECT 'สนามซ้อม 100 ม.', 'สนามสั้นสำหรับซ้อมก่อนแข่งจริง', 100, 60,
       '/assets/boss/runner.glb', '/assets/targets/boss.mind', NULL
WHERE NOT EXISTS (SELECT 1 FROM bosses WHERE name = 'สนามซ้อม 100 ม.');
SELECT setval('bosses_id_seq', GREATEST((SELECT MAX(id) FROM bosses), 1));
