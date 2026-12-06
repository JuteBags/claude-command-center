// The live terminal: the real Claude TUI, one tap away from any agent. On touch screens a key bar gives
// the keys a phone keyboard lacks.
import { useEffect, useRef, useState } from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { onTerm, wsSend } from '../api.ts';
import { getState } from '../store.ts';
import { LONG_MS, SwipeScroll, TouchClick, flingStep } from '../touch.ts';

const KEYS: [string, string][] = [
  ['Esc', '\x1b'], ['Tab', '\t'], ['⇧Tab', '\x1b[Z'], ['↑', '\x1b[A'], ['↓', '\x1b[B'], ['←', '\x1b[D'], ['→', '\x1b[C'],
  ['⏎', '\r'], ['^C', '\x03'], ['^O', '\x0f'], ['^R', '\x12'],
];

function cssVar(n: string, fb: string) { return getComputedStyle(document.documentElement).getPropertyValue(n).trim() || fb; }

/**
 * Touch in the terminal, which is the real Claude TUI on the alternate screen with mouse tracking on:
 * - a vertical swipe scrolls: it becomes wheel steps (one per line of travel, then a fling), which xterm
 *   reports to the app the way a mouse wheel would, so Claude scrolls its own history. In a plain shell
 *   with scrollback it scrolls xterm's own buffer. The page underneath never scrolls.
 * - a short stationary tap is a left click at that cell and a long-press a right click, while the app
 *   wants the mouse. A tap never opens the phone keyboard by itself: the key bar's ⌨ button does.
 * A sideways swipe is left to the browser, which pans a terminal wider than the screen.
 */
