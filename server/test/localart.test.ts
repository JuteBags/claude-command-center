import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { localArtifacts } from '../localart.ts';

// #49 part 3: a daily-brief agent wrote one page with Write, built the next with a script, then moved both into a
// dated folder. Its Artifacts tab must list what is there now, and nothing it didn't make.
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ccc-localart-')));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const work = path.join(tmp, 'work'), cwd = path.join(work, 'brief');
const briefs = path.join(cwd, 'briefs'), dated = path.join(briefs, '2026', 'December');
fs.mkdirSync(dated, { recursive: true });
fs.mkdirSync(path.join(cwd, '.ccc', 'uploads'), { recursive: true });
// From before the session: a note in the briefs folder, and a page the agent only cat's. A test can't backdate a
// file's ctime (a move's mark), so these are made first and the session starts a few seconds later.
const old = path.join(briefs, 'old-notes.md');
fs.writeFileSync(old, 'from before'); fs.utimesSync(old, new Date(Date.now() - 86400_000), new Date(Date.now() - 86400_000));
const readOnly = path.join(cwd, 'readme-old.html'); fs.writeFileSync(readOnly, 'old'); fs.utimesSync(readOnly, new Date(Date.now() - 86400_000), new Date(Date.now() - 86400_000));
await new Promise((r) => setTimeout(r, 2600));
const t0 = Date.now();
// What is on disk now: both pages moved; a PDF and a chart the script made; an upload; a file outside both folders.
fs.writeFileSync(path.join(dated, '02-Dec.html'), '<p>2</p>');
fs.writeFileSync(path.join(dated, '03-Dec.html'), '<p>3</p>');
fs.writeFileSync(path.join(dated, 'chart.png'), 'png');
fs.writeFileSync(path.join(cwd, 'report.pdf'), '%PDF');
fs.writeFileSync(path.join(cwd, '.ccc', 'uploads', 'sent-by-owner.png'), 'png');
const outside = path.join(tmp, 'elsewhere.html'); fs.writeFileSync(outside, 'x');
// Made by a script the agent wrote (it names auto.html); and one by a script it didn't write (never named).
fs.writeFileSync(path.join(cwd, 'auto.html'), '<p>auto</p>');
fs.writeFileSync(path.join(cwd, 'unnamed.html'), '<p>?</p>');
const notes = path.join(work, 'shared', 'plan.md'); fs.mkdirSync(path.dirname(notes)); fs.writeFileSync(notes, '# plan');

const rec = (type: string, content: unknown, ts = new Date(t0).toISOString()) => JSON.stringify({ type, timestamp: ts, message: { role: type, content } });
const tool = (name: string, input: unknown) => rec('assistant', [{ type: 'tool_use', id: name, name, input }]);
const lines = [
  rec('user', 'make the brief'),
  tool('Write', { file_path: path.join(briefs, '02-Dec.html'), content: '<p>2</p>' }),
  tool('Bash', { command: `cd ${briefs} && python3 - <<'EOF'\nopen('03-Dec.html','w').write(build())\nEOF` }),
  tool('Bash', { command: `cd ${briefs} && mkdir -p 2026/December && mv *.html 2026/December/` }),
  tool('Bash', { command: `python3 render.py --out ${path.join(cwd, 'report.pdf')}` }),
  tool('Write', { file_path: path.join(cwd, 'gen.py'), content: "open('auto.html', 'w').write(page())" }),
  tool('Bash', { command: `cat ${old} && cat ${path.join(cwd, 'readme-old.html')} && python3 ${path.join(cwd, 'gen.py')} && python3 other.py` }),
  rec('assistant', [{ type: 'text', text: `Done: the plan is in ${notes}, and ${outside} too. I also saw ${path.join(cwd, '.ccc/uploads/sent-by-owner.png')}.` }]),
];
const transcript = path.join(tmp, 's.jsonl');
fs.writeFileSync(transcript, lines.join('\n') + '\n');

test('lists what the session made, where it is now; not uploads, files outside, ones it only read or mentioned, or ones it never named', () => {
  const list = localArtifacts(transcript, cwd, work);
  const got = Object.fromEntries(list.map((a) => [path.relative(tmp, a.path), a.kind]));
  assert.deepEqual(got, {
    'work/brief/briefs/2026/December/02-Dec.html': 'html',
    'work/brief/briefs/2026/December/03-Dec.html': 'html',
    'work/brief/auto.html': 'html',
    'work/brief/report.pdf': 'pdf',
  });
});

