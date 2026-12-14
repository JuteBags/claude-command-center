import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findLinks, uniqueLinks } from '../src/termLinks.ts';

const L = (...rows: string[]) => rows.map((text) => ({ text }));

test('termLinks: joins the link Claude Code wraps and indents (MCP re-auth), drops the prose after it', () => {
  const lines = L(
    '∷ Couldn\'t open your browser. Open https://claude.ai/api/organizations/29ef/mcp/',
    '  start-auth/mcpsrv_01X5?product_surface=cli yourself. ',
    '',
  );
  const [l] = findLinks(lines, 120);
  assert.equal(l.url, 'https://claude.ai/api/organizations/29ef/mcp/start-auth/mcpsrv_01X5?product_surface=cli');
  assert.deepEqual(l.segs, [{ row: 0, start: 35, end: 80 }, { row: 1, start: 2, end: 44 }]);
});

test('termLinks: a full row (tmux soft wrap) joins; a short row with prose next does not; trailing punctuation is cut', () => {
  const full = 'see https://example.org/aaaaaaaaaaaaa';
  const links = findLinks(L(full, 'bbbb/cc', 'Open https://x.io/a.', 'next line'), full.length);
  assert.deepEqual(links.map((l) => l.url), ['https://example.org/aaaaaaaaaaaaabbbb/cc', 'https://x.io/a']);
  assert.deepEqual(findLinks(L('go to https://x.io/a', 'Then press enter'), 80).map((l) => l.url), ['https://x.io/a']);
  assert.deepEqual(findLinks([{ text: 'https://x.io/' }, { text: 'more', wrapped: true }], 80).map((l) => l.url), ['https://x.io/more']);
});

test('termLinks: uniqueLinks lists distinct links, newest first', () => {
  const links = findLinks(L('a https://one.io b', 'https://two.io', 'again https://one.io'), 80);
  assert.deepEqual(uniqueLinks(links), ['https://one.io', 'https://two.io']);
});
