import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { claudeSettings, loginError, setClaudeSetting, signInLink, ClaudeLogin } from '../claude.ts';
import { planLimits, projectDir, tally } from '../usage.ts';
import { SigninWatch } from '../signin.ts';

const OUT = "Opening browser to sign in…\nIf the browser didn't open, visit:\n\x1b]8;;https://claude.ai/oauth/authorize?a=1&state=x\x07https://claude.ai/oauth/authorize?a=1&state=x\x1b]8;;\x07\nPaste code here if prompted > ";
test('claude login: finds the link inside a terminal hyperlink, on Claude’s own sites only', () => {
  assert.equal(signInLink(OUT), 'https://claude.ai/oauth/authorize?a=1&state=x');
  for (const bad of ['https://claude.ai.evil.example/oauth/authorize?a=1', 'http://claude.ai/oauth/authorize?a=1', 'https://claude.ai/docs?a=1']) assert.equal(signInLink(bad), null, bad);
});
test('claude login: says why it failed', () => {
  assert.match(loginError(`${OUT}Couldn't log in: That code wasn't accepted. Sign in again.`), /^That code wasn't accepted/);
  assert.match(loginError(''), /new link/);
});
function inDir(f: (d: string) => void) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-')), was = process.env.CLAUDE_CONFIG_DIR; process.env.CLAUDE_CONFIG_DIR = d;
  try { f(d); } finally { if (was === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = was; fs.rmSync(d, { recursive: true }); }
}
test('claude settings: one key changes, everything else stays; rules can’t be changed here', () => inDir((d) => {
  const f = path.join(d, 'settings.json'), read = () => JSON.parse(fs.readFileSync(f, 'utf8'));
  fs.writeFileSync(f, JSON.stringify({ permissions: { deny: ['x'] }, hooks: {}, model: 'opus' }), { mode: 0o640 });
  assert.equal(setClaudeSetting('outputStyle', 'Explanatory').outputStyle, 'Explanatory');
  assert.deepEqual(read(), { permissions: { deny: ['x'] }, hooks: {}, model: 'opus', outputStyle: 'Explanatory' });
  assert.equal(fs.statSync(f).mode & 0o777, 0o640);
  setClaudeSetting('model', null); assert.equal('model' in read(), false);
  for (const [k, v] of [['permissions', {}], ['hooks', {}], ['env', {}], ['toString', 'x'], ['effortLevel', 'max'], ['cleanupPeriodDays', 0], ['language', 'x\ny'], ['alwaysThinkingEnabled', 'yes']] as const) assert.throws(() => setClaudeSetting(k, v), k);
  fs.writeFileSync(f, '{ broken'); assert.throws(() => setClaudeSetting('model', 'opus'), /mistake/); assert.equal(fs.readFileSync(f, 'utf8'), '{ broken');
}));
test('claude settings: a missing file is made, a linked one is written through', () => inDir((d) => {
  setClaudeSetting('language', 'Hindi'); assert.equal(claudeSettings().language, 'Hindi');
  fs.renameSync(path.join(d, 'settings.json'), path.join(d, 'real.json')); fs.symlinkSync('real.json', path.join(d, 'settings.json'));
  setClaudeSetting('language', null); assert.ok(fs.lstatSync(path.join(d, 'settings.json')).isSymbolicLink()); assert.equal(claudeSettings().language, null);
}));
test('sign-in: no login at all is signed out on Linux, unless a key is used', { skip: process.platform !== 'linux' }, () => inDir((d) => {
  const was = process.env.ANTHROPIC_API_KEY; delete process.env.ANTHROPIC_API_KEY;
  try {
    assert.equal(new SigninWatch().onFile().state, 'out');
    fs.writeFileSync(path.join(d, '.credentials.json'), '{ half'); assert.equal(new SigninWatch().onFile().state, 'unknown');
    fs.rmSync(path.join(d, '.credentials.json')); fs.writeFileSync(path.join(d, '.claude.json'), '{"primaryApiKey":"k"}'); assert.equal(new SigninWatch().onFile().state, 'unknown');
  } finally { if (was !== undefined) process.env.ANTHROPIC_API_KEY = was; }
}));
test('usage: plan limits from the new list, or the two old windows', () => {
  const r = planLimits({ limits: [{ kind: 'session', percent: 37, percent_precise: 36.9, resets_at: '2026-12-30T15:10:00Z' }, { kind: 'weekly_scoped', percent: 10, scope: { model: { display_name: 'Fable' } } }, { kind: 'x' }] });
  assert.deepEqual(r.limits.map((l) => [l.label, l.pct]), [['5 hours', 36.9], ['Fable, this week', 10]]);
  assert.deepEqual(planLimits({ five_hour: { utilization: 5 } }).limits.map((l) => l.pct), [5]); assert.deepEqual(planLimits(null), { limits: [], extra: null });
});
test('usage: tokens go to their agent, in the owner’s days', () => {
  const now = Date.parse('2026-12-30T12:00:00Z'), row = (o: object) => ({ at: now, dir: '-w-a', session: 's1', model: 'm', fresh: 10, output: 1, ...o });
  const agents = [{ id: 'A', name: 'a', session: 's1', dir: projectDir('/w/a') }, { id: 'B', name: 'b', session: 's2', dir: '-w' }, { id: 'C', name: 'c', session: 's3', dir: '-w' }];
  const r = tally([row({}), row({ session: 'older' }), row({ dir: '-w', session: 's2', fresh: 5 }), row({ dir: '-w', session: 'gone', fresh: 3 }), row({ at: now - 8 * 86400e3 }), row({ at: Date.parse('2026-12-29T19:00:00Z'), fresh: 7 })], agents, now, -330);
  assert.deepEqual(r.byAgent.map((x) => [x.id, x.tokens]), [['A', 27], ['B', 5], [null, 3]]);
  assert.equal(r.byDay.length, 7); assert.deepEqual(r.byDay.at(-1), { day: '2026-12-30', tokens: 35 }); // 19:00 UTC is the 30th in India
});

test('claude login: half a code is asked for again, on the same link; a refused one ends it', { skip: process.platform === 'win32' }, async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ccc-login-')), bin = path.join(d, 'claude');
  // A stand-in that answers as Claude 2.1 does.
  fs.writeFileSync(bin, `#!/bin/sh
echo "visit: https://claude.ai/oauth/authorize?x=1"; echo "Paste code here if prompted >"
while read c; do case "$c" in *#bad) echo "Couldn't log in: That code wasn't accepted." >&2; exit 1;; *#*) exit 0;; *) echo "That doesn't look like the full code. Copy all of it, including the # in the middle.";; esac; done
`, { mode: 0o755 });
  const l = new ClaudeLogin(bin);
  const until = async (phase: string) => { for (let i = 0; i < 200 && l.state.phase !== phase; i++) await new Promise((r) => setTimeout(r, 20)); assert.equal(l.state.phase, phase); };
  try {
    l.start('claudeai'); await until('code');
    const url = l.state.url;
    l.code('half-a-code'); assert.equal(l.state.phase, 'checking');
    await until('code'); assert.match(l.state.error!, /whole code/); assert.equal(l.state.url, url);
    l.code('another-half'); assert.equal(l.state.error, null); await until('code'); assert.match(l.state.error!, /whole code/);
    l.code('whole#bad'); await until('failed'); assert.match(l.state.error!, /wasn't accepted/);
    l.start('claudeai'); await until('code'); l.code('whole#good'); await until('done');
  } finally { l.cancel(); fs.rmSync(d, { recursive: true, force: true }); }
});
