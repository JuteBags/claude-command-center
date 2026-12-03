// Screen-parser tests against synthetic fixtures shaped like Claude Code 2.1.x screens.
// When Claude Code changes its menus, add a fixture for the new version here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Screen, expandPastes } from '../screen.ts';

const dir = path.join(import.meta.dirname, 'fixtures');

async function load(name: string): Promise<Screen> {
  const text = fs.readFileSync(path.join(dir, name), 'utf8');
  const s = new Screen(140, 40);
  await s.write(text.replace(/\n/g, '\r\n'));
  return s;
}

test('trust dialog: options and cursor', async () => {
  const d = (await load('trust.txt')).dialog();
  assert.ok(d);
  assert.deepEqual(d.options.map((o) => o.label), ['No, exit', 'Yes, I trust this folder']);
  assert.equal(d.cursor, 0);
  assert.match(d.body.join(' '), /trust/);
});

test('MCP picker: checkboxes and the submit row', async () => {
  const d = (await load('mcp.txt')).dialog();
  assert.ok(d);
  assert.equal(d.multi, true);
  assert.deepEqual(d.options.map((o) => [o.label, o.checkbox, o.checked]), [
    ['AlphaMCP', true, false], ['BetaMCP', true, true], ['Enable selected', false, false],
  ]);
});

test('permission prompt: numbered options, footer followed by a labelled rule', async () => {
  const d = (await load('permission.txt')).dialog();
  assert.ok(d);
  assert.equal(d.title, 'Do you want to proceed?');
  assert.equal(d.options.length, 4);
  assert.equal(d.options[0].label, 'Yes');
  assert.equal(d.options[3].label, 'No');
});

test('idle prompt: ready, not busy, no dialog, footer lines', async () => {
  const s = await load('idle.txt');
  assert.equal(s.dialog(), null);
  assert.equal(s.ready(), true);
  assert.equal(s.busy(), false);
  assert.deepEqual(s.footer(), ['demo  Opus 5.5  ctx 7%', '⏸ manual mode on']);
});

test('menu-like text in the conversation is not a dialog', async () => {
  const s = await load('false-positive.txt');
  assert.equal(s.dialog(), null);
  assert.equal(s.ready(), true);
});

test('exit with background tasks: title, body, three choices', async () => {
  const d = (await load('exit-background.txt')).dialog();
  assert.ok(d);
  assert.equal(d.title, 'Background work is running');
  assert.match(d.body.join('\n'), /Sleep for 300 seconds/);
  assert.deepEqual(d.options.map((o) => o.label), ['Exit and stop tasks', 'Move to background and exit', 'Stay']);
});

test('resumed conversation: old prompts between rules are not the input box', async () => {
  const s = await load('resumed-loading.txt');
  assert.equal(s.ready(), false);
});

test('voice: recording shows REC and a level meter, and is not "ready" text', async () => {
  const s = await load('voice-recording.txt');
  assert.equal(s.recording(), true);
  assert.equal(s.transcribing(), false);
  assert.equal(s.dialog(), null);
});

test('voice: interim transcript while "Transcribing…" is up', async () => {
  const s = await load('voice-transcribing.txt');
  assert.equal(s.recording(), false);
  assert.equal(s.transcribing(), true);
  assert.equal(s.inputText(), 'Go to Git status on this folder.');
});

test('voice: a short transcript is left in the input box', async () => {
  const s = await load('voice-short.txt');
  assert.equal(s.recording(), false);
  assert.equal(s.transcribing(), false);
  assert.equal(s.inputText(), 'Hello there.');
});

test('auto-compact notice is a menu with three choices', async () => {
  const d = (await load('autocompact.txt')).dialog();
  assert.ok(d);
  assert.deepEqual(d.options.map((o) => o.label), ['Apply (all models)', 'Apply (Opus 5.5 only)', 'Keep 1M']);
  assert.match(d.body.join(' ') + d.title, /compact near 400k/);
});

test('a tall input box (long prompt put back after Stop) is still the ready input box', async () => {
  const s = await load('restored-input.txt');
  assert.equal(s.ready(), true);
  assert.equal(s.busy(), false);
  const t = s.inputText() ?? '';
  assert.match(t, /^Please also check the voice bar/);
  assert.match(t, /line 12 of the long prompt/);
});

test('dictation mid-turn: interim text from the input box only, meter stripped', async () => {
  const s = await load('dictating-busy.txt');
  assert.equal(s.ready(), true);
  assert.equal(s.recording(), true);
  assert.equal(s.dictationText(), 'Status of this folder.');
});

test("Claude's greyed queue hint is not dictated text", async () => {
  const s = await load('queued-hint.txt');
  assert.equal(s.inputText(), 'Press up to edit queued messages');
  assert.equal(s.dictationText(), '');
});

test('paste placeholders in a put-back draft get their real text back', () => {
  const twelve = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join('\n');
  const three = 'a\nb\nc';
  assert.equal(expandPastes('[Pasted text #5 +11 lines]', ['older', twelve]), twelve);
  assert.equal(expandPastes('[Pasted text #1 +2 lines] then [Pasted text #2 +11 lines]', [twelve, three]), `${three} then ${twelve}`);
  assert.equal(expandPastes('[Pasted text #3 +4 lines]', [twelve]), '[Pasted text #3 +4 lines]'); // unknown: left alone
  assert.equal(expandPastes('plain text', [twelve]), 'plain text');
  // Two placeholders with the same size: two different texts, in the order they were sent.
  const t2 = twelve.replace('line 1', 'other 1');
  assert.equal(expandPastes('[Pasted text #1 +11 lines]\n[Pasted text #2 +11 lines]', ['unrelated\n'.repeat(11) + 'x', twelve, t2]), `${twelve}\n${t2}`);
});

