// The box: is the machine healthy, are notifications on, which rules guard the agents, what happened.
import { useEffect, useState } from 'react';
import { api } from '../api.ts';
import { usePing } from './Ping.tsx';
import { disablePush, enablePush, pushStatus, type PushStatus } from '../push.ts';
import { toast, useStore } from '../store.ts';
import type { AuditRow } from '../types.ts';
import { ago, bytes, setSolidChrome, useSolidChrome, setVerbosity, setVoiceCap, setVoiceSilence, shortPath, useVerbosity, useVoiceCap, useVoiceSilence } from '../util.ts';
import { CAP_CHOICES, SILENCE_CHOICES } from '../silence.ts';
import { Icon } from './Icon.tsx';
import { SecuritySection } from './Security.tsx';
import { LimitsBar } from './Usage.tsx';

function Meter({ label, value, max, text, sub }: { label: string; value: number; max: number; text: string; sub?: string }) {
  const pct = max > 0 ? Math.min(100, (value / max) * 100) : 0;
  const level = pct >= 92 ? 'hot' : pct >= 75 ? 'warm' : '';
  return (
    <div className="meter">
      <div className="meter-l1"><span>{label}</span><span className="num">{text}</span></div>
      <div className={`bar ${level}`} role="meter" aria-label={label} aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}><span style={{ width: `${pct}%` }} /></div>
      {sub ? <p className="faint small">{sub}</p> : null}
    </div>
  );
}

const fmtUptime = (s: number) => (s > 86400 ? `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`);

/** "Add to home screen": the app is a web app; installed, it opens full screen like a native one. */
function InstallSection() {
  const [prompt, setPrompt] = useState<any>(() => (window as any).__cccInstall ?? null);
  useEffect(() => { const f = () => setPrompt((window as any).__cccInstall ?? null); window.addEventListener('ccc:installable', f); return () => window.removeEventListener('ccc:installable', f); }, []);
  const standalone = matchMedia('(display-mode: standalone)').matches || (navigator as any).standalone;
  const ios = /iPhone|iPad/i.test(navigator.userAgent);
  if (standalone || (!prompt && !ios)) return null;
  return (
    <section aria-labelledby="h-install">
      <h2 id="h-install" className="sec-h">Install</h2>
      <div className="card setting">
        <img src="/icon-192.png" alt="" width={40} height={40} className="install-icon" />
        <div className="grow"><p>Add CCC to your home screen</p><p className="faint small">{ios ? 'Tap Share, then “Add to Home Screen”. Needed for notifications on iPhone.' : 'Opens full screen, like an app.'}</p></div>
        {prompt ? <button className="btn small primary" onClick={async () => { prompt.prompt(); await prompt.userChoice.catch(() => null); (window as any).__cccInstall = null; setPrompt(null); }}>Install</button> : null}
      </div>
    </section>
  );
}


/** An on/off switch with its label; the whole row is the target. */
function Switch({ on, onChange, label, hint, disabled }: { on: boolean; onChange: (v: boolean) => void; label: string; hint?: string; disabled?: boolean }) {
  return (
    <button className="switch-row" role="switch" aria-checked={on} disabled={disabled} onClick={() => onChange(!on)}>
      <span className="grow"><span className="sw-label">{label}</span>{hint ? <span className="faint small">{hint}</span> : null}</span>
      <span className={`switch ${on ? 'on' : ''}`} aria-hidden="true"><span /></span>
    </button>
  );
}

/** Which kinds of notification to get. Shared by every device you use. */
function NotifyKinds() {
  const [p, setP] = useState<{ needs: boolean; done: boolean; problems: boolean } | null>(null);
  useEffect(() => { void api.notifyPrefs().then(setP).catch(() => setP({ needs: true, done: true, problems: true })); }, []);
  if (!p) return null;
  const set = async (k: 'needs' | 'done' | 'problems', v: boolean) => {
    const prev = p; setP({ ...p, [k]: v });
    try { setP(await api.setNotifyPrefs({ [k]: v })); } catch { setP(prev); }
  };
  return (
    <div className="switches">
      <Switch on={p.needs} onChange={(v) => void set('needs', v)} label="An agent needs you" hint="Permissions, questions, menus" />
      <Switch on={p.done} onChange={(v) => void set('done', v)} label="An agent is done" hint="With a short summary of what it did" />
      <Switch on={p.problems} onChange={(v) => void set('problems', v)} label="Something went wrong" hint="Errors, blocked actions, crashes" />
      <p className="faint small pad">Mute a single agent from its ⋯ menu.</p>
    </div>
  );
}

