'use strict';
// ล้างข้อมูลทดสอบก่อนใช้งานจริง (ต้องใส่ --yes):
//   node scripts/db-reset-game-data.js --yes              → ลบผลการเล่นทั้งหมด (raids, damage_logs, quiz_attempts, cheat_flags)
//                                                          + สนามทดสอบ (Smoke Track / Load Test *)
//   ... --yes --fake-employees                              → ลบพนักงานปลอม E0001–E0300 ด้วย
// ต้องหยุดรอบแข่งก่อนรัน | ไม่ RESTART IDENTITY: เลขรอบไม่วนกลับมาซ้ำ จึงไม่ชนกับ key ของรอบเก่าที่ยังค้างใน Redis (run:raid:{id}:*)
const { db, config } = require('@ar-raid/shared');

async function main() {
  if (!process.argv.includes('--yes')) {
    console.log(`จะลบผลการเล่นทั้งหมดใน ${config.db.host}:${config.db.port}/${config.db.database} — รันซ้ำพร้อม --yes เพื่อยืนยัน`);
    return;
  }
  await db.tx(async (c) => {
    await c.query('TRUNCATE damage_logs, quiz_attempts, cheat_flags, raids');
    const b = await c.query(`DELETE FROM bosses WHERE name IN ('Smoke Track', 'Smoke Boss') OR name LIKE 'Load Test %'`);
    console.log(`✓ ล้างผลการเล่น, ลบสนามทดสอบ ${b.rowCount} สนาม`);
    if (process.argv.includes('--fake-employees')) {
      const e = await c.query(`DELETE FROM employees WHERE role = 'player' AND employee_code ~ '^E[0-9]{4}$' AND display_name LIKE 'พนักงาน %'`);
      console.log(`✓ ลบพนักงานปลอม ${e.rowCount} คน`);
    }
  });
}

main().catch((err) => { console.error('ล้างข้อมูลไม่สำเร็จ:', err.message); process.exitCode = 1; }).finally(() => db.closeDb());
