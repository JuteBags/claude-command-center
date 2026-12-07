// Public share links for a preview (proposal §6), kept in this one file: the owner may still swap the switch plus
// 1D·3D·7D·30D control for a checkbox and dropdown (UI-UX's recommendation, Vm-Manager 7 Dec 2026).
//
// - Off: "Public link" [switch] [1D 3D 7D 30D]. Flipping it on opens the sheet; nothing is public until
//   "Make public". The switch shows "on" only once the box confirms.
// - On: "Public · expires Sat 14 Dec, 6:05 PM" (amber), visits in 24 h, Copy link, Extend. Off revokes at once.
// - An agent's request: a card (row and Inbox) with Review (the sheet, preset) and Not now (the agent gets a note).
// The link is fetched ahead, so Copy link writes inside the tap (iOS refuses clipboard writes after an await).
import { useEffect, useId, useState } from 'react';
import { Switch } from '@base-ui/react/switch';
import { Eye, EyeOff, Globe } from 'lucide-react';
import { toast as sonner } from 'sonner';
import { api } from '../api.ts';
import { getState, toast } from '../store.ts';
import type { ShareAsk, ShareDays, ShareInfo } from '../types.ts';
import { Segmented } from '@/ui/segmented';
import { shareSwitch, type SharePending, type ShareSwitchEvent } from '@/ui/share-switch';
import { Sheet } from './Sheet.tsx';
import { ReauthSheet } from './Security.tsx';
import { listPasskeys } from '../auth.ts';

export const DAYS: readonly (readonly [ShareDays, string])[] = [[1, '1D'], [3, '3D'], [7, '7D'], [30, '30D']];
const PASSWORD_ABOVE = 7;

/** "Sat 14 Dec, 6:05 PM" in IST (the owner's clock; the box's notes use it too). */
export function istDate(t: number): string {
  return new Date(t).toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }).replace(/ (am|pm)$/i, (m) => m.toUpperCase());
}
/** "18:35 IST": the same clock style as the notes' own text. */
export function istClock(t: number): string {
  return `${new Date(t).toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false })} IST`;
}
/** "6 d left", "5 h left", "20 min left". */
export function left(expiresAt: number, now = Date.now()): string {
  const s = Math.max(0, (expiresAt - now) / 1000);
  return s >= 2 * 86400 ? `${Math.floor(s / 86400)} d left` : s >= 3600 ? `${Math.floor(s / 3600)} h left` : `${Math.max(1, Math.round(s / 60))} min left`;
}

/** The amber marker in a collapsed row's meta line: public shows without opening anything. */
export function PublicMark({ share }: { share: ShareInfo }) {
  return <span className="sh-mark"><Globe size={12} aria-hidden="true" />public · {left(share.expiresAt)}</span>;
}

