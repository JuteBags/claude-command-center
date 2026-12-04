// Typing probe (owner's phone: keyboard keys don't reach the composer, voice does). Off unless switched on by
// opening #/debug-input once (Chrome and the installed app share storage); #/debug-input-off switches it off.
// Shows which element has focus and the last keyboard/input events, so a screenshot says where keys go.
import { useEffect, useState } from 'react';

const KEY = 'ccc.debugInput';
const desc = (el: Element | null) => !el ? 'none' : `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}${el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : ''}${el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement ? ` len=${el.value.length}` : ''}`;

export function InputDebug() {
  const [on, setOn] = useState(() => { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } });
  const [lines, setLines] = useState<string[]>([]);
  const [focus, setFocus] = useState('');
  useEffect(() => {
    const h = () => {
      if (location.hash === '#/debug-input') { localStorage.setItem(KEY, '1'); setOn(true); history.replaceState(null, '', '#/inbox'); window.dispatchEvent(new HashChangeEvent('hashchange')); }
      if (location.hash === '#/debug-input-off') { localStorage.removeItem(KEY); setOn(false); history.replaceState(null, '', '#/inbox'); window.dispatchEvent(new HashChangeEvent('hashchange')); }
    };
    h(); window.addEventListener('hashchange', h); return () => window.removeEventListener('hashchange', h);
  }, []);
  useEffect(() => {
    if (!on) return;
    const t0 = performance.now();
    const log = (e: Event) => {
      const k = e as KeyboardEvent & InputEvent & CompositionEvent;
      const what = e.type.startsWith('key') ? `${k.key}/${k.keyCode}` : e.type === 'beforeinput' || e.type === 'input' ? `${k.inputType ?? ''} "${k.data ?? ''}"` : e.type.startsWith('composition') ? `"${k.data ?? ''}"` : '';
      const line = `${((performance.now() - t0) / 1000).toFixed(1)} ${e.type} ${what} @${desc(e.target as Element)}${e.defaultPrevented ? ' PREVENTED' : ''}`;
      setLines((l) => [...l.slice(-9), line]);
      setFocus(desc(document.activeElement));
    };
    const types = ['keydown', 'keyup', 'beforeinput', 'input', 'compositionstart', 'compositionupdate', 'compositionend', 'focusin', 'focusout'];
    // Bubble phase on window: runs after the page's own handlers, so PREVENTED means someone cancelled it.
    for (const t of types) window.addEventListener(t, log);
    const iv = setInterval(() => setFocus(desc(document.activeElement)), 1000);
    return () => { for (const t of types) window.removeEventListener(t, log); clearInterval(iv); };
  }, [on]);
  if (!on) return null;
  return (
    <div style={{ position: 'fixed', top: 'calc(var(--vvt, 0px) + 52px)', left: 6, right: 6, zIndex: 99999, pointerEvents: 'none', background: 'rgba(0,0,0,.82)', color: '#9f9', font: '10px/1.3 ui-monospace, monospace', padding: 6, borderRadius: 8, whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>
      {`focus: ${focus}\n${lines.join('\n') || '(type something)'}`}
    </div>
  );
}
