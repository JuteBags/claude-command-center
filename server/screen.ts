// A headless terminal per agent. It is NOT used to read Claude's answers (those come from the transcript);
// it is used to (1) replay the live terminal to a browser that attaches late, and (2) spot the
// interactive menus Claude draws (trust folder, permission prompt, exit with background tasks, …)
// so the phone can show them as buttons.
import xh from '@xterm/headless';
import serializeMod from '@xterm/addon-serialize';

const { Terminal } = xh as unknown as typeof import('@xterm/headless');
const { SerializeAddon } = serializeMod as unknown as typeof import('@xterm/addon-serialize');

export interface DialogOption {
  index: number; label: string; checkbox: boolean; checked: boolean;
  /** Not a menu row: these keys answer directly (Claude's "ctrl+x a to always deliver"). */
  keys?: string;
}
export interface Dialog {
  /** Stable-ish key so the UI can tell one dialog from the next. */
  key: string;
  title: string;
  body: string[];
  options: DialogOption[];
  /** Claude Code's "Held message from another session" (#20): who sent it and what would be delivered. */
  held?: { from: string; preview: string; shortened?: boolean };
  cursor: number;
  multi: boolean;
  footer: string;
}

const FOOTER_RE = /(Enter to (confirm|select|continue)|Esc to (cancel|reject|go back|exit)|Space to select|to navigate|Tab to amend|Esc to close)/i;
const CURSOR_RE = /^(\s*)([❯›>])\s+(.*)$/;
const CHECK_RE = /^\[([ ✔✓x×])\]\s+(.*)$/;
/** Tallest input box we still recognise (a long prompt Claude put back after an interrupt can be many lines). */
const INPUT_MAX_LINES = 30;
/** Claude's greyed hints in an empty input box: not text anyone typed or said. */
const HINT_RE = /^(Press up to edit queued messages|Try ".*"|\? for shortcuts)$/;
const RULE_RE = /^[\s─━═╌—-]{20,}$/;
/** A horizontal rule, possibly with a label in it ("──── boxy ─"). */
function isRuleish(l: string): boolean {
  const t = l.trim();
  if (t.length < 20) return false;
  const box = (t.match(/[─━═╌▔▁]/g) ?? []).length;
  return box / t.length >= 0.6;
}

export class Screen {
  term: InstanceType<typeof Terminal>;
  private ser: InstanceType<typeof SerializeAddon>;
  constructor(cols: number, rows: number) {
    this.term = new Terminal({ cols, rows, scrollback: 3000, allowProposedApi: true });
    this.ser = new SerializeAddon();
    this.term.loadAddon(this.ser as never);
  }
  write(data: string): Promise<void> {
    return new Promise((r) => this.term.write(data, r));
  }
  /**
   * Resized like tmux: no reflow, rows cut at the new width. With xterm's reflow, a phone narrowing the terminal
   * re-wrapped what Claude had drawn at the old width, and its full-width rules came back broken across lines in the
   * snapshot a page gets when it attaches (#41: after the move to the direct channel). Claude redraws its part anyway.
   * Both steps use xterm internals (there is no option for it without its Windows heuristics, which join lines); if
   * they ever go away, this falls back to xterm's own reflow.
   */
  resize(cols: number, rows: number) {
    const narrower = cols < this.term.cols;
    const bufs = this.buffers();
    for (const b of bufs) try { Object.defineProperty(b, '_isReflowEnabled', { get: () => false, configurable: true }); } catch { /* fall back */ }
    this.term.resize(cols, rows);
    if (narrower) this.crop(bufs);
  }
  private buffers(): any[] {
    try { const c = (this.term as any)._core; return [c.buffers.normal, c.buffers.alt].filter(Boolean); } catch { return []; }
  }
  private crop(bufs: any[]) {
    try {
      const cols = this.term.cols;
      for (const buf of bufs) {
        const fill = buf.getNullCell?.();
        for (let i = 0; i < buf.lines.length; i++) { const l = buf.lines.get(i); if (l && l.length > cols) l.resize(cols, fill); }
      }
    } catch { /* see above */ }
  }
  /** ANSI snapshot to replay into a browser terminal. */
  snapshot(): string { return this.ser.serialize({ scrollback: 1000 }); }
  get cols() { return this.term.cols; }
  get rows() { return this.term.rows; }

