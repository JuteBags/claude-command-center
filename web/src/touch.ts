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
