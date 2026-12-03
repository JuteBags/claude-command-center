// Touch as mouse in the live terminal: a short stationary tap is a left click, a long-press a right click.
// Anything that moves (scrolling, swiping) or uses two fingers is left alone. Pure logic, testable with node.

/** Hold this long for a right click. */
export const LONG_MS = 500;
/** A finger that moves farther than this is scrolling, not clicking. */
export const SLOP_PX = 10;

export class TouchClick {
  private x0 = 0;
  private y0 = 0;
  private t0 = 0;
  private live = false;
  /** The long-press already fired its right click during this touch. */
  longFired = false;

  /** A touch began; more than one finger is never a click. */
  start(x: number, y: number, t: number, fingers = 1) {
    this.live = fingers === 1;
    this.longFired = false;
    this.x0 = x; this.y0 = y; this.t0 = t;
  }
  /** The finger moved; returns false once this touch can no longer be a click. */
  move(x: number, y: number): boolean {
    if (this.live && Math.hypot(x - this.x0, y - this.y0) > SLOP_PX) this.live = false;
    return this.live;
  }
  cancel() { this.live = false; }
  /** Called when the long-press timer runs out: true if it should right-click now (only once). */
  long(t: number): boolean {
    if (!this.live || this.longFired || t - this.t0 < LONG_MS) return false;
    this.longFired = true;
    return true;
  }
  /** The finger lifted: 'tap' for a left click, 'long' if this touch was a right click already, else null. */
  end(t: number): 'tap' | 'long' | null {
    const was = this.live;
    this.live = false;
    if (this.longFired) return 'long';
    return was && t - this.t0 < LONG_MS ? 'tap' : null;
  }
  get position() { return { x: this.x0, y: this.y0 }; }
}

/**
 * A vertical swipe as scroll steps. The Claude TUI draws on the alternate screen and scrolls its own history
 * on mouse-wheel reports, so the terminal has no scrollback for the browser to swipe through: we turn finger
 * travel into wheel steps instead, one per text line of travel, and keep going for a moment after a fling.
 * A swipe that starts sideways is left to the browser (it pans a terminal wider than the screen).
 */
export class SwipeScroll {
  private x0 = 0;
  private y0 = 0;
  private last = 0; // y at the last step
  private samples: { y: number; t: number }[] = [];
  /** 'undecided' until the finger leaves the slop, then 'scroll' (vertical) or 'pan' (sideways, not ours). */
  mode: 'idle' | 'undecided' | 'scroll' | 'pan' = 'idle';
  linePx: number;
  constructor(linePx: number) { this.linePx = linePx; }

  start(x: number, y: number, t: number, fingers = 1) {
    this.mode = fingers === 1 ? 'undecided' : 'idle';
    this.x0 = x; this.y0 = y; this.last = y;
    this.samples = [{ y, t }];
  }
  /**
   * The finger moved. Returns the wheel steps to send now: negative = back in history (finger moving down,
   * like a wheel turned up), positive = towards the newest.
   */
  move(x: number, y: number, t: number): number {
    if (this.mode === 'undecided') {
      const dx = Math.abs(x - this.x0), dy = Math.abs(y - this.y0);
      if (Math.max(dx, dy) <= SLOP_PX) return 0;
      this.mode = dy >= dx ? 'scroll' : 'pan';
      this.last = this.y0; // the travel inside the slop counts too
    }
    if (this.mode !== 'scroll') return 0;
    this.samples.push({ y, t });
    while (this.samples.length > 2 && t - this.samples[0].t > 100) this.samples.shift();
    const steps = Math.trunc((y - this.last) / this.linePx);
    this.last += steps * this.linePx;
    return -steps;
  }
  /** The finger lifted: the fling speed in steps per second (same sign as move), 0 if it wasn't flung. */
  end(t: number): number {
    const was = this.mode;
    this.mode = 'idle';
    if (was !== 'scroll' || this.samples.length < 2) return 0;
    const a = this.samples[0], b = this.samples[this.samples.length - 1];
    if (t - b.t > 80 || b.t <= a.t) return 0; // the finger stopped before it lifted
    const v = -((b.y - a.y) / (b.t - a.t)) * 1000 / this.linePx;
    return Math.abs(v) < 8 ? 0 : v;
  }
}

/** Fling deceleration: the speed (steps/s) left after `ms`, and the steps covered meanwhile. */
export const FLING_DECAY_PER_S = 0.04;
export function flingStep(v: number, ms: number): { v: number; steps: number } {
  const k = Math.pow(FLING_DECAY_PER_S, ms / 1000);
  const steps = (v * (k - 1)) / Math.log(FLING_DECAY_PER_S); // integral of v·decay^t over the interval
  return { v: v * k, steps };
}
