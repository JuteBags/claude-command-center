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
const t0 = Date.now() - 3600_000;
const old = path.join(briefs, 'old-notes.md');
fs.writeFileSync(old, 'from before'); fs.utimesSync(old, new Date(t0 - 86400_000), new Date(t0 - 86400_000));
// What is on disk now: both pages moved; a PDF and a chart the script made; an upload; a file outside both folders.
fs.writeFileSync(path.join(dated, '02-Dec.html'), '<p>2</p>');
fs.writeFileSync(path.join(dated, '03-Dec.html'), '<p>3</p>');
fs.writeFileSync(path.join(dated, 'chart.png'), 'png');
fs.writeFileSync(path.join(cwd, 'report.pdf'), '%PDF');
fs.writeFileSync(path.join(cwd, '.ccc', 'uploads', 'sent-by-owner.png'), 'png');
const outside = path.join(tmp, 'elsewhere.html'); fs.writeFileSync(outside, 'x');
// Read, not made: a page from before the session the agent only cat's. Made but never named: a script's ./auto.html.
const readOnly = path.join(cwd, 'readme-old.html'); fs.writeFileSync(readOnly, 'old'); fs.utimesSync(readOnly, new Date(t0 - 86400_000), new Date(t0 - 86400_000));
fs.writeFileSync(path.join(cwd, 'auto.html'), '<p>auto</p>');
const notes = path.join(work, 'shared', 'plan.md'); fs.mkdirSync(path.dirname(notes)); fs.writeFileSync(notes, '# plan');

const rec = (type: string, content: unknown, ts = new Date(t0).toISOString()) => JSON.stringify({ type, timestamp: ts, message: { role: type, content } });
const tool = (name: string, input: unknown) => rec('assistant', [{ type: 'tool_use', id: name, name, input }]);
const lines = [
  rec('user', 'make the brief'),
  tool('Write', { file_path: path.join(briefs, '02-Dec.html'), content: '<p>2</p>' }),
  tool('Bash', { command: `cd ${briefs} && python3 - <<'EOF'\nopen('03-Dec.html','w').write(build())\nEOF` }),
  tool('Bash', { command: `cd ${briefs} && mkdir -p 2026/December && mv *.html 2026/December/` }),
  tool('Bash', { command: `python3 render.py --out ${path.join(cwd, 'report.pdf')}` }),
  tool('Bash', { command: `cat ${old} && cat ${path.join(cwd, 'readme-old.html')} && python3 gen.py` }),
  rec('assistant', [{ type: 'text', text: `Done: the plan is in ${notes}, and ${outside} too. I also saw ${path.join(cwd, '.ccc/uploads/sent-by-owner.png')}.` }]),
];
const transcript = path.join(tmp, 's.jsonl');
fs.writeFileSync(transcript, lines.join('\n') + '\n');

test('lists what the session made, where it is now (a script\'s unnamed ./auto.html too); not uploads, files outside, or ones it only read', () => {
  const list = localArtifacts(transcript, cwd, work);
  const got = Object.fromEntries(list.map((a) => [path.relative(tmp, a.path), a.kind]));
  assert.deepEqual(got, {
    'work/brief/briefs/2026/December/02-Dec.html': 'html',
    'work/brief/briefs/2026/December/03-Dec.html': 'html',
    'work/brief/briefs/2026/December/chart.png': 'image',
    'work/brief/auto.html': 'html',
    'work/brief/report.pdf': 'pdf',
    'work/shared/plan.md': 'md',
  });
});

test('no transcript: nothing', () => {
  assert.deepEqual(localArtifacts(null, cwd, work), []);
  assert.deepEqual(localArtifacts(path.join(tmp, 'none.jsonl'), cwd, work), []);
});

test('an agent working in a home folder: nothing from dot-folders or secrets, unless it wrote that very page', () => {
  const h = path.join(tmp, 'home');
  const mk = (rel: string, body = 'x') => { const f = path.join(h, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); return f; };
  const secrets = mk('.config/ccc/secrets.json', '{"token":"t"}'), key = mk('.ssh/id_ed25519', 'KEY');
  const cfgNotes = mk('.config/ccc/notes.md'), sshPic = mk('.ssh/qr.png'), env = mk('.env.md'), dotPage = mk('.hidden.html');
  const written = mk('.claude/plans/plan.md', '# plan'), envWritten = mk('proj/.env.local.md'), keyPage = mk('proj/secrets.html'), idPng = mk('proj/id_rsa.png');
  const ok = mk('proj/report.html'), scanned = mk('proj/out/chart.png');
  const lines = [
    rec('user', 'hi'),
    rec('assistant', [{ type: 'text', text: `Your token is in ~/.config/ccc/secrets.json and your key is ~/.ssh/id_ed25519; also ${secrets}, ${key}, ${cfgNotes}, ${sshPic}, ${env}, ${dotPage}, ${keyPage} and ${idPng}.` }]),
    tool('Bash', { command: `cat ${secrets} && ls ${path.join(h, '.ssh')} && cp x ${sshPic} && cd ${path.join(h, '.config/ccc')} && ls notes.md` }),
    tool('Write', { file_path: written, content: '# plan' }),
    tool('Write', { file_path: envWritten, content: 'A=1' }),
    tool('Write', { file_path: keyPage, content: '<p>' }),
    tool('Bash', { command: `cd ${path.join(h, 'proj')} && python3 make.py > report.html && ls out` }),
  ];
  const t = path.join(tmp, 'home.jsonl');
  fs.writeFileSync(t, lines.join('\n') + '\n');
  const got = localArtifacts(t, h, path.join(tmp, 'nowork')).map((a) => path.relative(h, a.path)).sort();
  assert.deepEqual(got, ['.claude/plans/plan.md', 'proj/out/chart.png', 'proj/report.html']);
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
