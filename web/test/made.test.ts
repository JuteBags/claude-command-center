import test from 'node:test';
import assert from 'node:assert/strict';
import { byKind, madeIn } from '../src/ui/made.ts';
import { parseHash } from '../src/util.ts';

const a = (ref: string, ts: string, kind = 'image') => ({ key: ref, ref, title: ref, kind, ts });
const turn = { from: '2026-01-01T10:00:00Z', to: '2026-01-01T10:10:00Z', reply: 'Done. ![x](/w/shown.png)' };
test('a turn lists what it made while it ran, not older or later things, nor what the reply already shows', () => {
  const arts = [a('/w/new.png', '2026-01-01T10:05:00Z'), a('/w/old.png', '2026-01-01T09:00:00Z'), a('/w/next.png', '2026-01-01T10:30:00Z'), a('/w/shown.png', '2026-01-01T10:05:00Z'), a('https://claude.ai/artifact/1', '2026-01-01T10:05:00Z', 'link')];
  assert.deepEqual(madeIn(arts, [], turn).made.map((x) => x.ref), ['/w/new.png']);
});
test('a page it wrote is listed once, as made; a plain file as changed; no times means only its own edits', () => {
  const r = madeIn([a('/w/p.html', '2026-01-01T12:00:00Z', 'html')], [{ path: '/w/p.html' }, { path: '/w/s.ts' }], turn);
  assert.deepEqual([r.made.map((x) => x.ref), r.changed.map((x) => x.path)], [['/w/p.html'], ['/w/s.ts']]);
  assert.deepEqual(madeIn([a('/w/n.png', '2026-01-01T10:05:00Z')], [], { reply: '' }).made, []);
});
test('old links to Changes and Artifacts open Work; Files and Terminal stay', () => {
  (globalThis as any).sessionStorage ??= { getItem: () => null };
  for (const [h, p] of [['changes', 'work'], ['artifacts', 'work'], ['work', 'work'], ['files', 'files'], ['terminal', 'terminal'], ['', 'chat']]) assert.equal(parseHash(`#/agent/x/${h}`).pane, p);
});
test('what was made is grouped by what it is, in one order, empty groups left out', () => {
  const g = byKind(['md', 'image', 'published', 'video', 'svg', 'pdf', 'html', 'link'].map((kind) => ({ kind })));
  assert.deepEqual(g.map((x) => [x.title, x.arts.map((a) => a.kind).join()]), [['Pictures', 'image,svg'], ['Videos', 'video'], ['Pages', 'published,html,link'], ['Documents', 'md,pdf']]);
  assert.deepEqual(byKind([{ kind: 'md' }]).map((x) => x.id), ['documents']);
});
