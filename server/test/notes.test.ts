import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { Readable } from 'node:stream';

// Notes live under $CCC_HOME/notes: point it at a scratch folder before the module reads it.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ccc-notes-test-'));
process.env.CCC_HOME = home;
const notes = await import('../notes.ts');
const cfg = (url: string | null) => ({ transcribeUrl: url, transcribeLanguage: 'en' }) as any;

const wav = (seconds: number) => {
  const n = Math.round(seconds * 16000), b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(16000, 24); b.writeUInt32LE(32000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  return b;
};

// A stand-in transcriber (the real one is the box's apex-asr): answers {text}, records what it got.
let asr: http.Server, asrUrl = '', asrGot: { language?: string; bytes: number }[] = [], asrFail = false;
before(async () => {
  asr = http.createServer(async (req, res) => {
    const chunks: Buffer[] = []; for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks).toString('latin1');
    asrGot.push({ language: /name="language"\r\n\r\n(\w+)/.exec(body)?.[1], bytes: body.length });
    if (asrFail) { res.writeHead(503); return res.end('{}'); }
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ text: 'Kal subah meeting hai, slides ready rakhna.' }));
  });
  await new Promise<void>((r) => asr.listen(0, '127.0.0.1', () => r()));
  asrUrl = `http://127.0.0.1:${(asr.address() as any).port}/transcribe`;
});
after(() => { asr.close(); fs.rmSync(home, { recursive: true, force: true }); });

test('slugs: from the title, always start with a letter (so #21 is never a note), unique', () => {
  assert.equal(notes.slugify('Trip to Goa: packing list!'), 'trip-to-goa-packing-list');
  assert.equal(notes.slugify('21 things'), 'note-21-things');
  assert.equal(notes.slugify('Café ☕'), 'cafe');
  assert.equal(notes.slugify('!!!'), 'note');
  const a = notes.create('Shopping'), b = notes.create('Shopping');
  assert.equal(a.slug, 'shopping'); assert.equal(b.slug, 'shopping-2');
  assert.equal(fs.readFileSync(path.join(a.dir, 'note.md'), 'utf8'), '# Shopping\n\n');
});

test('list: newest first, search in title and text', () => {
  const n = notes.create('Ideas', 'A quiet garden with mangoes');
  const all = notes.list();
  assert.equal(all[0].slug, n.slug);
  assert.deepEqual(notes.list('mango').map((x) => x.slug), [n.slug]);
  assert.deepEqual(notes.list('nothing-like-this'), []);
});

test('save never overwrites a change made on disk since (an agent appended): 409 with the text there now', () => {
  const n = notes.create('Plan');
  const g = notes.get(n.slug);
  const s1 = notes.save(n.slug, `${g.text}one\n`, g.hash);
  notes.append(n.slug, 'from an agent');
  assert.throws(() => notes.save(n.slug, `${g.text}one\ntwo\n`, s1.hash), (e: any) => e.status === 409 && e.text.includes('from an agent'));
});

test('names that try to leave the notes folder are refused', () => {
  assert.throws(() => notes.get('../secrets'), (e: any) => e.status === 400);
  const n = notes.create('Safe');
  for (const p of ['../note.md', 'media/../../x', '/etc/passwd', 'note.md', 'voice/../../../secrets.json'])
    assert.throws(() => notes.removeFile(n.slug, p), (e: any) => e.status === 400 || e.status === 404, p);
});

test('an attachment goes into media/ under its own name and is linked at the end of the text', async () => {
  const n = notes.create('Photos');
  const out = await notes.addMedia(n.slug, 'beach day.jpg', 'image/jpeg', Readable.from([Buffer.from('jpegbytes')]));
  assert.equal(out.item.rel, 'media/beach_day.jpg');
  assert.equal(out.item.kind, 'image');
  assert.ok(out.text.endsWith('![beach_day.jpg](media/beach_day.jpg)\n'));
  const again = await notes.addMedia(n.slug, 'beach day.jpg', 'image/jpeg', Readable.from([Buffer.from('more')]));
  assert.equal(again.item.rel, 'media/beach_day-2.jpg');
  assert.ok(!fs.existsSync(path.join(n.dir, '.incoming')));
});

