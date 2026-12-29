// Settings → Security (public address only): passkeys, one per device; signed-in devices; lost-phone help.
// Sensitive actions need a fresh proof (last 5 min). When the server asks, a small "Confirm it's you" sheet
// takes a fingerprint or a code, then the action runs again by itself.
import { useEffect, useRef, useState } from 'react';
import {
  addPasskey, authStatus, deviceName, listPasskeys, listSessions, needsReauth, passkeysSupported, reauthWithCode,
  reauthWithPasskey, removePasskey, renamePasskey, revokeOtherSessions, revokeSession, signOut,
  type AuthStatus, type Passkey, type SessionInfo,
} from '../auth.ts';
import { getState, toast } from '../store.ts';
import { ago } from '../util.ts';
import { Icon } from './Icon.tsx';
import { Sheet } from './Sheet.tsx';

const isDemo = () => getState().demo;
const when = (t: number) => (ago(t) === 'now' ? 'just now' : `${ago(t)} ago`);
const cancelled = (e: any) => e?.name === 'NotAllowedError' || e?.name === 'AbortError';

const DEMO_KEYS: Passkey[] = [
  { id: 'k1', name: 'Pixel 9', device: 'Android phone', createdAt: Date.now() - 9 * 864e5, lastUsed: Date.now() - 2 * 36e5, lastIp: '100.64.0.7', synced: true, current: true },
  { id: 'k2', name: 'Windows laptop', device: 'Windows laptop', createdAt: Date.now() - 2 * 864e5, lastUsed: null, synced: false },
];
const DEMO_SESSIONS: SessionInfo[] = [
  { id: 's1', current: true, how: 'passkey', passkey: 'Pixel 9', device: 'Android phone', ua: null, ip: '100.64.0.7', createdAt: Date.now() - 864e5, lastSeen: Date.now(), expiresAt: Date.now() + 29 * 864e5 },
  { id: 's2', current: false, how: 'code', passkey: null, device: 'Windows laptop', ua: null, ip: '100.64.0.9', createdAt: Date.now() - 3 * 864e5, lastSeen: Date.now() - 5 * 36e5, expiresAt: Date.now() + 27 * 864e5 },
];

/** Security in one line for the Settings list; null when it does not apply (no public address) or is not known yet. */
let lastLine: string | null = null; // kept, so the list paints whole when you come back to it
export function useSecurityLine(): string | null {
  const [line, setLineS] = useState<string | null>(lastLine);
  useEffect(() => {
    const setLine = (t: string) => { lastLine = t; setLineS(t); };
    const say = (k: number, s: number) => setLine(`${k} passkey${k === 1 ? '' : 's'}, ${s} device${s === 1 ? '' : 's'} signed in`);
    if (isDemo()) { say(DEMO_KEYS.length, DEMO_SESSIONS.length); return; }
    void authStatus().then(async (st) => { if (!st) return; const [k, s] = await Promise.all([listPasskeys(), listSessions()]); say(k.length, s.length); }).catch(() => {}); // failed: say nothing, never "0 passkeys"
  }, []);
  return line;
}

