import test from 'node:test';
import assert from 'node:assert/strict';
import { agentsLine, monitorLine, publicFor } from '../src/ui/page-lines.ts';
import { parseHash } from '../src/util.ts';

const host = (p = {}) => ({ cpuPct: 10, memUsed: 1, memTotal: 10, disks: [{ path: '/', free: 5, total: 10 }], gpus: [{ memUsed: 10, memTotal: 10 }], health: [{ name: 'vllm :8000', ok: true }], ...p });
test('Agents says who is awake', () => {
  assert.equal(agentsLine(6, 2), 'Six awake, two asleep.');
  assert.equal(agentsLine(1, 0), 'One awake.'); assert.equal(agentsLine(10, 6), '10 awake, 6 asleep.'); assert.equal(agentsLine(0, 3), 'Three asleep.'); assert.equal(agentsLine(0, 0), '');
});
test('Monitor leads with what is wrong; a full GPU is not news', () => {
  assert.equal(monitorLine(host()), 'Everything is running well.');
  assert.equal(monitorLine(host({ health: [{ name: 'grafana :3000', ok: false }] })), 'grafana isn’t answering. The machine itself is fine.');
  assert.equal(monitorLine(host({ disks: [{ path: '/', free: 0.2, total: 10 }] })), 'The main disk is almost full.');
  assert.equal(monitorLine(host({ memUsed: 9.9, health: [{ name: 'a', ok: false }, { name: 'b', ok: false }] })), 'a and b aren’t answering. Memory is almost full.');
  assert.equal(monitorLine(null), '');
});
test('a public link says how long is left', () => {
  assert.equal(publicFor(6 * 864e5 + 36e5, 0), 'public for 6 more days'); assert.equal(publicFor(36e5, 0), 'public for 1 more hour'); assert.equal(publicFor(1000, 0), 'public for under an hour');
});
test('Settings and Files have pages inside; their old links stay', () => {
  assert.equal(parseHash('#/settings/computers').sub, 'computers'); assert.equal(parseHash('#/box').tab, 'settings');
  assert.equal(parseHash('#/files/all').sub, 'all'); assert.equal(parseHash('#/files').sub, null); assert.equal(parseHash('#/agents/x').sub, null);
});
