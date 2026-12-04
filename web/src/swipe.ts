// Side swipes on the phone: swipe left/right to move to the next/previous tab, or (inside an agent) the
// next/previous agent. A swipe counts only when it is clearly sideways, long enough and quick, and never when it
// starts somewhere that already uses sideways touch: text fields, the terminal, sheets and decisions, anything
// that scrolls sideways (code, wide tables), or the screen edges (Android's back gesture lives there).
import { useEffect, type RefObject } from 'react';

export const SWIPE_MIN_PX = 60;
export const SWIPE_RATIO = 1.8; // sideways travel must beat vertical travel by this much
export const SWIPE_MAX_MS = 700;
export const EDGE_PX = 24;

export type SwipeDir = 'left' | 'right';

/** Pure: a finished touch's travel and duration -> a swipe direction, or null. */
export function classifySwipe(dx: number, dy: number, ms: number): SwipeDir | null {
  if (ms > SWIPE_MAX_MS || Math.abs(dx) < SWIPE_MIN_PX || Math.abs(dx) < SWIPE_RATIO * Math.abs(dy)) return null;
  return dx < 0 ? 'left' : 'right';
}

const OWN_TOUCH = 'input, textarea, select, [contenteditable="true"], .xterm, [role="dialog"], [role="menu"], .decision, .hold-btn, [data-noswipe]';

/** True when the touch started on something that handles sideways touch itself. */
export function blocked(target: EventTarget | null, root: HTMLElement): boolean {
  let el = target instanceof Element ? target : null;
  if (!el || el.closest(OWN_TOUCH)) return true;
  for (; el && el !== root; el = el.parentElement) {
    if (el.scrollWidth > el.clientWidth + 2) {
      const ox = getComputedStyle(el).overflowX;
      if (ox === 'auto' || ox === 'scroll') return true;
    }
  }
  return false;
}

/** Calls onSwipe for a side swipe that starts inside ref's element. */
export function useSideSwipe(ref: RefObject<HTMLElement | null>, onSwipe: (d: SwipeDir) => void, enabled = true) {
  useEffect(() => {
    const el = ref.current;
    if (!el || !enabled) return;
    let start: { x: number; y: number; t: number } | null = null;
    const down = (e: TouchEvent) => {
      const t = e.touches[0];
      start = e.touches.length === 1 && t.clientX > EDGE_PX && t.clientX < innerWidth - EDGE_PX && !blocked(e.target, el)
        ? { x: t.clientX, y: t.clientY, t: performance.now() } : null;
    };
    const up = (e: TouchEvent) => {
      if (!start) return;
      const t = e.changedTouches[0];
      const d = classifySwipe(t.clientX - start.x, t.clientY - start.y, performance.now() - start.t);
      start = null;
      if (d && !(getSelection()?.toString())) onSwipe(d);
    };
    const cancel = () => { start = null; };
    el.addEventListener('touchstart', down, { passive: true });
    el.addEventListener('touchend', up, { passive: true });
    el.addEventListener('touchcancel', cancel, { passive: true });
    return () => { el.removeEventListener('touchstart', down); el.removeEventListener('touchend', up); el.removeEventListener('touchcancel', cancel); };
  }, [ref, onSwipe, enabled]);
}

/**
 * Change the screen with a sideways slide ('fwd' = new screen comes in from the right). `update` must change the
 * DOM synchronously (flushSync). Without View Transitions or with reduced motion it just runs `update`.
 */
export function slide(dir: 'fwd' | 'back', update: () => void) {
  const doc = document as Document & { startViewTransition?: (cb: () => void) => { finished: Promise<void> } };
  if (!doc.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) { update(); return; }
  const root = document.documentElement;
  root.dataset.tabDir = dir;
  doc.startViewTransition(update).finished.finally(() => { delete root.dataset.tabDir; });
}
