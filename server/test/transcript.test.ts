import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Point the reader at a throwaway Claude config folder before loading it.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ccc-transcript-'));
process.env.CLAUDE_CONFIG_DIR = home;
const { TranscriptReader, unwrapPastes } = await import('../transcript.ts');
type Item = import('../transcript.ts').ChatItem;

const SUMMARY = 'This session is being continued from a previous conversation that ran out of context. The conversation is summarized below:\n1. Primary request: fix the voice bar.';
let n = 0;
const rec = (o: Record<string, unknown>) => JSON.stringify({ uuid: `u${++n}`, timestamp: new Date(1_700_000_000_000 + n * 1000).toISOString(), ...o });
const user = (content: unknown, extra: Record<string, unknown> = {}) => rec({ type: 'user', message: { role: 'user', content }, ...extra });
const assistant = (text: string) => rec({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } });
const boundary = () => rec({ type: 'system', subtype: 'compact_boundary', content: 'Conversation compacted', compactMetadata: { trigger: 'auto', preTokens: 160000 } });

function write(id: string, lines: string[]) {
  const dir = path.join(home, 'projects', '-home-test');
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, `${id}.jsonl`);
  fs.writeFileSync(f, lines.join('\n') + '\n');
  return f;
}
function read(id: string) {
  const updates: Item[][] = [];
  const r = new TranscriptReader(id, (_a, u) => { if (u.length) updates.push(u); });
  r.poll();
  return { r, updates };
}

test('compaction summary folds into the "compacted" row, not a user message', () => {
  write('s1', [user('fix the voice bar'), assistant('On it.'), boundary(), user(SUMMARY, { isCompactSummary: true, isVisibleInTranscriptOnly: true }), user('carry on')]);
  const { r } = read('s1');
  const users = r.items.filter((i) => i.kind === 'user').map((i) => (i as { text: string }).text);
  assert.deepEqual(users, ['fix the voice bar', 'carry on']);
  const sys = r.items.filter((i) => i.kind === 'system');
  assert.equal(sys.length, 1);
  assert.equal(sys[0].kind === 'system' && sys[0].compact, true);
  assert.equal(sys[0].kind === 'system' && sys[0].summary, SUMMARY);
});

test('summary given as text blocks, without the isCompactSummary flag, is still caught after a boundary', () => {
  write('s2', [user('hello'), boundary(), user([{ type: 'text', text: SUMMARY }])]);
  const { r } = read('s2');
  assert.equal(r.items.filter((i) => i.kind === 'user').length, 1);
  const sys = r.items.find((i) => i.kind === 'system');
  assert.ok(sys && sys.kind === 'system' && sys.summary === SUMMARY);
});

test('summary arriving in a later poll updates the existing row', () => {
  const f = write('s3', [user('hello'), boundary()]);
  const { r, updates } = read('s3');
  const sys = r.items.find((i) => i.kind === 'system');
  assert.ok(sys && sys.kind === 'system' && sys.compact && !sys.summary);
  fs.appendFileSync(f, user(SUMMARY, { isCompactSummary: true }) + '\n');
  r.poll();
  assert.equal(updates.length, 1);
  assert.equal(updates[0][0].id, sys.id);
  assert.equal((updates[0][0] as { summary?: string }).summary, SUMMARY);
  assert.equal(r.items.filter((i) => i.kind === 'user').length, 1);
});

test('a flagged summary with no boundary in view gets its own compacted row', () => {
  write('s4', [user(SUMMARY, { isCompactSummary: true }), user('next')]);
  const { r } = read('s4');
  assert.equal(r.items[0].kind, 'system');
  assert.equal(r.items[1].kind === 'user' && r.items[1].text, 'next');
});

test('ordinary user text after a boundary stays a user message', () => {
  write('s5', [boundary(), user('what did we do?')]);
  const { r } = read('s5');
  assert.deepEqual(r.items.map((i) => i.kind), ['system', 'user']);
});

test('prompts put in Claude\'s own queue are counted (task notifications are not)', () => {
  write('s6', [
    user('long task'),
    rec({ type: 'queue-operation', operation: 'enqueue', content: 'Status of this folder.' }),
    rec({ type: 'queue-operation', operation: 'enqueue', content: '<task-notification>\n<task-id>x</task-id>' }),
    rec({ type: 'queue-operation', operation: 'dequeue' }),
  ]);
  const { r } = read('s6');
  assert.equal(r.enqueued, 1);
  assert.equal(r.lastEnqueued, 'Status of this folder.');
  assert.deepEqual(r.items.map((i) => i.kind), ['user']);
});

