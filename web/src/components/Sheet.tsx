// A sheet slides over where you are and never replaces it. Phone: from the bottom, swipe down to close.
// Desktop: a centred panel. Esc or a tap outside closes it; focus returns to what opened it.
import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

export function Sheet({ title, onClose, children, wide, full }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean; full?: boolean }) {
  const panel = useRef<HTMLDivElement>(null);
  const drag = useRef<{ y: number; dy: number } | null>(null);
  // Keep the latest onClose without re-running the focus effect: callers often pass an inline function,
  // and re-running it on every render would steal focus (and keystrokes) from the field being typed in.
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    const first = panel.current?.querySelector<HTMLElement>('[autofocus], input, textarea, button:not(.sheet-x)');
    (first ?? panel.current)?.focus();
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close.current(); } };
    window.addEventListener('keydown', key, true);
    return () => { window.removeEventListener('keydown', key, true); prev?.focus?.(); };
  }, []);

  const start = (e: React.TouchEvent) => { drag.current = { y: e.touches[0].clientY, dy: 0 }; };
  const move = (e: React.TouchEvent) => {
    if (!drag.current || !panel.current) return;
    drag.current.dy = Math.max(0, e.touches[0].clientY - drag.current.y);
    panel.current.style.transform = `translateY(${drag.current.dy}px)`;
  };
  const end = () => {
    if (!drag.current || !panel.current) return;
    if (drag.current.dy > 90) onClose(); else panel.current.style.transform = '';
    drag.current = null;
  };

  return createPortal(
    <div className="scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={panel} className={`sheet ${wide ? 'wide' : ''} ${full ? 'full' : ''}`} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}>
        <div className="sheet-grab" onTouchStart={start} onTouchMove={move} onTouchEnd={end}><span /></div>
        <div className="sheet-head" onTouchStart={start} onTouchMove={move} onTouchEnd={end}>
          <h2>{title}</h2>
          <button className="icon-btn sheet-x" onClick={onClose} aria-label="Close">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </div>
        <div className="sheet-body">{children}</div>
      </div>
    </div>,
    document.body,
  );
}