test('no transcript: nothing', () => {
  assert.deepEqual(localArtifacts(null, cwd, work), []);
  assert.deepEqual(localArtifacts(path.join(tmp, 'none.jsonl'), cwd, work), []);
});

test('an agent working in a home folder: nothing from dot-folders, .claude or secrets', () => {
  const h = path.join(tmp, 'home');
  const mk = (rel: string, body = 'x') => { const f = path.join(h, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); return f; };
  const secrets = mk('.config/ccc/secrets.json', '{"token":"t"}'), key = mk('.ssh/id_ed25519', 'KEY');
  const cfgNotes = mk('.config/ccc/notes.md'), sshPic = mk('.ssh/qr.png'), env = mk('.env.md'), dotPage = mk('.hidden.html');
  const written = mk('.claude/plans/plan.md', '# plan'), dotWritten = mk('notes-dir/.drafts/page.html'), envWritten = mk('proj/.env.local.md'), keyPage = mk('proj/secrets.html'), idPng = mk('proj/id_rsa.png');
  const ok = mk('proj/report.html'), scanned = mk('proj/out/chart.png');
  const lines = [
    rec('user', 'hi'),
    rec('assistant', [{ type: 'text', text: `Your token is in ~/.config/ccc/secrets.json and your key is ~/.ssh/id_ed25519; also ${secrets}, ${key}, ${cfgNotes}, ${sshPic}, ${env}, ${dotPage}, ${keyPage} and ${idPng}.` }]),
    tool('Bash', { command: `cat ${secrets} && ls ${path.join(h, '.ssh')} && cp x ${sshPic} && cd ${path.join(h, '.config/ccc')} && ls notes.md` }),
    tool('Write', { file_path: written, content: '# plan' }),
    tool('Write', { file_path: dotWritten, content: '<p>' }),
    tool('Write', { file_path: envWritten, content: 'A=1' }),
    tool('Write', { file_path: keyPage, content: '<p>' }),
    tool('Bash', { command: `cd ${path.join(h, 'proj')} && python3 make.py > report.html && ls out` }),
  ];
  const t = path.join(tmp, 'home.jsonl');
  fs.writeFileSync(t, lines.join('\n') + '\n');
  const got = localArtifacts(t, h, path.join(tmp, 'nowork')).map((a) => path.relative(h, a.path)).sort();
  // proj/out/chart.png was only listed by `ls out`: a folder it looked at, not one it wrote into.
  assert.deepEqual(got, ['notes-dir/.drafts/page.html', 'proj/report.html']); // a dot-folder page it wrote itself is listed; .claude (Claude's memory and settings) isn't an artifact, even written
  for (const f of [secrets, key, cfgNotes, sshPic, env, dotPage, envWritten, keyPage, idPng]) assert.ok(!got.includes(path.relative(h, f)), f);
  void ok; void scanned;
});

test('the owner\'s case: made at the top, then moved into a dated folder named only as a folder', () => {
  const c = path.join(tmp, 'owner'); fs.mkdirSync(path.join(c, 'briefs', '2026', 'December'), { recursive: true });
  fs.writeFileSync(path.join(c, 'briefs', '2026', 'December', 'brief.html'), '<h1>Brief</h1>');
  const t = path.join(tmp, 'owner.jsonl');
  fs.writeFileSync(t, [rec('user', 'brief'), tool('Bash', { command: `python3 -c "open('brief.html','w').write('<h1>Brief</h1>')" && mkdir -p briefs/2026/December && mv brief.html briefs/2026/December/` })].join('\n') + '\n');
  assert.deepEqual(localArtifacts(t, c, path.join(tmp, 'nowork')).map((a) => path.relative(c, a.path)), ['briefs/2026/December/brief.html']);
});