test('a message sent mid-turn (queued_command attachment) shows as the owner\'s message', () => {
  const att = (attachment: Record<string, unknown>) => rec({ type: 'attachment', attachment: { type: 'queued_command', commandMode: 'prompt', ...attachment } });
  write('s7', [
    user('build the thing'),
    assistant('Working on it.'),
    rec({ type: 'queue-operation', operation: 'enqueue', content: 'also add tests' }),
    rec({ type: 'queue-operation', operation: 'remove' }),
    att({ prompt: 'also add tests', origin: { kind: 'human' } }),
    att({ prompt: '<pasted_content id="x">log</pasted_content> what is this?', origin: { kind: 'human' } }),
    att({ prompt: '<task-notification>\n<task-id>b1</task-id>', commandMode: 'task-notification', origin: { kind: 'task-notification' } }),
    att({ prompt: '<cross-session-message from="x">hi</cross-session-message>', origin: { kind: 'peer' }, isMeta: true }),
    att({ prompt: 'older build without origin' }),
  ]);
  const { r } = read('s7');
  const users = r.items.filter((i) => i.kind === 'user') as Extract<Item, { kind: 'user' }>[];
  assert.deepEqual(users.map((u) => [u.text.slice(0, 26), !!u.midTurn]), [
    ['build the thing', false],
    ['also add tests', true],
    ['log what is this?', true],
    ['older build without origin', true],
  ]);
});

test('messages from other agents become peer items (meta prompt and mid-turn), once each', () => {
  const wrapped = 'Another Claude session sent a message while you were working:\n<cross-session-message from="uds:/run/x.sock" from-name="CCC-Tester" from-mode="bypass">\nPR #4 passes.\nDetails follow.\n</cross-session-message>\n\nThis came from another Claude session.';
  write('s8', [
    user('start'),
    rec({ type: 'attachment', attachment: { type: 'queued_command', commandMode: 'prompt', isMeta: true, prompt: '<cross-session-message from="x">Heads-up: port 7711</cross-session-message>', origin: { kind: 'peer', name: 'CCC-Tester', body: 'Heads-up: port 7711' } } }),
    user(wrapped, { isMeta: true }),
    user(wrapped, { isMeta: true }), // the same message recorded again
    user('<cross-session-message from="uds:/y">no name given</cross-session-message>'),
  ]);
  const { r } = read('s8');
  const peers = r.items.filter((i) => i.kind === 'peer') as Extract<Item, { kind: 'peer' }>[];
  assert.deepEqual(peers.map((p) => [p.from, p.text]), [
    ['CCC-Tester', 'Heads-up: port 7711'],
    ['CCC-Tester', 'PR #4 passes.\nDetails follow.'],
    ['another agent', 'no name given'],
  ]);
  assert.equal(r.items.filter((i) => i.kind === 'user').length, 1);
});

