import { useEffect, useState, useSyncExternalStore } from 'react';
import type { AgentView, ApprovalView, ChatItem } from './types.ts';
import { getState as getStateForLabels, useStore as useStoreForSync } from './store.ts';
import { CAP_CHOICES, DEFAULT_CAP_MIN, DEFAULT_SILENCE_S, SILENCE_CHOICES } from './silence.ts';

// ---------- routing (hash, so the phone's back button and push links just work) ----------
export type Route = { tab: 'inbox' | 'agents' | 'monitor' | 'files' | 'settings'; agent: string | null; /** A page inside Settings or Files (#/settings/alerts, #/files/all). */ sub: string | null; pane: 'chat' | 'work' | 'files' | 'terminal' };

export function parseHash(h = location.hash): Route {
  const parts = h.replace(/^#\/?/, '').split('/').filter(Boolean);
  if (parts[0] === 'agent' && parts[1]) {
    // Changes and Artifacts became Work; links to them (old pushes, replies) still land there.
    const pane = parts[2] === 'terminal' || parts[2] === 'files' ? parts[2] : parts[2] === 'work' || parts[2] === 'changes' || parts[2] === 'artifacts' ? 'work' : 'chat';
    const tab = (sessionStorage.getItem('ccc.tab') as Route['tab']) || 'inbox';
    return { tab, agent: decodeURIComponent(parts[1]), sub: null, pane };
  }
  // #/box is the old name of Settings; keep it working.
  const tab = parts[0] === 'agents' || parts[0] === 'files' || parts[0] === 'monitor' ? parts[0] : parts[0] === 'settings' || parts[0] === 'box' ? 'settings' : 'inbox';
  return { tab, agent: null, sub: tab === 'settings' || tab === 'files' ? parts[1] ?? null : null, pane: 'chat' };
}
export function go(to: string, replace = false) {
  const h = to.startsWith('#') ? to : `#/${to}`;
  if (replace) history.replaceState(null, '', h); else location.hash = h;
  if (replace) window.dispatchEvent(new HashChangeEvent('hashchange'));
}
export function useRoute(): Route {
  const [r, setR] = useState(parseHash);
  useEffect(() => {
    const f = () => setR(parseHash());
    window.addEventListener('hashchange', f);
    return () => window.removeEventListener('hashchange', f);
  }, []);
  useEffect(() => { if (!r.agent) sessionStorage.setItem('ccc.tab', r.tab); }, [r.tab, r.agent]);
  return r;
}

// ---------- media ----------
/**
 * A media query, held still while something is full screen. A phone turns sideways for a full-screen video and is then
 * wide enough for the desktop layout; switching would rebuild the page and take the playing video with it (owner,
 * 31 Dec 2026). A change also waits a moment, because the new width can arrive just before full screen is reported, and
 * the old one only after it has ended.
 */
export function useMedia(q: string) {
  const [m, setM] = useState(() => matchMedia(q).matches);
  useEffect(() => {
    const mq = matchMedia(q);
    let t: ReturnType<typeof setTimeout> | undefined;
    const later = (ms: number) => { clearTimeout(t); t = setTimeout(() => { if (!document.fullscreenElement) setM(mq.matches); }, ms); };
    const onChange = () => later(200), onFull = () => later(1000);
    mq.addEventListener('change', onChange);
    document.addEventListener('fullscreenchange', onFull);
    setM(mq.matches);
    return () => { clearTimeout(t); mq.removeEventListener('change', onChange); document.removeEventListener('fullscreenchange', onFull); };
  }, [q]);
  return m;
}
/** Re-render every `ms` so relative times stay true. */
export function useTick(ms = 15000) {
  const [, set] = useState(0);
  useEffect(() => { const t = setInterval(() => set((x) => x + 1), ms); return () => clearInterval(t); }, [ms]);
}

// ---------- formatting ----------
export function ago(t: number | string | null | undefined): string {
  if (!t) return '';
  const ms = Date.now() - (typeof t === 'string' ? Date.parse(t) : t);
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 45) return 'now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h`;
  const d = Math.round(h / 24);
  if (d < 7) return `${d}d`;
  return new Date(Date.now() - ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
/** "14:02" today; "Yesterday, 14:02"; "4 Dec, 14:02" this year; "4 Dec 2025, 14:02" before. */
export function clock(t: string | number, now = Date.now()) {
  const d = new Date(t), n = new Date(now);
  const time = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(n) - day(d)) / 86400_000);
  if (diff === 0 || Number.isNaN(diff)) return time;
  if (diff === 1) return `Yesterday, ${time}`;
  const date = d.toLocaleDateString(undefined, d.getFullYear() === n.getFullYear() ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' });
  return `${date}, ${time}`;
}
export function bytes(n: number) {
  if (n >= 1e12) return `${(n / 1e12).toFixed(n >= 1e13 ? 0 : 1)} TB`;
  if (n >= 1e9) return `${(n / 1e9).toFixed(n >= 1e10 ? 0 : 1)} GB`;
  return `${Math.round(n / 1e6)} MB`;
}
export const kTokens = (n: number) => (n >= 1000 ? `${Math.round(n / 1000)}k` : `${n}`);
export const base = (p: string) => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p;
export function shortPath(p: string, cwd?: string) {
  if (cwd && p.startsWith(cwd)) return p.slice(cwd.length).replace(/^[\\/]/, '') || base(p);
  return p.replace(/^\/home\/[^/]+/, '~').replace(/^[A-Z]:\\Users\\[^\\]+/i, '~');
}

/** Suggest an agent name from what it should do: two meaningful words, kebab-case. */
const STOP = new Set('a an the to of in on for and or with from into my our this that it is be please can you could fix add make build write run check update find'.split(' '));
export function suggestName(task: string, taken: Set<string>): string {
  const words = task.toLowerCase().replace(/[^a-z0-9\s-]/g, ' ').split(/\s+/).filter((w) => w && !STOP.has(w) && w.length > 1);
  let n = words.slice(0, 2).join('-').slice(0, 30) || 'agent';
  if (!/^[a-z0-9]/.test(n)) n = `a-${n}`;
  let out = n, i = 2;
  while (taken.has(out)) out = `${n}-${i++}`;
  return out;
}

/** Pinned agents in a fixed order, so the top of the list never moves under your thumb. */
export const byName = (a: AgentView, b: AgentView) => a.name.localeCompare(b.name);

// ---------- ordering: the cost of waiting decides the order ----------
export const RANK: Record<AgentView['status'], number> = { 'needs-you': 0, working: 1, starting: 2, closing: 3, idle: 4, closed: 5 };
export function byAttention(a: AgentView, b: AgentView) {
  return RANK[a.status] - RANK[b.status]
    || (a.status === 'needs-you' ? (a.needsSince ?? 0) - (b.needsSince ?? 0) : 0)
    || Number(b.unread) - Number(a.unread)
    || Number(b.pinned) - Number(a.pinned)
    || b.lastActive - a.lastActive;
}

/** What the agent is doing, in a few words. */
export function statusLine(a: AgentView, approvals: ApprovalView[]): string {
  const ap = approvals.find((x) => x.agentId === a.id);
  if (ap) {
    const verb: Record<string, string> = { Bash: 'run', PowerShell: 'run', Edit: 'edit', MultiEdit: 'edit', Write: 'create', NotebookEdit: 'edit', WebFetch: 'fetch', WebSearch: 'search' };
    return `Wants to ${verb[ap.tool] ?? `use ${ap.tool.replace(/^mcp__/, '')}`} ${shortPath(ap.summary, a.cwd)}`;
  }
  if (a.dialog) return a.dialog.title;
  switch (a.status) {
    case 'working': return doingLine(a);
    case 'starting': return 'Starting';
    case 'closing': return 'Closing';
    case 'closed': return 'Asleep';
    default: return a.queued ? `${a.queued} queued` : 'Idle';
  }
}
/** What a working agent is doing, for reading: never a raw command (that's in the steps, and at Detail: Detailed). */
export function doingLine(a: AgentView): string {
  if (a.doing) return a.doing;
  if (!a.activity) return 'Working';
  return /^(Bash|PowerShell|Monitor) /.test(a.activity) ? 'Running a command' : prettyActivity(a.activity, a.cwd);
}
export function prettyActivity(s: string, cwd?: string) {
  return s.replace(/^(\w+) (.+)$/, (_m, t: string, rest: string) => `${t} ${shortPath(rest, cwd)}`);
}

/** The first readable line of a reply, without its markdown. */
export function firstLine(md?: string | null): string {
  const line = (md ?? '').split('\n').map((l) => l.trim()).find((l) => l && !/^(```|---|\|)/.test(l)) ?? '';
  return line.replace(/<\/?[A-Za-z][^>]*>/g, '').replace(/^#+\s*|^[-*>]\s+|[*`~]|(?<!\w)_+|_+(?!\w)/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/^(.{240}).+$/, '$1…');
}

// ---------- diffs ----------
export interface DiffLine { t: '+' | '-' | ' '; s: string }
export function lineDiff(a: string, b: string): DiffLine[] {
  const x = a.split('\n'), y = b.split('\n');
  if (x.length * y.length > 40000) return [...x.map((s) => ({ t: '-' as const, s })), ...y.map((s) => ({ t: '+' as const, s }))];
  const L = Array.from({ length: x.length + 1 }, () => new Array<number>(y.length + 1).fill(0));
  for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--)
    L[i][j] = x[i] === y[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out: DiffLine[] = [];
  let i = 0, j = 0;
  while (i < x.length && j < y.length) {
    if (x[i] === y[j]) { out.push({ t: ' ', s: x[i] }); i++; j++; }
    else if (L[i + 1][j] >= L[i][j + 1]) out.push({ t: '-', s: x[i++] });
    else out.push({ t: '+', s: y[j++] });
  }
  while (i < x.length) out.push({ t: '-', s: x[i++] });
  while (j < y.length) out.push({ t: '+', s: y[j++] });
  return out;
}
/** The diff a tool call makes, if it edits a file. */
export function toolDiff(name: string, input: any): DiffLine[] | null {
  if (!input || typeof input !== 'object') return null;
  if (name === 'Edit' && typeof input.old_string === 'string') return lineDiff(input.old_string, input.new_string ?? '');
  if (name === 'MultiEdit' && Array.isArray(input.edits)) return input.edits.flatMap((e: any) => lineDiff(String(e.old_string ?? ''), String(e.new_string ?? '')));
  if (name === 'Write' && typeof input.content === 'string') return input.content.split('\n').map((s: string) => ({ t: '+' as const, s }));
  return null;
}
export const diffCount = (d: DiffLine[]) => ({ add: d.filter((l) => l.t === '+').length, del: d.filter((l) => l.t === '-').length });

/** Files this conversation changed, newest first, with every edit to each. */
export function changes(items: ChatItem[]) {
  const files = new Map<string, { path: string; edits: { id: string; ts: string; diff: DiffLine[] }[]; add: number; del: number; last: string }>();
  for (const it of items) {
    if (it.kind !== 'tool' || it.error) continue;
    const d = toolDiff(it.name, it.input);
    const p = it.input?.file_path;
    if (!d || typeof p !== 'string') continue;
    const f = files.get(p) ?? { path: p, edits: [], add: 0, del: 0, last: it.ts };
    const c = diffCount(d);
    f.edits.push({ id: it.id, ts: it.ts, diff: d }); f.add += c.add; f.del += c.del; f.last = it.ts;
    files.set(p, f);
  }
  return [...files.values()].sort((a, b) => Date.parse(b.last) - Date.parse(a.last));
}



// ---------- solid chrome (per device): opaque bars instead of frosted glass (docs/VISUAL.md "Fallback") ----------
const chromeSubs = new Set<() => void>();
export function getSolidChrome(): boolean {
  try { return localStorage.getItem('ccc.chrome') === 'solid'; } catch { return false; }
}
/** Applies the class at once; call with no argument at start-up. */
export function setSolidChrome(on?: boolean) {
  if (on !== undefined) { try { if (on) localStorage.setItem('ccc.chrome', 'solid'); else localStorage.removeItem('ccc.chrome'); } catch { /* private mode */ } }
  document.documentElement.classList.toggle('solid-chrome', getSolidChrome());
  chromeSubs.forEach((f) => f());
}
export function useSolidChrome(): boolean {
  return useSyncExternalStore((f) => { chromeSubs.add(f); return () => { chromeSubs.delete(f); }; }, getSolidChrome);
}

// ---------- verbosity (per device): how much detail the lists and cards show ----------
export type Verbosity = 'minimal' | 'normal' | 'detailed';
const vSubs = new Set<() => void>();
export function getVerbosity(): Verbosity {
  try { const v = localStorage.getItem('ccc.verbosity'); return v === 'normal' || v === 'detailed' ? v : 'minimal'; } catch { return 'minimal'; }
}
export function setVerbosity(v: Verbosity) {
  try { localStorage.setItem('ccc.verbosity', v); } catch { /* private mode */ }
  for (const f of vSubs) f();
}
export function useVerbosity(): Verbosity {
  return useSyncExternalStore((f) => { vSubs.add(f); return () => { vSubs.delete(f); }; }, getVerbosity);
}
// ---------- voice auto-stop (per device): seconds of silence after speech; 0 = off ----------
const silSubs = new Set<() => void>();
export function getVoiceSilence(): number {
  try {
    const v = localStorage.getItem('ccc.voiceSilence');
    const n = v === null ? NaN : Number(v);
    return (SILENCE_CHOICES as readonly number[]).includes(n) ? n : DEFAULT_SILENCE_S;
  } catch { return DEFAULT_SILENCE_S; }
}
export function setVoiceSilence(s: number) {
  try { localStorage.setItem('ccc.voiceSilence', String(s)); } catch { /* private mode */ }
  for (const f of silSubs) f();
}
export function useVoiceSilence(): number {
  return useSyncExternalStore((f) => { silSubs.add(f); return () => { silSubs.delete(f); }; }, getVoiceSilence);
}
// ---------- the longest voice note (per device), in minutes ----------
// (A new key with the 30-minute limit: a choice saved under the old one was made when 10 was the most.)
export function getVoiceCap(): number {
  try {
    const n = Number(localStorage.getItem('ccc.voiceCapMin'));
    return (CAP_CHOICES as readonly number[]).includes(n) ? n : DEFAULT_CAP_MIN;
  } catch { return DEFAULT_CAP_MIN; }
}
export function setVoiceCap(m: number) {
  try { localStorage.setItem('ccc.voiceCapMin', String(m)); } catch { /* private mode */ }
  for (const f of silSubs) f();
}
export function useVoiceCap(): number {
  return useSyncExternalStore((f) => { silSubs.add(f); return () => { silSubs.delete(f); }; }, getVoiceCap);
}
/** "2 permissions", "1 question": the bare count of what an agent waits on. */
export function pendingLabel(approvals: number, question: boolean) {
  const parts: string[] = [];
  if (approvals) parts.push(`${approvals} permission${approvals > 1 ? 's' : ''}`);
  if (question) parts.push('1 question');
  return parts.join(' · ');
}

/** What an agent waits on, in bare counts: "1 permission · 2 questions". Claude's question forms count as questions. */
export function waitLabel(a: { id: string; dialog?: unknown }): string {
  const s = getStateForLabels();
  const mine = s.approvals.filter((p) => p.agentId === a.id && s.decisions[p.id]?.state !== 'sending');
  const held = !mine.length && !!(a.dialog as { held?: unknown } | null | undefined)?.held;
  const q = mine.filter((p) => p.tool === 'AskUserQuestion').length + (a.dialog && !mine.length && !held ? 1 : 0);
  const perms = mine.length - mine.filter((p) => p.tool === 'AskUserQuestion').length;
  const parts: string[] = [];
  if (held) parts.push('held message');
  if (perms) parts.push(`${perms} permission${perms > 1 ? 's' : ''}`);
  if (q) parts.push(`${q} question${q > 1 ? 's' : ''}`);
  return parts.join(' · ') || 'needs you';
}

/** True while what's on screen may be stale: reconnecting, or showing the device's cached last view. */
export function useSyncing(): boolean {
  return useStoreForSync((s) => !s.demo && (s.conn !== 'live' || s.cached));
}
