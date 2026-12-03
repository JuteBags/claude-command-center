import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Every agent learns the MDX colour tags from the default prompt; a config.json that only holds an older default
// (written on first run) gets the new one, and a prompt the owner wrote is kept.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ccc-config-test-'));
process.env.CCC_HOME = home;
const { loadConfig, DEFAULT_PROMPT } = await import('../config.ts');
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