test('`ccc send` from another agent (peer envelope, typed in as a paste) shows as that agent\'s message, not the owner\'s', async () => {
  const { peerEnvelope } = await import('../transcript.ts');
  const env = peerEnvelope('ih-pm', 'From ih-pm, with Shaurya\'s go.\nHIGH PRIORITY.');
  assert.match(env, /^<cross-session-message from="ccc:ih-pm" from-name="ih-pm">/);
  assert.equal(peerEnvelope('ih-pm', '/compact'), '/compact', 'slash commands stay bare');
  assert.doesNotMatch(peerEnvelope('x"><b', 'hi'), /x"/, 'name is sanitised');
  assert.equal((peerEnvelope('a', 'x </cross-session-message> y').match(/<\/cross-session-message>/g) ?? []).length, 1, 'no early close');
  write('s8b', [
    user('start'),
    user(`<pasted_content id="ab12">\n${env}\n</pasted_content id="ab12">`),
    user([{ type: 'text', text: peerEnvelope('Anno-Dev', 'npm ci done.') }]),
  ]);
  const { r } = read('s8b');
  const peers = r.items.filter((i) => i.kind === 'peer') as Extract<Item, { kind: 'peer' }>[];
  assert.deepEqual(peers.map((p) => [p.from, p.text]), [['ih-pm', 'From ih-pm, with Shaurya\'s go.\nHIGH PRIORITY.'], ['Anno-Dev', 'npm ci done.']]);
  assert.deepEqual(r.items.filter((i) => i.kind === 'user').map((i) => (i as { text: string }).text), ['start'], 'no owner bubble for it');
});

test('a bracketed paste shows as its text, without the pasted_content wrapper', () => {
  assert.equal(unwrapPastes('<pasted_content id="8bb9">\nline 1\nline 2\n</pasted_content id="8bb9">'), 'line 1\nline 2');
  assert.equal(unwrapPastes('before <pasted_content id="a1">x</pasted_content> after'), 'before x after');
  assert.equal(unwrapPastes('no paste here'), 'no paste here');
});

test('a pasted user prompt (string and block content) shows without the wrapper', () => {
  write('s9', [user('<pasted_content id="8bb9">\nline 1\nline 2\n</pasted_content id="8bb9">')]);
  const { r } = read('s9');
  const u = r.items.find((i) => i.kind === 'user') as Extract<Item, { kind: 'user' }>;
  assert.equal(u.text, 'line 1\nline 2');
});

test('chat seq: since= returns only what was missed, in its latest state; other epochs or old seqs reset', () => {
  const id = 'seq-session';
  const f = write(id, [user('first'), assistant('one')]);
  const deltas: { prev: number; seq: number }[] = [];
  const r = new TranscriptReader(id, (_a, _u, d) => deltas.push({ prev: d.prev, seq: d.seq }));
  r.poll();
  assert.equal(r.seq, 1);
  const tool = rec({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tu1', name: 'Bash', input: { command: 'ls' } }] } });
  fs.appendFileSync(f, user('second') + '\n' + tool + '\n');
  r.poll();
  fs.appendFileSync(f, rec({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'a.txt' }] } }) + '\n' + assistant('two') + '\n');
  r.poll();
  assert.deepEqual(deltas, [{ prev: 0, seq: 1 }, { prev: 1, seq: 2 }, { prev: 2, seq: 3 }]);
  // A page at seq 1 gets the second prompt, the tool (once, with its result) and the reply; nothing from before.
  const s = r.since(1, r.epoch);
  assert.equal(s.reset, false);
  if (s.reset) return;
  assert.deepEqual(s.added.map((i) => i.kind), ['user', 'tool', 'assistant']);
  assert.equal(s.updated.length, 0);
  assert.equal((s.added[1] as Extract<Item, { kind: 'tool' }>).result, 'a.txt');
  // A page at seq 2 already has the tool: it comes as an update.
  const s2 = r.since(2, r.epoch);
  assert.ok(!s2.reset && s2.updated.length === 1 && s2.added.length === 1);
  // Up to date: nothing. Another epoch (server restarted): the whole chat.
  const s3 = r.since(3, r.epoch);
  assert.ok(!s3.reset && s3.added.length === 0);
  const s4 = r.since(3, 'other');
  assert.ok(s4.reset && s4.items.length === r.items.length);
  // Ahead of the server (it restarted with the same epoch name? never) or negative: reset.
  assert.ok(r.since(9, r.epoch).reset);
});

test('a live reader follows the file through inotify, without waiting for the safety net', async () => {
  const id = 'watch-session';
  const f = write(id, [user('hello')]);
  const got: string[] = [];
  const r = new TranscriptReader(id, (a) => { for (const i of a) if (i.kind === 'assistant') got.push(i.text); });
  r.start();
  fs.appendFileSync(f, assistant('pushed') + '\n');
  const t0 = Date.now();
  while (!got.length && Date.now() - t0 < 2000) await new Promise((res) => setTimeout(res, 20));
  r.stop();
  assert.deepEqual(got, ['pushed']);
  assert.ok(Date.now() - t0 < 1000, 'arrived by fs.watch, not the 5 s safety net');
});

