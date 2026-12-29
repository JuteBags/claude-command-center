/** Files can land a moment after the reply's own time (a script that finishes writing). */
const SLACK = 5000;
interface Art { key: string; kind: string; title: string; ref: string; ts: string | number }

/** What one turn made (artifacts touched while it ran) and changed (its edits), without repeating what the reply
 *  already shows as a picture or links to, or listing one file twice. */
export function madeIn<A extends Art, C extends { path: string }>(arts: A[], changed: C[], turn: { from?: string; to?: string; reply: string }): { made: A[]; changed: C[] } {
  const at = (t: string | number) => (typeof t === 'number' ? t : Date.parse(t));
  const from = turn.from ? Date.parse(turn.from) : NaN, to = turn.to ? Date.parse(turn.to) + SLACK : NaN;
  const said = (a: Art) => turn.reply.includes(`](${a.ref})`) || turn.reply.includes(`](${a.key})`);
  const mine = new Set(changed.map((c) => c.path));
  const made = arts.filter((a) => a.kind !== 'link' && !said(a) && (mine.has(a.ref) || (at(a.ts) >= from && at(a.ts) <= to)));
  const shown = new Set(made.map((a) => a.ref));
  return { made, changed: changed.filter((c) => !shown.has(c.path) && !turn.reply.includes(`](${c.path})`)) };
}

/** What an agent made, by what it is (owner, 29 Dec 2026): pictures, videos, pages and documents never share a list. */
export type MadeKind = 'pictures' | 'videos' | 'pages' | 'documents';
export const MADE: [MadeKind, string][] = [['pictures', 'Pictures'], ['videos', 'Videos'], ['pages', 'Pages'], ['documents', 'Documents']];
export const madeKind = (kind: string): MadeKind => (kind === 'image' || kind === 'svg' ? 'pictures' : kind === 'video' ? 'videos' : kind === 'md' || kind === 'pdf' ? 'documents' : 'pages');
export function byKind<A extends { kind: string }>(arts: A[]): { id: MadeKind; title: string; arts: A[] }[] {
  return MADE.map(([id, title]) => ({ id, title, arts: arts.filter((a) => madeKind(a.kind) === id) })).filter((g) => g.arts.length);
}
