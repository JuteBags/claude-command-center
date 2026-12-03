// Talking to the daemon: REST for actions, one WebSocket for everything live.
import { getState, setState, toast, upsertAgent, mergeChat, markKept } from './store.ts';
import { readChat } from './chatdb.ts';
import { reconcile, prepend } from './sync.ts';
import type { AgentView, AuditRow, ChatItem, PermissionMode } from './types.ts';
import { demoApi, demoFileUrl, startDemo } from './demo.ts';

export interface FileEntry { name: string; dir: boolean; size: number; mtime: number }
export interface FileList { root: string; path: string; parent: string | null; entries: FileEntry[] }

/** An uploaded file. image / pdf: Claude opens them itself (sees the image, reads the PDF). Others: by path. */
export interface Upload { path: string; rel: string; kind: 'image' | 'pdf' | 'video' | 'audio' | 'archive' | 'file'; bytes: number }

/** The line to put in the message for an upload. */
export function attachmentText(u: Upload, name?: string): string {
  const n = name ? ` (${name})` : '';
  switch (u.kind) {
    case 'image': return `[image: ${u.path}]`;
    case 'pdf': return `[PDF${n}: ${u.path}] (read it with your Read tool)`;
    case 'archive': return `[archive${n}: ${u.path}] (unpack it into a folder if you need its files)`;
    case 'video': case 'audio': return `[${u.kind}${n}: ${u.path}] (you can't play it; use tools such as ffmpeg/ffprobe if needed)`;
    default: return `[file${n}: ${u.path}]`;
  }
}

export interface Proc { pid: number; ppid: number; user: string; cpu: number; mem: number; rssKb: number; elapsedSec: number; state: string; name: string; command: string }
export interface Monitor {
  supported: boolean; reason?: string;
  system: { load: number[]; uptimeSec: number; cpus: number; memTotal: number; memFree: number; netRxBps: number; netTxBps: number; diskReadBps: number; diskWriteBps: number } | null;
  processes: Proc[]; topMemory: Proc[];
  agents: { agentId: string; name: string; panePid: number | null; cpu: number; rssKb: number; procs: Proc[] }[];
  gpu: { pid: number; name: string; usedMiB: number; container: string | null }[];
  containers: { list: { id: string; name: string; image: string; status: string; cpu: number; mem: string; memPct: number }[]; reason: string | null };
}

export interface PublishedArtifact { url: string; agentId: string; title: string; updatedAt: number; kind: 'html' | 'markdown'; available: boolean; viewUrl: string }
const DEMO_ARTIFACTS: PublishedArtifact[] = [
  { url: 'https://claude.ai/artifact/9f3e2a1b-demo', agentId: 'a1', title: 'Ludo 2.5 announcement', updatedAt: Date.now() - 30 * 60_000, kind: 'html', available: true, viewUrl: '/demo-artifact.html' },
];

export class ApiError extends Error { status: number; constructor(s: number, m: string) { super(m); this.status = s; } }

async function realCall<T = any>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const r = await fetch(path, {
    method, credentials: 'same-origin',
    headers: method === 'POST' ? { 'content-type': 'application/json', 'x-ccc': '1' } : undefined,
    body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
  });
  if (r.status === 401) { setState({ conn: 'login' }); throw new ApiError(401, 'login required'); }
  // A reply cut off on the way (a phone resuming, a proxy dropping mid-body) must fail like a network error,
  // never pass as {}: that once reached the store and crashed the next render (#22).
  const raw = await r.text().catch(() => null);
  let data: any;
  try { data = raw ? JSON.parse(raw) : (r.ok ? null : {}); } catch { data = undefined; }
  if (!r.ok) throw new ApiError(r.status, data?.error ?? `HTTP ${r.status}`);
  if (data === undefined || raw === null) throw new ApiError(0, 'The reply was cut off');
  return data as T;
}

const call = <T = any>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> =>
  getState().demo ? demoApi(method, path, body) as Promise<T> : realCall<T>(method, path, body);

