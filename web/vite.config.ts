import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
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
 * dist no longer has: "Failed to fetch dynamically imported module"). dist/build.json lists this build's files, so the
 * next build knows which files it replaces: their week starts then (they are re-stamped), not when they were built.
 * Files this build doesn't use are pruned a week after that. The server sends build.json's id to pages in its hello.
 */
function keepOldAssets(): Plugin {
  const dist = path.join(root, 'dist');
  const assets = path.join(dist, 'assets');
  const manifest = path.join(dist, 'build.json');
  return {
    name: 'ccc-keep-old-assets',
    apply: 'build',
    writeBundle(_opts, bundle) {
      const fresh = new Set(Object.keys(bundle).filter((f) => f.startsWith('assets/')).map((f) => path.basename(f)));
      const now = new Date();
      let previous: string[] = [];
      try { previous = JSON.parse(fs.readFileSync(manifest, 'utf8')).files ?? []; } catch { /* first build */ }
      for (const f of previous) {
        if (!fresh.has(f)) try { fs.utimesSync(path.join(assets, path.basename(f)), now, now); } catch { /* already gone */ }
      }
      if (fs.existsSync(assets)) {
        for (const f of fs.readdirSync(assets)) {
          if (fresh.has(f)) continue;
          const p = path.join(assets, f);
          try { if (now.getTime() - fs.statSync(p).mtimeMs > KEEP_MS) fs.rmSync(p); } catch { /* already gone */ }
        }
      }
      fs.writeFileSync(manifest, JSON.stringify({ build: BUILD, files: [...fresh].sort() }) + '\n');
    },
  };
}

export default defineConfig(({ command }) => ({
  root,
  // shadcn's import style: '@/ui/button'.
  resolve: { alias: { '@': path.join(root, 'src') } },
  plugins: [react(), tailwindcss(), keepOldAssets()],
  // Under `vite dev` the page is always current: 'dev' never shows "Update ready".
  define: { __CCC_BUILD__: JSON.stringify(command === 'build' ? BUILD : 'dev') },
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
}));
