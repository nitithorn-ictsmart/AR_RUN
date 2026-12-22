// รูปทรงสนาม: ทางตรง หรือทางเลี้ยว (แสดงผลอย่างเดียว ระยะ/กติกา/อันดับเหมือนกันหมด ฝั่ง Server ไม่รู้เรื่องโค้ง)
// ค่าต้องตรงกับ race.TRACK_SHAPES ใน services/shared/src/race.js และ CHECK ใน db/schema.sql
export type TrackShape = 'straight' | 'scurve' | 'oval' | 'zigzag';
export const TRACK_SHAPES: TrackShape[] = ['straight', 'scurve', 'oval', 'zigzag'];
export const SHAPE_LABEL: Record<TrackShape, string> = {
  straight: 'ทางตรง', scurve: 'ทางเลี้ยว: S-curve', oval: 'ทางเลี้ยว: รูปไข่ (วนกลับ)', zigzag: 'ทางเลี้ยว: ซิกแซก',
};
export const isCurvy = (s: TrackShape | undefined) => !!s && s !== 'straight';
export const asShape = (s: unknown): TrackShape => (TRACK_SHAPES.includes(s as TrackShape) ? (s as TrackShape) : 'straight');

/** ช่วงโค้ง [เริ่ม, จบ (สัดส่วนของสนาม), มุมเลี้ยวรวม (เรเดียน) เลี้ยวขวา = บวก] */
const PRESETS: Record<TrackShape, [number, number, number][]> = {
  straight: [],
  scurve: [[0.2, 0.4, 1.3], [0.55, 0.75, -1.3]],
  oval: [[0.12, 0.38, Math.PI], [0.62, 0.88, Math.PI]],
  zigzag: [[0.12, 0.26, 0.9], [0.32, 0.5, -1.8], [0.56, 0.74, 1.8], [0.8, 0.92, -0.9]],
};

/** ความโค้ง ณ ระยะ m (เรเดียน/เมตร) */
export function curvatureAt(shape: TrackShape, trackM: number, m: number): number {
  const f = m / trackM;
  for (const [a, b, turn] of PRESETS[shape]) if (f >= a && f < b) return turn / ((b - a) * trackM);
  return 0;
}

/** เส้นทางมองจากด้านบน (ใช้บนจอทีวี) จุดที่ i = ระยะ i/n ของสนาม พิกัด x,y หน่วยเมตร (y ลง) */
export function pathPoints(shape: TrackShape, trackM: number, n = 240): { x: number; y: number }[] {
  const pts = [{ x: 0, y: 0 }];
  let x = 0, y = 0, th = 0;
  const ds = trackM / n;
  for (let i = 0; i < n; i++) {
    th += curvatureAt(shape, trackM, (i + 0.5) * ds) * ds;
    x += Math.cos(th) * ds; y += Math.sin(th) * ds;
    pts.push({ x, y });
  }
  return pts;
}
