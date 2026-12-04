// Syntax highlighting (owner: "lint"): Shiki's core with its JavaScript regex engine, one theme in the Vanta Pearl
// palette (docs/VISUAL.md, "Code"), and only the languages a file or code block needs. Everything here is loaded on
// first use, so the main bundle doesn't grow; each language is its own small chunk.
import type { HighlighterCore, ThemeRegistrationRaw } from 'shiki/core';

type Loader = () => Promise<{ default: any }>;
const LANGS: Record<string, Loader> = {
  typescript: () => import('@shikijs/langs/typescript'), tsx: () => import('@shikijs/langs/tsx'),
  javascript: () => import('@shikijs/langs/javascript'), jsx: () => import('@shikijs/langs/jsx'),
  json: () => import('@shikijs/langs/json'), jsonc: () => import('@shikijs/langs/jsonc'),
  python: () => import('@shikijs/langs/python'), shellscript: () => import('@shikijs/langs/shellscript'),
  css: () => import('@shikijs/langs/css'), html: () => import('@shikijs/langs/html'),
  markdown: () => import('@shikijs/langs/markdown'), yaml: () => import('@shikijs/langs/yaml'),
  toml: () => import('@shikijs/langs/toml'), ini: () => import('@shikijs/langs/ini'), dotenv: () => import('@shikijs/langs/dotenv'),
  rust: () => import('@shikijs/langs/rust'), go: () => import('@shikijs/langs/go'), c: () => import('@shikijs/langs/c'),
  cpp: () => import('@shikijs/langs/cpp'), java: () => import('@shikijs/langs/java'), sql: () => import('@shikijs/langs/sql'),
  dockerfile: () => import('@shikijs/langs/dockerfile'), diff: () => import('@shikijs/langs/diff'), xml: () => import('@shikijs/langs/xml'),
  nginx: () => import('@shikijs/langs/nginx'),
};
const ALIAS: Record<string, string> = {
  ts: 'typescript', mts: 'typescript', cts: 'typescript', js: 'javascript', mjs: 'javascript', cjs: 'javascript',
  py: 'python', sh: 'shellscript', bash: 'shellscript', zsh: 'shellscript', shell: 'shellscript', console: 'shellscript',
  yml: 'yaml', md: 'markdown', htm: 'html', svg: 'xml', rs: 'rust', h: 'c', hpp: 'cpp', cc: 'cpp', cxx: 'cpp',
  conf: 'ini', cfg: 'ini', env: 'dotenv', patch: 'diff', docker: 'dockerfile', jsonl: 'json', json5: 'jsonc',
};
/** Files known by name, not extension. */
const NAMED: [RegExp, string][] = [
  [/^dockerfile/i, 'dockerfile'], [/^\.env(\..*)?$/i, 'dotenv'], [/^\.(bashrc|bash_profile|bash_logout|profile|zshrc|zprofile)$/, 'shellscript'],
  [/^\.(gitconfig|npmrc|editorconfig)$/, 'ini'], [/^(tsconfig|jsconfig).*\.json$/i, 'jsonc'], [/^nginx.*\.conf$/i, 'nginx'],
];

/** The language for a fence tag ("ts", "bash") or a file name, or null when we don't highlight it. */
export function langOf(tagOrName: string | undefined | null, isFile = false): string | null {
  if (!tagOrName) return null;
  if (isFile) {
    const name = tagOrName.split('/').pop() ?? '';
    for (const [re, l] of NAMED) if (re.test(name)) return l;
    const ext = /\.([^.]+)$/.exec(name)?.[1]?.toLowerCase();
    return ext ? langOf(ext) : null;
  }
  const t = tagOrName.toLowerCase();
  const l = ALIAS[t] ?? t;
  return LANGS[l] ? l : null;
}

