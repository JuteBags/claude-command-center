// The connection at a glance (#45): a chip in the top bar on every screen, like a game's ping. Its shape is the route
// (a filled dot: direct to the box; a ring: through Tailscale Funnel), its colour the round trip. Tap: what it is,
// and "Try direct now". It reads the ping/pong round trip the sockets already measure: no extra requests.
import { useEffect, useState } from 'react';
import { linkInfo, tryDirectNow } from '../api.ts';
import { useStore } from '../store.ts';
import { Sheet } from './Sheet.tsx';

export type Quality = 'good' | 'fair' | 'poor' | 'down' | 'unknown';
/** Fast under 150 ms, slow up to 400 ms, very slow above that; down with no connection. */
export const quality = (rtt: number, live: boolean): Quality => (!live ? 'down' : !rtt ? 'unknown' : rtt < 150 ? 'good' : rtt <= 400 ? 'fair' : 'poor');
export type Tone = 'quiet' | 'ok' | 'warn' | 'bad';
/** The one latency → colour rule, for the top-bar chip, the agent header, its sheet and Settings > Connection
 *  (owner, 4 Dec 2026: always a colour): green under 150 ms, amber up to 400 ms, red above that or offline.
 *  Grey only while the first round trip is being measured. */
export const pingTone = (q: Quality): Tone => (q === 'good' ? 'ok' : q === 'fair' ? 'warn' : q === 'poor' || q === 'down' ? 'bad' : 'quiet');

/** Demo only: ?demo&ping=funnel:620 shows another state, for screenshots. */
function demoLink() {
  const m = /^(direct|funnel):(\d+)$/.exec(new URLSearchParams(location.search).get('ping') ?? '');
  return { link: (m?.[1] ?? 'direct') as 'direct' | 'funnel', rtt: m ? Number(m[2]) : 71, host: '203-0-113-7.sslip.io' };
}

/** The live route and round trip, shared by the chip, its sheet and the Settings card. */
export function usePing() {
  const conn = useStore((s) => s.conn);
  const demo = useStore((s) => s.demo);
  const link = useStore((s) => s.link);
  const canDirect = useStore((s) => !!s.config?.direct);
  const [info, setInfo] = useState(linkInfo);
  const [trying, setTrying] = useState(false);
  // The phone says it lost the network: red at once, not after the pings time out (8 s or more).
  const [online, setOnline] = useState(() => navigator.onLine !== false);
  useEffect(() => { const t = setInterval(() => setInfo(linkInfo()), 2000); return () => clearInterval(t); }, []);
  useEffect(() => {
    const on = () => { setOnline(true); setInfo(linkInfo()); }, off = () => setOnline(false);
    window.addEventListener('online', on); window.addEventListener('offline', off);
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off); };
  }, []);
  useEffect(() => { if (!trying) return; const t = setTimeout(() => setTrying(false), 10_000); return () => clearTimeout(t); }, [trying]);
  useEffect(() => { if (link === 'direct') setTrying(false); }, [link]);
  const d = demo ? demoLink() : null;
  const route: 'direct' | 'funnel' = d ? d.link : link === 'direct' ? 'direct' : 'funnel';
  const rtt = d ? d.rtt : info.rtt;
  const live = demo || (conn === 'live' && online);
  return {
    route, rtt, live, host: d ? d.host : info.host, trying, conn,
    /** This box has a direct channel this page could move to (else "Try direct now" would do nothing). */
    canTry: !demo && canDirect && route === 'funnel',
    q: quality(rtt, live),
    tryNow: () => { setTrying(true); tryDirectNow(); },
  };
}

export function PingChip({ inHeader, dotOnly }: { inHeader?: boolean; dotOnly?: boolean }) {
  const p = usePing();
  const [open, setOpen] = useState(false);
  // Offline already says so in the top bar (a dot and a word): the chip stays, as a red ring, without a second word.
  const ms = p.live && p.rtt ? String(p.rtt) : '…';
  const label = `${p.route === 'direct' ? 'Direct' : 'Through Tailscale Funnel'}, ${p.live ? (p.rtt ? `${p.rtt} ms` : 'measuring') : 'offline'}. Details`;
  return (
    <>
      <button className={`ping-chip q-${p.q} t-${pingTone(p.q)} r-${p.route}${inHeader ? ' in-head' : ''}${dotOnly ? ' dot-only' : ''}`} onClick={() => setOpen(true)} aria-label={label} title={label}>
        <span className="ping-dot" aria-hidden="true" />
        {dotOnly ? null : <span className="ping-ms num">{ms}<span className="ping-unit"> ms</span></span>}
      </button>
      {open ? <PingSheet onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function PingSheet({ onClose }: { onClose: () => void }) {
  const p = usePing();
  const words: Record<Quality, string> = { good: 'Fast', fair: 'Slow', poor: 'Very slow', down: 'Offline', unknown: 'Measuring…' };
  return (
    <Sheet title="Connection" onClose={onClose}>
      <div className="ping-sheet">
        <div className="card conn-card">
          <span className={`ping-dot big t-${pingTone(p.q)} r-${p.route}`} aria-hidden="true" />
          <span>{p.route === 'direct' ? <>Direct{p.host ? <span className="faint"> · {p.host}</span> : null}</> : p.trying ? 'Trying direct…' : 'Through Tailscale Funnel'}</span>
          <span className="faint num push">{p.live && p.rtt ? `${p.rtt} ms` : '…'}</span>
        </div>
        <p className="small"><span className={`ping-word t-${pingTone(p.q)}`}>{words[p.q]}</span>
          <span className="faint">{p.route === 'direct' ? ' · straight to the box.' : ' · the slower path, through Tailscale’s relays.'}</span></p>
        <p className="faint small">Filled dot: direct. Ring: Funnel. Green under 150 ms, amber up to 400 ms, red above that or offline.</p>
        {p.canTry ? <>
          <p className="faint small">Direct is tried again in the background, and whenever the network changes.</p>
          <div className="sheet-actions"><button className="btn primary" disabled={p.trying} onClick={p.tryNow}>{p.trying ? 'Trying…' : 'Try direct now'}</button></div>
        </> : null}
      </div>
    </Sheet>
  );
}
