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