const enc = encodeURIComponent;
/** Pass as the agent id to browse the whole work folder instead of one agent's folder. */
export const WORKSPACE = '@workspace';
const filesBase = (id: string) => (id === WORKSPACE ? '/api/workspace' : `/api/agents/${enc(id)}`);
/** Run an action; on failure show the server's reason as a toast and rethrow. */
/** One short line for a toast: never a stack or a long command line. */
export function shortError(m: unknown): string {
  let s = String(m ?? 'Failed').split('\n')[0].trim();
  s = s.replace(/\s*(Command failed|command failed)[:\s].*$/i, '').replace(/\s+at\s+\S+\s*\(.*$/, '');
  return s.length > 140 ? `${s.slice(0, 137)}…` : s || 'Failed';
}
async function act<T>(p: Promise<T>): Promise<T> {
  try { return await p; } catch (e: any) { if (e?.status !== 401) toast(shortError(e?.message), 'error'); throw e; }
}

export const api = {
  create: (b: { name: string; cwd?: string; mode?: PermissionMode; model?: string | null; prompt?: string; mkdir?: boolean }) =>
    act(call<AgentView>('POST', '/api/agents', b)),
  /** `replace`: from the composer, which mirrors Claude's input box: the server empties the box first. */
  send: (id: string, text: string, replace = false) => act(call('POST', `/api/agents/${enc(id)}/send`, replace ? { text, replace } : { text })),
  key: (id: string, key: string) => act(call('POST', `/api/agents/${enc(id)}/key`, { key })),
  draft: (id: string, action: 'send' | 'discard') => act(call('POST', `/api/agents/${enc(id)}/draft`, { action })),
  /** Wake (or reopen) an agent. Errors read "Couldn't wake <name>: <reason>", one line. */
  async open(id: string, mode?: PermissionMode, name?: string) {
    try { return await call<AgentView>('POST', `/api/agents/${enc(id)}/open`, { mode }); }
    catch (e: any) { if (e?.status !== 401) toast(`Couldn't wake ${name ?? 'the agent'}: ${shortError(e?.message)}`, 'error'); throw e; }
  },
  close: (id: string, how: 'graceful' | 'kill' = 'graceful') => act(call('POST', `/api/agents/${enc(id)}/close`, { how })),
  /** `label` is what the user saw at `index`; the server refuses (409) if the menu changed underneath. */
  choose: (id: string, dialogKey: string, index: number, action: 'select' | 'toggle' | 'submit' | 'cancel' = 'select', label?: string) =>
    act(call('POST', `/api/agents/${enc(id)}/choose`, { dialogKey, index, action, label })),
  rename: (id: string, name: string) => act(call('POST', `/api/agents/${enc(id)}/rename`, { name })),
  archive: (id: string) => act(call('POST', `/api/agents/${enc(id)}/archive`, {})),
  seen: (id: string) => call('POST', `/api/agents/${enc(id)}/seen`, {}).catch(() => {}),
  prefs: (id: string, p: { pinned?: boolean; notify?: boolean; label?: string | null }) => act(call('POST', `/api/agents/${enc(id)}/prefs`, p)),
  fork: (id: string, name: string) => act(call<AgentView>('POST', `/api/agents/${enc(id)}/fork`, { name })),
  chat: (id: string) => call<ChatItem[]>('GET', `/api/agents/${enc(id)}/chat`),
  fs: (path?: string) => call<{ path: string; parent: string | null; dirs: string[] }>('GET', `/api/fs${path ? `?path=${enc(path)}` : ''}`),
  // ---- files (agent's folder). Endpoints agreed with main-ccc; simulated in demo mode. ----
  files: (id: string, path?: string) =>
    call<FileList>('GET', `${filesBase(id)}/files${path ? `?path=${enc(path)}` : ''}`),
  /** URL for <img src> and downloads. Same-origin, so the owner cookie goes with it. */
  fileUrl: (id: string, path: string) =>
    getState().demo ? demoFileUrl(path) : `${filesBase(id)}/file?path=${enc(path)}`,
  async readText(id: string, path: string): Promise<{ text: string; hash: string; type: string; size: number }> {
    if (getState().demo) return demoApi('GET', `${filesBase(id)}/file?path=${enc(path)}`, undefined) as any;
    const r = await fetch(`${filesBase(id)}/file?path=${enc(path)}`, { credentials: 'same-origin' });
    if (r.status === 401) { setState({ conn: 'login' }); throw new ApiError(401, 'login required'); }
    if (!r.ok) throw new ApiError(r.status, (await r.json().catch(() => ({})))?.error ?? `HTTP ${r.status}`);
    const type = r.headers.get('content-type') ?? 'application/octet-stream';
    const text = await r.text();
    return { text, hash: r.headers.get('x-ccc-hash') ?? '', type, size: Number(r.headers.get('content-length') ?? text.length) };
  },
  /** Save a text file. 409 when it changed on disk since `hash` was read. */
  /** URL that RENDERS an .html file (Artifacts preview). Sandboxed: scripts run, but in an opaque origin. */
  fileViewUrl: (id: string, path: string) => `${filesBase(id)}/file?path=${enc(path)}&view=1`,
  /**
   * Attach a file of any type (≤200 MB): images, PDFs, video, audio, zips, documents. It is saved in the agent's
   * folder under .ccc/uploads; put attachmentText(result) in the message so Claude knows what to do with it.
   */
  async upload(id: string, file: Blob, name = 'upload'): Promise<Upload> {
    if (getState().demo) return { path: `/demo/.ccc/uploads/${name}`, rel: `.ccc/uploads/${name}`, kind: 'file', bytes: file.size };
    const r = await fetch(`/api/agents/${enc(id)}/upload`, {
      method: 'POST', credentials: 'same-origin', body: file,
      headers: { 'content-type': file.type || 'application/octet-stream', 'x-filename': encodeURIComponent(name), 'x-ccc': '1' },
    });
    const data = await r.json().catch(() => ({}));
    if (r.status === 401) { setState({ conn: 'login' }); throw new ApiError(401, 'login required'); }
    if (!r.ok) { const e = new ApiError(r.status, data?.error ?? `HTTP ${r.status}`); toast(e.message, 'error'); throw e; }
    return data;
  },
  /**
   * Answer Claude's question form (an approval whose tool is 'AskUserQuestion'; questions in approval.input.questions).
   * `answers`: { [question text]: chosen label, or labels joined with ", " for multiSelect, or free text for "Other" }.
   */
  answerQuestions: (approvalId: string, answers: Record<string, string>) =>
    act(call('POST', `/api/approvals/${enc(approvalId)}`, { decision: 'allow', answers })),
  /**
   * File actions in an agent's folder, or in the whole work folder with id = WORKSPACE.
   * Nothing is ever overwritten (409); 'trash' moves to the box's CCC trash (recoverable), never a hard delete.
   */
  fileOp: (id: string, op: { op: 'mkdir' | 'create'; path: string; content?: string } | { op: 'rename'; path: string; to: string } | { op: 'trash'; path: string }) =>
    act(call<{ path?: string; hash?: string; trashedTo?: string }>('POST', `${filesBase(id)}/fileop`, op)),
  writeFile: (id: string, path: string, content: string, hash: string) =>
    call<{ hash: string }>('POST', `${filesBase(id)}/file`, { path, content, hash }),
  rules: (agent?: string) => call<Record<string, { allow: string[]; ask: string[]; deny: string[] } | null>>('GET', `/api/rules${agent ? `?agent=${enc(agent)}` : ''}`),
  audit: () => call<AuditRow[]>('GET', '/api/audit'),
  /** Slash commands this agent understands: built-ins + the user's and project's commands and skills. */
  commands: (id: string) => call<{ name: string; description: string; source: 'built-in' | 'user' | 'project' | 'skill' | 'plugin'; hint?: string }[]>('GET', `/api/agents/${enc(id)}/commands`),
  /**
   * Dictate a recorded voice note (a 16 kHz mono WAV from voice.ts) with Claude's own dictation. Resolves when
   * Claude has written it down: `heard` is the text ('' = nothing understood). Nothing is sent: the words go in
   * the composer. `reason`: what ended the recording (stop, send, cap, silence…), for the box log.
   * Only when state.config.voice is true (the Linux box); 501 otherwise.
   */
  async voice(id: string, wav: Blob, reason?: string): Promise<{ heard: string; submitted: boolean; held?: boolean; stopped?: string }> {
    if (getState().demo) return { heard: '(demo) voice note', submitted: false, held: true };
    const q = reason ? `?reason=${encodeURIComponent(reason)}` : '';
    const r = await fetch(`/api/agents/${enc(id)}/voice${q}`, {
      method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'audio/wav', 'x-ccc': '1' }, body: wav,
    });
    if (r.status === 401) { setState({ conn: 'login' }); throw new ApiError(401, 'login required'); }
    const data = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new ApiError(r.status, data?.error ?? `HTTP ${r.status}`); toast(e.message, 'error'); throw e; }
    return data;
  },
  pushSubscribe: (subscription: PushSubscriptionJSON) => act(call('POST', '/api/push/subscribe', { subscription })),
  /** Which kinds of notification to get (all devices): needs = an agent needs you, done = finished, problems = errors/blocks/exits. */
  notifyPrefs: () => call<{ needs: boolean; done: boolean; problems: boolean }>('GET', '/api/notify-prefs'),
  setNotifyPrefs: (p: Partial<{ needs: boolean; done: boolean; problems: boolean }>) => act(call<{ needs: boolean; done: boolean; problems: boolean }>('POST', '/api/notify-prefs', p)),
  /** Mute an agent: no notifications or toasts from it (same as prefs({notify:false})). */
  mute: (id: string, muted: boolean) => act(call('POST', `/api/agents/${enc(id)}/prefs`, { notify: !muted })),
  /** What an update would bring (box installs): {canUpdate, reason?, current, latest, changes:[{sha,date,subject}], running}. */
  /** Task manager: the machine, every agent's processes, GPU, containers. Poll only while it's on screen. */
  monitor: () => call<Monitor>('GET', '/api/monitor'),
  /** claude.ai artifacts an agent here published, newest first; each has a signed, sandboxed viewUrl (1 h). */
  artifacts: (agentId?: string) => (getState().demo ? Promise.resolve(DEMO_ARTIFACTS.filter((a) => !agentId || a.agentId === agentId)) : call<PublishedArtifact[]>('GET', `/api/artifacts${agentId ? `?agent=${enc(agentId)}` : ''}`)),
  /** The in-app preview for a claude.ai artifact link, or null when no agent here published it. */
  async resolveArtifact(url: string): Promise<PublishedArtifact | null> {
    if (getState().demo) return DEMO_ARTIFACTS.find((a) => a.url === url) ?? null;
    try { return await call<PublishedArtifact>('GET', `/api/artifacts/resolve?url=${enc(url)}`); }
    catch (e: any) { if (e?.status === 404) return null; throw e; }
  },
  /** Stop a process an agent started (never Claude itself). force = SIGKILL. */
  stopProcess: (pid: number, force = false) => act(call<{ ok: boolean }>('POST', '/api/monitor/stop', { pid, force })),
  checkUpdate: () => call<{ canUpdate: boolean; reason?: string; current: string | null; latest: string | null; changes: { sha: string; date: string; subject: string }[]; running: boolean }>('GET', '/api/update'),
  /** Start the update (git pull + box-install). The service restarts; the app reconnects by itself. */
  startUpdate: () => act(call<{ ok: boolean; note: string }>('POST', '/api/update', {})),
  updateLog: () => call<{ log: string }>('GET', '/api/update/log'),
  pushTest: () => act(call('POST', '/api/push/test', {})),

  /** Answer an approval. Hidden at once; brought back if the server refuses. */
  async decide(id: string, decision: 'allow' | 'always' | 'deny', message?: string, interrupt?: boolean) {
    setState((s) => ({ answered: { ...s.answered, [id]: true } }));
    navigator.vibrate?.(12);
    try {
      await act(call('POST', `/api/approvals/${enc(id)}`, { decision, message, interrupt }));
    } catch {
      setState((s) => { const a = { ...s.answered }; delete a[id]; return { answered: a }; });
    }
  },
};

