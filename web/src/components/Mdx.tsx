// The agent's own replies as MDX (#18): Markdown plus JSX and CSS, so an agent can colour and tint what
// matters (<Ok>merged</Ok>, <span style={{ color: 'var(--warn)' }}>…</span>). Only the agent's reply text
// comes here; tool output, peer and quoted content stay on the plain renderer (Md), which never runs code.
//
// - Most replies have no tags: they go straight to Md. The MDX compiler loads (lazily, its own chunk) only
//   for a reply that looks like it has JSX, and each text compiles once (cached).
// - Anything that fails to compile or to render falls back to Md: never a blank or broken bubble.
// - CCC's own touches carry over: images and file links (through the daemon), artifact links, file chips,
//   @mentions, code blocks, tables.
// - A reply is data, never code (scrub() in mdx-core.ts): no {expressions}, no imports/exports, no
//   <script>/<iframe>/<style>/<form>…, no on* handlers, no javascript: URLs; attributes are plain strings, and
//   `style={{…}}` only with literal values. An agent can be talked into echoing anything it read, so nothing
//   in a reply may run in the owner's signed-in page.
import { Children, Component, cloneElement, isValidElement, useEffect, useState, type ComponentType, type ReactNode } from 'react';
import { CodeBlock } from './Code.tsx';
import { langOf } from '../highlight.ts';
import * as runtime from 'react/jsx-runtime';
import { Md, Img, Link, PathCode, inline } from './Md.tsx';
import { BAD_URL, looksLikeMdx, scrub } from '../mdx-core.ts';

type Compiled = ComponentType<{ components?: Record<string, unknown> }>;
const cache = new Map<string, Compiled | Error>();
const pending = new Map<string, Promise<Compiled | Error>>();

function compile(text: string): Promise<Compiled | Error> {
  const hit = cache.get(text);
  if (hit) return Promise.resolve(hit);
  let p = pending.get(text);
  if (!p) {
    p = (async () => {
      try {
        const [{ evaluate }, gfm] = await Promise.all([import('@mdx-js/mdx'), import('remark-gfm')]);
        const mod = await evaluate(text, { ...(runtime as any), remarkPlugins: [gfm.default], rehypePlugins: [scrub], development: false });
        return mod.default as Compiled;
      } catch (e) {
        const err = e instanceof Error ? e : new Error(String(e));
        console.warn('[ccc] MDX reply did not compile; shown as plain Markdown:', err.message);
        return err;
      }
    })().then((r) => {
      pending.delete(text);
      if (cache.size > 300) cache.delete(cache.keys().next().value!);
      cache.set(text, r);
      return r;
    });
    pending.set(text, p);
  }
  return p;
}

/** Plain strings inside MDX get CCC's inline touches (mentions, file chips, [image: …]). */
function enrich(children: ReactNode, base?: string): ReactNode {
  return Children.map(children, (c) => (typeof c === 'string' ? inline(c, base) : c));
}

/** Theme tokens for agents: colour that follows CCC's theme, never hard-coded. */
const tag = (kind: string) => function Tag({ children }: { children?: ReactNode }) { return <span className={`mdx-tag mdx-${kind}`}>{children}</span>; };
const TOKENS = { Ok: tag('ok'), Warn: tag('warn'), Bad: tag('bad'), Asleep: tag('asleep'), Live: tag('live'), Decide: tag('decide') };

// One set of components per file base, made once: building them on every render gave React new component types
// each time, so every redraw (the chat refreshes every few seconds) remounted the reply's contents. That closed an
// open image viewer, reset image previews and reloaded them.
const COMPONENTS = new Map<string, Record<string, unknown>>();
function componentsFor(base?: string): Record<string, unknown> {
  const k = base ?? '';
  let c = COMPONENTS.get(k);
  if (!c) { c = components(base); COMPONENTS.set(k, c); }
  return c;
}

function components(base?: string): Record<string, unknown> {
  const wrap = (El: string, className?: string) => function W({ children, node: _n, ...p }: any) { return <El {...p} className={[className, p.className].filter(Boolean).join(' ') || undefined}>{enrich(children, base)}</El>; };
  const heading = (n: number) => function H({ children }: any) { return <p className={`md-h md-h${Math.min(n, 4)}`}>{enrich(children, base)}</p>; };
  return {
    ...TOKENS,
    ...Object.fromEntries(Object.entries(TOKENS).map(([k, v]) => [k.toLowerCase(), v])),
    p: wrap('p'), li: wrap('li'), td: wrap('td'), th: wrap('th'), blockquote: wrap('blockquote'), em: wrap('em'), strong: wrap('strong'),
    h1: heading(1), h2: heading(2), h3: heading(3), h4: heading(4), h5: heading(5), h6: heading(6),
    a: ({ href, children }: any) => (typeof href === 'string' && !BAD_URL.test(href) ? <Link text={children} href={href} base={base} /> : <span>{children}</span>),
    img: ({ src, alt }: any) => (typeof src === 'string' ? <Img src={src} alt={typeof alt === 'string' ? alt : ''} base={base} /> : null),
    // Inline `code` only: `pre` below takes a fenced block's text out before this could see it, or clears its class.
    code: ({ children, className }: any) => (typeof children === 'string' && !className ? <PathCode text={children} base={base} /> : <code className={className}>{children}</code>),
    pre: ({ children }: any) => {
      // Code blocks look like Md's: <pre class="code"><code>…</code></pre>, without the language class.
      const code = Children.toArray(children)[0];
      // A plain fenced block (its text only): highlighted like Md's, by the fence's language.
      if (isValidElement(code) && typeof (code.props as any)?.children === 'string') {
        const lang = /language-(\S+)/.exec(String((code.props as any).className ?? ''))?.[1];
        return <CodeBlock code={(code.props as any).children.replace(/\n$/, '')} lang={langOf(lang)} />;
      }
      return <pre className="code">{isValidElement(code) ? cloneElement(code as any, { className: undefined }) : children}</pre>;
    },
    get CccImg() { return this.img; },
    get CccA() { return this.a; },
    table: ({ children }: any) => <div className="md-table"><table>{children}</table></div>,
  };
}

/** Render errors (a reply's own code throwing) fall back to the plain renderer. */
class Fallback extends Component<{ text: string; base?: string; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(e: unknown) { console.warn('[ccc] MDX reply failed to render; shown as plain Markdown', e); }
  componentDidUpdate(prev: { text: string }) { if (prev.text !== this.props.text && this.state.failed) this.setState({ failed: false }); }
  render() { return this.state.failed ? <Md text={this.props.text} fileBase={this.props.base} /> : this.props.children; }
}

/** An agent's own reply: MDX when it has tags, plain Markdown otherwise or when MDX fails. */
export function Reply({ text, fileBase }: { text: string; fileBase?: string }) {
  const mdx = looksLikeMdx(text);
  const [, redraw] = useState(0);
  const got = mdx ? cache.get(text) : undefined;
  useEffect(() => {
    if (!mdx || cache.has(text)) return;
    let live = true;
    void compile(text).then(() => { if (live) redraw((n) => n + 1); });
    return () => { live = false; };
  }, [text, mdx]);
  if (!mdx || !got || got instanceof Error) {
    return <Md text={text} fileBase={fileBase} />;
  }
  const C = got;
  return <Fallback text={text} base={fileBase}><div className="md mdx"><C components={componentsFor(fileBase)} /></div></Fallback>;
}
