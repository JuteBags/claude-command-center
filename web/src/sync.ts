// The composer mirrors Claude's own input box (typed in the Terminal, put back after Esc, ↑ history). Pure
// logic, testable with node: the component feeds it the box text the server reports.

/** Put `words` into `text` at `at`, with a space on either side where words would otherwise run together. */
export function insertAt(text: string, at: number, words: string): { text: string; cursor: number } {
  const w = words.trim();
  const i = Math.max(0, Math.min(at, text.length));
  if (!w) return { text, cursor: i };
  const before = text.slice(0, i), after = text.slice(i);
  const pre = before && !/\s$/.test(before) ? ' ' : '';
  const post = after && !/^\s/.test(after) ? ' ' : '';
  const t = `${before}${pre}${w}${post}${after}`;
  return { text: t, cursor: before.length + pre.length + w.length };
}

/** Where in the composer the mirrored box text sits: [start, end). */
export type Span = { start: number; end: number };

/**
 * Claude's input box went from `last` (null: not seen yet on this page) to `box`. Returns the composer's new
 * text, cursor and the span that now holds the box text. The span is how every kind of edit in the Terminal
 * (typing, Backspace, Ctrl-W, ↑ replacing the line, a put-back after Esc) is followed exactly: the mirrored
 * part is replaced, the owner's own text around it is never touched. Without a span (first sight, or the owner
 * edited inside it) the box text is located in the composer, or else put in at the cursor.
 */
export function mirrorBox(text: string, last: string | null, box: string, cursor = text.length, span: Span | null = null): { text: string; cursor: number; span: Span | null } {
  if (box === last) return { text, cursor, span };
  // An untouched or empty composer simply follows the box (also when it empties: sent from the Terminal).
  if ((last !== null && text === last) || !text.trim()) return { text: box, cursor: box.length, span: { start: 0, end: box.length } };
  // First sight (a reload, a second device): what is already here is not added again.
  if (last === null) {
    const at = box.trim() ? text.indexOf(box.trim()) : -1;
    if (at >= 0) return { text, cursor, span: { start: at, end: at + box.trim().length } };
    if (!box.trim()) return { text, cursor, span: null };
    const r = insertAt(text, cursor, box);
    return { ...r, span: { start: r.cursor - box.trim().length, end: r.cursor } };
  }
  // Find the mirrored text: the span we kept, or where `last` is in the composer.
  // An empty box has no place in the composer worth trusting: new text then goes in at the cursor.
  let sp = span && last && text.slice(span.start, span.end) === last ? span : null;
  // (Only where it is unambiguous: a short "H" could be any H in the owner's text.)
  if (!sp && last) { const at = text.indexOf(last); if (at >= 0 && at === text.lastIndexOf(last)) sp = { start: at, end: at + last.length }; }
  if (sp) {
    // Emptied: take the space we added in front of it along, so no double space is left behind.
    if (!box && sp.start > 0 && text[sp.start - 1] === ' ' && (sp.end === text.length || text[sp.end] === ' ')) sp = { start: sp.start - 1, end: sp.end };
    const t = text.slice(0, sp.start) + box + text.slice(sp.end);
    const end = sp.start + box.length;
    // The caret follows the edit when it was in or at the end of the span; otherwise it keeps its place.
    const c = cursor >= sp.start && cursor <= sp.end ? end : cursor > sp.end ? cursor + (box.length - (sp.end - sp.start)) : cursor;
    return { text: t, cursor: c, span: { start: sp.start, end } };
  }
  if (!box.trim()) return { text, cursor, span: null };
  const r = insertAt(text, cursor, box);
  return { ...r, span: { start: r.cursor - box.trim().length, end: r.cursor } };
}
