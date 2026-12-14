// Links in the terminal, whole. Claude Code breaks a long URL over two lines and indents the second
// ("Open https://claude.ai/…/mcp/\n  start-auth/…?product_surface=cli yourself."), and tmux redraws soft-wrapped
// rows as separate rows, so copying from the screen gives a broken link. This finds each URL, joins its
// pieces back together, and says where each piece sits so the terminal can make all of them tappable.

export interface TermLine { text: string; wrapped?: boolean }
export interface LinkSeg { row: number; start: number; end: number } // end exclusive, in string index ≈ columns
export interface TermLink { url: string; segs: LinkSeg[] }

const URL_START = /https?:\/\/[^\s<>"'`]+/g;
const CONT = /^[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/; // a URL's characters, no spaces
const TRAIL = /[.,;:!?)\]'"]+$/; // sentence punctuation after a link

export function findLinks(lines: TermLine[], cols: number): TermLink[] {
  const out: TermLink[] = [];
  for (let row = 0; row < lines.length; row++) {
    const text = lines[row].text;
    URL_START.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = URL_START.exec(text))) {
      let url = m[0];
      const segs: LinkSeg[] = [{ row, start: m.index, end: m.index + url.length }];
      // The link runs to the end of its row: it may go on in the next one.
      let r = row, endsRow = m.index + url.length >= text.trimEnd().length;
      while (endsRow && r + 1 < lines.length) {
        const cur = lines[r].text.trimEnd(), next = lines[r + 1];
        const indent = /^\s*/.exec(next.text)![0].length;
        const c = CONT.exec(next.text.slice(indent));
        // Joined when the next row is a soft wrap, the row was full, or Claude indented the rest under it.
        const wrapped = next.wrapped || cur.length >= cols - 1 || (indent > 0 && indent <= 8 && cur.length >= cols * 0.5);
        if (!c || !wrapped || /^https?:\/\//.test(c[0])) break;
        url += c[0];
        r++;
        segs.push({ row: r, start: indent, end: indent + c[0].length });
        endsRow = indent + c[0].length >= next.text.trimEnd().length;
      }
      const cut = TRAIL.exec(url)?.[0].length ?? 0;
      if (cut && !(url.endsWith(')') && url.includes('('))) {
        url = url.slice(0, -cut);
        const last = segs[segs.length - 1];
        last.end = Math.max(last.start, last.end - cut);
      }
      out.push({ url, segs });
      if (r > row) { row = r; break; } // joined: carry on after the last piece (the rest of that row is prose)
    }
  }
  return out;
}

/** Distinct links, newest (lowest on screen) first. */
export function uniqueLinks(links: TermLink[], max = 20): string[] {
  const seen = new Set<string>(), out: string[] = [];
  for (let i = links.length - 1; i >= 0 && out.length < max; i--) {
    const u = links[i].url;
    if (!seen.has(u)) { seen.add(u); out.push(u); }
  }
  return out;
}
