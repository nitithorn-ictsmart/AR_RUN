// ขวดบนสนาม: แตะน้ำ = Power +1, ขวดเปล่า/เบียร์ = ชะลอ (Power ลด), ขวดพลัง ⚡ = Power ×2 ชั่วคราว
export type BottleType = 'water' | 'empty' | 'beer' | 'power';
export const BOTTLE_LABEL: Record<BottleType, string> = { water: 'ขวดน้ำ', empty: 'ขวดเปล่า', beer: 'ขวดเบียร์', power: 'ขวดพลัง ⚡' };
