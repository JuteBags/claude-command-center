import { test } from 'node:test';
import assert from 'node:assert/strict';

// The page's store reads the last view from localStorage when it loads. That read once ran before the helpers it
// calls were defined, threw, and was swallowed, so the cached agents never showed (found with #27).
const mem = new Map<string, string>();
(globalThis as any).localStorage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) };
mem.set('ccc.cache.v1', JSON.stringify({ at: 1, agents: [{ id: 'a1', name: 'Alpha', status: 'idle', lastActive: 1 }], host: null, config: null, limits: null }));

test('the last view kept on the device is shown before the server answers', async () => {
  const { getState } = await import('../../web/src/store.ts');
  const s = getState();
  assert.equal(s.cached, true);
  assert.deepEqual(s.agents.map((a) => a.name), ['Alpha']);
});
