// The live terminal: the real Claude TUI, one tap away from any agent. On touch screens a key bar gives
// the keys a phone keyboard lacks.
import { useEffect, useRef } from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { onTerm, wsSend } from '../api.ts';
import { getState } from '../store.ts';

const KEYS: [string, string][] = [
  ['Esc', '\x1b'], ['Tab', '\t'], ['⇧Tab', '\x1b[Z'], ['↑', '\x1b[A'], ['↓', '\x1b[B'], ['←', '\x1b[D'], ['→', '\x1b[C'],
  ['⏎', '\r'], ['^C', '\x03'], ['^O', '\x0f'], ['^R', '\x12'],
];

function cssVar(n: string, fb: string) { return getComputedStyle(document.documentElement).getPropertyValue(n).trim() || fb; }

export function Terminal({ id, running, onWake }: { id: string; running: boolean; onWake: () => void }) {
  const host = useRef<HTMLDivElement>(null);
  const term = useRef<XTerm | null>(null);

  useEffect(() => {
    if (!host.current || !running) return;
    const t = new XTerm({
      fontFamily: 'ui-monospace, "Cascadia Mono", "SF Mono", Menlo, Consolas, monospace',
      fontSize: matchMedia('(max-width: 899px)').matches ? 11 : 13, lineHeight: 1.15, cursorBlink: true, scrollback: 3000,
      allowProposedApi: true, convertEol: false,
      theme: { background: cssVar('--term-bg', '#121316'), foreground: cssVar('--text', '#ecedee'), cursor: cssVar('--text', '#ecedee'), selectionBackground: '#3a3d44' },
    });
    const fit = new FitAddon();
    t.loadAddon(fit);
    t.open(host.current);
    term.current = t;
    // The PTY is shared (and the server reads Claude's menus from it), so a phone never shrinks it:
    // narrow screens keep the box's size and scroll sideways instead.
    const narrow = matchMedia('(max-width: 699px)').matches;
    let size = { cols: t.cols, rows: t.rows };
    const doFit = () => {
      if (narrow) { if (t.cols !== size.cols || t.rows !== size.rows) t.resize(size.cols, size.rows); return; }
      try { fit.fit(); } catch { return; }
      wsSend({ type: 'term.resize', id, cols: t.cols, rows: t.rows });
    };
    if (getState().demo) {
      t.write('\x1b[2m Demo mode: the live terminal attaches to the real Claude session on the box.\x1b[0m\r\n\r\n');
      t.write(' \x1b[1m>\x1b[0m ');
    }
    onTerm((m) => {
      if (m.type === 'reconnected') { wsSend({ type: 'term.sub', id }); return; }
      if (m.id !== id) return;
      if (m.type === 'term.snap') { if (m.cols && m.rows) size = { cols: m.cols, rows: m.rows }; t.reset(); doFit(); t.write(m.data ?? ''); }
      else t.write(m.data);
    });
    wsSend({ type: 'term.sub', id });
    const sub = t.onData((d) => wsSend({ type: 'term.in', id, data: d }));
    const ro = new ResizeObserver(() => doFit());
    ro.observe(host.current);
    requestAnimationFrame(doFit);
    return () => { ro.disconnect(); sub.dispose(); onTerm(null); wsSend({ type: 'term.unsub' }); t.dispose(); term.current = null; };
  }, [id, running]);

  if (!running) {
    return (
      <div className="term-asleep">
        <p className="muted">This agent is asleep, so there is no terminal.</p>
        <button className="btn primary" onClick={onWake}>Wake it</button>
      </div>
    );
  }
  return (
    <div className="term-wrap">
      <div className="term-scroll"><div ref={host} className="term" /></div>
      <div className="keybar" role="toolbar" aria-label="Terminal keys">
        {KEYS.map(([label, seq]) => (
          <button key={label} onMouseDown={(e) => e.preventDefault()} onClick={() => { wsSend({ type: 'term.in', id, data: seq }); term.current?.focus(); }}>{label}</button>
        ))}
      </div>
    </div>
  );
}