  /** The visible viewport as plain lines. */
  lines(): string[] {
    const b = this.term.buffer.active;
    const out: string[] = [];
    for (let i = b.viewportY; i < b.viewportY + this.term.rows; i++) out.push(b.getLine(i)?.translateToString(true, 0, this.term.cols) ?? ''); // a row drawn wider keeps its tail (no reflow): not shown
    return out;
  }

  /** True while Claude shows its "esc to interrupt" working indicator. */
  busy(lines = this.lines()): boolean {
    return lines.some((l) => /esc to interrupt/i.test(l));
  }

  /** The prompt box is drawn and no menu is open: Claude is ready for input. */
  ready(lines = this.lines()): boolean {
    if (this.dialog(lines)) return false;
    // The input box is the LAST pair of rules on screen with a ❯ line between them, and only the
    // status footer below it. Old prompts in a resumed conversation also start with ❯, so they don't count.
    const rules: number[] = [];
    // A long voice level meter (❯ ▁▂▃…) is made of box characters too; it is input, not a rule.
    lines.forEach((l, i) => { if (isRuleish(l) && !/^\s*❯/.test(l)) rules.push(i); });
    if (rules.length < 2) return false;
    const bottom = rules[rules.length - 1], top = rules[rules.length - 2];
    if (bottom - top > INPUT_MAX_LINES + 1) return false;
    const below = lines.slice(bottom + 1).filter((l) => l.trim()).length;
    return below <= 4 && /^\s*❯/.test(lines[top + 1] ?? '');
  }

  /** Text in the input box (after ❯), or null when the input box isn't the last thing on screen. */
  inputText(lines = this.lines()): string | null {
    const rules: number[] = [];
    lines.forEach((l, i) => { if (isRuleish(l) && !/^\s*❯/.test(l)) rules.push(i); });
    if (rules.length < 2) return null;
    const bottom = rules[rules.length - 1], top = rules[rules.length - 2];
    if (bottom - top > INPUT_MAX_LINES + 1 || !/^\s*❯/.test(lines[top + 1] ?? '')) return null;
    return lines.slice(top + 1, bottom).map((l, i) => (i === 0 ? l.replace(/^\s*❯\s?/, '') : l.trim())).join('\n').trim();
  }

  /**
   * The real text in Claude's input box: what was typed, said or put back, cell by cell without the dim ones
   * (Claude's ghost prompt suggestion and hints are SGR 2, identical to input as plain text). Trailing level
   * meter and blanks dropped. '' when the box is empty, null when no input box is the last thing on screen.
   */
  typedText(lines = this.lines()): string | null {
    const rules: number[] = [];
    lines.forEach((l, i) => { if (isRuleish(l) && !/^\s*❯/.test(l)) rules.push(i); });
    if (rules.length < 2) return null;
    const bottom = rules[rules.length - 1], top = rules[rules.length - 2];
    if (bottom - top > INPUT_MAX_LINES + 1 || !/^\s*❯/.test(lines[top + 1] ?? '')) return null;
    const b = this.term.buffer.active;
    const cell = b.getNullCell();
    const rows: string[] = [];
    for (let i = top + 1; i < bottom; i++) {
      const line = b.getLine(b.viewportY + i);
      if (!line) continue;
      let out = '';
      for (let x = 0; x < this.term.cols; x++) {
        if (!line.getCell(x, cell)) break;
        if (cell.getWidth() === 0) continue; // the right half of a wide character
        out += cell.isDim() ? ' ' : (cell.getChars() || ' ');
      }
      rows.push(rows.length === 0 ? out.replace(/^\s*❯\s?/, '').trimEnd() : out.trim());
    }
    const t = rows.join('\n').replace(/[▁▂▃▄▅▆▇█\s]+$/u, '').trim();
    return HINT_RE.test(t) ? '' : t;
  }

