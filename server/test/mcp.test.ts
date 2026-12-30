import { test } from 'node:test';
import assert from 'node:assert/strict';
import { authLink, choiceKey, cleanAdd, mcpDenied, merged, noChoice, shown } from '../mcp.ts';

test('mcp: a server is shown without its config (keys in headers, address or environment)', () => {
  const s = shown({ name: 'x', status: 'failed', scope: 'user', transport: 'http', config: { url: 'https://a.example/mcp?key=SECRET', headers: { Authorization: 'SECRET' } }, error: 'fetch https://a.example/mcp?key=SECRET failed\nstack' });
  assert.equal(s!.host, 'a.example'); assert.equal(s!.from, 'machine'); assert.doesNotMatch(JSON.stringify(s), /SECRET/);
  const c = shown({ name: 'claude.ai Gmail', status: 'connected', scope: 'claudeai', transport: 'claudeai-proxy', tools: [1, 2] })!;
  assert.deepEqual([c.name, c.kind, c.from, c.tools, c.canSignIn], ['Gmail', 'connector', 'claude.ai', 2, false]);
  const p = shown({ name: 'plugin:productivity:slack', status: 'needs-auth', scope: 'dynamic', source: 'plugin', transport: 'http' })!;
  assert.deepEqual([p.name, p.from, p.canSignIn], ['slack', 'plugin', true]);
  assert.equal(shown({}), null);
});
test('mcp: the chat’s own servers and what it switched off, over what Claude found', () => {
  const found = [shown({ name: 'a', status: 'connected', scope: 'user', transport: 'stdio' })!, shown({ name: 'mine', status: 'connected', scope: 'dynamic', transport: 'http' })!];
  const r = merged(found, { off: ['a', 'claude.ai Gone'], add: [{ name: 'mine', url: 'https://m.example/', transport: 'http' }, { name: 'new', url: 'https://n.example/', transport: 'sse' }] });
  assert.deepEqual(r.map((s) => [s.id, s.from, s.state, s.on, s.canRemove]), [['a', 'machine', 'off', false, false], ['mine', 'chat', 'connected', true, true], ['new', 'chat', 'unknown', true, true], ['claude.ai Gone', 'claude.ai', 'off', false, false]]);
  assert.deepEqual(mcpDenied({ off: ['a'], add: [] }), { deniedMcpServers: [{ serverName: 'a' }] }); assert.deepEqual(mcpDenied(noChoice()), {});
  assert.equal(choiceKey({ off: ['b', 'a'], add: [] }), choiceKey({ off: ['a', 'b'], add: [], started: 'x' }));
});
test('mcp: what can be added from the page', () => {
  assert.deepEqual(cleanAdd({ name: 'linear', url: ' https://mcp.example/x ' }, []), { name: 'linear', url: 'https://mcp.example/x', transport: 'http' });
  assert.equal(typeof cleanAdd({ name: 'l', url: 'http://127.0.0.1:9/x' }, []), 'object');
  for (const b of [{ name: '--x', url: 'https://a.example' }, { name: 'a b', url: 'https://a.example' }, { name: 'a', url: 'http://a.example' }, { name: 'a', url: 'file:///etc' }, { name: 'a', url: 'https://u:p@a.example' }, { name: 'Taken', url: 'https://a.example' }, {}]) assert.equal(typeof cleanAdd(b, ['taken']), 'string', JSON.stringify(b));
});
test('mcp: the service’s sign-in link, from a hyperlink or plain text', () => {
  assert.equal(authLink('Visit:\n \x1b]8;;https://s.example/authorize?a=1\x07https://s.exam\nple/authorize?a=1\x1b]8;;\x07'), 'https://s.example/authorize?a=1');
  assert.equal(authLink('Visit https://s.example/authorize?a=1 now'), 'https://s.example/authorize?a=1'); assert.equal(authLink('http://s.example/?a'), null);
});
