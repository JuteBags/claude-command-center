// The pure parts of MDX replies (#18), apart so node tests can run them: when to use MDX, and what to take out.

/** A tag outside code: `<Ok>`, `<span style=…>`, `</b>`, `<br/>`. Prose like "a < b" or "x<3" is not. */
const TAG = /<\/?[A-Za-z][\w.-]*(?:\s+[^<>]*)?\/?>/;
export function looksLikeMdx(text: string): boolean {
  const prose = text.replace(/```[\s\S]*?(```|$)/g, ' ').replace(/`[^`\n]*`/g, ' ');
  return TAG.test(prose);
}

/** Elements an agent's reply may not create, and attributes it may not set. */
export const BLOCKED = new Set(['script', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'style', 'link', 'meta', 'base', 'form', 'portal']);
const BAD_ATTR = /^(on[a-z]|dangerouslySetInnerHTML$|ref$|srcdoc$|formaction$)/i;
export const BAD_URL = /^\s*(javascript|vbscript|data:text\/html)/i;

/** Theme tokens agents may write in lowercase too: MDX never maps a lowercase JSX tag to a component, so rename. */
const TOKEN_NAMES: Record<string, string> = { ok: 'Ok', warn: 'Warn', bad: 'Bad', asleep: 'Asleep', live: 'Live', decide: 'Decide' };

/**
 * A `style={{ … }}` that is only data: an object of plain keys and string or number literals, no `url(…)`
 * (which would fetch from anywhere). Anything else in braces is code, and a reply never runs code.
 */
export function literalStyle(estree: any): boolean {
  const body = estree?.body;
  if (!Array.isArray(body) || body.length !== 1 || body[0].type !== 'ExpressionStatement') return false;
  const obj = body[0].expression;
  if (obj?.type !== 'ObjectExpression') return false;
  return obj.properties.every((p: any) => p.type === 'Property' && p.kind === 'init' && !p.computed && !p.method && !p.shorthand
    && (p.key.type === 'Identifier' || (p.key.type === 'Literal' && typeof p.key.value === 'string'))
    && p.value.type === 'Literal' && (typeof p.value.value === 'number' || (typeof p.value.value === 'string' && !/url\s*\(|expression\s*\(|@import/i.test(p.value.value))));
}

/**
 * rehype step: take out what the reply may not do (see the top of this file). The reply is data, never code:
 * no `{…}` expressions at all (they would run in the owner's signed-in page, and an agent can be talked into
 * echoing one from a page it read), no imports/exports, no handlers; attributes are plain strings, except a
 * `style` made only of literals.
 */
export function scrub() {
  return (tree: any) => {
    const walk = (node: any) => {
      if (!Array.isArray(node.children)) return;
      node.children = node.children.filter((c: any) => {
        if (c.type === 'mdxjsEsm') return false; // import / export
        if (c.type === 'mdxFlowExpression' || c.type === 'mdxTextExpression') return false; // {code}
        if ((c.type === 'mdxJsxFlowElement' || c.type === 'mdxJsxTextElement')) {
          if (c.name && BLOCKED.has(String(c.name).toLowerCase())) return false;
          if (c.name && TOKEN_NAMES[c.name]) c.name = TOKEN_NAMES[c.name];
          // Written-out <img>/<a> get CCC's own handling too (images through the daemon, file links → Files).
          if (c.name === 'img') c.name = 'CccImg';
          if (c.name === 'a') c.name = 'CccA';
          c.attributes = (c.attributes ?? []).filter((a: any) => {
            if (a.type !== 'mdxJsxAttribute') return false; // {...spread}
            if (BAD_ATTR.test(a.name)) return false;
            if (a.value && typeof a.value === 'object') return a.name === 'style' && literalStyle(a.value.data?.estree); // attr={code}
            if (/^(href|src|action|xlink:href)$/i.test(a.name) && typeof a.value === 'string' && BAD_URL.test(a.value)) return false;
            return true;
          });
        }
        if (c.type === 'element' && BLOCKED.has(c.tagName)) return false;
        walk(c);
        return true;
      });
    };
    walk(tree);
  };
}
