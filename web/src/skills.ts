// สกิลฝั่งเว็บ (ต้องตรงกับ services/shared/src/skills.js): เกมแข่งวิ่งมีสกิลเดียวคือ Power x2
export type Skill = 'power';
export const SKILLS: Skill[] = ['power'];
export const SKILL_LABEL: Record<Skill, string> = { power: 'Power ×2 ⚡' };
export const SKILL_HINT: Record<Skill, string> = { power: 'วิ่งเร็วขึ้นเท่าตัวชั่วคราว' };

// ขวดบนสนาม: แตะน้ำ = Power +1, แตะขวดเปล่า/เบียร์ = ชะลอ (Power ลด)
export type BottleType = 'water' | 'empty' | 'beer';
export const BOTTLE_LABEL: Record<BottleType, string> = { water: 'ขวดน้ำ', empty: 'ขวดเปล่า', beer: 'ขวดเบียร์' };
