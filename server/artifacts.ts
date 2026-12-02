// In-app preview of claude.ai artifacts an agent published: served from the local page the agent published
// from (recorded by the PostToolUse hook), never fetched from claude.ai.
//
// The preview runs in a sandboxed iframe (scripts on, opaque origin), which carries no cookies, so its own
// images/scripts can't use the session. They are reached through a signed, expiring capability path instead:
//   /art/<id>.<expires>.<sig>/<relative path>
// Only the recorded page, its declared `files`, and files next to it (same folder, no ..) are served.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type http from 'node:http';
import type { ArtifactRow, Store } from './db.ts';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.md': 'text/markdown; charset=utf-8',
  '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.mp4': 'video/mp4', '.webm': 'video/webm', '.csv': 'text/csv', '.txt': 'text/plain; charset=utf-8',
};
const SANDBOX_CSP = "sandbox allow-scripts allow-popups allow-forms; default-src 'self' data: blob: https:; script-src 'self' 'unsafe-inline' 'unsafe-eval' https:; style-src 'self' 'unsafe-inline' https:; img-src 'self' data: blob: https:; font-src 'self' data: https:; connect-src 'self' https:; frame-ancestors 'self'";

export const artifactId = (url: string) => crypto.createHash('sha256').update(url).digest('hex').slice(0, 16);

export function artifactRoutes(store: Store, secret: string) {
  const key = crypto.createHash('sha256').update(`ccc-artifacts:${secret}`).digest();
  const sign = (id: string, exp: number) => crypto.createHmac('sha256', key).update(`${id}.${exp}`).digest('base64url').slice(0, 22);

  /** A preview link valid for an hour. */
  function viewUrl(a: ArtifactRow): string {
    const id = artifactId(a.url), exp = Math.floor(Date.now() / 1000) + 3600;
    return `/art/${id}.${exp}.${sign(id, exp)}/`;
  }

  function view(a: ArtifactRow) {
    return {
      url: a.url, agentId: a.agent_id, title: a.title, updatedAt: a.updated_at,
      kind: /\.md$/i.test(a.file_path) ? 'markdown' : 'html', available: fs.existsSync(a.file_path), viewUrl: viewUrl(a),
    };
  }

  /** GET /art/…: returns false when the path isn't ours. */
  function serve(req: http.IncomingMessage, res: http.ServerResponse, pathname: string): boolean {
    const m = /^\/art\/([0-9a-f]{16})\.(\d{9,11})\.([\w-]{22})\/(.*)$/.exec(pathname);
    if (!m) return false;
    const [, id, expS, sig, relRaw] = m;
    const exp = Number(expS);
    const good = Buffer.from(sign(id, exp)), got = Buffer.from(sig);
    if (exp < Date.now() / 1000 || good.length !== got.length || !crypto.timingSafeEqual(good, got)) {
      res.writeHead(403, { 'content-type': 'text/plain' }); res.end('This preview link expired. Open it again from CCC.'); return true;
    }
    const a = store.artifacts().find((x) => artifactId(x.url) === id);
    if (!a) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not found'); return true; }
    let rel = '';
    try { rel = decodeURIComponent(relRaw); } catch { rel = relRaw; }
    let file: string | null = null;
    if (!rel) file = a.file_path;
    else {
      const declared = (JSON.parse(a.files || '{}') as Record<string, string>)[rel];
      if (declared) file = path.resolve(path.dirname(a.file_path), declared);
      else {
        const base = path.dirname(path.resolve(a.file_path));
        const cand = path.resolve(base, rel);
        if (cand.startsWith(base + path.sep)) file = cand;
      }
    }
    let st: fs.Stats | null = null;
    try { st = file ? fs.statSync(file) : null; } catch { st = null; }
    if (!file || !st?.isFile() || st.size > 20 * 1024 * 1024) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not found'); return true; }
    const ext = path.extname(file).toLowerCase();
    const type = TYPES[ext] ?? 'application/octet-stream';
    res.writeHead(200, {
      'content-type': type, 'content-length': st.size, 'cache-control': 'private, max-age=300',
      'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
      ...(type.startsWith('text/html') ? { 'content-security-policy': SANDBOX_CSP, 'x-frame-options': 'SAMEORIGIN' } : {}),
    });
    fs.createReadStream(file).pipe(res);
    return true;
  }

  return { view, serve };
}
