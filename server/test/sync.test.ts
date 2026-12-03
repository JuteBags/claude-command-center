import { test } from 'node:test';
import assert from 'node:assert/strict';
import { insertAt, mirrorBox, reconcile, prepend, CHAT_KEEP, type Span } from '../../web/src/sync.ts';

test('an untouched composer follows Claude\'s box, including when it empties', () => {
  { const r = mirrorBox('', null, 'put back after Esc'); assert.deepEqual([r.text, r.cursor], ['put back after Esc', 18]); }
  assert.equal(mirrorBox('put back', 'put back', 'put back more').text, 'put back more');
  assert.equal(mirrorBox('sent from terminal', 'sent from terminal', '').text, '');
  assert.equal(mirrorBox('', '', 'typed in the Terminal').text, 'typed in the Terminal');
});

test('an edited composer keeps the owner\'s text and only gains what is new in the box', () => {
  // Typed in the Terminal while the composer was edited: those keys go in at the cursor.
  { const r = mirrorBox('hello there', 'hello', 'hello wo', 5); assert.deepEqual([r.text, r.cursor], ['hello wo there', 8]); }
  // The box emptied: the composer's own text stays (the mirrored part, if it's there, goes with it).
  assert.equal(mirrorBox('my edit', 'abc', '').text, 'my edit');
  assert.equal(mirrorBox('my edit abc', 'abc', '').text, 'my edit');
  // Something unrelated landed in the box: added at the cursor, spaced.
  assert.equal(mirrorBox('my edit', 'abc', 'queued prompt', 7).text, 'my edit queued prompt');
});

test('a reload or second device never doubles text that is already there', () => {
  assert.equal(mirrorBox('draft text', null, 'draft text').text, 'draft text');
  assert.equal(mirrorBox('my words draft text', null, 'draft text').text, 'my words draft text');
  assert.equal(mirrorBox('same', 'same', 'same').text, 'same');
});

test('a voice note goes in at the cursor, spaced', () => {
  assert.deepEqual(insertAt('fix the bug', 4, 'login'), { text: 'fix login the bug', cursor: 9 });
  assert.equal(insertAt('fix the bug', 11, 'please').text, 'fix the bug please');
  assert.equal(insertAt('', 0, ' hello ').text, 'hello');
  assert.equal(insertAt('a ', 2, 'b').text, 'a b');
});

test('keys typed slowly in the Terminal are never mistaken for text already in the composer', () => {
  // Composer edited, caret after "PHONE-START"; the Terminal gets H, E, L, L, O one at a time.
  let text = 'PHONE-START PHONE-END', last: string | null = '', cur = 11, span: Span | null = null;
  for (const box of ['H', 'HE', 'HEL', 'HELL', 'HELLO']) {
    const r = mirrorBox(text, last, box, cur, span);
    text = r.text; cur = r.cursor; last = box; span = r.span;
  }
  assert.equal(text, 'PHONE-START HELLO PHONE-END');
  // The same with a first key that appears in the composer ("T" in "START").
  text = 'PHONE-START PHONE-END'; last = ''; cur = 11; span = null;
  for (const box of ['T', 'TE', 'TER', 'TERM']) { const r = mirrorBox(text, last, box, cur, span); text = r.text; cur = r.cursor; last = box; span = r.span; }
  assert.equal(text, 'PHONE-START TERM PHONE-END');
});

test('Backspace, Ctrl-W and a replaced line in the Terminal are followed exactly', () => {
  const run = (keys: string[]) => {
    let text = 'PHONE-START PHONE-END', last: string | null = '', cur = 11, span: Span | null = null;
    for (const box of keys) { const r = mirrorBox(text, last, box, cur, span); text = r.text; cur = r.cursor; span = r.span; last = box; }
    return text;
  };
  assert.equal(run(['H', 'HE', 'HEL', 'HELL', 'HELLX', 'HELL', 'HELLO']), 'PHONE-START HELLO PHONE-END');
  assert.equal(run(['fix', 'fix the', 'fix the bug', 'fix the ', 'fix the login']), 'PHONE-START fix the login PHONE-END'); // Ctrl-W
  assert.equal(run(['draft one', 'older prompt from history']), 'PHONE-START older prompt from history PHONE-END'); // ↑
  assert.equal(run(['abc', '']), 'PHONE-START PHONE-END'); // cleared in the Terminal
});

test('a stale empty span never pulls new Terminal text to the start of the composer', () => {
  const r = mirrorBox('PHONE-START PHONE-END', '', 'H', 11, { start: 0, end: 0 });
  assert.equal(r.text, 'PHONE-START H PHONE-END');
});

test('#27 reconcile: a reset page overlapping the kept chat keeps the older kept part; no overlap replaces it', () => {
  const it = (n: number) => ({ id: `i${n}`, n });
  const range = (a: number, b: number) => Array.from({ length: b - a }, (_, k) => it(a + k));
  // Kept 0..99 (nothing older on the server); the server restarted and sends 80..119 with more older.
  const a = reconcile(range(0, 100), false, range(80, 120), true);
  assert.deepEqual(a.items.map((x) => x.n), range(0, 120).map((x) => x.n));
  assert.equal(a.more, false);
  // The page is newer than everything kept (a long time away): the kept part is dropped, the gap is never hidden.
  const b = reconcile(range(0, 50), false, range(200, 250), true);
  assert.equal(b.items[0].n, 200); assert.equal(b.more, true);
  // The page is the whole chat (more: false): it is the chat, whatever was kept.
  assert.deepEqual(reconcile(range(0, 50), true, range(10, 20), false), { items: range(10, 20), more: false });
  // Nothing kept: the page.
  assert.deepEqual(reconcile(undefined, false, range(0, 5), true), { items: range(0, 5), more: true });
  // Never more than CHAT_KEEP items on the device.
  const c = reconcile(range(0, CHAT_KEEP), false, range(CHAT_KEEP - 10, CHAT_KEEP + 40), true);
  assert.equal(c.items.length, CHAT_KEEP); assert.equal(c.more, true); assert.equal(c.items[c.items.length - 1].n, CHAT_KEEP + 39);
  // Older items on scroll-up go in front once.
  assert.deepEqual(prepend(range(5, 8), range(2, 6)).map((x) => x.n), [2, 3, 4, 5, 6, 7]);
});