function touchInput(t: XTerm, el: HTMLElement, keyboardOn: () => boolean): () => void {
  const g = new TouchClick();
  const sw = new SwipeScroll(16);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let fling = 0; // requestAnimationFrame id
  let held = false; // a finger is down while the app wants the mouse
  const tracking = () => t.modes.mouseTrackingMode !== 'none';
  const screen = () => t.element?.querySelector<HTMLElement>('.xterm-screen') ?? null;
  const lineHeight = () => { const s = screen(); return s && t.rows ? s.clientHeight / t.rows : 16; };
  const click = (button: 0 | 2) => {
    const s = screen();
    if (!s) return;
    const { x, y } = g.position;
    const init = { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y, button, buttons: button === 2 ? 2 : 1 };
    s.dispatchEvent(new MouseEvent('mousedown', init));
    s.dispatchEvent(new MouseEvent('mouseup', { ...init, buttons: 0 }));
  };
  /** n wheel steps: negative = back in history. */
  const scroll = (n: number) => {
    if (!n) return;
    if (!tracking() && t.buffer.active.type === 'normal') { t.scrollLines(n); return; }
    const s = screen();
    if (!s) return;
    const r = s.getBoundingClientRect();
    const at = { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
    for (let i = 0; i < Math.min(Math.abs(n), 12); i++) {
      s.dispatchEvent(new WheelEvent('wheel', { ...at, deltaY: Math.sign(n), deltaMode: WheelEvent.DOM_DELTA_LINE, bubbles: true, cancelable: true }));
    }
  };
  const stopFling = () => { cancelAnimationFrame(fling); fling = 0; };
  const startFling = (v: number) => {
    let last = performance.now(), carry = 0;
    const frame = (now: number) => {
      const r = flingStep(v, now - last);
      last = now; v = r.v; carry += r.steps;
      const n = Math.trunc(carry);
      carry -= n;
      scroll(n);
      fling = Math.abs(v) > 3 ? requestAnimationFrame(frame) : 0;
    };
    fling = requestAnimationFrame(frame);
  };
  const start = (e: TouchEvent) => {
    clearTimeout(timer);
    stopFling();
    const p = e.touches[0];
    const now = performance.now();
    sw.linePx = Math.max(8, lineHeight());
    sw.start(p.clientX, p.clientY, now, e.touches.length);
    g.start(p.clientX, p.clientY, now, e.touches.length);
    held = tracking();
    if (e.touches.length !== 1 || !held) return;
    timer = setTimeout(() => {
      if (tracking() && g.long(performance.now())) { navigator.vibrate?.(12); click(2); }
    }, LONG_MS);
  };
  const move = (e: TouchEvent) => {
    const p = e.touches[0];
    if (!p) return;
    if (!g.move(p.clientX, p.clientY)) clearTimeout(timer);
    const n = sw.move(p.clientX, p.clientY, performance.now());
    if (sw.mode === 'scroll') {
      e.preventDefault(); // ours: neither the page nor xterm's own touch scrolling may move
      e.stopPropagation();
      scroll(n);
    }
  };
  const end = (e: TouchEvent) => {
    clearTimeout(timer);
    if (!e.touches.length) held = false;
    const v = sw.end(performance.now());
    if (v) startFling(v);
    const r = g.end(performance.now());
    if (r === 'long') { e.preventDefault(); return; } // no emulated click or callout after the right click
    if (r === 'tap') {
      // We act on taps ourselves: the browser's emulated mouse events would focus xterm (keyboard up).
      e.preventDefault();
      if (tracking()) click(0); // xterm focuses itself on that mousedown
      if (keyboardOn()) t.focus(); else t.blur();
    }
  };
  const cancel = () => { clearTimeout(timer); g.cancel(); sw.end(0); held = false; };
  // The browser's long-press menu would cover the terminal (and may fire just before our right click).
  const menu = (e: Event) => { if (held || g.longFired) e.preventDefault(); };
  // Capture phase: we decide before xterm's own touch handlers on its inner elements.
  el.addEventListener('touchstart', start, { passive: true, capture: true });
  el.addEventListener('touchmove', move, { passive: false, capture: true });
  el.addEventListener('touchend', end, { passive: false, capture: true });
  el.addEventListener('touchcancel', cancel, { capture: true });
  el.addEventListener('contextmenu', menu);
  return () => {
    clearTimeout(timer);
    stopFling();
    el.removeEventListener('touchstart', start, { capture: true });
    el.removeEventListener('touchmove', move, { capture: true });
    el.removeEventListener('touchend', end, { capture: true });
    el.removeEventListener('touchcancel', cancel, { capture: true });
    el.removeEventListener('contextmenu', menu);
  };
}

/**
 * After a narrowing resize, cut every row to the new width. xterm keeps the cells past it (a snapshot painted at
 * the box's 120 columns keeps its rules' ends), and the glyph just past the edge can bleed a pixel into the
 * screen. Private API, guarded: if it moves, the only cost is that pixel.
 */
function crop(t: XTerm) {
  try {
    const core = (t as any)._core;
    for (const buf of [core.buffers.normal, core.buffers.alt]) {
      if (!buf) continue;
      const fill = buf.getNullCell?.();
      for (let i = 0; i < buf.lines.length; i++) { const l = buf.lines.get(i); if (l && l.length > t.cols) l.resize(t.cols, fill); }
    }
    t.refresh(0, t.rows - 1);
  } catch { /* see above */ }
}

/** Narrower than this and the TUI stops being usable: the terminal scrolls sideways instead. */
const MIN_COLS = 40;

export function Terminal({ id, running, onWake }: { id: string; running: boolean; onWake: () => void }) {
  const host = useRef<HTMLDivElement>(null);
  const term = useRef<XTerm | null>(null);
  // Touch screens: the phone keyboard only comes up from the key bar's ⌨ button, never from a tap.
  const coarse = useRef(matchMedia('(pointer: coarse)').matches).current;
  const [kb, setKb] = useState(!coarse);
  const kbRef = useRef(kb);
  kbRef.current = kb;
  const keyboard = (on: boolean) => {
    const t = term.current;
    setKb(on);
    kbRef.current = on;
    if (!t || !coarse) return;
    t.textarea?.setAttribute('inputmode', on ? 'text' : 'none');
    if (on) t.focus(); else t.blur();
  };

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
    if (coarse) t.textarea?.setAttribute('inputmode', kbRef.current ? 'text' : 'none');
    // Fit the PTY to this screen, phones included (the server puts the configured size back when we leave).
    // Debounced: the phone keyboard animates the height, and each size makes Claude redraw everything.
    let sent = { cols: 0, rows: 0 };
    let fitTimer: ReturnType<typeof setTimeout> | undefined;
    const doFit = () => {
      const d = fit.proposeDimensions();
      if (!d || !Number.isFinite(d.cols) || !Number.isFinite(d.rows) || d.rows < 5) return;
      const cols = Math.max(MIN_COLS, d.cols), rows = d.rows;
      if (cols !== t.cols || rows !== t.rows) { const narrower = cols < t.cols; t.resize(cols, rows); if (narrower) crop(t); }
      if (cols !== sent.cols || rows !== sent.rows) { sent = { cols, rows }; wsSend({ type: 'term.resize', id, cols, rows }); }
      t.refresh(0, t.rows - 1); // never leave a blank canvas after the keyboard goes away
    };
    const fitSoon = (ms = 90) => { clearTimeout(fitTimer); fitTimer = setTimeout(doFit, ms); };
    if (getState().demo) {
      t.write('\x1b[2m Demo mode: the live terminal attaches to the real Claude session on the box.\x1b[0m\r\n\r\n');
      t.write(' \x1b[1m>\x1b[0m ');
    }
    onTerm((m) => {
      if (m.type === 'reconnected') { sent = { cols: 0, rows: 0 }; wsSend({ type: 'term.sub', id }); return; }
      if (m.id !== id) return;
      if (m.type === 'term.snap') {
        // Paint the server's screen at its own size, then fit: Claude redraws at ours.
        t.reset();
        // Then always tell the server our size (even when it's the same): this socket becomes the one that sized
        // the terminal, so the configured size goes back when we leave (#33: after the move to the direct channel).
        if (m.cols && m.rows) t.resize(m.cols, m.rows);
        sent = { cols: 0, rows: 0 };
        t.write(m.data ?? '', () => fitSoon(0));
      } else t.write(m.data);
    });
    wsSend({ type: 'term.sub', id });
    const sub = t.onData((d) => wsSend({ type: 'term.in', id, data: d }));
    const ro = new ResizeObserver(() => fitSoon());
    ro.observe(host.current);
    // The keyboard closed some other way (Back, swipe down): the ⌨ button shows it as off again.
    const full = () => Math.max(innerHeight, window.visualViewport?.height ?? 0);
    let tall = full(), shrunk = false;
    const vv = () => {
      const h = window.visualViewport?.height ?? innerHeight;
      if (!kbRef.current) { tall = Math.max(tall, h); shrunk = false; return; }
      if (h < tall - 120) shrunk = true;
      else if (shrunk && h > tall - 80) { shrunk = false; keyboard(false); }
    };
    window.visualViewport?.addEventListener('resize', vv);
    const blur = () => { if (coarse && kbRef.current) setTimeout(() => { if (document.activeElement !== t.textarea) keyboard(false); }, 150); };
    t.textarea?.addEventListener('blur', blur);
    const untouch = touchInput(t, host.current, () => kbRef.current);
    return () => {
      clearTimeout(fitTimer); untouch(); ro.disconnect(); sub.dispose(); onTerm(null);
      window.visualViewport?.removeEventListener('resize', vv);
      t.textarea?.removeEventListener('blur', blur);
      wsSend({ type: 'term.unsub' }); t.dispose(); term.current = null;
    };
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
      <div className="term-scroll"><div className="term-pad"><div ref={host} className="term" /></div></div>
      <div className="keybar" role="toolbar" aria-label="Terminal keys">
        {coarse ? (
          <button className={`kb-toggle${kb ? ' on' : ''}`} aria-pressed={kb} aria-label={kb ? 'Hide keyboard' : 'Show keyboard'}
            onMouseDown={(e) => e.preventDefault()} onClick={() => keyboard(!kb)}>⌨</button>
        ) : null}
        {KEYS.map(([label, seq]) => (
          <button key={label} onMouseDown={(e) => e.preventDefault()} onClick={() => { wsSend({ type: 'term.in', id, data: seq }); if (kbRef.current) term.current?.focus(); }}>{label}</button>
        ))}
      </div>
    </div>
  );
}
