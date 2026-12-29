// Code that is easy to read: line numbers, optional wrap, and syntax colours once the highlighter has loaded (plain
// text first, so a file is never blank while it loads). Used by the Files viewer and by code blocks in chat.
import { useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { copyText } from '../copy.ts';
import { highlightLines } from '../highlight.ts';
import { toast } from '../store.ts';

/** A block of code or output with a Copy button in its corner: it copies all of it, also what is scrolled out of sight. */
export function Copyable({ text, children }: { text: string; children: React.ReactNode }) {
  const [done, setDone] = useState(false), timer = useRef(0);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    if (!(await copyText(text))) return toast('Couldn’t copy. Select the text instead.', 'warn');
    setDone(true); clearTimeout(timer.current); timer.current = window.setTimeout(() => setDone(false), 1600);
  };
  return (
    <div className="copyable">
      {children}
      <button type="button" className={`copy-btn${done ? ' is-done' : ''}`} onClick={(e) => { e.stopPropagation(); void copy(); }} aria-label={done ? 'Copied' : 'Copy code'} title="Copy">
        {done ? <><Check size={14} aria-hidden="true" /><span>Copied</span></> : <Copy size={14} aria-hidden="true" />}
      </button>
    </div>
  );
}

function useHighlight(text: string, lang: string | null) {
  const [lines, setLines] = useState<string[] | null>(null);
  useEffect(() => {
    let alive = true;
    setLines(null);
    if (lang) void highlightLines(text, lang).then((l) => { if (alive) setLines(l); });
    return () => { alive = false; };
  }, [text, lang]);
  return lines;
}

/** The Files viewer: numbered lines; `wrap` folds long lines instead of scrolling sideways. */
export function CodeView({ text, lang, wrap }: { text: string; lang: string | null; wrap: boolean }) {
  const lines = useHighlight(text, lang);
  return (
    <pre className={`fx-code${wrap ? ' wrap' : ''}`} data-lang={lang ?? undefined}>
      <code>
        {lines
          ? lines.map((h, i) => <span key={i} className="ln" dangerouslySetInnerHTML={{ __html: `${h || ' '}\n` }} />)
          : text.split('\n').map((l, i) => <span key={i} className="ln">{l || ' '}{'\n'}</span>)}
      </code>
    </pre>
  );
}

/** A fenced block in a chat message: highlighted when its language is known, scrolls sideways inside itself. */
export function CodeBlock({ code, lang }: { code: string; lang: string | null }) {
  const lines = useHighlight(code, lang);
  return <Copyable text={code}>{lines
    ? <pre className="code" data-lang={lang ?? undefined}><code dangerouslySetInnerHTML={{ __html: lines.join('\n') }} /></pre>
    : <pre className="code"><code>{code}</code></pre>}</Copyable>;
}
