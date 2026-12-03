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

/**
 * Claude's input box went from `last` (null: not seen yet on this page) to `box`. Returns the composer's new
 * text. While the owner hasn't touched the composer since the last mirror, it simply follows the box (also
 * when the box empties: sent from the Terminal). Once they have edited it, their text is never dropped: only
 * what is new in the box is added, at the cursor, and nothing already there is added twice (a reload or a
 * second device sees the same box).
 */
export function mirrorBox(text: string, last: string | null, box: string, cursor = text.length): { text: string; cursor: number } {
  if (box === last) return { text, cursor };
  if ((last !== null && text === last) || !text.trim()) return { text: box, cursor: box.length };
  if (!box.trim()) return { text, cursor };
  // Already here: only on first sight (a reload, a second device). Later, a box that changed is new input,
  // however short: a single key ("T") must not be taken for text the composer happens to contain.
  if (last === null && text.includes(box.trim())) return { text, cursor };
  // Keys typed onto the end of what we mirrored last: just those characters, without extra spaces.
  if (last && box.startsWith(last)) {
    const add = box.slice(last.length);
    const i = Math.max(0, Math.min(cursor, text.length));
    return { text: text.slice(0, i) + add + text.slice(i), cursor: i + add.length };
  }
  return insertAt(text, cursor, box);
}
