import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Every agent learns the MDX colour tags from the default prompt; a config.json that only holds an older default
// (written on first run) gets the new one, and a prompt the owner wrote is kept.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ccc-config-test-'));
process.env.CCC_HOME = home;
const { loadConfig, DEFAULT_PROMPT, saveConfigKey, cleanHostLabel, AWAY_CHOICES, awayMessage } = await import('../config.ts');
after(() => fs.rmSync(home, { recursive: true, force: true }));
const write = (c: object) => fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify(c));
const OLD = 'You are being supervised from a phone through Claude Command Center. Write your final answer to the user in Markdown: short headings, lists and tables where they help. To show an image (a chart, screenshot or plot you made or found), embed it with its absolute path, like ![caption](/absolute/path/to/image.png), so it shows inline without the user opening files.';

test('the default prompt names the colour tags', () => {
  for (const t of ['<Ok>', '<Warn>', '<Bad>', '<Asleep>', '<Live>', '<Decide>']) assert.ok(DEFAULT_PROMPT.includes(t), t);
  assert.ok(DEFAULT_PROMPT.startsWith(OLD.slice(0, -1)));
});
test('a config.json holding the old default word for word gets the new one', () => {
  write({ appendSystemPrompt: OLD });
  assert.equal(loadConfig().appendSystemPrompt, DEFAULT_PROMPT);
});
test('no prompt in config.json: the default', () => {
  write({ port: 7799 });
  assert.equal(loadConfig().appendSystemPrompt, DEFAULT_PROMPT);
});
test('a prompt the owner wrote is kept, even an empty one', () => {
  write({ appendSystemPrompt: 'Be brief.' });
  assert.equal(loadConfig().appendSystemPrompt, 'Be brief.');
  write({ appendSystemPrompt: '' });
  assert.equal(loadConfig().appendSystemPrompt, '');
});

// #45: the box's short name is saved by changing that one key of config.json, never the merged config.
test('saveConfigKey changes one key and keeps the file as written (no defaults, no env overrides)', () => {
  const file = path.join(home, 'config.json');
  fs.writeFileSync(file, JSON.stringify({ port: 7799, appendSystemPrompt: OLD, custom: { a: 1 } }));
  process.env.CCC_PORT = '7123';
  try {
    saveConfigKey('hostLabel', 'gpu-box');
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.deepEqual(raw, { port: 7799, appendSystemPrompt: OLD, custom: { a: 1 }, hostLabel: 'gpu-box' });
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.equal(loadConfig().hostLabel, 'gpu-box');
    saveConfigKey('hostLabel', undefined);
    assert.ok(!('hostLabel' in JSON.parse(fs.readFileSync(file, 'utf8'))), 'empty: the key goes, the default applies');
    assert.equal(loadConfig().hostLabel, os.hostname());
  } finally { delete process.env.CCC_PORT; }
  fs.writeFileSync(file, '{ not json');
  assert.throws(() => saveConfigKey('hostLabel', 'x'));
  assert.equal(fs.readFileSync(file, 'utf8'), '{ not json', 'a file that does not parse is left alone');
  assert.deepEqual(fs.readdirSync(home).filter((f) => f.endsWith('.tmp')), []);
});
test('cleanHostLabel: trimmed, no control characters, at most 32', () => {
  assert.equal(cleanHostLabel('  gpu-box \n'), 'gpu-box');
  assert.equal(cleanHostLabel('a\u0007b'), 'ab');
  assert.equal(cleanHostLabel('x'.repeat(50)).length, 32);
  assert.equal(cleanHostLabel(null), '');
});

// Away mode: off unless set to one of the offered choices; the agent is told to carry on without the owner.
test('awayAfterMin: 0 by default, only 2, 4 or 10 otherwise', () => {
  const file = path.join(home, 'config.json');
  fs.writeFileSync(file, JSON.stringify({}));
  assert.equal(loadConfig().awayAfterMin, 0);
  for (const v of [2, 4, 10]) { fs.writeFileSync(file, JSON.stringify({ awayAfterMin: v })); assert.equal(loadConfig().awayAfterMin, v); }
  for (const v of [3, -1, '4', null, 1e9]) { fs.writeFileSync(file, JSON.stringify({ awayAfterMin: v })); assert.equal(loadConfig().awayAfterMin, 0, String(v)); }
  assert.deepEqual(AWAY_CHOICES, [0, 2, 4, 10]);
  assert.match(awayMessage(4), /away and didn't answer in 4 min.*doesn't need his approval/);
});