/** Settings → Updates: what's new, and one button to update the machine. */
function UpdateSection() {
  type U = Awaited<ReturnType<typeof api.checkUpdate>>;
  const [u, setU] = useState<U | null>(null);
  const [busy, setBusy] = useState<'check' | 'update' | null>(null);
  const [log, setLog] = useState<string | null>(null);
  const check = async () => {
    setBusy('check');
    try { setU(await api.checkUpdate()); } catch { setU({ canUpdate: false, reason: 'Could not check right now.', current: null, latest: null, changes: [], running: false }); }
    finally { setBusy(null); }
  };
  useEffect(() => { void check(); }, []);
  const update = async () => {
    setBusy('update');
    try { await api.startUpdate(); toast('Updating. CCC restarts and reconnects by itself.'); setU((x) => (x ? { ...x, running: true } : x)); }
    catch { /* toasted */ } finally { setBusy(null); }
  };
  const sha = (s: string | null) => (s ? s.slice(0, 7) : '—');
  const newer = u?.changes ?? [];
  return (
    <section aria-labelledby="h-update">
      <h2 id="h-update" className="sec-h">Updates</h2>
      <div className="card">
        <div className="update-head">
          <span className="grow">
            <span className="sw-label">{u?.running ? 'Updating…' : newer.length ? `${newer.length} update${newer.length > 1 ? 's' : ''} available` : u ? 'CCC is up to date' : 'Checking…'}</span>
            <span className="faint small num">Version {sha(u?.current ?? null)}{u?.latest && u.latest !== u.current ? ` → ${sha(u.latest)}` : ''}</span>
          </span>
          {u?.canUpdate && newer.length && !u.running
            ? <button className="btn small primary" disabled={!!busy} onClick={() => void update()}>{busy === 'update' ? <span className="spin" /> : null}Update</button>
            : <button className="btn small" disabled={!!busy} onClick={() => void check()}>{busy === 'check' ? <span className="spin" /> : null}Check</button>}
        </div>
        {u && !u.canUpdate && u.reason ? <p className="faint small">{u.reason}</p> : null}
        {newer.length ? (
          <div className="whatsnew">
            <p className="faint small">What’s new</p>
            <ul>{newer.slice(0, 8).map((c) => <li key={c.sha}><span>{c.subject}</span><span className="faint small num">{ago(Date.parse(c.date))}</span></li>)}</ul>
            {newer.length > 8 ? <p className="faint small">and {newer.length - 8} more</p> : null}
          </div>
        ) : null}
        {u?.running || log !== null ? (
          <div>
            <button className="link-btn" onClick={() => void api.updateLog().then((r) => setLog(r.log)).catch(() => setLog('No log yet.'))}>Show the update log</button>
            {log !== null ? <pre className="out update-log"><code>{log || 'Empty.'}</code></pre> : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}

/** The box's short name (tap to rename) and a quiet line under it: uptime and the OS in short. The machine's own
 *  name and the full kernel are in the details that open with the rename. */
export function HostHeader() {
  const host = useStore((s) => s.host);
  const cfg = useStore((s) => s.config);
  const name = host?.label ?? cfg?.hostLabel ?? 'This machine';
  const [edit, setEdit] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async (v: string) => {
    setBusy(true);
    try { await api.setBoxLabel(v); setEdit(null); } catch { /* toast shown */ } finally { setBusy(false); }
  };
  return (
    <div className="host-h">
      <h2 id="h-host" className="host-name">
        <button className="host-name-btn" onClick={() => setEdit(edit === null ? name : null)} aria-label={`Box name: ${name}. Rename`} aria-expanded={edit !== null}>
          <span className="trunc">{name}</span><Icon name="edit" size={13} />
        </button>
      </h2>
      {host ? <p className="host-sub">up {fmtUptime(host.uptime)}{host.os ? ` · ${host.os}` : ''}</p> : null}
      {edit !== null ? (
        <form className="card host-edit" onSubmit={(e) => { e.preventDefault(); void save(edit); }}>
          <label className="small faint" htmlFor="host-label">Box name (this app only)</label>
          <div className="host-edit-row">
            <input id="host-label" autoFocus value={edit} maxLength={32} onChange={(e) => setEdit(e.target.value)} placeholder={host?.hostname ?? ''} spellCheck={false} autoCapitalize="off" />
            <button className="btn primary small" disabled={busy || !edit.trim() || edit.trim() === name}>Save</button>
          </div>
          <p className="faint small">
            {host?.hostname ? <>Machine name <span className="mono">{host.hostname}</span>{host.hostname !== name ? <> · <button type="button" className="link-btn" disabled={busy} onClick={() => void save('')}>use it</button></> : null}<br /></> : null}
            {host ? <>Kernel <span className="mono">{host.platform}</span></> : null}
          </p>
        </form>
      ) : null}
    </div>
  );
}

/** The box's health checks (services it pings), as chips. */
export function HostHealth() {
  const host = useStore((s) => s.host);
  if (!host?.health.length) return null;
  return (
    <div className="health">
      {host.health.map((h) => (
        <span key={h.name} className={`health-item ${h.ok ? 'ok' : 'down'}`}><span className="st-dot" />{h.name}<span className="faint num">{h.ok ? `${h.ms} ms` : 'down'}</span></span>
      ))}
    </div>
  );
}

/** The machine at a glance: CPU, memory, GPU memory, disks, health checks. Shown where Monitor's own data isn't. */
export function HostCard() {
  const host = useStore((s) => s.host);
  const cfg = useStore((s) => s.config);
  return (
    <>
    <section aria-labelledby="h-host">
      <HostHeader />
      {host ? (
        <div className="card meters">
          <Meter label="CPU" value={host.cpuPct} max={100} text={`${host.cpuPct}%`} sub={`${host.cpus} cores`} />
          <Meter label="Memory" value={host.memUsed} max={host.memTotal} text={`${bytes(host.memUsed)} / ${bytes(host.memTotal)}`} />
          {host.gpus.map((g, i) => <Meter key={i} label={g.name.replace(/^NVIDIA /, '')} value={g.memUsed} max={g.memTotal} text={`${bytes(g.memUsed)} / ${bytes(g.memTotal)}`} sub={`${g.util}% busy`} />)}
          {host.disks.map((d) => <Meter key={d.path} label={`Disk ${d.path}`} value={d.total - d.free} max={d.total} text={`${bytes(d.free)} free`} sub={`of ${bytes(d.total)}`} />)}
        </div>
      ) : <p className="muted">Reading the machine…</p>}
      <HostHealth />
    </section>

    </>
  );
}

function UsageSection() {
  const l = useStore((s) => s.limits);
  if (!l) return null;
  return (
    <section aria-labelledby="h-usage">
      <h2 id="h-usage" className="sec-h">Plan usage</h2>
      <div className="card"><LimitsBar /></div>
    </section>
  );
}

export function Box() {
  const host = useStore((s) => s.host);
  const cfg = useStore((s) => s.config);
  const agents = useStore((s) => s.agents);
  const [push, setPush] = useState<PushStatus | null>(null);
  const [rules, setRules] = useState<{ allow: string[]; ask: string[]; deny: string[] } | null>(null);
  const [audit, setAudit] = useState<AuditRow[] | null>(null);
  const [ruleTab, setRuleTab] = useState<'deny' | 'ask' | 'allow'>('deny');
  const verbosity = useVerbosity();
  const silence = useVoiceSilence();
  const cap = useVoiceCap();
  const solid = useSolidChrome();

  useEffect(() => {
    void pushStatus().then(setPush).catch(() => setPush('unsupported'));
    void api.rules().then((r) => setRules(r.user ?? { allow: [], ask: [], deny: [] })).catch(() => setRules(null));
    void api.audit().then(setAudit).catch(() => setAudit([]));
  }, []);
  const names = new Map(agents.map((a) => [a.id, a.name]));

  return (
    <div className="box">
      <UsageSection />

      <ConnectionSection />
        <section aria-labelledby="h-display">
        <h2 id="h-display" className="sec-h">Display</h2>
        <div className="card">
          <div className="seg" role="radiogroup" aria-label="How much detail">
            {(['minimal', 'normal', 'detailed'] as const).map((x) => (
              <button key={x} role="radio" aria-checked={verbosity === x} onClick={() => setVerbosity(x)}>{x[0].toUpperCase() + x.slice(1)}</button>
            ))}
          </div>
          <p className="faint small">
            {verbosity === 'minimal' ? 'Counts and badges only. Open an agent for the detail.'
              : verbosity === 'normal' ? 'One line per request, with Allow and Deny right there.'
              : 'Full commands, diffs and replies everywhere.'}
            {' '}This device only.
          </p>
          <p>Bars</p>
          <div className="seg fit" role="radiogroup" aria-label="Top and bottom bars">
            <button role="radio" aria-checked={!solid} onClick={() => setSolidChrome(false)}>Frosted glass</button>
            <button role="radio" aria-checked={solid} onClick={() => setSolidChrome(true)}>Solid</button>
          </div>
          <p className="faint small">Solid bars are easier to read in bright light and lighter on older phones. This device only.</p>
        </div>
      </section>

      <AwaySection />

      {cfg?.voice ? <section aria-labelledby="h-voice">
        <h2 id="h-voice" className="sec-h">Voice notes</h2>
        <div className="card">
          <p>Stop after silence</p>
          <div className="seg fit" role="radiogroup" aria-label="Stop a voice note after this much silence">
            {SILENCE_CHOICES.map((x) => (
              <button key={x} role="radio" aria-checked={silence === x} onClick={() => setVoiceSilence(x)}>{x ? `${x} s` : 'Off'}</button>
            ))}
          </div>
          <p className="faint small">
            {silence ? `Once you've spoken, ${silence} s of quiet stops the note. Its words wait in the box, unsent.` : 'Notes run until you tap Stop or Send.'}
          </p>
          <p>Longest note</p>
          <div className="seg fit" role="radiogroup" aria-label="Longest voice note">
            {CAP_CHOICES.map((x) => (
              <button key={x} role="radio" aria-checked={cap === x} onClick={() => setVoiceCap(x)}>{x} min</button>
            ))}
          </div>
          <p className="faint small">
            The bar counts down for the last 15 s, then stops and keeps the words in the box, unsent. This device only.
          </p>
        </div>
      </section> : null}

      <section aria-labelledby="h-notify">
        <h2 id="h-notify" className="sec-h">Notifications</h2>
        <div className="card setting">
          <Icon name="bell" size={20} />
          <div className="grow">
            <p>{push === 'on' ? 'On for this device'
              : push === 'denied' ? 'Blocked in browser settings'
              : push === 'off' && typeof Notification !== 'undefined' && Notification.permission === 'granted' ? 'On while the app is open'
              : push === 'unsupported' ? 'Not available here' : 'Off for this device'}</p>
            <p className="faint small">
              {push === 'unsupported' ? 'Needs https (or localhost); on iPhone, add to Home Screen first.' : 'Never for the agent you are looking at.'}
            </p>
          </div>
          {push === 'on' ? (
            <div className="actions tight">
              <button className="btn small" onClick={() => void api.pushTest()}>Test</button>
              <button className="btn small ghost" onClick={() => void disablePush().then(() => setPush('off'))}>Turn off</button>
            </div>
          ) : push === 'off' ? <button className="btn small primary" onClick={() => void enablePush().then(() => pushStatus().then(setPush))}>Turn on</button> : null}
        </div>
        <div className="card switches-card"><NotifyKinds /></div>
      </section>

      <UpdateSection />

      <InstallSection />

      <SecuritySection />

      <section aria-labelledby="h-rules">
        <h2 id="h-rules" className="sec-h">Rules<span className="faint small"> · your Claude settings</span></h2>
        <div className="card">
          <div className="seg" role="tablist" aria-label="Rule list">
            {(['deny', 'ask', 'allow'] as const).map((k) => (
              <button key={k} role="tab" aria-selected={ruleTab === k} className={`r-${k}`} onClick={() => setRuleTab(k)}>
                {k === 'deny' ? 'Never' : k === 'ask' ? 'Ask first' : 'Always'}<span className="num faint"> {rules?.[k].length ?? 0}</span>
              </button>
            ))}
          </div>
          {rules ? (
            rules[ruleTab].length ? <ul className="rules">{rules[ruleTab].map((r) => <li key={r}><code>{r}</code></li>)}</ul>
              : <p className="faint small pad">None.</p>
          ) : <p className="faint small pad">Could not read your settings.</p>}
          <p className="faint small pad">Edit these in Claude’s own settings; CCC only reads them. Bypass skips the “Ask first” list.</p>
        </div>
      </section>

      <section aria-labelledby="h-audit">
        <h2 id="h-audit" className="sec-h">Recent actions</h2>
        {audit?.length ? (
          <div className="list audit">
            {audit.slice(0, 30).map((r) => (
              <div key={r.id} className="audit-row">
                <span className="audit-what">{r.action.replace(/[:_]/g, ' ')}</span>
                <span className="muted trunc">{r.agent_id ? names.get(r.agent_id) ?? r.agent_id.slice(0, 6) : ''}</span>
                <span className="faint num small">{ago(r.ts)}</span>
              </div>
            ))}
          </div>
        ) : <p className="faint small">{audit ? 'Nothing yet.' : 'Loading…'}</p>}
        {cfg ? <p className="faint small foot">Backend {cfg.backend} · new agents in {shortPath(cfg.workRoot)}</p> : null}
      </section>
    </div>
  );
}

/** How this page reaches the box (#29): straight to it, or through Tailscale Funnel; and the round trip lately. */
function ConnectionSection() {
  const link = useStore((s) => s.link);
  const p = usePing();
  if (!link) return null;
  const tappable = p.canTry ? { role: 'button', tabIndex: 0, 'aria-label': 'Try the direct connection now', onClick: p.tryNow,
    onKeyDown: (e: React.KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); p.tryNow(); } } } : {};
  return (
    <section aria-labelledby="h-conn">
      <h2 id="h-conn" className="sec-h">Connection</h2>
      <div className="card conn-card" {...tappable}>
        <span className={`ping-dot big q-${p.q} r-${p.route}`} aria-hidden="true" />
        <span>{p.route === 'direct' ? <>Direct{p.host ? <span className="faint"> · {p.host}</span> : null}</> : p.trying ? 'Trying direct…' : 'Through Tailscale Funnel'}</span>
        <span className="faint num push">{p.live && p.rtt ? `${p.rtt} ms` : '…'}</span>
      </div>
      {p.route === 'funnel' ? <p className="faint small">Slower: the box's direct address isn't set up or can't be reached from this network. It is tried again in the background and when the network changes. Tap to try now.</p> : null}
    </section>
  );
}

/** Away mode: what happens to a request nobody answers. For the whole box, not this device. */
function AwaySection() {
  const cfg = useStore((s) => s.config);
  const [busy, setBusy] = useState(false);
  const min = cfg?.awayAfterMin ?? 0;
  const pick = async (x: number) => { if (busy || x === min) return; setBusy(true); try { await api.setAway(x); } catch { /* toast shown */ } finally { setBusy(false); } };
  return (
    <section aria-labelledby="h-away">
      <h2 id="h-away" className="sec-h">Away mode</h2>
      <div className="card">
        <p>If I don't answer in</p>
        <div className="seg fit" role="radiogroup" aria-label="If I don't answer in">
          {[2, 4, 10, 0].map((x) => (
            <button key={x} role="radio" aria-checked={min === x} disabled={busy} onClick={() => void pick(x)}>{x ? `${x} min` : 'Never'}</button>
          ))}
        </div>
        <p className="faint small">
          {min
            ? `After ${min} min, a permission or question nobody answered is denied, and the agent is told you're away: it picks the best way on that doesn't need you and notes it in its report. Nothing is ever allowed for you.`
            : 'Requests wait for you (then for the terminal), as before.'}
          {' '}Applies to requests from now on, on this box.
        </p>
      </div>
    </section>
  );
}
