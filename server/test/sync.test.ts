import { test } from 'node:test';
import assert from 'node:assert/strict';
import { insertAt, mirrorBox, type Span } from '../../web/src/sync.ts';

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
