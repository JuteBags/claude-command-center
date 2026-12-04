import { useEffect, useRef, useState } from 'react';
import { cn } from '@/ui/utils';
import { swallowAfterHold } from '@/ui/guard';

/**
 * Press and hold to confirm (docs/VISUAL.md rule 3: Allow on a risky command). The fill shows how long is left.
 * - Touch or mouse: hold `ms`; letting go early, moving more than a few pixels or a scroll taking over cancels it.
 *   A plain click (a tap) does nothing.
 * - Keyboard: hold Enter or Space for `ms`. The key's own click is suppressed, so a short press does nothing.
 * - Screen readers: their activation is a click with no pointer or key before it (detail 0); that confirms, so the
 *   action stays reachable without a hold gesture.
 */
export function HoldButton({ ms = 600, onConfirm, disabled, className, children, label }: {
  ms?: number; onConfirm: () => void; disabled?: boolean; className?: string; children: React.ReactNode; label: string;
}) {
  const [p, setP] = useState(0);
  const start = useRef<number | null>(null);
  const raf = useRef(0);
  const origin = useRef<{ x: number; y: number } | null>(null);
  /** A pointer or key began this press: its click is not a screen reader's. */
  const pressed = useRef(false);
  const done = useRef(false);

  const stop = () => { cancelAnimationFrame(raf.current); start.current = null; origin.current = null; setP(0); };
  useEffect(() => () => cancelAnimationFrame(raf.current), []);
  useEffect(() => { if (disabled) stop(); }, [disabled]);

  const begin = () => {
    if (disabled || start.current !== null) return;
    pressed.current = true; done.current = false;
    navigator.vibrate?.(6); // a light tick: the hold has started
    start.current = performance.now();
    const step = (t: number) => {
      if (start.current === null) return;
      const f = Math.min(1, (t - start.current) / ms);
      setP(f);
      if (f >= 1) {
        // A finger still down when this confirms must not tap whatever takes this button's place (guard.ts layer 1).
        const viaPointer = origin.current !== null;
        done.current = true; stop(); navigator.vibrate?.(20);
        if (viaPointer) swallowAfterHold();
        onConfirm(); return;
      }
      raf.current = requestAnimationFrame(step);
    };
    raf.current = requestAnimationFrame(step);
  };

  return (
    <button
      type="button"
      disabled={disabled}
      aria-label={label}
      aria-description="Press and hold to confirm"
      data-holding={p > 0 ? '' : undefined}
      className={cn(
        'relative isolate overflow-hidden select-none [-webkit-touch-callout:none] [-webkit-user-select:none] touch-pan-y',
        // Holding: the button settles in (scale .97) while an amber fill with a bright leading edge sweeps across.
        'transition-[scale] duration-150 ease-ccc data-holding:scale-[.97] motion-reduce:data-holding:scale-100',
        className,
      )}
      onContextMenu={(e) => e.preventDefault()}
      onPointerDown={(e) => { if (e.button !== 0) return; origin.current = { x: e.clientX, y: e.clientY }; begin(); }}
      onPointerMove={(e) => { const o = origin.current; if (o && Math.hypot(e.clientX - o.x, e.clientY - o.y) > 10) stop(); }}
      onPointerUp={stop}
      onPointerLeave={stop}
      onPointerCancel={stop}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (!e.repeat) begin(); } }}
      onKeyUp={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); stop(); pressed.current = false; } }}
      onBlur={stop}
      onClick={(e) => {
        const fromPress = pressed.current; pressed.current = false;
        if (!fromPress && e.detail === 0 && !done.current) onConfirm();
        done.current = false;
      }}
    >
      <span aria-hidden className="absolute inset-0 -z-10 origin-left bg-[linear-gradient(90deg,rgba(245,190,79,.16),rgba(245,190,79,.38)_92%,rgba(255,226,160,.75))]" style={{ transform: `scaleX(${p})` }} />
      {children}
    </button>
  );
}
