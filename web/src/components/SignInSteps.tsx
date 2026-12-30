// A sign-in that ends in the browser, step by step, wherever it stands on the box: Claude's own, and an MCP server's.
// You sign in on the service's page and paste back what it gives you. Never a password.
import { useEffect, useId, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import { toast } from '../store.ts';
import type { SignInState } from '../types.ts';
import { signinHost } from '@/ui/usage-math';

export function SignInSteps({ login, busy, onStart, onCode, onCancel, words }: {
  login: SignInState; busy: boolean; onStart: () => void; onCode: (code: string) => void; onCancel: () => void;
  words: { open: string; button: string; /** What happens on that page, and what to copy. */ then: string; paste: string; box: string; /** Who may give no reason. */ who: string };
}) {
  const [code, setCode] = useState('');
  const id = useId();
  const host = signinHost(login.url);
  // A new link means a new code: the old one is spent.
  useEffect(() => { setCode(''); }, [login.startedAt]);
  const cancel = <button type="button" className="btn ghost" onClick={onCancel}>Cancel</button>;
  if (login.phase === 'failed') {
    return (
      <div className="card cl-acc cl-out">
        <p className="cl-lead" role="alert"><b>That didn’t work</b><span>{login.error ?? `${words.who} ended the sign-in without a reason.`}</span></p>
        <button className="btn primary big" disabled={busy} onClick={onStart}>Get a new link</button>
        <div className="cl-acts">{cancel}</div>
      </div>
    );
  }
  if (login.phase !== 'code') {
    return (
      <div className="card cl-acc" role="status">
        <p className="cl-wait"><span className="spin" />{login.phase === 'starting' ? 'Getting your sign-in link…' : 'Checking…'}</p>
        <div className="cl-acts">{cancel}</div>
      </div>
    );
  }
  const paste = async () => {
    try { const t = (await navigator.clipboard.readText()).trim(); if (t) setCode(t); else toast('Nothing copied yet. Copy it on that page first.'); }
    catch { document.getElementById(id)?.focus(); toast('Press and hold in the box, then tap Paste.'); }
  };
  return (
    <div className="card cl-acc cl-out">
      <div className="cl-step">
        <b>1. {words.open}</b>
        {host ? <>
          <a className={`btn big${code ? '' : ' primary'}`} href={login.url!} target="_blank" rel="noreferrer noopener"><ExternalLink size={18} aria-hidden="true" />{words.button}</a>
          <p className="faint small">Opens {host} in your browser. {words.then}</p>
        </> : <p className="small">The sign-in link doesn’t look right, so CCC won’t open it. Cancel and try again.</p>}
      </div>
      <form className="cl-step" onSubmit={(e) => { e.preventDefault(); const c = code.trim(); if (c && !busy) onCode(c); }}>
        <label htmlFor={id}><b>2. {words.paste}</b></label>
        <span className="cl-code">
          <input id={id} className="cl-paste" value={code} onChange={(e) => setCode(e.target.value)} placeholder={words.box} autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} enterKeyHint="go" maxLength={4000} />
          {code ? <button type="button" className="btn" onClick={() => setCode('')}>Clear</button> : <button type="button" className="btn" onClick={() => void paste()}>Paste</button>}
        </span>
        {login.error ? <p className="cl-need small" role="alert">{login.error}</p> : null}
        <button className={`btn big${code ? ' primary' : ''}`} disabled={!code.trim() || busy}>Sign in</button>
      </form>
      <div className="cl-acts">
        {cancel}
        {host ? <button type="button" className="btn ghost" onClick={() => void navigator.clipboard.writeText(login.url!).then(() => toast('Link copied'), () => toast('Couldn’t copy the link', 'warn'))}>Copy the link</button> : null}
      </div>
    </div>
  );
}
