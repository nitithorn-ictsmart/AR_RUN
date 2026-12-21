import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import basicSsl from '@vitejs/plugin-basic-ssl';

// dev: proxy /api/* ไปยัง service ที่รันด้วย `npm run dev` (port 3021–3025 เหมือน production)
// production: Nginx ทำหน้าที่นี้แทน (infra/nginx/ar-run)
const to = (port: number) => `http://127.0.0.1:${port}`;

export default defineConfig({
  // https จำเป็นสำหรับทดสอบกล้องบนมือถือผ่าน LAN
  plugins: [react(), basicSsl()],
  server: {
    host: true,
    port: 5175, // 5173 = AR Treasure Hunt, 5174 = AR Monster Raid (เกมเดิม)
    proxy: {
      '/api/auth': to(3021),
      '/api/boss': to(3022),
      '/api/attack': to(3023),
      '/api/raid-status': { target: to(3024), ws: true },
      '/api/admin': to(3025),
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false, // ห้ามส่ง source map ขึ้น production (กันโค้ดต้นฉบับรั่ว)
    chunkSizeWarningLimit: 4000,
  },
});
