// The box: is the machine healthy, are notifications on, which rules guard the agents, what happened.
import { useEffect, useState } from 'react';
import { api } from '../api.ts';
import { disablePush, enablePush, pushStatus, type PushStatus } from '../push.ts';
import { useStore } from '../store.ts';
import type { AuditRow } from '../types.ts';
import { ago, bytes, setVerbosity, shortPath, useVerbosity } from '../util.ts';
import { Icon } from './Icon.tsx';
import { SecuritySection } from './SignIn.tsx';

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

export function Box() {
  const host = useStore((s) => s.host);
  const cfg = useStore((s) => s.config);
  const agents = useStore((s) => s.agents);
  const [push, setPush] = useState<PushStatus | null>(null);
  const [rules, setRules] = useState<{ allow: string[]; ask: string[]; deny: string[] } | null>(null);
  const [audit, setAudit] = useState<AuditRow[] | null>(null);
  const [ruleTab, setRuleTab] = useState<'deny' | 'ask' | 'allow'>('deny');
  const verbosity = useVerbosity();

  useEffect(() => {
    void pushStatus().then(setPush).catch(() => setPush('unsupported'));
    void api.rules().then((r) => setRules(r.user ?? { allow: [], ask: [], deny: [] })).catch(() => setRules(null));
    void api.audit().then(setAudit).catch(() => setAudit([]));
  }, []);
  const names = new Map(agents.map((a) => [a.id, a.name]));

  return (
    <div className="box">
      <section aria-labelledby="h-host">
        <h2 id="h-host" className="sec-h">{host?.label ?? cfg?.hostLabel ?? 'This machine'}{host ? <span className="faint small"> · up {fmtUptime(host.uptime)} · {host.platform}</span> : null}</h2>
        {host ? (
          <div className="card meters">
            <Meter label="CPU" value={host.cpuPct} max={100} text={`${host.cpuPct}%`} sub={`${host.cpus} cores`} />
            <Meter label="Memory" value={host.memUsed} max={host.memTotal} text={`${bytes(host.memUsed)} / ${bytes(host.memTotal)}`} />
            {host.gpus.map((g, i) => <Meter key={i} label={g.name.replace(/^NVIDIA /, '')} value={g.memUsed} max={g.memTotal} text={`${bytes(g.memUsed)} / ${bytes(g.memTotal)}`} sub={`${g.util}% busy`} />)}
            {host.disks.map((d) => <Meter key={d.path} label={`Disk ${d.path}`} value={d.total - d.free} max={d.total} text={`${bytes(d.free)} free`} sub={`of ${bytes(d.total)}`} />)}
          </div>
        ) : <p className="muted">Reading the machine…</p>}
        {host?.health.length ? (
          <div className="health">
            {host.health.map((h) => (
              <span key={h.name} className={`health-item ${h.ok ? 'ok' : 'down'}`}><span className="st-dot" />{h.name}<span className="faint num">{h.ok ? `${h.ms} ms` : 'down'}</span></span>
            ))}
          </div>
        ) : null}
      </section>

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
        </div>
      </section>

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
              {push === 'unsupported' ? 'Needs https (or localhost); on iPhone, add to Home Screen first.' : 'Only when an agent needs you, finishes a long turn, or crashes. Never for the one you are looking at.'}
            </p>
          </div>
          {push === 'on' ? (
            <div className="actions tight">
              <button className="btn small" onClick={() => void api.pushTest()}>Test</button>
              <button className="btn small ghost" onClick={() => void disablePush().then(() => setPush('off'))}>Turn off</button>
            </div>
          ) : push === 'off' ? <button className="btn small primary" onClick={() => void enablePush().then(() => pushStatus().then(setPush))}>Turn on</button> : null}
        </div>
      </section>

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
