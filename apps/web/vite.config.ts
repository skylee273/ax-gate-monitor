import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const API = process.env.API_URL ?? 'http://localhost:4000';

export default defineConfig(({ mode }) => ({
  plugins: [react()],
  server: { port: 5173, host: true, proxy: { '/api': { target: API, changeOrigin: true } } },
  preview: { port: 4173, host: true, proxy: { '/api': { target: API, changeOrigin: true } } },
  // 목업 빌드(`vite build --mode mockup`, scripts/mockup.mjs): HTML 한 파일에 넣기 쉽도록 JS 한 덩어리 · CSS 한 파일 · 자산은 data URI로.
  // 일반 빌드는 바뀌지 않는다
  ...(mode === 'mockup'
    ? {
        base: './',
        build: {
          assetsInlineLimit: Number.MAX_SAFE_INTEGER,
          cssCodeSplit: false,
          modulePreload: false,
          rollupOptions: { output: { inlineDynamicImports: true } },
        },
      }
    : {}),
}));
