import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';

// Uploads are kept once (the owner's rule): the same bytes, attached again in any chat, are one file on disk with a
// name per attachment; `gc-uploads` makes older copies links too, and is safe to run again.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ccc-blobs-test-'));
process.env.CCC_HOME = home;
const { Blobs } = await import('../blobs.ts');
const files = await import('../files.ts');
const { Store } = await import('../db.ts');
const { gcUploads, unlinkedUploads } = await import('../gcuploads.ts');
after(() => { fs.rmSync(home, { recursive: true, force: true }); });

const chatA = path.join(home, 'a'), chatB = path.join(home, 'b');
fs.mkdirSync(chatA); fs.mkdirSync(chatB);
const bytes = crypto.randomBytes(300_000);
const sha = crypto.createHash('sha256').update(bytes).digest('hex');
const body = () => Readable.from([bytes.subarray(0, 100_000), bytes.subarray(100_000)]);

test('the same file uploaded 3 times across 2 chats is 1 blob with 3 names', async () => {
  const blobs = new Blobs();
  const u1 = await files.saveUpload(chatA, 'big.bin', '', body(), blobs);
  const u2 = await files.saveUpload(chatA, 'big.bin', '', body(), blobs);
  const u3 = await files.saveUpload(chatB, 'big.bin', '', body(), blobs);
  assert.equal(u1.sha256, sha);
  const ino = new Set([u1, u2, u3].map((u) => fs.statSync(u.path).ino));
  assert.equal(ino.size, 1, 'one inode');
  assert.equal(new Set([u1.path, u2.path, u3.path]).size, 3, 'three names');
  const blob = blobs.find(sha, bytes.length)!;
  assert.ok(blob);
  assert.equal(fs.statSync(blob).nlink, 4, 'the blob and its 3 names');
  assert.equal(fs.statSync(u1.path).mode & 0o222, 0, 'read-only: an in-place write cannot change the other copies');
  assert.deepEqual(fs.readdirSync(path.join(blobs.dir, 'tmp')), [], 'no pieces left');
  assert.ok(fs.readFileSync(u3.path).equals(bytes));
});

test('the hash first: a new name and no upload; unknown or wrong-size bytes are asked for', () => {
  const blobs = new Blobs();
  const u = files.linkUpload(chatB, 'again.bin', '', blobs, sha, bytes.length)!;
  assert.equal(fs.statSync(u.path).ino, fs.statSync(blobs.find(sha)!).ino);
  assert.equal(files.linkUpload(chatB, 'x.bin', '', blobs, sha, bytes.length + 1), null);
  assert.equal(files.linkUpload(chatB, 'x.bin', '', blobs, '0'.repeat(64), 5), null);
});

test('a blob made writable (its bytes may have changed) is never handed out again', async () => {
  const blobs = new Blobs(path.join(home, 'blobs2'));
  const b2 = crypto.randomBytes(1000);
  const u = await files.saveUpload(chatA, 'w.bin', '', Readable.from([b2]), blobs);
  fs.chmodSync(u.path, 0o644);
  assert.equal(blobs.find(u.sha256), null);
  // Uploaded again: it gets a fresh, intact blob; the changed one keeps its own name's bytes.
  const again = await files.saveUpload(chatA, 'w.bin', '', Readable.from([b2]), blobs);
  assert.notEqual(fs.statSync(again.path).ino, fs.statSync(u.path).ino);
  assert.ok(blobs.find(u.sha256));
});

test('an attachment key and a message key are each acted on once', () => {
  const s = new Store(path.join(home, 'keys.db'));
  assert.equal(s.claimUploadKey('k-1', 'ag', { path: '/x' }), true);
  assert.equal(s.claimUploadKey('k-1', 'ag', { path: '/y' }), false);
  assert.deepEqual(s.uploadByKey('k-1', 'ag'), { path: '/x' });
  assert.equal(s.uploadByKey('k-1', 'other'), null, 'only in its own chat');
  assert.equal(s.sentKey('m-1'), false);
  s.claimSentKey('m-1', 'ag'); s.claimSentKey('m-1', 'ag');
  assert.equal(s.sentKey('m-1'), true);
});

test('gc-uploads links older copies to one blob, keeps their bytes, and is safe to run again', async () => {
  const s = new Store(path.join(home, 'gc.db'));
  const dirs = ['g1', 'g2'].map((n) => path.join(home, n));
  for (const [i, d] of dirs.entries()) s.insertAgent({ id: `g${i}`, name: `g${i}`, cwd: d, session_id: `s${i}`, mode: 'default', model: null, created_at: i, last_active: i, want_open: 0, archived: 0, last_text: null, seen_at: 0, pinned: 0, notify: 1, label: null, last_reply_at: 0, icon: '', hue: 0 } as any);
  const old = crypto.randomBytes(50_000);
  for (const d of dirs) { fs.mkdirSync(path.join(d, '.ccc', 'uploads'), { recursive: true }); for (const n of ['1', '2']) fs.writeFileSync(path.join(d, '.ccc', 'uploads', `old-${n}.bin`), old); }
  const blobs = new Blobs(path.join(home, 'blobs3'));
  assert.deepEqual(unlinkedUploads(s, blobs), { files: 4, bytes: 200_000 });
  const dry = await gcUploads({ dryRun: true }, s, blobs);
  assert.equal(dry.adopted, 1); assert.equal(dry.deduped, 3, 'the dry run says what the real one will do');
  assert.equal(unlinkedUploads(s, blobs).files, 4, 'a dry run changes nothing');
  const r = await gcUploads({ verify: true }, s, blobs);
  assert.equal(r.adopted, 1); assert.equal(r.deduped, 3); assert.equal(r.savedBytes, 150_000);
  const names = dirs.flatMap((d) => ['1', '2'].map((n) => path.join(d, '.ccc', 'uploads', `old-${n}.bin`)));
  assert.equal(new Set(names.map((f) => fs.statSync(f).ino)).size, 1);
  for (const f of names) assert.ok(fs.readFileSync(f).equals(old));
  assert.deepEqual(unlinkedUploads(s, blobs), { files: 0, bytes: 0 });
  const again = await gcUploads({ verify: true }, s, blobs);
  assert.equal(again.linked, 4); assert.equal(again.deduped + again.adopted + again.broken, 0);
});
