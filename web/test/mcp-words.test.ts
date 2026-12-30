import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addProblem, inOrder, mcpGroups, mcpLine, nameFrom, stateWord, transportOf } from '../src/ui/mcp-words.ts';
import type { McpServer } from '../src/types.ts';

const s = (name: string, state: McpServer['state'], on = true): McpServer => ({ id: name, name, kind: 'http', from: 'machine', state, tools: null, host: null, error: null, on, canRemove: false, canSignIn: true });

test('what needs you comes first, what is off comes last', () => {
  assert.deepEqual(inOrder([s('a', 'connected'), s('b', 'needs-auth', false), s('c', 'failed'), s('d', 'needs-auth')]).map((x) => x.name), ['d', 'c', 'a', 'b']);
});
test('the line says how many are on, and asks only for what is yours to do', () => {
  assert.equal(mcpLine([]), 'None yet.');
  assert.equal(mcpLine([s('a', 'connected'), s('b', 'needs-auth')]), '2 on. One needs you to sign in.');
  assert.equal(mcpLine([s('a', 'failed'), s('b', 'needs-auth', false)]), '1 on. One isn’t working.');
  assert.equal(mcpLine([s('a', 'off', false)]), 'None on.');
  assert.equal(mcpLine([s('a', 'needs-auth')], true), '1 on. Checking them now.');
});
test('one that is off never asks you to sign in', () => {
  assert.deepEqual(stateWord(s('a', 'needs-auth', false), false), { text: 'Off', tone: '' });
  assert.equal(stateWord(s('a', 'unknown'), true).text, 'Checking');
});
test('adding: a web address and a plain, free name', () => {
  assert.equal(addProblem('linear', ' https://mcp.linear.app/mcp ', []), null);
  assert.match(addProblem('x', 'npx some-server', [])!, /full address/);
  assert.match(addProblem('x', 'file:///etc/passwd', [])!, /https/);
  assert.match(addProblem('x', 'https://me:secret@x.example', [])!, /password/);
  assert.match(addProblem('two words', 'https://x.example', [])!, /letters/);
  assert.match(addProblem('A', 'https://x.example', ['a'])!, /already/);
  assert.match(addProblem('a', 'http://x.example', [])!, /https/);
  assert.equal(addProblem('a', 'http://localhost:3000/mcp', []), null);
});
test('a name and a type are suggested from the address', () => {
  assert.deepEqual(['https://mcp.linear.app/sse', 'https://example.com', 'http://localhost:3000', 'nonsense'].map(nameFrom), ['linear', 'example', 'localhost', '']);
  assert.deepEqual(['https://x.y/sse', 'https://x.y/sse?a=1', 'https://x.y/mcp', 'https://x.y/sserver'].map(transportOf), ['sse', 'sse', 'http', 'http']);
});

test('a claude.ai connector nobody connected asks for nothing', () => {
  const c = { ...s('Mail', 'needs-auth'), from: 'claude.ai' as const, canSignIn: false };
  assert.deepEqual(stateWord(c, false), { text: 'Not connected', tone: '' });
  assert.equal(mcpLine([c]), '1 on.');
});
test('a short list stays whole; a long one is grouped, claude.ai folds, and a search opens it', () => {
  assert.deepEqual(mcpGroups([s('a', 'connected')]).map((g) => g.title), [null]);
  const many = Array.from({ length: 27 }, (_, i) => ({ ...s(`c${i}`, i < 10 ? 'connected' : 'needs-auth'), from: 'claude.ai' as const, canSignIn: false }));
  const g = mcpGroups([...many, s('files', 'connected'), s('tickets', 'needs-auth')]);
  assert.deepEqual(g.map((x) => [x.title, x.servers.length, x.folds]), [['Needs you', 1, false], ['Every chat here', 1, false], ['From claude.ai', 27, true]]);
  assert.equal(g[2].sum, '10 of 27 connected');
  assert.deepEqual(mcpGroups([...many, s('files', 'connected')], ' C1 ').map((x) => [x.servers.length, x.folds]), [[11, false]], 'c1 and c10 to c19');
  assert.deepEqual(mcpGroups(many, 'zzz'), []);
});
