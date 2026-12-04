// AgentView renders first without its agent (a page opened straight on #/agent/<id>, still syncing), then with it.
// React needs the same hooks both times, so no hook may run after the "no agent yet" early returns (React #310,
// found by the tester on a slow link after #64). The test runner has no DOM or JSX, so this checks the source:
// within AgentView, nothing called use*() comes after the first early return.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../src/components/AgentView.tsx', import.meta.url), 'utf8');

function body(name: string): string {
  const start = src.indexOf(`export function ${name}(`);
  assert.ok(start >= 0, `${name} not found`);
  const end = src.indexOf('\n}\n', start);
  return src.slice(start, end);
}

const code = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '').replace(/(['"`])(?:\\.|(?!\1)[^\\])*\1/g, '""');

test('AgentView calls no hook after its early returns', () => {
  const b = code(body('AgentView'));
  const ret = b.search(/\n  if \(!agent && syncing\) return\b/); // the component-level return, not one inside an effect
  assert.ok(ret > 0, 'early return not found');
  const late = [...b.slice(ret).matchAll(/\buse[A-Z]\w*\s*\(/g)].map((m) => m[0]);
  assert.deepEqual(late, [], `hooks after the early return: ${late.join(', ')}`);
});

test('the check catches a hook after an early return', () => {
  const bad = code('export function X() {\n  if (!agent) return null;\n  const d = useStore((s) => s.x);\n}\n');
  const ret = bad.search(/if \(!agent\b[^)]*\) return\b/);
  assert.equal([...bad.slice(ret).matchAll(/\buse[A-Z]\w*\s*\(/g)].length, 1);
});