// ---------- live connection ----------
// Three push channels (#23), each its own WebSocket that reconnects by itself and checks it is alive:
// control (agents, status, approvals, toasts), chat (deltas with a per-agent seq), and term (only while a Terminal
// tab is open). Voice notes open their own socket (voice.ts).

type Handler = (m: any) => void;
/**
 * How often a page asks "still there?", and how long silence may last before the socket counts as dead. Links can be
 * slow (a phone through Tailscale Funnel: 1.5–3 s round trips, each WebSocket its own TLS connection, and the browser
 * opens WebSockets to one host one at a time), so the limits grow with the round trip actually measured.
 */
const PING_MS = 5000, DEAD_MS = 20000;
/** A socket still connecting after this long went into a black hole (half-open network): drop it and retry. */
const CONNECT_MS = 25000;
/** Round trip of the slowest channel lately (ms), from ping → pong. */
let rtt = 0;
const deadAfter = () => Math.max(DEAD_MS, 4 * rtt);

class Channel {
  ws: WebSocket | null = null;
  private retry = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pinger: ReturnType<typeof setInterval> | null = null;
  private lastMsg = 0;
  wanted = false;
  private path: string;
  private onMsg: Handler;
  private onOpen: () => void;
  private onDown: () => void;
  constructor(path: string, onMsg: Handler, onOpen: () => void, onDown: () => void = () => {}) {
    this.path = path; this.onMsg = onMsg; this.onOpen = onOpen; this.onDown = onDown;
  }
  get open() { return this.ws?.readyState === WebSocket.OPEN; }
  send(msg: unknown) { if (this.open) this.ws!.send(JSON.stringify(msg)); }
  start() { this.wanted = true; if (!this.ws) this.connect(); }
  stop() {
    this.wanted = false;
    if (this.timer) clearTimeout(this.timer); this.timer = null;
    const w = this.ws; this.ws = null; this.stopPing();
    if (w) { w.onclose = null; try { w.close(); } catch { /* gone */ } }
  }
  /** Back in front, online again, or the socket looks dead: reconnect now instead of waiting out the backoff. */
  kick() {
    if (!this.wanted) return;
    this.retry = 0;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    if (!this.ws) { this.connect(); return; }
    // Still connecting: leave it (the browser queues WebSocket handshakes to one host; dropping restarts the queue).
    if (!this.open) return;
    // A socket that slept with the phone may be half-open: ask, and drop it if nothing comes back in a few round trips.
    const w = this.ws;
    this.send({ type: 'ping', t: Date.now() });
    const asked = Date.now();
    setTimeout(() => { if (this.ws === w && this.lastMsg < asked) this.drop(); }, Math.max(8000, 3 * rtt));
  }
  private drop() { const w = this.ws; if (!w) return; this.ws = null; this.stopPing(); w.onclose = null; try { w.close(); } catch { /* gone */ } this.onDown(); this.later(); }
  private stopPing() { if (this.pinger) clearInterval(this.pinger); this.pinger = null; }
  private connect() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const w = new WebSocket(`${proto}://${location.host}${this.path}`);
    this.ws = w;
    // Browsers only give up on a swallowed upgrade after a minute or more; a phone can't wait that long.
    const slow = setTimeout(() => { if (this.ws === w && w.readyState === WebSocket.CONNECTING) this.drop(); }, CONNECT_MS);
    w.onopen = () => {
      clearTimeout(slow);
      if (this.ws !== w) return;
      this.retry = 0; this.lastMsg = Date.now();
      // Dead-socket check: browsers can't see protocol pings, so ask; silence past DEAD_MS means a half-open socket.
      this.stopPing();
      this.pinger = setInterval(() => {
        if (document.visibilityState !== 'visible') return; // the phone throttles hidden pages; kick() checks on return
        if (Date.now() - this.lastMsg > deadAfter()) { this.drop(); return; }
        this.send({ type: 'ping', t: Date.now() });
      }, PING_MS);
      this.onOpen();
    };
    w.onmessage = (ev) => {
      if (this.ws !== w) return;
      this.lastMsg = Date.now();
      let m: any; try { m = JSON.parse(ev.data); } catch { return; }
      if (m?.type === 'pong' && typeof m.t === 'number') { const r = Date.now() - m.t; if (r >= 0 && r < 60000) rtt = Math.max(r, rtt * 0.8); }
      if (!m || typeof m !== 'object' || m.type === 'pong' || m.type === 'hello') return;
      try { this.onMsg(m); } catch (e) { console.error('[ccc] bad frame', m?.type, e); }
    };
    w.onclose = () => { clearTimeout(slow); if (this.ws !== w) return; this.ws = null; this.stopPing(); this.onDown(); this.later(); };
  }
  private later() {
    if (!this.wanted || this.timer) return;
    this.timer = setTimeout(() => { this.timer = null; if (this.wanted && !this.ws) this.connect(); }, Math.min(8000, 500 * 2 ** this.retry++));
  }
}