test('a recording: the WAV is kept, the transcript goes in the text (language from config)', async () => {
  const n = notes.create('Standup');
  asrGot = [];
  const out = await notes.addVoice(cfg(asrUrl), n.slug, wav(2.5));
  assert.equal(out.voice.status, 'done');
  assert.equal(out.voice.seconds, 2.5);
  assert.equal(asrGot[0].language, 'en');
  assert.ok(fs.existsSync(path.join(n.dir, out.voice.rel)));
  assert.match(out.text, /\*\*Voice\*\* · \[\d\d:\d\d · 0:02\]\(voice\/[\w-]+\.wav\)\n> Kal subah meeting hai, slides ready rakhna\.\n$/);
  const meta = JSON.parse(fs.readFileSync(path.join(n.dir, out.voice.rel.replace(/\.wav$/, '.json')), 'utf8'));
  assert.equal(meta.transcript, 'Kal subah meeting hai, slides ready rakhna.');
});

test('no transcriber (or it is down): the audio is still kept, "pending", and Retry fills it in later', async () => {
  const n = notes.create('Offline');
  const out = await notes.addVoice(cfg(null), n.slug, wav(1));
  assert.equal(out.voice.status, 'pending');
  assert.ok(fs.existsSync(path.join(n.dir, out.voice.rel)));
  assert.ok(out.text.includes('> *Transcript pending*'));
  asrFail = true;
  const down = await notes.retranscribe(cfg(asrUrl), n.slug, out.voice.rel);
  assert.equal(down.voice.status, 'failed');
  assert.match(down.voice.error!, /503/);
  asrFail = false;
  const ok = await notes.retranscribe(cfg(asrUrl), n.slug, out.voice.rel);
  assert.equal(ok.voice.status, 'done');
  assert.ok(!ok.text.includes('Transcript pending'));
  assert.ok(ok.text.includes('> Kal subah meeting hai'));
  assert.equal(fs.readFileSync(path.join(n.dir, 'note.md'), 'utf8'), ok.text);
});

test('spoken over a clip: linked to the clip and the moment; deleting the clip keeps the recording', async () => {
  const n = notes.create('Call review');
  const clip = await notes.addMedia(n.slug, 'call.m4a', 'audio/mp4', Readable.from([Buffer.from('aac')]));
  const v = await notes.addVoice(cfg(asrUrl), n.slug, wav(3), { clip: clip.item.rel, from: 83.2, to: 95 });
  assert.match(v.text, /· over \[call\.m4a\]\(media\/call\.m4a\) at 1:23–1:35\n/);
  await assert.rejects(notes.addVoice(cfg(asrUrl), n.slug, wav(1), { clip: '../../secrets.json', from: 0 }), /bad clip/);
  notes.removeFile(n.slug, clip.item.rel);
  const t = notes.get(n.slug).text;
  assert.ok(!t.includes('[call.m4a](media/call.m4a)\n'), 'the clip link line is gone');
  assert.ok(t.includes('over [call.m4a](media/call.m4a)'), 'the recording over it stays');
  notes.removeFile(n.slug, v.voice.rel);
  const t2 = notes.get(n.slug).text;
  assert.ok(!t2.includes('**Voice**') && !t2.includes('Kal subah'), t2);
});

test('#name in a message: only existing notes (not #21, not #todo), with their folder', () => {
  const n = notes.create('Groceries');
  const refs = notes.referenced(`Use #${n.slug} and #21 and #todo, also (#${n.slug}).`);
  assert.deepEqual(refs.map((r) => r.slug), [n.slug]);
  assert.ok(notes.referenceNote(refs).includes(path.join(home, 'notes', n.slug)));
});

test('serving: Range for phones, HTML/SVG never inline', async () => {
  const n = notes.create('Media');
  await notes.addMedia(n.slug, 'clip.mp4', 'video/mp4', Readable.from([Buffer.from('0123456789')]));
  await notes.addMedia(n.slug, 'page.html', 'text/html', Readable.from([Buffer.from('<script>alert(1)</script>')]));
  const srv = http.createServer((req, res) => { const u = new URL(req.url!, 'http://x'); notes.serve(n.slug, u.searchParams.get('p')!, req, res); });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  const base = `http://127.0.0.1:${(srv.address() as any).port}/?p=`;
  try {
    const r = await fetch(`${base}media/clip.mp4`, { headers: { range: 'bytes=2-5' } });
    assert.equal(r.status, 206);
    assert.equal(r.headers.get('content-range'), 'bytes 2-5/10');
    assert.equal(await r.text(), '2345');
    const h = await fetch(`${base}media/page.html`);
    assert.equal(h.headers.get('content-type'), 'application/octet-stream');
    assert.match(h.headers.get('content-disposition')!, /^attachment/);
  } finally { srv.close(); }
});
