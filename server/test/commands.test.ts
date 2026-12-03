import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeCommands, type SlashCommand } from '../commands.ts';

test("Claude's own command list leads; local-only commands are added; internal ones hidden", () => {
  const local: SlashCommand[] = [
    { name: 'exit', description: 'End the session', source: 'built-in' },
    { name: 'compact', description: 'old text', source: 'built-in' },
    { name: 'ship', description: 'my command', source: 'user' },
  ];
  const out = mergeCommands([
    { name: 'advisor', description: 'Ask a stronger model', argumentHint: '[model]', builtin: true },
    { name: 'compact', description: 'Clear history but keep a summary', builtin: true },
    { name: 'productivity:start', description: '(productivity) Initialize', builtin: true },
    { name: 'ship', description: 'my command (user)' },
    { name: 'pdf', description: 'PDF skill' },
    { name: '__remote-workflow', description: 'internal', builtin: true },
  ], local);
  assert.deepEqual(out.map((c) => [c.name, c.source]), [
    ['advisor', 'built-in'], ['compact', 'built-in'], ['productivity:start', 'plugin'], ['ship', 'user'], ['pdf', 'skill'], ['exit', 'built-in'],
  ]);
  assert.equal(out[0].hint, '[model]');
  assert.equal(out[1].description, 'Clear history but keep a summary');
});