  /**
   * What dictation has written so far: the input box only, without the level meter or cursor at its end and
   * without Claude's greyed hints. '' when there is none. Reading the box (not the whole screen) keeps the
   * spinner and the streaming reply above it out.
   */
  dictationText(lines = this.lines()): string {
    const t = (this.inputText(lines) ?? '').replace(/[▁▂▃▄▅▆▇█\s]+$/u, '').trim();
    return HINT_RE.test(t) ? '' : t;
  }

  /**
   * Claude's /voice is recording. Claude draws its voice state in one of two places: right-aligned above the input
   * box ("listening…", or "● REC" in tap mode), or, when its footer hint row is free, as a hint under the box
   * ("listening…"). The box itself shows a level meter, then the words so far with the meter at their end.
   */
  recording(lines = this.lines()): boolean {
    const t = this.inputText(lines);
    if (t !== null && t !== '' && /^[▁▂▃▄▅▆▇█\s]+$/.test(t)) return true;
    return lines.some((l) => /●\s*REC\b/.test(l) || /^\s{20,}listening…\s*$/.test(l)) || this.footer(lines).some((l) => /(^|\s)listening…/.test(l));
  }

  /** Claude lost its microphone (our PulseAudio died mid-recording). */
  micLost(lines = this.lines()): boolean {
    return lines.some((l) => /dictation stopped: lost the microphone/i.test(l));
  }

  /**
   * Claude is turning a recording into text: "Transcribing…" right-aligned above the box, or "processing…" as the
   * footer hint under it (the same state, drawn where Claude has room). The box holds interim text until it goes.
   */
  transcribing(lines = this.lines()): boolean {
    return lines.some((l) => /^\s{20,}Transcribing…\s*$/.test(l)) || this.footer(lines).some((l) => /(^|\s)(processing|Transcribing)…/.test(l));
  }

  /** Where Claude is drawing its voice state right now: right-aligned above the box, as the footer hint, or nowhere. */
  voiceDrawnAt(lines = this.lines()): 'above' | 'footer' | null {
    if (lines.some((l) => /^\s{20,}(listening|Transcribing)…\s*$/.test(l) || /●\s*REC\b/.test(l))) return 'above';
    if (this.footer(lines).some((l) => /(^|\s)(listening|processing|Transcribing)…/.test(l))) return 'footer';
    return null;
  }

  /** The status lines under the prompt box (mode, background tasks, cost…). */
  footer(lines = this.lines()): string[] {
    let last = -1;
    lines.forEach((l, i) => { if (isRuleish(l)) last = i; });
    if (last < 0) return [];
    return lines.slice(last + 1).map((l) => l.trim()).filter(Boolean).slice(0, 4);
  }

