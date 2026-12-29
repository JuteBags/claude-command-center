// Settings (owner, 29 Dec 2026): a list where every line shows what it is set to now, and one page per line
// (#/settings/<page>). Also the parts of the machine Monitor shares: its name, its services, its meters.
import { useEffect, useState } from 'react';
import { api } from '../api.ts';
import { pingTone, usePing } from './Ping.tsx';
import { disablePush, enablePush, pushStatus, type PushStatus } from '../push.ts';
import { toast, useStore } from '../store.ts';
import type { AuditRow } from '../types.ts';
import { ago, bytes, setSolidChrome, useSolidChrome, setVerbosity, setVoiceCap, setVoiceSilence, shortPath, useVerbosity, useVoiceCap, useVoiceSilence } from '../util.ts';
import { CAP_CHOICES, SILENCE_CHOICES } from '../silence.ts';
import { Icon } from './Icon.tsx';
import { SecuritySection, useSecurityLine } from './Security.tsx';
import { ComputersSection, useComputersLine } from './Computers.tsx';
import { limitTone, LimitsBar, Ring } from './Usage.tsx';
import { Clock, Eye, History, Layers, Wifi } from 'lucide-react';
import { serviceName } from '@/ui/page-lines';
import { Segmented } from '@/ui/segmented';
import { ListSkeleton, TilesSkeleton } from '@/ui/skeleton';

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
function useInstall() {
  const [prompt, setPrompt] = useState<any>(() => (window as any).__cccInstall ?? null);
  useEffect(() => { const f = () => setPrompt((window as any).__cccInstall ?? null); window.addEventListener('ccc:installable', f); return () => window.removeEventListener('ccc:installable', f); }, []);
  const standalone = matchMedia('(display-mode: standalone)').matches || (navigator as any).standalone;
  const ios = /iPhone|iPad/i.test(navigator.userAgent);
  return { can: !standalone && (!!prompt || ios), prompt, setPrompt, ios };
}
function InstallSection() {
  const { can, prompt, setPrompt, ios } = useInstall();
  if (!can) return <p className="muted pad">CCC is already installed here, or this browser can’t install it.</p>;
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

/** The services this machine pings, one row each: answering, or not (amber: worth a look, nothing is lost). */
export function HostHealth() {
  const host = useStore((s) => s.host);
  if (!host?.health.length) return null;
  return (
    <section aria-labelledby="h-serv">
      <h2 id="h-serv" className="sec-h">Services</h2>
      <div className="wk-list">
        {[...host.health].sort((a, b) => Number(a.ok) - Number(b.ok)).map((h) => (
          <div key={h.name} className="wk-row serv"><i className={`serv-dot ${h.ok ? 'ok' : 'down'}`} aria-hidden="true" />
            <span className="wk-name"><span className="trunc">{serviceName(h.name)}<span className="wk-port num">{h.name.slice(serviceName(h.name).length)}</span></span><span className="wk-sub num">{h.ok ? `Answers in ${h.ms} ms` : 'Not answering'}</span></span></div>
        ))}
      </div>
    </section>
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
      ) : <TilesSkeleton />}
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

const cap1 = (x: string) => x[0].toUpperCase() + x.slice(1);
const thisDevice = <> This device only.</>;

function DetailSection() {
  const verbosity = useVerbosity();
  return (
    <section aria-labelledby="h-detail">
      <h2 id="h-detail" className="sec-h">Detail</h2>
      <div className="card">
        <Segmented label="How much detail" value={verbosity} onChange={setVerbosity} options={(['minimal', 'normal', 'detailed'] as const).map((x) => [x, cap1(x)] as const)} />
        <p className="faint small">
          {verbosity === 'minimal' ? 'One line each, and one request at a time. Open an agent for the rest.'
            : verbosity === 'normal' ? 'A little more of each reply and request.'
            : 'Full commands, diffs and replies everywhere.'}{thisDevice}
        </p>
      </div>
    </section>
  );
}

function BarsSection() {
  const solid = useSolidChrome();
  return (
    <section aria-labelledby="h-bars">
      <h2 id="h-bars" className="sec-h">Bars</h2>
      <div className="card">
        <Segmented label="Top and bottom bars" value={solid ? 'solid' : 'glass'} onChange={(v) => setSolidChrome(v === 'solid')} options={[['glass', 'Frosted glass'], ['solid', 'Solid']] as const} />
        <p className="faint small">Solid bars are easier to read in bright light and lighter on older phones.{thisDevice}</p>
      </div>
    </section>
  );
}

function VoiceSection() {
  const silence = useVoiceSilence(), cap = useVoiceCap();
  return (
    <section aria-labelledby="h-voice">
      <h2 id="h-voice" className="sec-h">Voice notes</h2>
      <div className="card">
        <p>Stop after silence</p>
        <Segmented label="Stop a voice note after this much silence" value={silence} onChange={setVoiceSilence} options={SILENCE_CHOICES.map((x) => [x, x ? `${x} s` : 'Off'] as const)} />
        <p className="faint small">{silence ? `Once you've spoken, ${silence} s of quiet stops the note. Its words wait in the box, unsent.` : 'Notes run until you tap Stop or Send.'}</p>
        <p>Longest note</p>
        <Segmented label="Longest voice note" value={cap} onChange={setVoiceCap} options={CAP_CHOICES.map((x) => [x, `${x} min`] as const)} />
        <p className="faint small">The bar counts down for the last 15 s, then stops and keeps the words in the box, unsent.{thisDevice}</p>
      </div>
    </section>
  );
}

function usePush() {
  const [push, setPush] = useState<PushStatus | null>(null);
  useEffect(() => { void pushStatus().then(setPush).catch(() => setPush('unsupported')); }, []);
  return [push, setPush] as const;
}
const pushWords = (push: PushStatus | null) => (!push ? '' : push === 'on' ? 'On for this device'
  : push === 'denied' ? 'Blocked in browser settings'
  : push === 'off' && typeof Notification !== 'undefined' && Notification.permission === 'granted' ? 'On while the app is open'
  : push === 'unsupported' ? 'Not available here' : 'Off for this device');

function AlertsSection() {
  const [push, setPush] = usePush();
  return (
    <section aria-labelledby="h-notify">
      <h2 id="h-notify" className="sec-h">Alerts</h2>
      <div className="card setting">
        <Icon name="bell" size={20} />
        <div className="grow">
          <p>{pushWords(push)}</p>
          <p className="faint small">{push === 'unsupported' ? 'Needs https (or localhost); on iPhone, add to Home Screen first.' : 'Never for the agent you are looking at.'}</p>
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
  );
}

type Rules = { allow: string[]; ask: string[]; deny: string[] };
function useRules() {
  const [rules, setRules] = useState<Rules | null | undefined>(undefined);
  useEffect(() => { void api.rules().then((r) => setRules(r.user ?? { allow: [], ask: [], deny: [] })).catch(() => setRules(null)); }, []);
  return rules;
}
function RulesSection() {
  const rules = useRules();
  const [ruleTab, setRuleTab] = useState<'deny' | 'ask' | 'allow'>('deny');
  return (
    <section aria-labelledby="h-rules">
      <h2 id="h-rules" className="sec-h">Rules</h2>
      <div className="card">
        <div className="seg" role="tablist" aria-label="Rule list">
          {(['deny', 'ask', 'allow'] as const).map((k) => (
            <button key={k} role="tab" aria-selected={ruleTab === k} className={`r-${k}`} onClick={() => setRuleTab(k)}>
              {k === 'deny' ? 'Never' : k === 'ask' ? 'Ask first' : 'Always'}<span className="num faint"> {rules?.[k].length ?? 0}</span>
            </button>
          ))}
        </div>
        {rules ? (
          rules[ruleTab].length ? <ul className="rules">{rules[ruleTab].map((r) => <li key={r}><code>{r}</code></li>)}</ul> : <p className="faint small pad">None.</p>
        ) : <p className="faint small pad">{rules === null ? 'Could not read your settings.' : 'Reading your Claude settings…'}</p>}
        <p className="faint small pad">Edit these in Claude’s own settings; CCC only reads them. Bypass skips the “Ask first” list.</p>
      </div>
    </section>
  );
}

function useAudit() {
  const [audit, setAudit] = useState<AuditRow[] | null>(null);
  useEffect(() => { void api.audit().then(setAudit).catch(() => setAudit([])); }, []);
  return audit;
}
const did = (r: AuditRow) => r.action.replace(/[:_]/g, ' ');
function AuditSection() {
  const audit = useAudit();
  const agents = useStore((s) => s.agents);
  const names = new Map(agents.map((a) => [a.id, a.name]));
  return (
    <section aria-labelledby="h-audit">
      <h2 id="h-audit" className="sec-h">Recent actions</h2>
      {audit?.length ? (
        <div className="list audit">
          {audit.slice(0, 30).map((r) => (
            <div key={r.id} className="audit-row">
              <span className="audit-what">{did(r)}</span>
              <span className="muted trunc">{r.agent_id ? names.get(r.agent_id) ?? r.agent_id.slice(0, 6) : ''}</span>
              <span className="faint num small">{ago(r.ts)}</span>
            </div>
          ))}
        </div>
      ) : audit ? <p className="faint small">Nothing yet. Answers, wakes and closes will be listed here.</p> : <ListSkeleton rows={3} label="Loading the activity" />}
    </section>
  );
}

const PAGES: Record<string, { title: string; page: () => React.ReactNode }> = {
  usage: { title: 'Plan usage', page: () => <UsageSection /> },
  alerts: { title: 'Alerts', page: () => <AlertsSection /> },
  away: { title: 'When you’re away', page: () => <AwaySection /> },
  voice: { title: 'Voice notes', page: () => <VoiceSection /> },
  detail: { title: 'Detail', page: () => <DetailSection /> },
  bars: { title: 'Bars', page: () => <BarsSection /> },
  connection: { title: 'Connection', page: () => <ConnectionSection /> },
  install: { title: 'Install', page: () => <InstallSection /> },
  computers: { title: 'Computers', page: () => <ComputersSection /> },
  security: { title: 'Security', page: () => <SecuritySection /> },
  rules: { title: 'Rules', page: () => <RulesSection /> },
  activity: { title: 'Recent actions', page: () => <AuditSection /> },
  updates: { title: 'Updates', page: () => <UpdateSection /> },
};
/** The name of a page inside Settings; null when there is no such page. */
export const settingsTitle = (sub: string | null) => (sub && Object.hasOwn(PAGES, sub) ? PAGES[sub].title : null);

function Row({ id, icon, value, on }: { id: string; icon: React.ReactNode; value?: string | null; on: boolean }) {
  return (
    <a className={`wk-row set-row ${on ? 'sel' : ''}`} href={`#/settings/${id}`} aria-current={on ? 'page' : undefined}>
      <span className="set-ic">{typeof icon === 'string' ? <Icon name={icon} size={21} /> : icon}</span>
      <span className="wk-name"><span className="trunc">{PAGES[id].title}</span><span className="wk-sub trunc">{value || '\u00a0'}</span></span>
      <Icon name="next" size={16} className="faint set-go" />
    </a>
  );
}

/** Settings as a list: every line shows what it is set to now; a tap opens it. */
function Index({ current }: { current: string | null }) {
  const cfg = useStore((s) => s.config), limits = useStore((s) => s.limits), link = useStore((s) => s.link);
  const [push] = usePush();
  const rules = useRules(), audit = useAudit();
  const verbosity = useVerbosity(), solid = useSolidChrome(), silence = useVoiceSilence();
  const ping = usePing(), security = useSecurityLine(), computers = useComputersLine(), install = useInstall();
  const [update, setUpdate] = useState('');
  useEffect(() => { void api.checkUpdate().then((u) => setUpdate(u.running ? 'Updating now' : u.changes.length ? `${u.changes.length} available` : u.current ? 'Up to date' : 'Can’t check right now')).catch(() => setUpdate('Can’t check right now')); }, []);
  const away = cfg?.awayAfterMin ?? 0;
  const pct = (l: { pct: number; resetsAt: number | null } | null | undefined) => (!l ? null : l.resetsAt && l.resetsAt < Date.now() ? 0 : Math.round(l.pct));
  const h5 = pct(limits?.fiveHour), wk = pct(limits?.week), worst = Math.max(h5 ?? 0, wk ?? 0);
  const row = (id: string, icon: React.ReactNode, value?: string | null) => <Row key={id} id={id} icon={icon} value={value} on={current === id} />;
  return (
    <div className="set-index">
      {limits ? <div className="wk-list set-first">{row('usage', <Ring pct={worst} size={22} tint={limitTone(worst)} />, [h5 !== null ? `5 hours ${h5}%` : '', wk !== null ? `week ${wk}%` : ''].filter(Boolean).join(', '))}</div> : null}
      <section><h2 className="sec-h">You</h2><div className="wk-list">
        {row('alerts', 'bell', pushWords(push))}
        {row('away', <Clock size={21} strokeWidth={1.6} />, away ? `Requests are denied after ${away} min` : 'Requests wait for you')}
        {cfg?.voice ? row('voice', 'mic', silence ? `Stop after ${silence} s of quiet` : 'Run until you stop them') : null}
      </div></section>
      <section><h2 className="sec-h">This device</h2><div className="wk-list">
        {row('detail', <Eye size={21} strokeWidth={1.6} />, cap1(verbosity))}
        {row('bars', <Layers size={21} strokeWidth={1.6} />, solid ? 'Solid' : 'Frosted glass')}
        {link ? row('connection', <Wifi size={21} strokeWidth={1.6} />, `${ping.route === 'direct' ? 'Direct' : 'Through Tailscale'}${ping.live && ping.rtt ? `, ${ping.rtt} ms` : ''}`) : null}
        {install.can ? row('install', 'phone', 'Add CCC to your home screen') : null}
      </div></section>
      <section><h2 className="sec-h">This machine</h2><div className="wk-list">
        {computers !== null ? row('computers', 'laptop', computers) : null}
        {security !== null ? row('security', 'fingerprint', security) : null}
        {row('rules', 'shield', rules ? `${rules.deny.length} never, ${rules.ask.length} ask first, ${rules.allow.length} always` : rules === null ? 'Could not read them' : '')}
        {row('activity', <History size={21} strokeWidth={1.6} />, audit?.length ? `Last: ${did(audit[0])}, ${ago(audit[0].ts) === 'now' ? 'just now' : `${ago(audit[0].ts)} ago`}` : audit ? 'Nothing yet' : '')}
        {row('updates', 'refresh', update)}
      </div></section>
      {cfg ? <p className="faint small foot">Backend {cfg.backend} · new agents in {shortPath(cfg.workRoot)}</p> : null}
    </div>
  );
}

/** Settings. Phone: the list, then one page. Laptop: the list with the open page beside it. */
export function Box({ sub, desktop }: { sub: string | null; desktop: boolean }) {
  const limits = useStore((s) => !!s.limits);
  const open = settingsTitle(sub) ? sub! : desktop ? (limits ? 'usage' : 'alerts') : null;
  if (!desktop) return <div className="box">{open ? <div className="set-page">{PAGES[open].page()}</div> : <Index current={null} />}</div>;
  return <div className="box set-desk"><Index current={open} /><div className="set-page" key={open}>{PAGES[open!].page()}</div></div>;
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
        <span className={`ping-dot big t-${pingTone(p.q)} r-${p.route}`} aria-hidden="true" />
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
      <h2 id="h-away" className="sec-h">When you’re away</h2>
      <div className="card">
        <p>If I don't answer in</p>
        <Segmented label="If I don't answer in" value={min} disabled={busy} onChange={(x) => void pick(x)}
          options={[2, 4, 10, 0].map((x) => [x, x ? `${x} min` : 'Never'] as const)} />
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
