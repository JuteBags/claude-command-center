import test from 'node:test';
import assert from 'node:assert/strict';
import { homeOf, placeOf, tappablePath } from '../src/ui/paths.ts';

const ROOT = '/home/me', tap = (s: string, roots = [ROOT]) => tappablePath(s, roots, homeOf(ROOT));

test('full paths to files and folders can be tapped', () => {
  assert.equal(tap('/home/me/work/films/drop-test.mp3'), '/home/me/work/films/drop-test.mp3');
  assert.equal(tap('/home/me/work/films/'), '/home/me/work/films');
  assert.equal(tap('~/work/films'), '/home/me/work/films');
  assert.equal(tap('/home/me/a/server.ts:42'), '/home/me/a/server.ts');
  assert.equal(tap('/home/me/My clips/take 2.mp4'), '/home/me/My clips/take 2.mp4');
  assert.equal(tap('/srv/app/x.md', ['/srv/app', ROOT]), '/srv/app/x.md');
});

test('things that only look like paths stay plain', () => {
  for (const s of ['/compact', '/api/agents', '//cdn.x/y', 'server/http.ts', '/etc/passwd', '/home/melissa/x', '/home/me/*.mp4', '/home/me/../you/x', '/home/me/run.sh --fast', '/home/me/a /home/me/b', 'https://x.y/home/me', '~/…', '~', '/'])
    assert.equal(tap(s), null, s);
});

test('no home known: ~ is not guessed', () => {
  assert.equal(homeOf('/srv/work'), null);
  assert.equal(tappablePath('~/x/y', ['/srv/work'], null), null);
});

test('the agent folder comes first, then the work folder', () => {
  const a = { id: 'a1', cwd: '/home/me/app/' };
  assert.deepEqual(placeOf('/home/me/app/src/x.ts', a, ROOT, '@w'), { id: 'a1', rel: 'src/x.ts' });
  assert.deepEqual(placeOf('/home/me/app', a, ROOT, '@w'), { id: 'a1', rel: '.' });
  assert.deepEqual(placeOf('/home/me/app2/x', a, ROOT, '@w'), { id: '@w', rel: 'app2/x' });
  assert.equal(placeOf('/mnt/x', a, ROOT, '@w'), null);
});