// Vanta Pearl code colours (docs/VISUAL.md "Code"): desaturated, so keywords and functions stand out without a rainbow.
export const SYNTAX = {
  text: '#D9DADD', comment: '#7D7F86', keyword: '#9DB7EC', fn: '#EAD9A6', string: '#A9D3B6', number: '#E3B59C',
  type: '#C2B4EE', variable: '#D9DADD', property: '#C9CCD3', punct: '#9A9CA3', tag: '#9DB7EC', attr: '#E3C79C', invalid: '#FF9F97',
};
const theme: ThemeRegistrationRaw = {
  name: 'ccc', type: 'dark', fg: SYNTAX.text, bg: 'transparent',
  settings: [
    { settings: { foreground: SYNTAX.text } },
    { scope: ['comment', 'punctuation.definition.comment'], settings: { foreground: SYNTAX.comment, fontStyle: 'italic' } },
    { scope: ['keyword', 'storage', 'storage.type', 'keyword.control', 'keyword.operator.new', 'keyword.operator.expression', 'variable.language', 'constant.language'], settings: { foreground: SYNTAX.keyword } },
    { scope: ['entity.name.function', 'support.function', 'meta.function-call entity.name.function', 'entity.name.method'], settings: { foreground: SYNTAX.fn, fontStyle: 'bold' } },
    { scope: ['string', 'string.quoted', 'string.template', 'markup.inline.raw'], settings: { foreground: SYNTAX.string } },
    { scope: ['constant.numeric', 'constant.character', 'constant.other'], settings: { foreground: SYNTAX.number } },
    { scope: ['entity.name.type', 'entity.name.class', 'support.type', 'support.class', 'entity.other.inherited-class'], settings: { foreground: SYNTAX.type } },
    { scope: ['variable.other.property', 'support.type.property-name', 'meta.object-literal.key', 'entity.name.tag.yaml', 'keyword.other.definition.ini', 'variable.other.env'], settings: { foreground: SYNTAX.property } },
    { scope: ['punctuation', 'meta.brace', 'keyword.operator'], settings: { foreground: SYNTAX.punct } },
    { scope: ['entity.name.tag', 'support.class.component'], settings: { foreground: SYNTAX.tag } },
    { scope: ['entity.other.attribute-name'], settings: { foreground: SYNTAX.attr } },
    { scope: ['markup.heading', 'markup.bold'], settings: { foreground: SYNTAX.fn, fontStyle: 'bold' } },
    { scope: ['markup.inserted'], settings: { foreground: '#62D6A0' } }, { scope: ['markup.deleted'], settings: { foreground: '#FF9F97' } },
    { scope: ['invalid'], settings: { foreground: SYNTAX.invalid } },
  ],
};

let core: Promise<HighlighterCore> | null = null;
const loaded = new Set<string>();
async function highlighter(lang: string) {
  core ??= (async () => {
    const [{ createHighlighterCore }, { createJavaScriptRegexEngine }] = await Promise.all([import('shiki/core'), import('shiki/engine/javascript')]);
    return createHighlighterCore({ themes: [theme], langs: [], engine: createJavaScriptRegexEngine({ forgiving: true }) });
  })();
  const h = await core;
  if (!loaded.has(lang)) { await h.loadLanguage((await LANGS[lang]()).default); loaded.add(lang); }
  return h;
}

/** Bigger than this is shown plain: highlighting would stall a phone. */
export const MAX_HIGHLIGHT = 300_000;

/** Highlighted lines as HTML (Shiki escapes the text), one string per line; null if it can't or shouldn't. */
export async function highlightLines(code: string, lang: string | null): Promise<string[] | null> {
  if (!lang || !LANGS[lang] || code.length > MAX_HIGHLIGHT) return null;
  try {
    const h = await highlighter(lang);
    const tokens = h.codeToTokensBase(code, { lang, theme: 'ccc' });
    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return tokens.map((line) => line.map((t) => {
      const st = `color:${t.color ?? SYNTAX.text}${t.fontStyle && t.fontStyle & 1 ? ';font-style:italic' : ''}${t.fontStyle && t.fontStyle & 2 ? ';font-weight:650' : ''}`;
      return `<span style="${st}">${esc(t.content)}</span>`;
    }).join(''));
  } catch { return null; }
}
