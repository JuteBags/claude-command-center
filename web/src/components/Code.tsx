// Code that is easy to read: line numbers, optional wrap, and syntax colours once the highlighter has loaded (plain
// text first, so a file is never blank while it loads). Used by the Files viewer and by code blocks in chat.
import { useEffect, useState } from 'react';
import { highlightLines } from '../highlight.ts';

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
  return lines
    ? <pre className="code" data-lang={lang ?? undefined}><code dangerouslySetInnerHTML={{ __html: lines.join('\n') }} /></pre>
    : <pre className="code"><code>{code}</code></pre>;
}
