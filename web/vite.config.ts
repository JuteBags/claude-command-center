import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

// The daemon serves web/dist. In dev, Vite proxies the API and WebSocket to it; the login cookie is
// host-scoped (not port-scoped), so logging in on :7700 also works on :5173.
const daemon = process.env.CCC_URL ?? 'http://127.0.0.1:7700';
export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  plugins: [react()],
  build: { outDir: 'dist', emptyOutDir: true, target: 'es2022' },
  server: {
    port: 5173,
    proxy: {
      '/api': daemon,
      '/login': daemon,
      '/ws': { target: daemon.replace(/^http/, 'ws'), ws: true },
    },
  },
});