let termHandler: Handler | null = null;
let focusId: string | null = null;

const control = new Channel('/ws/control', onControl, () => {
  markLive();
  if (focusId) control.send({ type: 'focus', agentId: focusId });
  // Anything that changed while away: a fresh state, then the agents' status held back until their chats catch up.
  void loadState().catch(() => {});
}, () => markOffline());
const chatCh = new Channel('/ws/chat', onChat, () => {
  // Catch up every chat we hold: only what we missed (since=seq), in order with the deltas that follow on this socket.
  for (const id of Object.keys(getState().chats)) syncChat(id);
}, () => {
  // A catch-up asked on this socket is lost with it: ask again over HTTP now, or that chat would wait forever.
  for (const [id, sy] of Object.entries(syncs)) if (sy.pending && sy.viaWs) { sy.pending = false; syncChat(id, true); }
});
const termCh = new Channel('/ws/term', (m) => termHandler?.(m), () => termHandler?.({ type: 'reconnected' }));

/** The Terminal tab's stream: opens the term channel while a handler is set, closes it when cleared. */
export function onTerm(h: Handler | null) {
  termHandler = h;
  if (h && !getState().demo) termCh.start(); else termCh.stop();
}
export function wsSend(msg: { type: string; [k: string]: unknown }) {
  if (msg.type.startsWith('term.')) termCh.send(msg); else control.send(msg);
}
export const wsOpen = () => control.open;
export function setFocus(agentId: string | null) { focusId = agentId; control.send({ type: 'focus', agentId }); }

