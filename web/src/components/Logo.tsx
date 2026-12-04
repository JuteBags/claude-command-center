// The CCC mark: three nested C's, opening right, like rings sending out a signal. It speaks the same
// language as the agents' status rings. It is alive: the rings always drift (owner, 4 Dec 2026), turn faster
// while agents work, and the inner ring glows amber while something waits on you. Reduced motion: still.
export function Logo({ size = 28, working = false, waiting = false, title }: { size?: number; working?: boolean; waiting?: boolean; title?: string }) {
  return (
    <svg className={`logo ${working ? 'is-working' : ''} ${waiting ? 'is-waiting' : ''}`} width={size} height={size} viewBox="0 0 64 64"
      fill="none" strokeLinecap="round" strokeWidth={5.5} role={title ? 'img' : undefined} aria-label={title} aria-hidden={title ? undefined : true}>
      <path className="ring r1" d="M51.92 15.29A26 26 0 1 0 51.92 48.71" stroke="#eeeae2" />
      <path className="ring r2" d="M45.79 20.43A18 18 0 1 0 45.79 43.57" stroke="#8e9097" />
      <path className="ring r3" d="M39.66 25.57A10 10 0 1 0 39.66 38.43" stroke="#f3f2ee" />
    </svg>
  );
}

/** Browser tab and home-screen badge: the count of things that wait on you. */
export function setBadge(count: number) {
  // Installed app: the OS badge on the icon. Tab: "(2) CCC" in the title and an amber dot on the favicon.
  if (typeof document === 'undefined') return;
  document.title = count ? `(${count}) CCC` : 'CCC';
  try { if (count) void (navigator as any).setAppBadge?.(count); else void (navigator as any).clearAppBadge?.(); } catch { /* unsupported */ }
  const link = document.querySelector<HTMLLinkElement>('link[rel="icon"][type="image/svg+xml"]');
  if (link) link.href = count ? '/favicon-dot.svg' : '/favicon.svg';
}