/** The strip line. `previewId` null: no preview yet (making it public opens one first). */
export function ShareControl({ previewId, name, share, ensurePreview }: {
  previewId: string | null; name: string; share: ShareInfo | null | undefined; ensurePreview: () => Promise<string>;
}) {
  const [days, setDays] = useState<ShareDays>(share?.days ?? 1);
  const [sheet, setSheet] = useState<null | { extend: boolean }>(null);
  const [pending, setPendingRaw] = useState<SharePending>('');
  const step = (e: ShareSwitchEvent) => setPendingRaw((p) => shareSwitch(p, e));
  const [local, setLocal] = useState<ShareInfo | null | undefined>(undefined);
  const [url, setUrl] = useState('');
  const [failed, setFailed] = useState('');
  const sh = local === undefined ? share : local;
  const expId = useId();
  useEffect(() => { setLocal(undefined); }, [share?.expiresAt, share === null]);
  // Fetch the link ahead, so Copy link can write it inside the tap.
  useEffect(() => {
    if (!sh || !previewId) { setUrl(''); return; }
    if (getState().demo) { setUrl(`https://p1.demo.example/__ccc/share/demo-token`); return; }
    let alive = true;
    api.shareLink(previewId).then((r) => { if (alive) setUrl(r.url); }).catch(() => {});
    return () => { alive = false; };
  }, [previewId, !!sh, sh?.expiresAt]);

  const copy = () => {
    if (!url) return toast('The link is still loading. Try again in a moment.', 'warn');
    navigator.clipboard?.writeText(url).then(() => toast('Link copied'), () => toast("Couldn't copy. Long-press the link to copy it.", 'warn'));
  };
  const off = async () => {
    if (!previewId) return;
    step('revoke');
    try { if (!getState().demo) await api.unsharePreview(previewId); setLocal(null); toast('Link revoked'); } catch { /* toasted */ } finally { step('revoked'); }
  };
  const done = (r: { url: string; share: ShareInfo }) => {
    setLocal(r.share); setUrl(r.url); setSheet(null); step('made');
    sonner(`Public until ${istDate(r.share.expiresAt).replace(/,.*$/, '')}`, { id: 'share', duration: 6000, action: { label: 'Copy link', onClick: () => { void navigator.clipboard?.writeText(r.url).then(() => toast('Link copied')); } } });
  };

  return (
    <div className={`sh-line${sh ? ' is-on' : ''}`}>
      <label className="sh-switch">
        <span>Public link</span>
        <Switch.Root className="sh-sw" checked={!!sh} disabled={!!pending}
          aria-describedby={expId}
          onCheckedChange={(on: boolean) => { if (on) { setFailed(''); setSheet({ extend: false }); } else void off(); }}>
          <Switch.Thumb className="sh-thumb" />
        </Switch.Root>
      </label>
      {pending === 'on' && !sh ? <span className="faint small">Making public…</span> : null}
      {failed && !pending ? (
        <span className="sh-fail" role="alert">
          <span className="small">{failed}</span>
          <button className="btn small ghost pv-btn" onClick={() => { const ext = !!sh; setFailed(''); setSheet({ extend: ext }); }}>Try again</button>
        </span>
      ) : null}
      {sh ? (
        <>
          <span className="sh-exp num" id={expId}>Public · expires {istDate(sh.expiresAt)} IST</span>
          <span className="faint small num">{sh.visits.ips} visitor{sh.visits.ips === 1 ? '' : 's'} · {sh.visits.requests} request{sh.visits.requests === 1 ? '' : 's'} in 24 h</span>
          <span className="sh-btns">
            <button className="btn small ghost pv-btn" onClick={copy}>Copy link</button>
            <button className="btn small ghost pv-btn" onClick={() => { setDays(sh.days); setSheet({ extend: true }); }}>Extend</button>
          </span>
        </>
      ) : pending !== 'on' ? (<>
        <span className="sr-only" id={expId}>Public for {days === 1 ? '1 day' : `${days} days`} when on{days > PASSWORD_ABOVE ? ', with a password' : ''}</span>
        <Segmented value={days} onChange={setDays} options={DAYS} label="How long the link works" className="sh-days w-auto" itemClassName="flex-none px-3" />
      </>) : null}
      {sheet ? (
        <ShareSheet name={name} days={days} extend={sheet.extend} hasPassword={!!sh?.password}
          run={async (d, pw) => { const id = previewId ?? (await ensurePreview()); return getState().demo ? demoShare(d) : api.sharePreview(id, d, pw); }}
          onStart={() => { setFailed(''); step('submit'); }}
          onFail={() => { setSheet(null); step('failed'); setFailed(sheet.extend ? `Couldn't extend the link. It still ends ${sh ? istDate(sh.expiresAt) : ''} IST.` : "Couldn't make it public. Nothing was shared."); }}
          onDone={done} onClose={() => { setSheet(null); step('cancel'); }} />
      ) : null}
    </div>
  );
}