test('typedText reads the input box without Claude\'s dim ghost suggestion', async () => {
  const rule = '─'.repeat(60);
  const box = async (input: string) => {
    const s = new Screen(80, 12);
    await s.write(`some reply\r\n${rule}\r\n❯ ${input}\x1b[0m\r\n${rule}\r\n  status line`);
    return s.typedText();
  };
  assert.equal(await box('\x1b[2mList three fruits again'), ''); // ghost only: plain text would say otherwise
  assert.equal(await box('real words'), 'real words');
  assert.equal(await box('real \x1b[2mghost tail'), 'real');
  const s = new Screen(80, 12);
  await s.write('no input box here');
  assert.equal(s.typedText(), null);
});

test('hold-to-talk: "listening…" means recording even once words fill the box; "Transcribing…" does not', async () => {
  const s = await load('hold-listening.txt');
  assert.equal(s.recording(), true);
  assert.equal(s.dictationText(), 'Hello agent, please run the unit tests');
  const t = await load('hold-transcribing.txt');
  assert.equal(t.recording(), false);
  assert.equal(t.transcribing(), true);
});

test('#20: Claude Code\'s held cross-session message reads as a dialog with Deliver, Deny and Always deliver', () => {
  const lines = fs.readFileSync(new URL('./fixtures/held-message.txt', import.meta.url), 'utf8').split('\n');
  const d = new Screen(120, 40).dialog(lines);
  assert.ok(d && d.held);
  assert.equal(d.held.from, 'CCC-Dev');
  assert.equal(d.held.preview, 'Test peer note HELD22: please reply with the word ACK22.');
  assert.deepEqual(d.options.map((o) => o.label), ['Deny', 'Deliver', 'Always deliver']);
  assert.equal(d.cursor, 0);
  assert.equal(d.options[2].keys, '\x18a');
  // The held-notice lines above the dialog (earlier messages) are not the dialog.
  assert.equal(d.title, 'Held message from CCC-Dev');
});

test('#20: the "Always deliver held messages?" confirmation reads as a two-option menu', () => {
  const lines = fs.readFileSync(new URL('./fixtures/held-always.txt', import.meta.url), 'utf8').split('\n');
  const d = new Screen(120, 40).dialog(lines);
  assert.ok(d && !d.held);
  assert.equal(d.title, 'Always deliver held messages?');
  assert.deepEqual(d.options.map((o) => o.label), ['No, go back', 'Yes, in this session, from any program running as you on this computer']);
  assert.equal(d.cursor, 0);
  // With the cursor moved to Yes, the unmarked "No" row is still an option (not body text).
  const y = new Screen(120, 40).dialog(fs.readFileSync(new URL('./fixtures/held-always-yes.txt', import.meta.url), 'utf8').split('\n'));
  assert.ok(y && y.key === d.key && y.cursor === 1);
});

test('#20: a long held message: the quote bars and the "full body will be delivered" note are not part of the preview', () => {
  const d = new Screen(120, 40).dialog(fs.readFileSync(new URL('./fixtures/held-long.txt', import.meta.url), 'utf8').split('\n'));
  assert.ok(d?.held);
  assert.equal(d.held.preview, 'Build 412 is green on staging. Can you start the release notes draft whe…');
  assert.equal(d.held.shortened, true);
  assert.deepEqual(d.options.map((o) => o.label), ['Deny', 'Deliver', 'Always deliver']);
});

test('#26: Claude draws its voice state as a footer hint too ("listening…", "processing…" under the box)', async () => {
  const p = await load('hold-processing-footer.txt');
  assert.equal(p.transcribing(), true, '"processing…" under the box is Claude still writing the words down');
  assert.equal(p.recording(), false);
  const l = await load('hold-listening-footer.txt');
  assert.equal(l.recording(), true, '"listening…" under the box is recording');
  assert.equal(l.transcribing(), false);
  // A reply that merely says "processing…" above the box is not the voice state.
  const s = new Screen(140, 40);
  await s.write(['  I am processing… the files now.', '─'.repeat(100), '❯ ', '─'.repeat(100), '  Haiku 5.5'].join('\r\n'));
  assert.equal(s.transcribing(), false);
});

test('#26: where Claude draws its voice state (logged with each note)', async () => {
  assert.equal((await load('hold-transcribing.txt')).voiceDrawnAt(), 'above');
  assert.equal((await load('hold-processing-footer.txt')).voiceDrawnAt(), 'footer');
  assert.equal((await load('voice-short.txt')).voiceDrawnAt(), null);
});

test('a narrower screen crops what was drawn wider, as tmux does; it never re-wraps it (#41: the Terminal after a takeover)', async () => {
  const s = new Screen(120, 10);
  await s.write('hello\r\n' + '─'.repeat(120) + '\r\nprompt');
  s.resize(56, 10);
  const lines = s.lines();
  const rules = lines.filter((l) => l.includes('─'));
  assert.equal(rules.length, 1, `one rule line, not wrapped: ${JSON.stringify(lines)}`);
  assert.equal(rules[0], '─'.repeat(56));
  // A page attaching now replays the snapshot at 56 columns and sees the same.
  // Claude redraws its box at the new width: a full-width rule, then a status line.
  await s.write('\r\n' + '─'.repeat(56) + '\r\n  Haiku · ctx 8%');
  // A page attaching now replays the snapshot at 56 columns and sees exactly what the box has.
  const page = new Screen(56, 10);
  await page.write(s.snapshot());
  assert.deepEqual(page.lines(), s.lines());
  assert.ok(page.lines().includes('  Haiku · ctx 8%'));
});