export async function loadState() {
  const s = await realCall<any>('GET', '/api/state');
  if (!s || typeof s !== 'object') throw new ApiError(0, 'bad state');
  // setState keeps the previous value of any field that came back malformed (#22).
  setState({
    agents: gateAgents(s.agents) as AgentView[], approvals: s.approvals, host: s.host ?? getState().host, config: s.config ?? getState().config,
    bypassSkips: s.bypassSkips ?? [], vapidPublicKey: s.vapidPublicKey ?? null, pushSubscriptions: s.pushSubscriptions ?? 0, limits: s.limits ?? null,
    cached: false,
  });
  // Fresh 5-hour / weekly limits every time the app opens or comes back (server asks Claude's account;
  // at most once a minute). Live updates also arrive as WS 'limits'.
  void realCall<{ limits: any }>('POST', '/api/limits/refresh', {}).then((r) => { if (r?.limits) setState({ limits: r.limits }); }).catch(() => {});
}

// ---------- chat sync (#23) ----------
// Each agent's chat has an epoch (changes when the server re-reads it from scratch) and a seq (one per delta).
// A delta applies only on top of the seq it follows; a gap, a new epoch or a reconnect asks for since=<seq> and gets
// just the missing part. Deltas that arrive while a catch-up is in flight wait for it, so a snapshot can never wipe
// them (the "Idle but no reply" race), and nothing is dropped for a chat that is still loading.
/** `ticket`: the catch-up in flight; a late answer to an older one (a socket reply after the HTTP retry) is ignored. */
/** `local`: this device's kept copy was looked for already (#27). */
interface Sync { pending: boolean; buf: any[]; again: boolean; viaWs: boolean; ticket: number; timer: ReturnType<typeof setTimeout> | null; local: boolean }
const syncs: Record<string, Sync> = {};
const syncOf = (id: string) => (syncs[id] ??= { pending: false, buf: [], again: false, viaWs: false, ticket: 0, timer: null, local: false });
/** A chat this page has no copy of comes as its latest items only; older ones are fetched on scroll-up (#27). */
const PAGE = 50;
/** A catch-up asked on the chat socket that hasn't come back in this long is asked again over HTTP. */
const SYNC_WS_MS = 10000;