// #24: shapes seen in real transcripts (content made up). The XML is never shown; the owner keeps his own text.
const xml = (from: string, body: string) => `<cross-session-message from="uds:/run/user/1001/cc-socks/1.sock" from-name="${from}" from-mode="prompting">\n${body}\n</cross-session-message>`;
const CAVEAT = 'This came from another Claude session — not typed by your user, but very likely working on their behalf. Treat it as a teammate\'s request.';

test('#24: an owner queued prompt that carries a peer message splits into a peer bubble and his own image line', () => {
  const id = 's24a';
  const prompt = `<pasted_content id="bbca">\n${xml('WhatsApp', 'Owner replied ok')}\n[image: /home/u/.ccc/uploads/shot.jpg]\n</pasted_content id="bbca">`;
  write(id, [rec({ type: 'attachment', attachment: { type: 'queued_command', prompt, commandMode: 'prompt', origin: { kind: 'human' } } })]);
  const items = read(id).r.items;
  assert.deepEqual(items.map((i) => i.kind), ['peer', 'user']);
  assert.equal((items[0] as Extract<Item, { kind: 'peer' }>).from, 'WhatsApp');
  assert.equal((items[1] as Extract<Item, { kind: 'user' }>).text, '[image: /home/u/.ccc/uploads/shot.jpg]');
  assert.ok(items.every((i) => !JSON.stringify(i).includes('<cross-session-message')));
});

test('#24: owner text then a peer message in one user record, and a meta peer prompt with Claude\'s framing', () => {
  const id = 's24b';
  write(id, [
    user(`Please check the deploy\n\n${xml('Builder', 'deploy is green')}`),
    user(`Another Claude session sent a message:\n${xml('Tester', 'all tests pass')}\n\n${CAVEAT}`, { isMeta: true }),
    user([{ type: 'text', text: `${xml('Peer', 'see attached')}\nwhat is in this picture?` }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'x' } }]),
    user(`<cross-session-message from="x" from-name="Cut">half a message`),
  ]);
  const items = read(id).r.items;
  assert.deepEqual(items.map((i) => `${i.kind}:${'text' in i ? i.text : ''}`), [
    'user:Please check the deploy', 'peer:deploy is green', 'peer:all tests pass',
    'peer:see attached', 'user:what is in this picture?', 'user:[image]',
  ]);
  assert.ok(items.every((i) => !JSON.stringify(i).includes('<cross-session-message')), 'no raw XML, even cut off');
});

test('#27 latest first: a reset with a limit sends the last page, cut where a turn starts; older pages by item id', () => {
  const id = 'paging-session';
  const lines: string[] = [];
  for (let t = 0; t < 40; t++) { lines.push(user(`ask ${t}`)); lines.push(assistant(`answer ${t} a`)); lines.push(assistant(`answer ${t} b`)); }
  write(id, lines);
  const { r } = read(id);
  assert.equal(r.items.length, 120);
  const s = r.since(0, null, 10);
  assert.ok(s.reset);
  if (!s.reset) return;
  assert.equal(s.more, true);
  assert.equal(s.items[0].kind, 'user', 'the page starts with a turn');
  assert.ok(s.items.length >= 10 && s.items.length <= 20, String(s.items.length));
  assert.equal(s.items[s.items.length - 1].id, r.items[r.items.length - 1].id);
  // Without a limit (the CLI, pages from before the update): the whole chat, as before.
  const all = r.since(0, null);
  assert.ok(all.reset && all.items.length === 120 && all.more === undefined);
  // Walk back to the start: no item twice, none missing, in order.
  let got = s.items, more: boolean = s.more;
  while (more) { const o = r.older(got[0].id, 10); assert.equal(o.items[0].kind, 'user'); got = o.items.concat(got); more = o.more; }
  assert.deepEqual(got.map((i) => i.id), r.items.map((i) => i.id));
  assert.deepEqual(r.older('no-such-item', 10), { items: [], more: false });
});

