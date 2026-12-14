import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const API = process.env.API_URL ?? 'http://localhost:4000';

export default defineConfig({
  plugins: [react()],
  server: { port: 5173, host: true, proxy: { '/api': { target: API, changeOrigin: true } } },
  preview: { port: 4173, host: true, proxy: { '/api': { target: API, changeOrigin: true } } },
});