/** Load (or catch up) one agent's chat. Safe to call any time; concurrent calls fold into one. */
export function loadChat(id: string) { syncChat(id); }

function syncChat(id: string, http = false) {
  if (getState().demo) return;
  const sy = syncOf(id);
  if (sy.pending) { sy.again = true; return; }
  sy.pending = true; sy.again = false;
  // First, the copy kept on this device (#27): shown at once, then only what's new is asked for. Deltas that arrive
  // meanwhile wait in the buffer as for any catch-up.
  if (!sy.local && !getState().chats[id]) {
    sy.local = true;
    void readChat(id).then((rec) => {
      if (rec && !getState().chats[id]) {
        markKept(id, rec.items);
        setState((s) => ({ chats: { ...s.chats, [id]: rec.items }, chatSeq: { ...s.chatSeq, [id]: { epoch: rec.epoch, seq: rec.seq } }, chatMore: { ...s.chatMore, [id]: rec.more } }));
      }
      sy.pending = false;
      syncChat(id, http);
    });
    return;
  }
  sy.local = true;
  const at = getState().chatSeq[id];
  const seq = at && getState().chats[id] ? at.seq : 0, epoch = at && getState().chats[id] ? at.epoch : null;
  // A chat we already hold catches up on the chat socket when it is open; opening a chat we don't hold yet goes
  // over HTTP straight away (never waits on a socket that may still be connecting on a slow link).
  const ticket = ++sy.ticket;
  if (sy.timer) { clearTimeout(sy.timer); sy.timer = null; }
  if (chatCh.open && seq > 0 && !http) {
    sy.viaWs = true;
    chatCh.send({ type: 'chat.since', id, seq, epoch, limit: PAGE });
    sy.timer = setTimeout(() => { sy.timer = null; if (sy.pending && sy.ticket === ticket) { sy.pending = false; syncChat(id, true); } }, Math.max(SYNC_WS_MS, 4 * rtt));
    return;
  }
  sy.viaWs = false;
  // The same catch-up over HTTP. Deltas that land meanwhile wait in the buffer.
  realCall<any>('GET', `/api/agents/${enc(id)}/chat?since=${seq}${epoch ? `&epoch=${enc(epoch)}` : ''}&limit=${PAGE}`)
    .then((r) => { if (sy.ticket === ticket) applySync(id, r); })
    .catch((e) => {
      if (sy.ticket !== ticket) return;
      sy.pending = false;
      // The network let us down (a slow or dropped link): try again shortly. A real refusal (404…) shows an empty chat.
      if (!e?.status) { setTimeout(() => syncChat(id, true), 3000); return; }
      setState((s) => ({ chats: { ...s.chats, [id]: s.chats[id] ?? [] } }));
      if (sy.again) syncChat(id);
    });
}

function applySync(id: string, r: any) {
  const sy = syncOf(id);
  if (sy.timer) { clearTimeout(sy.timer); sy.timer = null; }
  sy.pending = false; sy.viaWs = false;
  if (!r || typeof r.epoch !== 'string' || typeof r.seq !== 'number') { setState((s) => ({ chats: { ...s.chats, [id]: s.chats[id] ?? [] } })); return; }
  // A reset (the server re-read the chat, e.g. it restarted, or this page held none) is the latest page: what this
  // device holds of the same items before it is kept (#27).
  if (r.reset) setState((s) => {
    if (!Array.isArray(r.items)) return { chats: { ...s.chats, [id]: s.chats[id] ?? [] } };
    const m = reconcile(s.chats[id], !!s.chatMore[id], r.items, !!r.more);
    return { chats: { ...s.chats, [id]: m.items }, chatSeq: { ...s.chatSeq, [id]: { epoch: r.epoch, seq: r.seq } }, chatMore: { ...s.chatMore, [id]: m.more } };
  });
  else mergeChat(id, r.added ?? [], r.updated ?? [], { epoch: r.epoch, seq: r.seq });
  const buf = sy.buf; sy.buf = [];
  for (const d of buf) onChatDelta(d);
  if (sy.again) syncChat(id);
  releaseAgent(id);
}

