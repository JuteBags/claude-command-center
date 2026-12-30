// How big the next piece of an upload may be. Chat, status and files share the phone's one uplink, whatever the number
// of sockets, so the room left for chat is what a piece doesn't take: a ping waits behind the piece being sent.
export const UP_MIN = 16 * 1024, UP_MAX = 256 * 1024;
/** A piece should keep the uplink busy about this long. */
export const UP_SLICE_MS = 250;

/**
 * `len` bytes were acknowledged `ms` after they were sent; `base` is the round trip of a ping sent just ahead of them,
 * so it waited behind nothing. (Until 30 Dec 2026 this was the slowest recent ping: after one hiccup on the network the
 * link looked 4x faster than it was, and pieces grew until each held the uplink for a second.)
 */
export function nextPiece(cur: number, len: number, ms: number, base: number | null): number {
  // No clean ping (its answer was lost or late): count the whole time, which can only make the piece smaller.
  const own = Math.max(ms - (base ?? 0), ms / 4, 5);
  const fit = (len / own) * UP_SLICE_MS;
  // Too big: down at once. Room to grow: at most double, so one lucky reading can't overshoot.
  const next = fit < cur ? fit : Math.min(fit, cur * 2);
  return Math.round(Math.min(UP_MAX, Math.max(UP_MIN, next)));
}