export function SecuritySection() {
  const [st, setSt] = useState<AuthStatus | null>(null);
  const [keys, setKeys] = useState<Passkey[] | null>(null);
  const [sessions, setSessions] = useState<SessionInfo[] | null>(null);
  const [reauth, setReauth] = useState<null | { resolve: () => void; reject: () => void }>(null);
  const [menu, setMenu] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [confirmRm, setConfirmRm] = useState<string | null>(null);
  const [help, setHelp] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = async () => {
    if (isDemo()) { setSt({ signedIn: true, how: 'passkey', passkeys: 2, code: true, canAddPasskey: true }); setKeys((k) => k ?? DEMO_KEYS); setSessions((s) => s ?? DEMO_SESSIONS); return; }
    const s = await authStatus().catch(() => null);
    setSt(s);
    if (s) {
      setKeys(await listPasskeys().catch(() => []));
      setSessions(await listSessions().catch(() => []));
    }
  };
  useEffect(() => { void load(); }, []);

  /** Run a sensitive action; if the server wants a fresh proof, ask once and retry. */
  const guarded = async (f: () => Promise<unknown>, ok?: string) => {
    setBusy(true);
    try {
      try { await f(); }
      catch (e) {
        if (!needsReauth(e)) throw e;
        await new Promise<void>((resolve, reject) => setReauth({ resolve, reject }));
        await f();
      }
      if (ok) toast(ok);
      await load();
    } catch (e: any) {
      if (e && !cancelled(e) && e.message !== 'reauth cancelled') toast(e?.message ?? 'That didn’t work', 'error');
    } finally { setBusy(false); setReauth(null); }
  };

  if (!st) return null;
  const canAdd = passkeysSupported();
  const others = (sessions ?? []).filter((s) => !s.current);

  return (
    <section aria-labelledby="h-sec">
      <h2 id="h-sec" className="sec-h">Security</h2>

      <div className="card sec-card">
        <p className="sec-sub">Passkeys</p>
        <div className="list">
          {(keys ?? []).map((k) => (
            <div key={k.id} className="sec-row-wrap">
              {renaming === k.id ? (
                <RenameRow initial={k.name} onCancel={() => setRenaming(null)} onSave={(n) => { setRenaming(null); void guarded(() => (isDemo() ? Promise.resolve(setKeys((ks) => (ks ?? []).map((x) => (x.id === k.id ? { ...x, name: n } : x)))) : renamePasskey(k.id, n)), 'Renamed'); }} />
              ) : (
                <div className="sec-row">
                  <Icon name="fingerprint" size={20} />
                  <span className="grow">
                    <span className="sw-label">{k.name}{k.current ? <span className="pill p-done tiny">this device</span> : null}</span>
                    <span className="faint small">{k.synced ? 'Synced' : 'This device only'} · {k.lastUsed ? `used ${when(k.lastUsed)}` : 'not used yet'}{k.lastIp ? ` · ${k.lastIp}` : ''}</span>
                  </span>
                  <button className="icon-btn" onClick={() => setMenu(menu === k.id ? null : k.id)} aria-label={`Actions for ${k.name}`} aria-expanded={menu === k.id}><Icon name="more" size={18} /></button>
                </div>
              )}
              {menu === k.id && renaming !== k.id ? (
                confirmRm === k.id ? (
                  <div className="sec-confirm">
                    <p>Remove <b>{k.name}</b>? Every device signed in with it is signed out.{k.current ? ' That includes this one.' : ''}</p>
                    <div className="actions"><button className="btn small ghost" onClick={() => setConfirmRm(null)}>Keep it</button>
                      <button className="btn small danger-btn" disabled={busy} onClick={() => { setConfirmRm(null); setMenu(null); void guarded(async () => {
                        if (isDemo()) { setKeys((ks) => (ks ?? []).filter((x) => x.id !== k.id)); return; }
                        const r: any = await removePasskey(k.id); if (k.current || r?.sessionsEnded) toast(`Signed out ${r?.sessionsEnded ?? 0} session(s)`);
                      }, `${k.name} removed`); }}>Remove</button></div>
                  </div>
                ) : (
                  <div className="fx-actions-row sec-actions">
                    <button className="chip" onClick={() => { setRenaming(k.id); setMenu(null); }}>Rename</button>
                    <button className="chip danger" onClick={() => setConfirmRm(k.id)}>Remove</button>
                  </div>
                )
              ) : null}
            </div>
          ))}
          {keys && !keys.length ? <p className="faint small pad">No passkeys yet. Add one to sign in with your fingerprint.</p> : null}
        </div>
        {canAdd ? (
          <button className="btn small add-key" disabled={busy} onClick={() => void guarded(() => (isDemo() ? Promise.reject(new Error('Demo: passkeys need the real machine.')) : addPasskey(deviceName())), 'Passkey added for this device')}>
            <Icon name="plus" size={15} />Add a passkey for this device
          </button>
        ) : <p className="faint small">This browser can’t hold a passkey.</p>}
      </div>

      <div className="card sec-card">
        <p className="sec-sub">Signed-in devices</p>
        <div className="list">
          {(sessions ?? []).map((s) => (
            <div key={s.id} className="sec-row">
              <Icon name={/phone|iphone|android|ipad/i.test(s.device) ? 'phone' : 'laptop'} size={20} />
              <span className="grow">
                <span className="sw-label">{s.device}{s.current ? <span className="pill p-done tiny">this device</span> : null}</span>
                <span className="faint small">{s.how === 'passkey' ? `Passkey${s.passkey ? ` (${s.passkey})` : ''}` : 'Code'} · active {when(s.lastSeen)}{s.ip ? ` · ${s.ip}` : ''}</span>
              </span>
              {!s.current ? <button className="btn small ghost" disabled={busy} onClick={() => void guarded(() => (isDemo() ? Promise.resolve(setSessions((x) => (x ?? []).filter((y) => y.id !== s.id))) : revokeSession(s.id)), `Signed out ${s.device}`)}>Sign out</button> : null}
            </div>
          ))}
        </div>
        <div className="actions">
          {others.length ? <button className="btn small" disabled={busy} onClick={() => void guarded(() => (isDemo() ? Promise.resolve(setSessions((x) => (x ?? []).filter((y) => y.current))) : revokeOtherSessions()), 'Signed out every other device')}>Sign out all other devices</button> : null}
          <button className="btn small ghost push" onClick={async () => { if (isDemo()) { toast('Demo: sign out needs the real machine'); return; } try { await signOut(); } finally { location.reload(); } }}>Sign out here</button>
        </div>
      </div>

      <button className="link-btn sec-help-toggle" onClick={() => setHelp(!help)} aria-expanded={help}>Lost a phone?</button>
      {help ? (
        <div className="card sec-help">
          <p>Remove its passkey above, or from any terminal on the machine:</p>
          <pre className="cmd"><code>{'ccc passkeys rm "Pixel 9"   # its passkey (and its sessions)\nccc sessions --revoke       # sign out everywhere\nccc totp --reset            # new authenticator code'}</code></pre>
        </div>
      ) : null}

      {reauth ? <ReauthSheet hasPasskeys={(keys ?? []).length > 0} onDone={reauth.resolve} onCancel={() => reauth.reject()} /> : null}
    </section>
  );
}

