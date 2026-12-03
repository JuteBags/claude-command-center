import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';

// The daemon serves web/dist. In dev, Vite proxies the API and WebSocket to it; the login cookie is
// host-scoped (not port-scoped), so logging in on :7700 also works on :5173.
const daemon = process.env.CCC_URL ?? 'http://127.0.0.1:7700';
const root = fileURLToPath(new URL('.', import.meta.url));
/** This build's id: the page compares it with the server's to know it is out of date. */
const BUILD = Date.now().toString(36);
/** Old hashed files are kept this long, so a page opened before an update can still load its lazy chunks. */
const KEEP_MS = 7 * 24 * 3600 * 1000;

/**
 * Keep the previous builds' hashed assets (a tab opened before `ccc update` lazy-loads chunks that a fresh, emptied
 * dist no longer has: "Failed to fetch dynamically imported module"). Prune only files this build doesn't use and
 * that are older than a week. Also write dist/build.json, which the server sends to pages in its hello.
 */
function keepOldAssets(): Plugin {
  const dist = path.join(root, 'dist');
  const assets = path.join(dist, 'assets');
  return {
    name: 'ccc-keep-old-assets',
    apply: 'build',
    writeBundle(_opts, bundle) {
      const fresh = new Set(Object.keys(bundle).map((f) => path.basename(f)));
      const now = Date.now();
      if (fs.existsSync(assets)) {
        for (const f of fs.readdirSync(assets)) {
          if (fresh.has(f)) continue;
          const p = path.join(assets, f);
          try { if (now - fs.statSync(p).mtimeMs > KEEP_MS) fs.rmSync(p); } catch { /* already gone */ }
        }
      }
      fs.writeFileSync(path.join(dist, 'build.json'), JSON.stringify({ build: BUILD }) + '\n');
    },
  };
}

export default defineConfig({
  root,
  plugins: [react(), keepOldAssets()],
  define: { __CCC_BUILD__: JSON.stringify(BUILD) },
  // Not emptied: old hashed assets stay for open pages (pruned after a week by keepOldAssets).
  build: { outDir: 'dist', emptyOutDir: false, target: 'es2022' },
  server: {
    port: 5173,
    proxy: {
      '/api': daemon,
      '/login': daemon,
      '/ws': { target: daemon.replace(/^http/, 'ws'), ws: true },
    },
  },
});
