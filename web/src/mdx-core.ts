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

/** rehype step: take out what the reply may not do (see the top of this file). */
export function scrub() {
  return (tree: any) => {
    const walk = (node: any) => {
      if (!Array.isArray(node.children)) return;
      node.children = node.children.filter((c: any) => {
        if (c.type === 'mdxjsEsm') return false; // import / export
        if ((c.type === 'mdxJsxFlowElement' || c.type === 'mdxJsxTextElement')) {
          if (c.name && BLOCKED.has(String(c.name).toLowerCase())) return false;
          // Written-out <img>/<a> get CCC's own handling too (images through the daemon, file links → Files).
          if (c.name === 'img') c.name = 'CccImg';
          if (c.name === 'a') c.name = 'CccA';
          c.attributes = (c.attributes ?? []).filter((a: any) => {
            if (a.type !== 'mdxJsxAttribute') return false; // {...spread}
            if (BAD_ATTR.test(a.name)) return false;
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

