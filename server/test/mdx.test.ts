// MDX replies (#18): which replies use MDX, and what the scrub step takes out. Real @mdx-js/mdx, rendered with
// react-dom/server, so this is what the page would show (minus CCC's own components).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as runtime from 'react/jsx-runtime';
import { evaluate } from '@mdx-js/mdx';
import gfm from 'remark-gfm';
import { looksLikeMdx, scrub } from '../../web/src/mdx-core.ts';

const CccImg = ({ src, alt }: { src?: string; alt?: string }) => createElement('img', { src: `/daemon/${src}`, alt });
const CccA = ({ href, children }: { href?: string; children?: unknown }) => createElement('a', { href }, children as any);
const Ok = ({ children }: { children?: unknown }) => createElement('span', { className: 'mdx-tag mdx-ok' }, children as any);
async function html(src: string) {
  const mod = await evaluate(src, { ...(runtime as any), remarkPlugins: [gfm], rehypePlugins: [scrub], development: false });
  return renderToStaticMarkup(createElement(mod.default as any, { components: { Ok, ok: Ok, CccImg, CccA } }));
}

test('only replies with tags outside code go to MDX', () => {
  assert.equal(looksLikeMdx('Plain **bold** reply with `<Ok>` in code'), false);
  assert.equal(looksLikeMdx('if a < b and c > d then'), false);
  assert.equal(looksLikeMdx('x<3 hearts'), false);
  assert.equal(looksLikeMdx('```html\n<div>block</div>\n```'), false);
  assert.equal(looksLikeMdx('PR is <Ok>merged</Ok>'), true);
  assert.equal(looksLikeMdx('<span style={{color: "var(--warn)"}}>careful</span>'), true);
  assert.equal(looksLikeMdx('line<br/>break'), true);
});

test('theme components and inline styles render', async () => {
  const h = await html('PR is <Ok>merged</Ok> and <span style={{color: "var(--warn)"}}>tests are flaky</span>.');
  assert.match(h, /<span class="mdx-tag mdx-ok">merged<\/span>/);
  assert.match(h, /<span style="color:var\(--warn\)">tests are flaky<\/span>/);
});

test('scripts, iframes, styles, forms, imports and handlers are taken out', async () => {
  const h = await html([
    'before',
    '',
    '<script>{"window.pwned = 1"}</script>',
    '',
    '<iframe src="https://example.com" />',
    '',
    '<style>{"body{display:none}"}</style>',
    '',
    '<form action="https://evil"><input name="x" /></form>',
    '',
    '<img src="x.png" onError={() => 1} alt="pic" />',
    '',
    '<a href="javascript:alert(1)">click</a> <a href="https://ok.example">fine</a>',
    '',
    'after',
  ].join('\n'));
  assert.doesNotMatch(h, /<script|<iframe|<style|<form|onerror|onError|javascript:/i);
  assert.match(h, /before/); assert.match(h, /after/);
  assert.match(h, /<img src="\/daemon\/x.png" alt="pic"\/>/); // written-out <img> goes through CCC's Img
  assert.match(h, /href="https:\/\/ok.example"/);
  await assert.doesNotReject(html('import x from "y"\n\nexport const a = 1\n\nhi <Ok>there</Ok>'));
  assert.doesNotMatch(await html('import x from "y"\n\nhi'), /import/);
});

test('GFM tables still work under MDX; a broken reply fails to compile (the page then shows plain Markdown)', async () => {
  assert.match(await html('<Ok>x</Ok>\n\n| a | b |\n|---|---|\n| 1 | 2 |'), /<table>/);
  await assert.rejects(evaluate('<Ok>never closed', { ...(runtime as any), development: false }));
  await assert.rejects(evaluate('a <span>{unbalanced</span>', { ...(runtime as any), development: false }));
});

test('a reply is data, never code: {expressions} and code in attributes are taken out (tester, #26)', async () => {
  const g = globalThis as any;
  delete g.__mdxRan;
  const h = await html([
    '<Ok>expr</Ok> {(globalThis.__mdxRan = "yes", "")} text',
    '',
    '{globalThis.__mdxRan = "flow"}',
    '',
    '<span title={(globalThis.__mdxRan = "attr", "t")} style={{ color: (globalThis.__mdxRan = "style", "red") }}>a</span>',
    '',
    '<span style={{ background: "url(https://evil.example/t.png)" }}>b</span> <span style={{ color: "var(--live)", fontWeight: 600 }}>c</span>',
  ].join('\n'));
  assert.equal(g.__mdxRan, undefined);
  assert.match(h, /<span class="mdx-tag mdx-ok">expr<\/span>/);
  assert.match(h, /text/);
  assert.doesNotMatch(h, /evil\.example|title=/);
  assert.match(h, /<span style="color:var\(--live\);font-weight:600">c<\/span>/);
});

test('lowercase theme tags work too (<ok> is <Ok>)', async () => {
  assert.match(await html('<ok>lower ok</ok>'), /<span class="mdx-tag mdx-ok">lower ok<\/span>/);
});