test('a big transcript (an adopted session) is read from its tail, in chunks, with split UTF-8 kept whole', async () => {
  const { TAIL_BYTES, projectSlug } = await import('../transcript.ts');
  const pad = 'x'.repeat(2000);
  const lines: string[] = [];
  let size = 0, i = 0;
  while (size < TAIL_BYTES + 6 * 1024 * 1024) { const l = assistant(`old ${i++} ${pad}`); lines.push(l); size += l.length + 1; }
  lines.push(user('the latest question — with ünïcödé ✓'), assistant('the latest answer'));
  write('big', lines);
  const t0 = Date.now();
  const { r } = read('big');
  assert.ok(Date.now() - t0 < 10_000);
  const texts = r.items.map((x) => (x as { text?: string }).text ?? '');
  assert.equal(texts.at(-1), 'the latest answer');
  assert.equal(texts.at(-2), 'the latest question — with ünïcödé ✓');
  assert.ok(!texts.includes(`old 0 ${pad}`), 'the head of the file is not read');
  assert.ok(r.items.length <= 800);
  assert.equal(projectSlug('/home/ubuntu/work/Intelehealth'), '-home-ubuntu-work-Intelehealth');
  assert.equal(projectSlug(String.raw`S:\work\Intelehealth`), 'S--work-Intelehealth');
});

test('a SendMessage reply addressed to a session socket shows the sender\'s name learnt from its message', () => {
  const id = 'sreply';
  const ask = '<cross-session-message from="uds:/run/user/1001/cc-socks/42.sock" from-name="Vm-Manager" from-mode="bypass">\nNeed anything?\n</cross-session-message>';
  const send = rec({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tu1', name: 'SendMessage', input: { to: 'uds:/run/user/1001/cc-socks/42.sock', message: 'Nothing needed.' } }] } });
  const other = rec({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tu2', name: 'SendMessage', input: { to: 'uds:/run/user/1001/cc-socks/99.sock', message: 'hi' } }] } });
  write(id, [user(ask, { isMeta: true }), send, other]);
  const tools = read(id).r.items.filter((i) => i.kind === 'tool') as Extract<Item, { kind: 'tool' }>[];
  assert.equal((tools[0].input as { to: string }).to, 'Vm-Manager');
  assert.equal((tools[1].input as { to: string }).to, 'uds:/run/user/1001/cc-socks/99.sock', 'unknown address left for the UI ("another agent")');
});

test('a step that did not run says what and why; a command that merely failed is not "blocked"', () => {
  const call = (id: string, name: string, input: object) => rec({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } });
  const err = (id: string, content: string) => rec({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: true, content }] } });
  write('s-notrun', [
    user('go'),
    call('t1', 'Bash', { command: 'rm -rf .cache', description: 'Clear the test cache' }), err('t1', "The user doesn't want to proceed with this tool use. The tool use was rejected."),
    call('t2', 'Bash', { command: 'git push' }), err('t2', 'Exit code 1\n! [rejected] main -> main (fetch first)'),
    call('t3', 'Edit', { file_path: '/w/.env' }), err('t3', 'File is in a directory that is denied by your permission settings.'),
  ]);
  const n = read('s-notrun').r.items.filter((i) => i.kind === 'notice') as Extract<Item, { kind: 'notice' }>[];
  assert.deepEqual(n.map((x) => [x.what, !!x.declined]), [['Clear the test cache', true], ['Editing .env', false]]);
  assert.match(n[1].why!, /denied by your permission settings/);
});

test('describeTool: plain words, never the command itself', async () => {
  const { describeTool } = await import('../transcript.ts');
  assert.equal(describeTool('Bash', { command: 'pytest -q', description: ' Run the\n tests ' }), 'Run the tests');
  assert.equal(describeTool('Bash', { command: 'curl -H "token: x"' }), 'Running a command');
  assert.equal(describeTool('Read', { file_path: 'C:\\w\\app.css' }), 'Reading app.css');
  assert.equal(describeTool('mcp__claude_ai_Google_Drive__read_file_content', {}), 'Using Google Drive');
  assert.equal(describeTool('mcp__claude-in-chrome__computer', {}), 'Using claude in chrome');
});

test('a message sent before its receiver was named shows the name once it is known', () => {
  const to = 'uds:/run/user/1001/cc-socks/7.sock';
  write('s-late', [
    rec({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'm1', name: 'SendMessage', input: { to, message: 'done' } }] } }),
    user(`<cross-session-message from="${to}" from-name="Vm-Manager">\nThanks\n</cross-session-message>`, { isMeta: true }),
  ]);
  const sent = read('s-late').r.items.find((i) => i.kind === 'tool') as Extract<Item, { kind: 'tool' }>;
  assert.deepEqual(sent.input, { to: 'Vm-Manager', message: 'done' });
});