function RenameRow({ initial, onSave, onCancel }: { initial: string; onSave: (n: string) => void; onCancel: () => void }) {
  const [v, setV] = useState(initial);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { ref.current?.select(); }, []);
  return (
    <div className="fx-namerow">
      <Icon name="fingerprint" size={18} />
      <input ref={ref} autoFocus value={v} onChange={(e) => setV(e.target.value)} aria-label="Passkey name"
        onKeyDown={(e) => { if (e.key === 'Enter' && v.trim()) onSave(v.trim()); if (e.key === 'Escape') onCancel(); }} />
      <button className="btn small primary" disabled={!v.trim()} onClick={() => onSave(v.trim())}>Save</button>
      <button className="icon-btn" onClick={onCancel} aria-label="Cancel"><Icon name="x" size={16} /></button>
    </div>
  );
}

/** "Confirm it's you": a fingerprint, or the code from the authenticator app. */
export function ReauthSheet({ hasPasskeys, onDone, onCancel }: { hasPasskeys: boolean; onDone: () => void; onCancel: () => void }) {
  const [code, setCode] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const canPasskey = hasPasskeys && passkeysSupported();
  const tryCode = async (v = code) => {
    if (!v.trim() || busy) return;
    setBusy(true); setErr('');
    try { await reauthWithCode(v.trim()); onDone(); } catch (e: any) { setErr(e?.message ?? 'That code didn’t work'); setCode(''); } finally { setBusy(false); }
  };
  return (
    <Sheet title="Confirm it’s you" onClose={onCancel}>
      <div className="reauth">
        <p className="muted">This change needs a quick check.</p>
        {canPasskey ? (
          <button className="btn primary big" disabled={busy} onClick={async () => {
            setBusy(true); setErr('');
            try { await reauthWithPasskey(); onDone(); } catch (e: any) { if (!cancelled(e)) setErr(e?.message ?? 'That didn’t work'); } finally { setBusy(false); }
          }}><Icon name="fingerprint" size={22} />Use fingerprint</button>
        ) : null}
        <input value={code} inputMode="numeric" autoComplete="one-time-code" maxLength={14} placeholder={canPasskey ? 'or enter your 6-digit code' : 'Enter your 6-digit code'}
          aria-label="Authenticator code" className="reauth-code"
          onChange={(e) => { setCode(e.target.value); setErr(''); if (/^\d{6}$/.test(e.target.value.trim())) void tryCode(e.target.value); }}
          onKeyDown={(e) => { if (e.key === 'Enter') void tryCode(); }} />
        {err ? <p className="field-err" role="alert">{err}</p> : null}
      </div>
    </Sheet>
  );
}