/** The confirmation. Nothing is public until "Make public"; Esc, the scrim or a swipe cancels. */
export function ShareSheet({ name, days: d0, extend, hasPassword, run, onDone, onClose, onStart, onFail }: {
  name: string; days: ShareDays; extend: boolean; hasPassword: boolean;
  run: (days: ShareDays, password?: string) => Promise<{ url: string; share: ShareInfo }>;
  onDone: (r: { url: string; share: ShareInfo }) => void; onClose: () => void;
  /** The request is going out (the row may show "Making public…"), and it failed: the row shows why. Without onFail the sheet shows it. */
  onStart?: () => void; onFail?: (message: string) => void;
}) {
  const [days, setDays] = useState<ShareDays>(d0);
  const [pw, setPw] = useState('');
  const [show, setShow] = useState(false);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [reauth, setReauth] = useState<null | { resolve: () => void; reject: () => void; passkeys: boolean }>(null);
  const pwId = useId();
  const needPw = days > PASSWORD_ABOVE && (!hasPassword || pw.length > 0);
  const askPw = days > PASSWORD_ABOVE;
  const until = istDate(Date.now() + days * 86400_000);

  const go = async () => {
    if (busy) return;
    if (needPw && pw.length < 8) { setErr('The password needs at least 8 characters.'); return; }
    setBusy(true); setErr('');
    let started = false;
    try {
      const attempt = () => { if (!started) { started = true; onStart?.(); } return run(days, askPw && pw ? pw : undefined); };
      let r: { url: string; share: ShareInfo };
      try { r = await attempt(); }
      catch (e: any) {
        if (!(e?.status === 403 && /confirm it is you/.test(e?.message ?? ''))) throw e;
        const passkeys = await listPasskeys().then((k) => k.length > 0).catch(() => false);
        await new Promise<void>((resolve, reject) => setReauth({ resolve, reject, passkeys }));
        setReauth(null);
        r = await attempt();
      }
      onDone(r);
    } catch (e: any) {
      if (!e) { if (started) onClose(); return; }      // reauth dismissed: same as Cancel
      if (onFail) onFail(e?.message ?? ''); else setErr(e?.message ?? "That didn't work. It is still private.");
    } finally { setBusy(false); }
  };

  return (
    <Sheet title={extend ? `Extend ${name}'s public link?` : `Make ${name} public?`} onClose={onClose}>
      <div className="sh-sheet">
        <ul className="sh-points">
          <li>Anyone with the link can open it. No sign-in.</li>
          <li>They can do anything the site lets them: change data, run searches, use its API keys.</li>
          <li className="num">Until <b>{until} IST</b>{extend ? ' (counted from now)' : ''}.</li>
        </ul>
        <Segmented value={days} onChange={(v) => { setDays(v); setErr(''); }} options={DAYS} label="How long the link works" />
        {askPw ? (
          <div className="sh-pw">
            <label htmlFor={pwId}>{hasPassword ? 'New password (leave empty to keep the current one)' : 'Password'}</label>
            <div className="sh-pw-field">
              <input id={pwId} type={show ? 'text' : 'password'} autoComplete="new-password" enterKeyHint="go" minLength={8} value={pw}
                aria-invalid={!!err || undefined} aria-describedby={err ? `${pwId}-e` : `${pwId}-h`}
                onChange={(e) => { setPw(e.target.value); setErr(''); }} onKeyDown={(e) => { if (e.key === 'Enter') void go(); }} />
              <button type="button" className="icon-btn" aria-label={show ? 'Hide password' : 'Show password'} aria-pressed={show} onClick={() => setShow(!show)}>
                {show ? <EyeOff size={18} aria-hidden /> : <Eye size={18} aria-hidden />}
              </button>
            </div>
            <p className="faint small" id={`${pwId}-h`}>30-day links need one (8 characters or more). Share the password separately from the link.</p>
          </div>
        ) : null}
        {err ? <p className="field-err" id={`${pwId}-e`} role="alert">{err}</p> : null}
        <div className="sh-acts">
          <button className="btn ghost" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="btn primary" onClick={() => void go()} disabled={busy}>
            {busy ? <><span className="spin" />{extend ? 'Extending…' : 'Making public…'}</> : extend ? 'Extend' : 'Make public'}
          </button>
        </div>
      </div>
      {reauth ? <ReauthSheet hasPasskeys={reauth.passkeys} onDone={reauth.resolve} onCancel={() => { reauth.reject(); setReauth(null); }} /> : null}
    </Sheet>
  );
}

/** An agent's request: "proctest asks to make vite :5173 public for 3 days". Review or Not now. */
export function ShareAskCard({ ask, onAnswered }: { ask: ShareAsk; onAnswered?: () => void }) {
  const [sheet, setSheet] = useState(false);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const name = ask.name ?? 'its preview';
  return (
    <div className="sh-ask" role="group" aria-label={`${ask.agentName} asks to make ${name} public`}>
      <p className="sh-ask-t"><Globe size={15} aria-hidden="true" /><span><b>{ask.agentName}</b> asks to make <b>{name}</b> public for {ask.days} day{ask.days === 1 ? '' : 's'}</span></p>
      {ask.why ? <button className={`sh-ask-why${more ? ' open' : ''}`} onClick={() => setMore(!more)} aria-expanded={more}>“{ask.why}”</button> : null}
      <div className="sh-ask-acts">
        <button className="btn small primary" onClick={() => setSheet(true)}>Review</button>
        <button className="btn small ghost" disabled={busy} onClick={async () => {
          setBusy(true);
          try { if (!getState().demo) await api.dismissShareAsk(ask.previewId); toast(`${ask.agentName} gets a note: not made public`); onAnswered?.(); } catch { /* toasted */ } finally { setBusy(false); }
        }}>Not now</button>
      </div>
      {sheet ? (
        <ShareSheet name={name} days={ask.days} extend={false} hasPassword={false}
          run={(d, pw) => (getState().demo ? demoShare(d) : api.sharePreview(ask.previewId, d, pw))}
          onDone={(r) => { setSheet(false); onAnswered?.(); sonner(`Public until ${istDate(r.share.expiresAt).replace(/,.*$/, '')}`, { id: 'share', duration: 6000, action: { label: 'Copy link', onClick: () => { void navigator.clipboard?.writeText(r.url).then(() => toast('Link copied')); } } }); }}
          onClose={() => setSheet(false)} />
      ) : null}
    </div>
  );
}

function demoShare(days: ShareDays): Promise<{ url: string; share: ShareInfo }> {
  const now = Date.now();
  // Demo only: a test can set window.__cccDemoShareFail to see the failure state.
  if ((globalThis as { __cccDemoShareFail?: boolean }).__cccDemoShareFail) return new Promise((_r, j) => setTimeout(() => j(new Error('demo failure')), 400));
  return new Promise((r) => setTimeout(() => r({ url: 'https://p1.demo.example/__ccc/share/demo-token', share: { days, createdAt: now, expiresAt: now + days * 86400_000, password: days > PASSWORD_ABOVE, visits: { requests: 0, ips: 0 } } }), 400));
}