  dialog(lines = this.lines()): Dialog | null {
    const held = heldMessage(lines);
    if (held) return held;
    // The menu footer must be the last real line on screen: only blank lines or rule lines
    // (which may carry the session name) may follow it. Text that merely mentions "Enter to confirm"
    // higher up (an agent working on this repo, a log) is not a menu.
    let footerIdx = -1;
    for (let i = lines.length - 1; i >= 0; i--) {
      const l = lines[i];
      if (!l.trim() || isRuleish(l)) continue;
      if (FOOTER_RE.test(l) && l.trim().length < 120) footerIdx = i;
      break;
    }
    if (footerIdx < 0) return null;
    // The selected option carries the ❯ cursor.
    let cursorIdx = -1;
    for (let i = footerIdx - 1; i >= Math.max(0, footerIdx - 25); i--) if (CURSOR_RE.test(lines[i])) { cursorIdx = i; break; }
    if (cursorIdx < 0) return null;
    // The option block: the run of non-empty lines around the cursor, ending before the footer.
    let start = cursorIdx;
    while (start - 1 >= 0 && lines[start - 1].trim() !== '' && !isRuleish(lines[start - 1]) && !/\?\s*$/.test(lines[start - 1])) start--;
    let end = cursorIdx;
    while (end + 1 < footerIdx && lines[end + 1].trim() !== '' && !isRuleish(lines[end + 1])) end++;
    const block = lines.slice(start, end + 1);
    const optIndent = (l: string) => {
      const m = CURSOR_RE.exec(l);
      return m ? m[1].length + 2 : l.length - l.trimStart().length;
    };
    const baseIndent = optIndent(lines[cursorIdx]);
    const options: DialogOption[] = [];
    let cursor = 0;
    for (const raw of block) {
      const m = CURSOR_RE.exec(raw);
      let text = (m ? m[3] : raw).trim();
      const indent = optIndent(raw);
      // A line indented deeper than the options and not numbered is a wrapped description: fold it in.
      if (!m && indent > baseIndent + 1 && options.length && !/^\d+\.\s/.test(text) && !CHECK_RE.test(text) && !/^(Enable|Confirm|Done|Submit)\b/i.test(text)) {
        options[options.length - 1].label += ' ' + text;
        continue;
      }
      text = text.replace(/^\d+\.\s+/, '');
      const c = CHECK_RE.exec(text);
      if (m) cursor = options.length;
      options.push({ index: options.length, label: c ? c[2] : text, checkbox: !!c, checked: !!c && c[1] !== ' ', });
    }
    if (options.length < 1) return null;
    // Title/body: the text above the block, up to the previous rule.
    const above: string[] = [];
    for (let i = start - 1; i >= 0 && above.length < 14; i--) {
      if (isRuleish(lines[i])) break;
      above.unshift(lines[i].replace(/^[\s│]+|[\s│]+$/g, ''));
    }
    const body = above.join('\n').replace(/\n{2,}/g, '\n\n').trim().split('\n');
    const title = [...body].reverse().find((l) => l.trim().endsWith('?')) ?? body.find((l) => l.trim()) ?? 'Claude is asking';
    const multi = options.some((o) => o.checkbox);
    const key = `${title}|${options.map((o) => o.label).join('|')}`.slice(0, 400);
    const rest = body.filter((l) => l.trim() !== title.trim());
    while (rest.length && !rest[0].trim()) rest.shift();
    return { key, title: title.trim(), body: rest, options, cursor, multi, footer: lines[footerIdx].trim() };
  }
}

/**
 * Claude Code's held cross-session message (#20). A session in another permission mode sent a message and Claude
 * holds it for the person: no "Enter to confirm" footer, so the generic menu reader misses it. On screen:
 *
 *   Held message from another session
 *   Another Claude session sent a message: from uds:… (peer claims name: CCC-Dev)
 *   The sending session's permission mode class doesn't match this session's, …
 *   Message body (this is what will be delivered):
 *   ╌╌╌╌╌╌╌╌
 *   <the message>
 *   ╌╌╌╌╌╌╌╌
 *   ❯ Deny — drop it and tell the sender it was declined
 *     Deliver this message to Claude
 *   ctrl+x a to always deliver ›
 */
export function heldMessage(lines: string[]): Dialog | null {
  const confirm = heldConfirm(lines);
  if (confirm) return confirm;
  let top = -1;
  for (let i = lines.length - 1; i >= 0; i--) if (lines[i].trim() === 'Held message from another session') { top = i; break; }
  if (top < 0) return null;
  const dashes = (l: string) => { const t = l.trim(); return t.length >= 10 && /^[╌┄┈-]+$/.test(t); };
  const r1 = lines.findIndex((l, i) => i > top && dashes(l));
  const r2 = lines.findIndex((l, i) => i > r1 && r1 >= 0 && dashes(l));
  if (r1 < 0 || r2 < 0) return null;
  const header = lines.slice(top + 1, r1).map((l) => l.trim()).join(' ').replace(/\s+/g, ' ');
  const from = /peer claims\s+name:\s*([^)]+)\)/.exec(header)?.[1].trim() || /from-name="([^"]+)"/.exec(header)?.[1] || 'another session';
  // Long messages come quoted ("│ …") and cut, with a note that the full body is delivered on approve.
  let shortened = false;
  const preview = lines.slice(r1 + 1, r2).map((l) => l.replace(/\s+$/, '').replace(/^ /, '').replace(/^│ ?/, ''))
    .filter((l) => { if (/^…\[.*full body will be delivered.*\]$/.test(l.trim())) { shortened = true; return false; } return true; })
    .join('\n').trim() + (shortened ? '…' : '');
  const options: DialogOption[] = [];
  let cursor = 0, tail = '';
  for (let i = r2 + 1; i < lines.length; i++) {
    const t = lines[i].trim();
    if (!t || isRuleish(lines[i])) { if (options.length) break; continue; }
    if (/^ctrl\+x\b/i.test(t)) { tail = t; break; }
    const m = CURSOR_RE.exec(lines[i]);
    const label = (m ? m[3] : t).trim();
    if (m) cursor = options.length;
    // Short labels for the card; the full wording stays on the Terminal.
    const short = /^Deny\b/i.test(label) ? 'Deny' : /^Deliver\b/i.test(label) ? 'Deliver' : label;
    options.push({ index: options.length, label: short, checkbox: false, checked: false });
  }
  if (!options.length) return null;
  if (/always deliver/i.test(tail)) options.push({ index: options.length, label: 'Always deliver', checkbox: false, checked: false, keys: '\x18a' });
  const reason = /(The sending session[^.]*\.|[^.]*wasn't delivered automatically\.)/.exec(header)?.[1] ?? '';
  return {
    key: `held|${from}|${preview.slice(0, 200)}|${options.map((o) => o.label).join('|')}`.slice(0, 400),
    title: `Held message from ${from}`, body: [preview, reason].filter(Boolean), options, cursor, multi: false,
    footer: tail || 'Held message', held: { from, preview, shortened },
  };
}