/** Older items of a chat, before the first one held (#27: the owner scrolled up). Resolves when they are in. */
const olderInFlight = new Set<string>();
export async function loadOlder(id: string): Promise<void> {
  const held = getState().chats[id];
  if (!held?.length || !getState().chatMore[id] || olderInFlight.has(id) || getState().demo) return;
  olderInFlight.add(id);
  try {
    const r = await realCall<{ items: ChatItem[]; more: boolean }>('GET', `/api/agents/${enc(id)}/chat?before=${enc(held[0].id)}&limit=${PAGE}`);
    if (!Array.isArray(r?.items)) return;
    setState((s) => {
      const cur = s.chats[id];
      if (!cur?.length || cur[0].id !== held[0].id) return {}; // replaced meanwhile (a reset): ask again on the next scroll
      return { chats: { ...s.chats, [id]: prepend(cur, r.items) }, chatMore: { ...s.chatMore, [id]: !!r.more && r.items.length > 0 } };
    });
  } catch { /* offline: the next scroll asks again */ } finally { olderInFlight.delete(id); }
}

function onChatDelta(m: any) {
  const id = String(m.id);
  const s = getState();
  const sy = syncOf(id);
  if (sy.pending) { sy.buf.push(m); return; }
  const at = s.chatSeq[id];
  if (!s.chats[id]) return; // not held here: opening it loads it whole
  if (!at || at.epoch !== m.epoch || m.prev > at.seq) { sy.buf.push(m); syncChat(id); return; } // new epoch or a gap
  if (m.seq <= at.seq) return; // already have it
  mergeChat(id, m.added ?? [], m.updated ?? [], { epoch: m.epoch, seq: m.seq });
  releaseAgent(id);
}

function onChat(m: any) {
  if (m.type === 'chat') onChatDelta(m);
  else if (m.type === 'chat.sync') { const sy = syncOf(String(m.id)); if (sy.pending && sy.viaWs) applySync(String(m.id), m); } // else: answered over HTTP already
  else if (m.type === 'chat.sync.error') { const sy = syncOf(String(m.id)); if (sy.viaWs) { if (sy.timer) clearTimeout(sy.timer); sy.timer = null; sy.pending = false; sy.buf = []; } }
}

// ---------- status after chat ----------
// The status and the chat travel on different sockets. An agent update says which chat seq it goes with; while the
// chat we hold is behind it, the update waits (the delta is usually a moment away), so "Idle" never shows before
// the reply it follows. If the delta doesn't come, we ask for it; after 3 s the status shows anyway.
const held: Record<string, { a: AgentView; timer: ReturnType<typeof setTimeout>; ask: ReturnType<typeof setTimeout> }> = {};
function behind(a: AgentView): boolean {
  const s = getState();
  if (!s.chats[a.id] || !a.chatEpoch || typeof a.chatSeq !== 'number') return false;
  const at = s.chatSeq[a.id];
  return !at || at.epoch !== a.chatEpoch || at.seq < a.chatSeq;
}
function hold(a: AgentView) {
  const h = held[a.id];
  if (h) { h.a = a; return; }
  held[a.id] = {
    a,
    ask: setTimeout(() => syncChat(a.id), 400),
    timer: setTimeout(() => { const x = held[a.id]; if (x) { delete held[a.id]; clearTimeout(x.ask); upsertAgent(x.a); } }, 3000),
  };
}
function releaseAgent(id: string) {
  const h = held[id];
  if (!h || behind(h.a)) return;
  delete held[id]; clearTimeout(h.timer); clearTimeout(h.ask);
  upsertAgent(h.a);
}
/** A full agent list (state load, 'agents' frame): agents whose chat is behind keep their current view for now. */
function gateAgents(list: unknown): unknown {
  if (!Array.isArray(list)) return list;
  const cur = new Map(getState().agents.map((a) => [a.id, a]));
  return list.map((a: AgentView) => {
    if (!a || typeof a !== 'object' || !behind(a)) { if (a?.id && held[a.id]) { clearTimeout(held[a.id].timer); clearTimeout(held[a.id].ask); delete held[a.id]; } return a; }
    hold(a);
    return cur.get(a.id) ?? a;
  });
}

