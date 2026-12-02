// Sign-in for the public address (Tailscale Funnel). No username, no password:
//   1. "Sign in with passkey" (fingerprint / screen lock / Windows Hello), first and biggest;
//   2. one field for a 6-digit authenticator code, or a recovery code like "k7qm-2xvd-9hpt".
// On the private address (localhost, token link) the old token-link screen shows instead.
import { useEffect, useRef, useState } from 'react';
import {
  addPasskey, authStatus, deviceName, passkeysSupported,
  signInWithCode, signInWithPasskey, type AuthStatus,
} from '../auth.ts';
import { getState, toast, useStore } from '../store.ts';
import { Icon } from './Icon.tsx';
import { Logo } from './Logo.tsx';

const isDemo = () => getState().demo;
const demoStatus = (): AuthStatus => ({ signedIn: false, how: null, passkeys: new URLSearchParams(location.search).has('nokeys') ? 0 : 1, code: true, canAddPasskey: false });
const cancelled = (e: any) => e?.name === 'NotAllowedError' || e?.name === 'AbortError';
const NUDGE = 'ccc.nudgePasskey';

/** Shown when the API says 401: decide between the public sign-in and the private token-link screen. */
export function SignInGate({ tokenScreen }: { tokenScreen: React.ReactNode }) {
  const [st, setSt] = useState<AuthStatus | null | undefined>(undefined);
  useEffect(() => {
    if (isDemo()) { setSt(demoStatus()); return; }
    void authStatus().then((s) => { if (s?.signedIn) location.reload(); else setSt(s); }).catch(() => setSt(null));
  }, []);
  if (st === undefined) return <div className="signin"><span className="spin" /></div>;
  if (st === null) return <>{tokenScreen}</>;
  return <SignIn status={st} />;
}

function SignIn({ status }: { status: AuthStatus }) {
  const canPasskey = passkeysSupported() && status.passkeys > 0;
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState<'passkey' | 'code' | null>(null);
  const [err, setErr] = useState('');
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => { if (!canPasskey) field.current?.focus(); }, [canPasskey]);

  const done = (how: 'code' | 'passkey') => {
    if (how === 'code') { try { sessionStorage.setItem(NUDGE, '1'); } catch { /* ignore */ } }
    location.reload();
  };
  const passkey = async () => {
    setErr(''); setBusy('passkey');
    try {
      if (isDemo()) throw new Error('Demo: passkeys need the real daemon.');
      await signInWithPasskey(); done('passkey');
    } catch (e: any) { if (!cancelled(e)) setErr(e?.message ?? 'That didn’t work'); }
    finally { setBusy(null); }
  };
  const submit = async (value = code) => {
    const v = value.trim();
    if (!v || busy) return;
    setErr(''); setBusy('code');
    try {
      if (isDemo()) throw Object.assign(new Error('Demo: codes need the real daemon.'), { status: 401 });
      await signInWithCode(v); done('code');
    } catch (e: any) { setErr(e?.message ?? 'That code didn’t work'); setCode(''); field.current?.focus(); }
    finally { setBusy(null); }
  };
  const onCode = (v: string) => {
    setCode(v); setErr('');
    // Six digits is a complete authenticator code: sign in without a second tap.
    if (/^\d{6}$/.test(v.trim())) void submit(v);
  };

  const codeField = (
    <form className="code-form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <input ref={field} value={code} onChange={(e) => onCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code"
        maxLength={14} placeholder={status.code ? 'Enter 6-digit code' : 'Recovery code'} aria-label="6-digit code or recovery code"
        aria-invalid={!!err} aria-describedby={err ? 'signin-err' : undefined} spellCheck={false} autoCapitalize="off" disabled={busy === 'code'} />
      {busy === 'code' ? <span className="code-busy"><span className="spin" /></span>
        : code.trim() && !/^\d{1,6}$/.test(code.trim()) ? <button className="btn primary">Sign in</button> : null}
    </form>
  );

  return (
    <div className="signin">
      <div className="signin-card">
        <Logo size={72} />
        <div className="signin-name"><h1>CCC</h1><p className="muted">Claude Command Center</p></div>
        {canPasskey ? (
          <>
            <button className="btn primary big" onClick={() => void passkey()} disabled={!!busy}>
              {busy === 'passkey' ? <span className="spin" /> : <Icon name="fingerprint" size={22} />}Sign in with passkey
            </button>
            <p className="or"><span>or</span></p>
            {codeField}
          </>
        ) : (
          <>
            <p className="muted">Enter the code from your authenticator app.</p>
            {codeField}
          </>
        )}
        {err ? <p id="signin-err" className="field-err signin-err" role="alert">{err}</p> : null}
        <p className="faint small signin-foot">Lost your authenticator? Type a recovery code instead.</p>
      </div>
    </div>
  );
}

/** After a code sign-in on a device that can hold a passkey: offer it once, one tap. */
export function PasskeyNudge() {
  const conn = useStore((s) => s.conn);
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (conn !== 'live') return;
    let flag: string | null = null;
    try { flag = sessionStorage.getItem(NUDGE); } catch { /* ignore */ }
    if (!flag || !passkeysSupported()) return;
    void authStatus().then((s) => setShow(!!s?.canAddPasskey));
  }, [conn]);
  const close = () => { setShow(false); try { sessionStorage.removeItem(NUDGE); } catch { /* ignore */ } };
  if (!show) return null;
  return (
    <div className="nudge" role="dialog" aria-label="Use your fingerprint next time">
      <Icon name="fingerprint" size={22} />
      <span className="grow">Use your fingerprint next time?</span>
      <button className="btn small ghost" onClick={close}>Not now</button>
      <button className="btn small primary" disabled={busy} onClick={async () => {
        setBusy(true);
        try { await addPasskey(deviceName()); toast('Passkey added. Next time, just use your fingerprint.'); close(); }
        catch (e: any) { if (!cancelled(e)) toast(e?.message ?? 'Could not add the passkey', 'error'); }
        finally { setBusy(false); }
      }}>{busy ? <span className="spin" /> : null}Add</button>
    </div>
  );
}