/** Claude's follow-up to "ctrl+x a": "Always deliver held messages?" with No / Yes rows and no footer. */
const HELD_CONFIRM_RE = /^(Always deliver held messages\?|Always deliver in every session on this computer\?)$/;
function heldConfirm(lines: string[]): Dialog | null {
  let top = -1;
  for (let i = lines.length - 1; i >= 0; i--) if (HELD_CONFIRM_RE.test(lines[i].trim())) { top = i; break; }
  if (top < 0) return null;
  // The options are the run of lines around the ❯ cursor (wherever it stands); the text above them is the body.
  let end = top + 1;
  while (end < lines.length && !isRuleish(lines[end])) end++;
  let c = -1;
  for (let i = top + 1; i < end; i++) if (CURSOR_RE.test(lines[i])) c = i;
  if (c < 0) return null;
  let first = c, last = c;
  while (first - 1 > top && lines[first - 1].trim()) first--;
  while (last + 1 < end && lines[last + 1].trim()) last++;
  const options: DialogOption[] = [];
  let cursor = 0;
  for (let i = first; i <= last; i++) {
    const m = CURSOR_RE.exec(lines[i]);
    if (m) cursor = options.length;
    options.push({ index: options.length, label: (m ? m[3] : lines[i]).trim(), checkbox: false, checked: false });
  }
  const body = lines.slice(top + 1, first).map((l) => l.trim()).filter(Boolean);
  if (options.length < 2) return null;
  const title = lines[top].trim();
  return { key: `held-confirm|${title}|${options.map((o) => o.label).join('|')}`.slice(0, 400), title, body: body.slice(0, 4), options, cursor, multi: false, footer: 'Esc to go back' };
}

/**
 * Claude shows a long pasted prompt as "[Pasted text #3 +11 lines]" in its input box (also when it puts queued
 * prompts back after an interrupt). Put the real text back from what we know was sent: the newest candidate
 * with that many lines, each used once. A placeholder we can't match stays as it is.
 */
export function expandPastes(text: string, candidates: string[]): string {
  const pool = [...candidates];
  const re = /\[Pasted text #\d+(?: \+(\d+) lines?)?\]/g;
  const found = [...text.matchAll(re)];
  // Last placeholder first, taking the newest match: several queued prompts come back oldest first.
  const subs = new Map<number, string>();
  for (const m of found.reverse()) {
    const lines = m[1] ? Number(m[1]) + 1 : 1;
    for (let i = pool.length - 1; i >= 0; i--) {
      if (pool[i].split('\n').length === lines) { subs.set(m.index!, pool.splice(i, 1)[0]); break; }
    }
  }
  return text.replace(re, (ph, _n, at: number) => subs.get(at) ?? ph);
}