function onControl(m: any) {
  switch (m.type) {
    case 'tick': break;
    case 'agent': if (m.agent && typeof m.agent === 'object') { if (behind(m.agent)) hold(m.agent); else { if (held[m.agent.id]) { clearTimeout(held[m.agent.id].timer); clearTimeout(held[m.agent.id].ask); delete held[m.agent.id]; } upsertAgent(m.agent); } } break;
    case 'agents': setState({ agents: gateAgents(m.agents) as AgentView[] }); break;
    case 'approvals': if (Array.isArray(m.approvals)) setState((s) => {
      const ids = new Set((m.approvals as { id: string }[]).map((a) => a?.id));
      const answered = Object.fromEntries(Object.keys(s.answered).filter((k) => ids.has(k)).map((k) => [k, true as const]));
      return { approvals: m.approvals, answered };
    }); break;
    case 'host': setState({ host: m.host }); break;
    case 'limits': setState({ limits: m.limits ?? null }); break;
    case 'artifacts': window.dispatchEvent(new CustomEvent('ccc:artifacts', { detail: m.agentId })); break;
    case 'toast': toast(m.text, m.level === 'warn' ? 'warn' : m.level === 'error' ? 'error' : 'info'); break;
    case 'notify': void localNotify(m.payload); break;
  }
}

export function connect() {
  if (new URLSearchParams(location.search).has('demo')) { setState({ demo: true }); startDemo(); return; }
  void open();
}

// Phones drop sockets all the time (screen off, network switch). Reconnect quietly; only say "offline"
// if we still can't get through after a few seconds.
let offlineTimer: ReturnType<typeof setTimeout> | null = null;
let retryState: ReturnType<typeof setTimeout> | null = null;
function markOffline() {
  if (offlineTimer || getState().conn === 'login') return;
  offlineTimer = setTimeout(() => {
    offlineTimer = null;
    if (!control.open && getState().conn !== 'login') setState({ conn: 'offline' });
  }, 8000);
}
function markLive() { if (offlineTimer) { clearTimeout(offlineTimer); offlineTimer = null; } setState({ conn: 'live' }); }
function reconnectNow() {
  if (getState().demo || getState().conn === 'login') return;
  if (!control.wanted) { void open(); return; }
  control.kick(); chatCh.kick(); termCh.kick();
}

/** First start: the state over HTTP (also tells us whether we're signed in), then the live channels. */
async function open(attempt = 0) {
  if (control.wanted || retryState) return;
  try { await loadState(); } catch (e: any) {
    if (e?.status === 401) return; // login screen
    markOffline();
    retryState = setTimeout(() => { retryState = null; void open(attempt + 1); }, Math.min(15000, 500 * 2 ** attempt));
    return;
  }
  control.start();
  chatCh.start();
  if (termHandler) termCh.start();
}
/** Show a server notification from the open page (fallback for browsers with no push service).
 *  Only when the app is not in front: in front, the UI itself shows it. The service worker handles clicks. */
async function localNotify(p: any) {
  if (getState().demo || typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  if (document.visibilityState === 'visible' && document.hasFocus()) return;
  const actions: { action: string; title: string }[] = [];
  if (p.approvalId && p.answers) p.answers.slice(0, 2).forEach((a: any, i: number) => actions.push({ action: 'answer:' + i, title: String(a.label).slice(0, 30) }));
  else if (p.approvalId) actions.push({ action: 'allow', title: 'Allow' }, { action: 'deny', title: 'Deny' });
  else if (p.choices) for (const c of p.choices.slice(0, 2)) actions.push({ action: 'choice:' + c.index, title: String(c.label).slice(0, 30) });
  const opts: any = { body: p.body ?? '', tag: p.tag, renotify: !!p.urgent, requireInteraction: !!p.urgent, icon: '/icon-192.png', data: p, actions };
  try {
    const reg = await navigator.serviceWorker?.getRegistration('/');
    if (reg) await reg.showNotification(p.title ?? 'CCC', opts);
    else new Notification(p.title ?? 'CCC', { body: opts.body, tag: opts.tag });
  } catch { /* notifications blocked */ }
}

document.addEventListener('visibilitychange', () => {
  if (getState().demo) return;
  // Phones freeze background tabs: when we come back, reconnect at once instead of waiting out the backoff.
  if (document.visibilityState === 'visible') reconnectNow();
  control.send({ type: 'focus', agentId: document.visibilityState === 'visible' ? focusId : null });
});

// Back online (Wi-Fi ↔ mobile data) or the page restored from the back/forward cache: reconnect at once.
window.addEventListener('online', () => reconnectNow());
window.addEventListener('pageshow', (e) => { if ((e as PageTransitionEvent).persisted) reconnectNow(); });