test('a home-folder agent never lists another agent\'s files, even ones it mentions or whose folder it visits', () => {
  const h = path.join(tmp, 'h2'), x = path.join(h, 'work', 'x'), notes = path.join(h, 'notes');
  fs.mkdirSync(x, { recursive: true }); fs.mkdirSync(notes, { recursive: true });
  // The other agent (folder ~/work/x) writes pages all through this agent's session.
  for (const n of ['a.html', 'b.md', 'shot.png']) fs.writeFileSync(path.join(x, n), 'theirs');
  fs.writeFileSync(path.join(h, 'work', 'loose.html'), 'someone else\'s, in no agent\'s folder');
  fs.writeFileSync(path.join(notes, 'today.md'), 'mine');
  fs.writeFileSync(path.join(notes, 'chart.png'), 'mine, made by the script');
  fs.writeFileSync(path.join(x, 'for-x.html'), 'mine, written into x');
  const t = path.join(tmp, 'h2.jsonl');
  fs.writeFileSync(t, [
    rec('user', 'hi'),
    tool('Bash', { command: `cd ${x} && ls && cat a.html && cd ${h}` }),
    rec('assistant', [{ type: 'text', text: `I looked at ${path.join(x, 'a.html')} and ${path.join(x, 'b.md')}.` }]),
    tool('Bash', { command: `python3 plot.py > ${path.join(notes, 'today.md')}` }),
    tool('Write', { file_path: path.join(x, 'for-x.html'), content: 'mine' }),
  ].join('\n') + '\n');
  const got = localArtifacts(t, h, path.join(tmp, 'nowork-h2'), [x, h]).map((a) => path.relative(h, a.path)).sort();
  assert.deepEqual(got, ['notes/today.md', 'work/x/for-x.html']);
});

test('CCC-Tester\'s case: another agent\'s files in a shared folder, before and after this one wrote there, and one it only listed', async () => {
  const r = path.join(tmp, 'r'), shared = path.join(r, 'shared'), px = path.join(r, 'projects', 'x');
  fs.mkdirSync(shared, { recursive: true }); fs.mkdirSync(px, { recursive: true });
  const start = Date.now();
  fs.writeFileSync(path.join(shared, 'b-shared.html'), 'B, before A');
  fs.writeFileSync(path.join(px, 'b-proj.html'), 'B');
  fs.writeFileSync(path.join(shared, 'a-shared.html'), 'A');
  fs.writeFileSync(path.join(shared, 'b-late.html'), 'B, after A');
  const at = (ms: number) => new Date(start + ms).toISOString();
  const t = path.join(tmp, 'r.jsonl');
  fs.writeFileSync(t, [
    rec('user', 'hi', at(0)),
    tool('Write', { file_path: path.join(shared, 'a-shared.html'), content: 'A' }),
    tool('Bash', { command: `cd ${r} && ls projects/x shared && cat shared/b-shared.html` }),
    rec('assistant', [{ type: 'text', text: `See ${path.join(px, 'b-proj.html')} and ${path.join(shared, 'b-late.html')}.` }], at(1000)),
  ].join('\n') + '\n');
  assert.deepEqual(localArtifacts(t, r, path.join(tmp, 'nowork-r'), [r, path.join(r, 'work', 'b')]).map((a) => path.relative(r, a.path)), ['shared/a-shared.html']);
});

test('a heredoc for cat is content: the files it names are not made; one for python is a script', () => {
  const h = path.join(tmp, 'hd'); fs.mkdirSync(path.join(h, 'apex'), { recursive: true });
  for (const n of ['apex/README.md', 'apex/CLAUDE.md', 'out.html']) fs.writeFileSync(path.join(h, n), 'x');
  const t = path.join(tmp, 'hd.jsonl');
  fs.writeFileSync(t, [rec('user', 'hi'),
    tool('Bash', { command: `cd ${h} && cat > apex/CLAUDE.md <<'EOF'\nSee README.md in apex/README.md\nEOF\npython3 - <<'EOF'\nopen('out.html','w').write('x')\nEOF` }),
  ].join('\n') + '\n');
  assert.deepEqual(localArtifacts(t, h, path.join(tmp, 'nowork-hd')).map((a) => path.relative(h, a.path)).sort(), ['apex/CLAUDE.md', 'out.html']);
});

test('a video it recorded is listed as a video', () => {
  const c = path.join(tmp, 'vid'); fs.mkdirSync(c, { recursive: true });
  const t = path.join(tmp, 'vid.jsonl');
  fs.writeFileSync(t, tool('Bash', { command: `ffmpeg -i frames.txt -o demo.mp4` }) + '\n');
  fs.writeFileSync(path.join(c, 'demo.mp4'), 'x');
  assert.deepEqual(localArtifacts(t, c, path.join(tmp, 'nowork')).map((a) => [a.title, a.kind]), [['demo.mp4', 'video']]);
});
