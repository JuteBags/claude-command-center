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
const notes = path.join(work, 'shared', 'plan.md'); fs.mkdirSync(path.dirname(notes)); fs.writeFileSync(notes, '# plan');

const rec = (type: string, content: unknown, ts = new Date(t0).toISOString()) => JSON.stringify({ type, timestamp: ts, message: { role: type, content } });
const tool = (name: string, input: unknown) => rec('assistant', [{ type: 'tool_use', id: name, name, input }]);
const lines = [
  rec('user', 'make the brief'),
  tool('Write', { file_path: path.join(briefs, '02-Dec.html'), content: '<p>2</p>' }),
  tool('Bash', { command: `cd ${briefs} && python3 - <<'EOF'\nopen('03-Dec.html','w').write(build())\nEOF` }),
  tool('Bash', { command: `cd ${briefs} && mkdir -p 2026/December && mv *.html 2026/December/` }),
  tool('Bash', { command: `python3 render.py --out ${path.join(cwd, 'report.pdf')}` }),
  rec('assistant', [{ type: 'text', text: `Done: the plan is in ${notes}, and ${outside} too. I also saw ${path.join(cwd, '.ccc/uploads/sent-by-owner.png')}.` }]),
];
const transcript = path.join(tmp, 's.jsonl');
fs.writeFileSync(transcript, lines.join('\n') + '\n');

test('lists what the session made, where it is now; not uploads, files outside, or older files', () => {
  const list = localArtifacts(transcript, cwd, work);
  const got = Object.fromEntries(list.map((a) => [path.relative(tmp, a.path), a.kind]));
  assert.deepEqual(got, {
    'work/brief/briefs/2026/December/02-Dec.html': 'html',
    'work/brief/briefs/2026/December/03-Dec.html': 'html',
    'work/brief/briefs/2026/December/chart.png': 'image',
    'work/brief/report.pdf': 'pdf',
    'work/shared/plan.md': 'md',
  });
});

test('no transcript: nothing', () => {
  assert.deepEqual(localArtifacts(null, cwd, work), []);
  assert.deepEqual(localArtifacts(path.join(tmp, 'none.jsonl'), cwd, work), []);
});
