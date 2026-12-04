import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ccc-thumb-home-'));
process.env.CCC_HOME = home;
const { read } = await import('../files.ts');

/** A fake ServerResponse that records what was written. */
function res() {
  const r: any = { status: 0, headers: {} as Record<string, any>, body: Buffer.alloc(0) };
  r.writeHead = (s: number, h: Record<string, any>) => { r.status = s; r.headers = h; return r; };
  r.end = (b?: Buffer) => { if (b) r.body = b; r.done?.(); };
  r.wait = () => new Promise<void>((ok) => { r.done = ok; });
  return r;
}
let ffmpeg = true; try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); } catch { ffmpeg = false; }

test('image previews: ?w= gives a small WebP; a repeat with the same tag is a 304; originals get an etag', { skip: !ffmpeg && 'no ffmpeg' }, async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ccc-thumb-'));
  try {
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=1600x3000', '-frames:v', '1', path.join(d, 'tall.png')]);
    const r1 = res(); const p1 = r1.wait(); await read(d, 'tall.png', r1, false, undefined, 400); await p1;
    assert.equal(r1.status, 200);
    assert.equal(r1.headers['content-type'], 'image/webp');
    assert.ok(r1.body.length < fs.statSync(path.join(d, 'tall.png')).size);
    const r2 = res(); await read(d, 'tall.png', r2, false, { headers: { 'if-none-match': r1.headers.etag } } as any, 400);
    assert.equal(r2.status, 304);
    const r3 = res(); read(d, 'tall.png', r3, false);
    assert.equal(r3.status, 200);
    assert.ok(r3.headers.etag);
    assert.equal(r3.headers['cache-control'], 'private, no-cache');
    const r4 = res(); read(d, 'tall.png', r4, false, { headers: { 'if-none-match': r3.headers.etag } } as any);
    assert.equal(r4.status, 304);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test.after(() => new Promise<void>((ok) => setTimeout(() => { fs.rmSync(home, { recursive: true, force: true }); ok(); }, 3000)));
