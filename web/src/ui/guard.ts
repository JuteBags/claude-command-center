// Stray-tap guards for decisions (#64 safety fix). Answers arrive and leave fast: when one decision is answered the
// next one docks in the same spot, so a finger still on the glass must never answer it. Three layers:
//  1. swallowAfterHold: after a hold-to-allow confirms, the pointerup, touchend and click that follow it are dropped,
//     until the next pointerdown (hold-button.tsx).
//  2. Arrival: a decision that just appeared (docked, opened, or replaced the previous one) ignores taps for ARRIVE_MS
//     and shows its buttons as just-arrived.
//  3. Origin: a tap acts only if its pointerdown started on that same decision id.
// Keyboard and screen-reader activation (a click with detail 0) skips layer 3, never layer 2.

export const ARRIVE_MS = 500;

/** Pure state for layers 2 and 3, one per rendered decision slot. Times are passed in, so tests need no clock. */
export class DecisionGuard {
  id: string;
  arrivedAt: number;
  private downOn: string | null = null;
  constructor(id: string, arrivedAt: number) { this.id = id; this.arrivedAt = arrivedAt; }

  /** The slot now shows `id`. A different id is a new arrival: the clock restarts and old presses don't count. */
  show(id: string, now: number) {
    if (id === this.id) return;
    this.id = id; this.arrivedAt = now; this.downOn = null;
  }
  armed(now: number) { return now - this.arrivedAt >= ARRIVE_MS; }
  /** Returns false when the press must be dropped (it started before the decision was armed). */
  pointerDown(now: number): boolean {
    if (!this.armed(now)) { this.downOn = null; return false; }
    this.downOn = this.id;
    return true;
  }
  /** Returns false when the click must be dropped. */
  click(now: number, detail: number): boolean {
    if (!this.armed(now)) return false;
    if (detail === 0) return true; // keyboard or assistive tech: no pointer involved
    const ok = this.downOn === this.id;
    this.downOn = null;
    return ok;
  }
}

/** Layer 1: drop the release events of a pointer hold that has just confirmed, until the next press begins. */
export function swallowAfterHold(target: Window = window, fallbackMs = 10_000): () => void {
  const types = ['pointerup', 'mouseup', 'touchend', 'click'] as const;
  const drop = (e: Event) => { e.stopImmediatePropagation(); if (e.cancelable) e.preventDefault(); };
  const opts: AddEventListenerOptions = { capture: true, passive: false };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const off = () => {
    for (const t of types) target.removeEventListener(t, drop, opts);
    target.removeEventListener('pointerdown', off, true);
    if (timer) clearTimeout(timer);
  };
  for (const t of types) target.addEventListener(t, drop, opts);
  target.addEventListener('pointerdown', off, true);
  timer = setTimeout(off, fallbackMs);
  return off;
}
