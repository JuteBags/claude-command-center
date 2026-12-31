// Talking to the daemon: REST for actions, one WebSocket for everything live.
import { getState, setState, toast, upsertAgent, mergeChat, markKept, RECENT_MS, type Decision, type DecisionKind, type Recent, type State } from './store.ts';
import { readChat } from './chatdb.ts';
import { reconcile, prepend } from './sync.ts';
import type { AgentView, ApprovalView, AuditRow, ChatItem, PermissionMode, PreviewInfo, PreviewsView, ProcInfo, AgentNote, ShareInfo, ClaudeInfo, ClaudeSettings, ClaudeUsage, McpView } from './types.ts';
import { demoApi, demoFileUrl, startDemo } from './demo.ts';
import { isOutdated } from './update.ts';
import { UP_MIN, nextPiece } from './upload-pace.ts';
import { reportEvent } from './report.ts';

export interface FileEntry {
  name: string; dir: boolean; size: number; mtime: number;
  /** For the list's colours (newer servers): executable file, writable by CCC, symlink target, link to nothing, git repo. */
  exec?: boolean; writable?: boolean; link?: string | null; broken?: boolean; repo?: boolean;
}
/** CCC Link: the owner's other computers. */
export interface LinksView {
  agents: string[]; code: { until: number } | null;
  computers: { id: string; name: string; online: boolean; createdAt: number; lastSeen: number; waiting: number;
    info: null | { os: string; claude: string | null; mode: string; relay: boolean; projects: { name: string; folder: string; brief: string; busy: boolean; sessions: LinkSession[] }[] } }[];
}
export interface LinkSession { id: string; title: string; at: number; live?: 'busy' | 'idle' | 'waiting' }
export interface LinkMsg { id: string; dir: 'out' | 'in'; from: string; to: string; text: string; state: 'queued' | 'working' | 'done' | 'failed'; created: number; reply: string | null; error: string | null; denied: string | null }
/** Something an agent here told a computer over CCC Link. */
export interface LinkSent { id: string; at: number; computer: string; to: string; text: string }
export interface FileList { root: string; path: string; parent: string | null; entries: FileEntry[] }

/** An uploaded file. image / pdf: Claude opens them itself (sees the image, reads the PDF). Others: by path. */
export interface LocalArtifact { path: string; kind: 'html' | 'md' | 'pdf' | 'svg' | 'image' | 'video'; title: string; mtime: number; size: number; via: 'wrote' | 'shell' | 'mentioned' | 'folder' }
export interface Upload { path: string; rel: string; kind: 'image' | 'pdf' | 'video' | 'audio' | 'archive' | 'file'; bytes: number; sha256?: string }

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
  // Over the direct socket when it is up (#29). A POST that was lost with the socket is NOT sent again over Funnel
  // (it may have run: a prompt, an approval), unless it carries its own key, `idem` (a message: the box acts on
  // a key once, so the retry can't deliver it twice); a GET is.
  let d: { status: number; body: string } | null = null;
  try { d = await directCall(method, path, body); } catch (e) { if (method !== 'GET' && typeof (body as any)?.idem !== 'string') throw e; }
  if (d) {
    if (d.status === 401) { setState({ conn: 'login' }); throw new ApiError(401, 'login required'); }
    let data: any;
    try { data = d.body ? JSON.parse(d.body) : (d.status < 400 ? null : {}); } catch { data = undefined; }
    if (d.status >= 400) throw new ApiError(d.status, data?.error ?? `HTTP ${d.status}`);
    if (data === undefined) throw new ApiError(0, 'The reply was cut off');
    return data as T;
  }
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

/** The box confirmed an answer: it leaves the waiting list and shows as Done for a moment. `snap`: the approval as it
 *  was when answered (the box's list may have dropped it already). Settled once: by this reply or by the list. */
function settle(id: string, kind: DecisionKind, elsewhere = false, snap?: ApprovalView) {
  setState((s) => {
    if (!s.decisions[id]) return {};
    const d = { ...s.decisions }; delete d[id];
    const r = recentOf(s, id, kind, elsewhere, snap);
    return { decisions: d, approvals: s.approvals.filter((a) => a.id !== id), recent: r ? [...s.recent.filter((x) => Date.now() - x.at < RECENT_MS), r] : s.recent };
  });
  pruneRecentSoon();
}
/** Done rows go once their moment is over (the Inbox re-renders when `recent` changes). */
function pruneRecentSoon() { setTimeout(() => setState((s) => ({ recent: s.recent.filter((r) => Date.now() - r.at < RECENT_MS) })), RECENT_MS + 50); }
const DONE_VERB: Record<DecisionKind, string> = { allow: 'Allowed', always: 'Always allowed', deny: 'Denied', answer: 'Answered' };
function recentOf(s: State, id: string, kind: DecisionKind, elsewhere = false, snap?: ApprovalView): Recent | null {
  const a = s.approvals.find((x) => x.id === id) ?? snap;
  if (!a) return null;
  const what = a.tool === 'AskUserQuestion' ? '' : ` ${a.tool === 'Bash' ? String(a.input?.command ?? a.summary) : a.summary}`;
  return { id, agentId: a.agentId, agentName: a.agentName, text: elsewhere ? 'Already answered' : `${DONE_VERB[kind]}${what}`.slice(0, 160), at: Date.now() };
}

export const api = {
  /** The MCP servers of one chat. News comes as 'mcp' on the socket (ccc:mcp). */
  mcp: (id: string, fresh = false) => call<McpView>('GET', `/api/agents/${enc(id)}/mcp${fresh ? '?fresh=1' : ''}`),
  /** A change to one chat's MCP servers; it answers with the new view. */
  mcpDo: (id: string, what: 'toggle' | 'add' | 'remove' | 'login' | 'login/code' | 'login/cancel' | 'apply', body: Record<string, unknown> = {}) => act(call<Partial<McpView>>('POST', `/api/agents/${enc(id)}/mcp/${what}`, body)),
  /** Claude on this machine (Settings → Claude, Usage). The sign-in's progress comes as 'claude.login' on the socket. */
  claude: () => call<ClaudeInfo>('GET', '/api/claude'),
  claudeUsage: () => call<ClaudeUsage>('GET', `/api/claude/usage?tz=${new Date().getTimezoneOffset()}`),
  claudeLogin: (method: 'claudeai' | 'console') => act(call('POST', '/api/claude/login', { method })),
  claudeCode: (code: string) => act(call('POST', '/api/claude/login/code', { code })),
  claudeCancel: () => act(call('POST', '/api/claude/login/cancel', {})),
  claudeLogout: () => act(call('POST', '/api/claude/logout', { confirm: true })),
  claudeSet: (key: keyof ClaudeSettings, value: unknown) => act(call('POST', '/api/claude/settings', { key, value })),
  create: (b: { name: string; cwd?: string; mode?: PermissionMode; model?: string | null; prompt?: string; mkdir?: boolean }) =>
    act(call<AgentView>('POST', '/api/agents', b)),
  /** Preview links (#30): dev sites agents run on the box, each on its own https origin. */
  previews: () => call<PreviewsView>('GET', '/api/previews'),
  procs: (agent?: string) => call<{ previewsAvailable: boolean; procs: ProcInfo[] }>('GET', `/api/procs${agent ? `?agent=${enc(agent)}` : ''}`),
  /** Stop a recorded process (SIGTERM, then SIGKILL after 5 s); its agent gets a note. No act(): the row shows the failure. */
  killProc: (id: string, from: string) => call<{ ok: true; signal: string }>('POST', `/api/procs/${enc(id)}/kill`, { from }),
  /** Make it public, or extend its link (counted from now). Owner only; may answer 403 + "confirm it is you". */
  sharePreview: (id: string, days: number, password?: string) => call<{ url: string; share: ShareInfo }>('POST', `/api/previews/${enc(id)}/share`, { days, password: password || undefined }),
  unsharePreview: (id: string) => act(call('POST', `/api/previews/${enc(id)}/unshare`, {})),
  shareLink: (id: string) => call<{ url: string }>('POST', `/api/previews/${enc(id)}/share-link`, {}),
  /** "Not now" to an agent's request: it gets a note. */
  dismissShareAsk: (id: string) => act(call('POST', `/api/previews/${enc(id)}/dismiss-ask`, {})),
  pinPreview: (id: string, pinned: boolean) => act(call('POST', `/api/previews/${enc(id)}/pin`, { pinned })),
  linkState: () => call<LinksView>('GET', '/api/links'),
  linkRecent: (id: string) => call<LinkMsg[]>('GET', `/api/links/recent/${enc(id)}`),
  linkSent: (agent: string, after: number) => call<LinkSent[]>('GET', `/api/links/sent?agent=${enc(agent)}&after=${after}`),
  linkCode: () => call<{ code: string; until: number; host: string | null }>('POST', '/api/links/code', {}),
  linkRemove: (id: string) => call<LinksView>('POST', '/api/links/remove', { id }),
  linkAgents: (agents: string[]) => call<LinksView>('POST', '/api/links/agents', { agents }),
  notes: (agent: string) => call<AgentNote[]>('GET', `/api/notes?agent=${enc(agent)}`),
  addPreview: (b: { agent?: string | null; port: number; name?: string; pinned?: boolean }) => act(call<PreviewInfo>('POST', '/api/previews', b)),
  closePreview: (id: string) => act(call('POST', `/api/previews/${enc(id)}/close`, {})),
  /** A one-time sign-in link (60 s) for this browser: open it as a top-level tab, not in an iframe. */
  previewLink: (id: string) => call<{ url: string }>('POST', `/api/previews/${enc(id)}/enter`, {}),
  /** Add an existing Claude session as an asleep agent (opening it resumes the session in cwd). */
  adopt: (b: { name: string; cwd: string; sessionId: string; mode?: PermissionMode; model?: string | null }) =>
    act(call<AgentView>('POST', '/api/agents/adopt', b)),
  /** `replace`: from the composer, which mirrors Claude's input box: the server empties the box first. */
  /** `key`: this message's own id (one per Send tap), so a retry is delivered once. */
  send: (id: string, text: string, replace = false, key?: string) => act(call('POST', `/api/agents/${enc(id)}/send`, { text, ...(replace ? { replace } : {}), ...(key ? { idem: key } : {}) })),
  /** Does the box already have this attachment (by its key, or its bytes by hash)? The upload, or { need: true }. */
  uploadHave: (id: string, b: { idem: string; sha256?: string; size: number; name: string; type: string }) => call<Upload | { need: true }>('POST', `/api/agents/${enc(id)}/upload/have`, b),
  links: (id: string) => call<{ links: string[] }>('GET', `/api/agents/${enc(id)}/links`),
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
  /** A small WebP of an image, `w` device pixels wide (the server makes and caches it); for chat previews. */
  thumbUrl: (id: string, path: string, w: number) =>
    getState().demo ? demoFileUrl(path) : `${filesBase(id)}/file?path=${enc(path)}&w=${Math.round(w)}`,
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
  /** "Try again": the same answer once more. */
  retryDecision(id: string) {
    const a = getState().decisions[id]?.args;
    if (a) void api.decide(id, a.decision, a.message, a.interrupt, a.answers);
  },
  answerQuestions: (approvalId: string, answers: Record<string, string>) => api.decide(approvalId, 'allow', undefined, undefined, answers),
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
  /** Local files the agent made this session (web pages, documents, PDFs, images), newest first. */
  localArtifacts: (agentId: string) => (getState().demo ? Promise.resolve([] as LocalArtifact[]) : call<LocalArtifact[]>('GET', `/api/agents/${enc(agentId)}/local-artifacts`)),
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
  /** The box's short name (#45); empty = the machine's own name. Shown at once everywhere. */
  setBoxLabel: async (label: string) => {
    const r = await act(call<{ ok: boolean; hostLabel: string }>('POST', '/api/box/label', { label }));
    const s = getState();
    setState({ config: s.config ? { ...s.config, hostLabel: r.hostLabel } : s.config, host: s.host ? { ...s.host, label: r.hostLabel } : s.host });
    return r.hostLabel;
  },
  /** Away mode for the whole box (minutes, 0 = never). */
  setAway: async (min: number) => {
    const r = await act(call<{ ok: boolean; awayAfterMin: number }>('POST', '/api/away', { min }));
    const s = getState();
    setState({ config: s.config ? { ...s.config, awayAfterMin: r.awayAfterMin } : s.config });
  },
  pushTest: () => act(call('POST', '/api/push/test', {})),

  /**
   * Answer an approval (or Claude's question form, with `answers`). It shows as sending until the box confirms; it is
   * never hidden early. A refusal leaves it open as failed (nothing ran). A dropped connection leaves it 'unsure'
   * until the box's next approvals list says whether it arrived. 410 = already answered (elsewhere, or an earlier try
   * that did arrive), so a retry can never run anything twice.
   */
  async decide(id: string, decision: 'allow' | 'always' | 'deny', message?: string, interrupt?: boolean, answers?: Record<string, string>) {
    const kind: DecisionKind = answers ? 'answer' : decision;
    if (getState().decisions[id]?.state === 'sending') return;
    const snap = getState().approvals.find((a) => a.id === id);
    const args = { decision, message, interrupt, answers };
    setState((s) => ({ decisions: { ...s.decisions, [id]: { kind, state: 'sending', at: Date.now(), args } } }));
    navigator.vibrate?.(12);
    try {
      await call('POST', `/api/approvals/${enc(id)}`, { decision, message, interrupt, ...(answers ? { answers } : {}) });
      settle(id, kind, false, snap);
    } catch (e: any) {
      const status = typeof e?.status === 'number' ? e.status : 0;
      if (status === 410) settle(id, kind, true, snap);
      else if (status === 401) setState((s) => { const d = { ...s.decisions }; delete d[id]; return { decisions: d }; });
      else setState((s) => (s.decisions[id] ? { decisions: { ...s.decisions, [id]: { kind, state: status >= 400 ? 'failed' : 'unsure', error: String(e?.message ?? ''), at: Date.now(), args } } } : {}));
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
/** The round trip as shown (the ping chip): a smoothed recent value. `rtt` above holds its peaks, for timeouts. */
let rttShown = 0;
const deadAfter = () => Math.max(DEAD_MS, 4 * rtt);

class Channel {
  ws: WebSocket | null = null;
  /** The direct socket this channel rides on (#29): its frames come from there, sends go there, it has no socket of its own. */
  relay: Channel | null = null;
  /** Called when a connection attempt ends before opening (the direct socket counts these to fall back to Funnel). */
  onFail: ((e?: unknown) => void) | null = null;
  private fetching = false;
  private retry = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pinger: ReturnType<typeof setInterval> | null = null;
  private lastMsg = 0;
  /** What the server said it can do when this socket opened (its first frame, just after open). */
  hello: any = null;
  private helloWaiters: (() => void)[] = [];
  /** This socket's hello: now, or once it comes (null if it doesn't within `ms`). */
  whenHello(ms: number): Promise<any> {
    if (this.hello || !this.open) return Promise.resolve(this.hello);
    return new Promise((resolve) => {
      const done = () => { clearTimeout(t); resolve(this.hello); };
      const t = setTimeout(() => { this.helloWaiters = this.helloWaiters.filter((w) => w !== done); resolve(this.hello); }, ms);
      this.helloWaiters.push(done);
    });
  }
  /** bufferedAmount at the last check: our own outgoing bytes draining is progress, not silence. */
  private lastBuffered = 0;
  wanted = false;
  private path: string | (() => Promise<string>);
  private onMsg: Handler;
  private onOpen: () => void;
  private onDown: () => void;
  /** `path`: a path on this host, or a function giving the full URL (the direct socket: it asks for a ticket first). */
  constructor(path: string | (() => Promise<string>), onMsg: Handler, onOpen: () => void, onDown: () => void = () => {}) {
    this.path = path; this.onMsg = onMsg; this.onOpen = onOpen; this.onDown = onDown;
  }
  get open(): boolean { return this.relay ? this.relay.open : this.ws?.readyState === WebSocket.OPEN; }
  send(msg: unknown) { if (this.relay) this.relay.send(msg); else if (this.open) this.ws!.send(JSON.stringify(msg)); }
  sendBinary(b: Uint8Array<ArrayBuffer>): boolean { if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false; this.ws.send(b); return true; }
  get buffered(): number { return this.ws?.bufferedAmount ?? 0; }
  /**
   * Last sign of life. A ping (and its pong) can sit behind a file chunk we are still sending, so while our own
   * outgoing bytes keep draining, that counts as life: the socket is busy, not dead.
   */
  private heard(): number {
    const b = this.ws?.bufferedAmount ?? 0;
    if (b > 0 && b < this.lastBuffered) this.lastMsg = Math.max(this.lastMsg, Date.now());
    this.lastBuffered = b;
    return this.lastMsg;
  }
  start() {
    this.wanted = true;
    if (this.relay) { if (this.relay.open) this.onOpen(); return; }
    if (!this.ws && !this.fetching) this.connect();
  }
  /** Frames for a relayed channel, and its open/down, as the direct socket sees them. */
  deliver(m: any) { try { this.onMsg(m); } catch (e) { console.error('[ccc] bad frame', m?.type, e); } }
  relayOpen() { if (this.wanted) this.onOpen(); }
  relayDown() { if (this.wanted) this.onDown(); }
  /** Ride on `r` (the direct socket), or (null) go back to a socket of its own on this host. */
  setRelay(r: Channel | null) {
    if (this.relay === r) return;
    this.relay = r;
    if (r) { const w = this.ws; this.ws = null; this.stopPing(); if (this.timer) { clearTimeout(this.timer); this.timer = null; } if (w) { w.onclose = null; try { w.close(); } catch { /* gone */ } } }
    else if (this.wanted && !this.ws) { this.retry = 0; this.connect(); }
  }
  stop() {
    this.wanted = false;
    if (this.timer) clearTimeout(this.timer); this.timer = null;
    const w = this.ws; this.ws = null; this.stopPing();
    if (w) { w.onclose = null; try { w.close(); } catch { /* gone */ } }
  }
  /** Back in front, online again, or the socket looks dead: reconnect now instead of waiting out the backoff. */
  kick() {
    if (!this.wanted || this.relay) return;
    this.retry = 0;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    if (!this.ws) { this.connect(); return; }
    // Still connecting: leave it (the browser queues WebSocket handshakes to one host; dropping restarts the queue).
    if (!this.open) return;
    // A socket that slept with the phone may be half-open: ask, and drop it if nothing comes back in a few round trips.
    const w = this.ws;
    this.send({ type: 'ping', t: Date.now() });
    const asked = Date.now();
    setTimeout(() => { if (this.ws === w && this.heard() < asked) this.drop(); }, Math.max(8000, 3 * rtt));
  }
  private drop() { const w = this.ws; if (!w) return; const was = w.readyState === WebSocket.OPEN; this.ws = null; this.stopPing(); w.onclose = null; try { w.close(); } catch { /* gone */ } if (!was) this.onFail?.(); this.onDown(); this.later(); }
  private stopPing() { if (this.pinger) clearInterval(this.pinger); this.pinger = null; }
  private connect() {
    if (typeof this.path === 'function') {
      // The direct socket: a fresh single-use ticket (over Funnel) for every attempt.
      this.fetching = true;
      this.path().then((u) => { this.fetching = false; if (this.wanted && !this.ws && !this.relay) this.openSocket(u); })
        .catch((e) => { this.fetching = false; this.onFail?.(e); this.later(); });
      return;
    }
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    this.openSocket(`${proto}://${location.host}${this.path}`);
  }
  private openSocket(url: string) {
    let opened = false;
    const w = new WebSocket(url);
    this.ws = w;
    // Browsers only give up on a swallowed upgrade after a minute or more; a phone can't wait that long.
    const slow = setTimeout(() => { if (this.ws === w && w.readyState === WebSocket.CONNECTING) this.drop(); }, CONNECT_MS);
    w.onopen = () => {
      clearTimeout(slow);
      if (this.ws !== w) return;
      opened = true;
      this.retry = 0; this.lastMsg = Date.now(); this.lastBuffered = 0; this.hello = null;
      // Dead-socket check: browsers can't see protocol pings, so ask; silence past DEAD_MS means a half-open socket.
      this.stopPing();
      this.pinger = setInterval(() => {
        if (document.visibilityState !== 'visible') return; // the phone throttles hidden pages; kick() checks on return
        if (Date.now() - this.heard() > deadAfter()) { this.drop(); return; }
        this.send({ type: 'ping', t: Date.now() });
      }, PING_MS);
      this.onOpen();
    };
    w.onmessage = (ev) => {
      if (this.ws !== w) return;
      this.lastMsg = Date.now();
      let m: any; try { m = JSON.parse(ev.data); } catch { return; }
      // A pong that waited behind our own upload chunks says nothing about the link: not a round trip.
      // The one sent just ahead of a piece didn't wait: it is.
      if (m?.type === 'pong' && uploads.size && upPing && upPing.ms === null && m.t === upPing.t) upPing.ms = performance.now() - upPing.at;
      const clean = !uploads.size || (upPing?.t === m?.t && upPing?.ms !== null);
      if (m?.type === 'pong' && typeof m.t === 'number' && clean) { const r = Date.now() - m.t; if (r >= 0 && r < 60000) { rtt = Math.max(r, rtt * 0.8); rttShown = rttShown ? rttShown * 0.6 + r * 0.4 : r; } }
      if (m?.type === 'hello') { this.hello = m; if (isOutdated(m.build) && !getState().updateReady) setState({ updateReady: true }); const w = this.helloWaiters; this.helloWaiters = []; for (const f of w) f(); }
      if (!m || typeof m !== 'object' || m.type === 'pong' || m.type === 'hello') return;
      try { this.onMsg(m); } catch (e) { console.error('[ccc] bad frame', m?.type, e); }
    };
    w.onclose = () => { clearTimeout(slow); if (this.ws !== w) return; this.ws = null; this.stopPing(); if (!opened) this.onFail?.(); this.onDown(); this.later(); };
  }
  private later() {
    if (!this.wanted || this.timer) return;
    this.timer = setTimeout(() => { this.timer = null; if (this.wanted && !this.ws && !this.fetching && !this.relay) this.connect(); }, Math.min(8000, 500 * 2 ** this.retry++));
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

// ---------- direct data channel (#29) ----------
// When the box has one, everything live goes over ONE socket straight to it (wss://<ip>.sslip.io/ws), skipping
// Tailscale Funnel's slow relays: the control, chat and term frames, and API calls as request/response frames. Funnel
// keeps the app, the sign-in and the ticket for this socket. If the direct socket can't be reached (no public address,
// a blocking network), the page falls back to its Funnel sockets on its own, and tries direct again later.
const DIRECT_PROTO = 1;
/** Attempts that never opened before the page uses Funnel for a while. That while grows with each failed round
 *  (30 s, 1 min, 2 min, then 5 min): trying costs nothing visible, since Funnel keeps working until direct opens. */
const DIRECT_FAILS = 2, DIRECT_BACKOFF_MS = [30_000, 60_000, 120_000, 300_000];
/** Only when the server says this box has no direct channel at all (or speaks another version): 30 min. */
const DIRECT_OFF_MS = 30 * 60_000;
let directFails = 0, directOffUntil = 0, directOffWhy: OffWhy = 'fail', directBackoff = 0, directTriedAt = 0, directOn = false, directHost = '';
type OffWhy = 'fail' | 'off' | 'proto';
const nextBackoff = () => DIRECT_BACKOFF_MS[Math.min(directBackoff++, DIRECT_BACKOFF_MS.length - 1)];
const pendingRpc = new Map<number, { resolve: (r: any) => void; reject: (e: unknown) => void; timer: ReturnType<typeof setTimeout> }>();
let rpcId = 0;
/** A ticket that couldn't be fetched is Funnel's failure, not the direct socket's: it doesn't count towards giving up. */
const funnelErr = (m: string) => Object.assign(new ApiError(0, m), { funnel: true });
async function directUrl(): Promise<string> {
  let r: Response;
  try { r = await fetch('/api/data-ticket', { method: 'POST', credentials: 'same-origin', headers: { 'x-ccc': '1', 'content-type': 'application/json' }, body: '{}' }); }
  catch { throw funnelErr('no ticket: offline'); }
  if (r.status >= 500) throw funnelErr(`no ticket: HTTP ${r.status}`);
  if (r.status === 404) {
    // Only an explicit "off" is worth a long wait; any other 404 (an older server, a name not served yet) is a failure.
    const b = await r.json().catch(() => null);
    if (b?.off === true) useFunnel(DIRECT_OFF_MS, 'off'); else useFunnel(nextBackoff());
    throw new ApiError(404, 'no direct channel');
  }
  if (r.status === 401) { setState({ conn: 'login' }); throw new ApiError(401, 'login required'); }
  const t = await r.json().catch(() => null);
  if (!r.ok || !t?.ticket || typeof t.url !== 'string') throw new ApiError(r.status, 'no ticket');
  try { directHost = new URL(t.url).host; } catch { /* keep */ }
  if (t.proto !== DIRECT_PROTO) { useFunnel(DIRECT_OFF_MS, 'proto'); throw new ApiError(0, 'direct channel speaks another version'); }
  return `${t.url}${t.url.includes('?') ? '&' : '?'}ticket=${encodeURIComponent(t.ticket)}`;
}
const direct = new Channel(directUrl, (m) => {
  if (typeof m.type === 'string' && m.type.startsWith('up.')) { uploads.get(m.id)?.(m); return; }
  if (m.type === 'rpc.res') { const p = pendingRpc.get(m.id); if (p) { pendingRpc.delete(m.id); clearTimeout(p.timer); p.resolve(m); } return; }
  if (m.type === 'chat' || m.type === 'chat.sync' || m.type === 'chat.sync.error') chatCh.deliver(m);
  // The terminal's own frames: its live output is plain `term` (term.snap and the rest have a dot).
  else if (typeof m.type === 'string' && (m.type === 'term' || m.type.startsWith('term.'))) termCh.deliver(m);
  else control.deliver(m);
}, () => {
  directFails = 0; directBackoff = 0; directOffUntil = 0;
  try { localStorage.removeItem(DIRECT_OFF_KEY); } catch { /* blocked */ }
  // A background try that worked: the channels move over from their Funnel sockets now, not before.
  if (!directOn) { directOn = true; rtt = 0; rttShown = 0; control.setRelay(direct); chatCh.setRelay(direct); termCh.setRelay(direct); }
  if (getState().link !== 'direct') setState({ link: 'direct' });
  wakeDirectWaiters();
  control.relayOpen(); chatCh.relayOpen(); termCh.relayOpen();
}, () => {
  // Calls in flight are lost with the socket: they fail now as network errors (GETs are retried over Funnel).
  for (const [id, p] of pendingRpc) { pendingRpc.delete(id); clearTimeout(p.timer); p.reject(new ApiError(0, 'connection lost')); }
  control.relayDown(); chatCh.relayDown(); termCh.relayDown();
});
direct.onFail = (e) => { if ((e as any)?.funnel) return; if (++directFails >= DIRECT_FAILS) useFunnel(nextBackoff()); };
/** Until when this device uses Funnel, and why: kept across app opens as {until, why, proto}. An older plain number
 *  (the old 30 min lockout, which a server restart could set by mistake) is dropped, as is one from another version. */
const DIRECT_OFF_KEY = 'ccc.directOff';
try {
  const v = JSON.parse(localStorage.getItem(DIRECT_OFF_KEY) ?? 'null');
  if (v && typeof v === 'object' && v.proto === DIRECT_PROTO && typeof v.until === 'number') { directOffUntil = v.until; directOffWhy = v.why === 'off' || v.why === 'proto' ? v.why : 'fail'; }
  else localStorage.removeItem(DIRECT_OFF_KEY);
} catch { /* blocked */ }
let probeTimer: ReturnType<typeof setTimeout> | null = null;
/** Try direct in the background while the Funnel sockets keep working; it takes over only once open. */
function probeDirect() {
  probeTimer = null;
  if (directOn || direct.wanted || !getState().config?.direct || getState().demo) return;
  directFails = 0; directTriedAt = Date.now();
  direct.start();
}
/** Forget the wait and try direct now (the Connection card was tapped, the network changed, the app came back). */
function retryDirect(why: 'tap' | 'online' | 'net' | 'visible') {
  if (directOn || getState().demo || !getState().config?.direct) return;
  if (why !== 'tap' && directOffWhy !== 'fail') return; // "off" lasts until the server says otherwise, or a tap
  // `connection` change also fires when the browser's speed estimate moves, not only on a new network: at most one
  // try per 30 s from it (and from coming back), so a network that blocks direct isn't probed more than the backoff.
  if ((why === 'visible' || why === 'net') && Date.now() - directTriedAt < 30_000) return;
  if (why === 'tap') { directBackoff = 0; if (direct.wanted) { direct.kick(); return; } }
  else if (direct.wanted) return; // a try is under way
  directOffUntil = 0; directOffWhy = 'fail';
  try { localStorage.removeItem(DIRECT_OFF_KEY); } catch { /* blocked */ }
  if (probeTimer) { clearTimeout(probeTimer); probeTimer = null; }
  probeDirect();
}
/** The Connection card's "try direct now". */
export function tryDirectNow() { retryDirect('tap'); }
/** Use the Funnel sockets for `ms` (the direct one can't be reached, or this box has none). */
function useFunnel(ms: number, why: OffWhy = 'fail') {
  if (directOn) { rtt = 0; rttShown = 0; } // the round trip measured on the other path says nothing about this one
  directOffUntil = Date.now() + ms; directOffWhy = why; directOn = false; directFails = 0;
  try { localStorage.setItem(DIRECT_OFF_KEY, JSON.stringify({ until: directOffUntil, why, proto: DIRECT_PROTO })); } catch { /* blocked */ }
  if (probeTimer) clearTimeout(probeTimer);
  probeTimer = setTimeout(probeDirect, ms);
  direct.stop();
  for (const [id, p] of pendingRpc) { pendingRpc.delete(id); clearTimeout(p.timer); p.reject(new ApiError(0, 'connection lost')); }
  control.setRelay(null); chatCh.setRelay(null); termCh.setRelay(null);
  if (getState().link !== 'funnel') setState({ link: 'funnel' });
  wakeDirectWaiters();
}
/** Start the live connection: direct when this box has a data channel (and it worked lately), else over Funnel. */
function startLive() {
  if (getState().config?.direct && Date.now() >= directOffUntil && !getState().demo) {
    directOn = true;
    control.setRelay(direct); chatCh.setRelay(direct); termCh.setRelay(direct);
    control.start(); chatCh.start(); if (termHandler) termCh.start();
    directTriedAt = Date.now();
    direct.start();
    // Not open in a few seconds (a first attempt can hang in a black hole): use Funnel now, direct again later.
    const t0 = Date.now();
    const check = setInterval(() => { if (direct.open || !directOn) clearInterval(check); else if (Date.now() - t0 > 8000) { clearInterval(check); useFunnel(nextBackoff()); } }, 500);
    return;
  }
  control.start(); chatCh.start(); if (termHandler) termCh.start();
  if (getState().config?.direct && !getState().demo) {
    if (getState().link !== 'funnel') setState({ link: 'funnel' });
    if (!probeTimer) probeTimer = setTimeout(probeDirect, Math.max(0, directOffUntil - Date.now()));
  }
}
/** An API call over the direct socket, as realCall's reply would be; null = do it over HTTP instead. */
async function directCall(method: 'GET' | 'POST', path: string, body?: unknown): Promise<{ status: number; body: string } | null> {
  if (!directOn || !direct.open) return null;
  const id = ++rpcId;
  const res: any = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pendingRpc.delete(id); reject(new ApiError(0, 'no answer')); }, Math.max(30_000, 4 * rtt));
    pendingRpc.set(id, { resolve, reject, timer });
    direct.send({ type: 'rpc', id, method, path, body });
  });
  if (res.http) return null; // too big, not JSON, or kept on Funnel: the caller fetches it
  return { status: Number(res.status) || 500, body: typeof res.body === 'string' ? res.body : '' };
}
/** Resolves once the direct socket is open (true), or after `ms` / when the page falls back to Funnel (false). */
let directWaiters: (() => void)[] = [];
function directReady(ms: number): Promise<boolean> {
  if (direct.open) return Promise.resolve(true);
  if (!directOn) return Promise.resolve(false);
  return new Promise((resolve) => {
    const done = () => { clearTimeout(t); resolve(direct.open); };
    const t = setTimeout(() => { directWaiters = directWaiters.filter((w) => w !== done); resolve(direct.open); }, ms);
    directWaiters.push(done);
  });
}
const wakeDirectWaiters = () => { const w = directWaiters; directWaiters = []; for (const f of w) f(); };
// ---------- uploads over the direct socket (#29 part 3a) ----------
// The file goes as binary frames, one chunk in flight: each chunk is sized to ~250 ms of the link's measured speed
// (16–256 KB), so a ping or a chat frame never waits long behind it. The box spools the chunks and hands the whole
// file to the ordinary upload route. If the socket drops, the upload carries on from the last byte the box
// acknowledged, on the next socket, with the resume token the box gave it.
const FRAME_UPLOAD = 1;
/** Uploads in progress: their frame handlers, by upload id (a fresh id for each socket an upload rides on). */
const uploads = new Map<number, (m: any) => void>();
let upId = 0;
/** The chunk size used last: the next upload starts from what this link managed. */
let upChunk = UP_MIN;
/** The ping sent just ahead of the piece now on its way: its round trip waited behind nothing of ours. */
let upPing: { t: number; at: number; ms: number | null } | null = null;
function upFrame(id: number, offset: number, data: ArrayBuffer): Uint8Array<ArrayBuffer> {
  const b = new Uint8Array(13 + data.byteLength), v = new DataView(b.buffer);
  b[0] = FRAME_UPLOAD; v.setUint32(1, id); v.setBigUint64(5, BigInt(offset));
  b.set(new Uint8Array(data), 13);
  return b;
}
/** Thrown when the upload should go over HTTP instead (no direct socket for good, or the box can't spool it now). */
class UseHttp extends Error {}
/** Refusals from the spool, not from the upload itself: HTTP may still take the file. */
const SPOOL_BUSY = new Set([429, 503, 507]);
/**
 * Upload `file` over the direct socket, with progress. null: there's no direct socket (or it went to Funnel
 * mid-file, or the box can't spool it now): the caller uploads over HTTP. An error the upload itself got (too big,
 * no such agent) is thrown as ApiError.
 */
export interface UpState { token: string | null; offset: number }
export async function directUpload(agentId: string, file: Blob, name: string, onProgress: (p: number) => void,
  o: { state?: UpState; onState?: (s: UpState) => void; signal?: AbortSignal; key?: string } = {}): Promise<Upload | null> {
  if (!file.size || o.signal?.aborted) return null;
  // Just opened (a reload resuming an upload): give the direct socket a moment to come up before using HTTP.
  if (directOn && !direct.open) await directReady(8000);
  if (!directOn || !direct.open) return null;
  if (!(await direct.whenHello(Math.max(5000, 2 * rtt)))?.upload) return null;
  // `state`: where an earlier try (before a reload) got to: the box carries on from there if it still has it.
  const st: UpState = { token: o.state?.token ?? null, offset: o.state?.token ? o.state.offset : 0 };
  // Whatever happens, an upload the page gives up on doesn't keep its space on the box until it expires.
  const abandon = () => { if (st.token && direct.open) direct.send({ type: 'up.cancel', token: st.token }); };
  let tries = 0;
  for (;;) {
    // Wait out a dropped socket (the page reconnects on its own); a fall-back to Funnel means HTTP from here.
    if (!direct.open && !(await directReady(Math.max(30_000, 4 * rtt)))) { abandon(); return null; }
    if (!(await direct.whenHello(Math.max(5000, 2 * rtt)))?.upload) { abandon(); return null; }
    const before = st.offset;
    try {
      return await uploadOnce(agentId, file, name, onProgress, st, o.onState, o.signal, o.key);
    } catch (e) {
      if (o.signal?.aborted) { abandon(); throw new DOMException('cancelled', 'AbortError'); }
      if (e instanceof UseHttp) { abandon(); return null; }
      if (!(e instanceof ApiError)) { abandon(); throw e; }
      if (e.status === 410) { st.token = null; st.offset = 0; } // the box forgot it (restarted, or too long ago): from the start
      else if (SPOOL_BUSY.has(e.status)) { abandon(); return null; }
      else if (e.status !== 0) { abandon(); throw e; }
      // The socket went (status 0): carry on from what the box acknowledged. Give up only after drops in a row
      // that moved nothing; a long file on a shaky link may drop many times and still get there.
      tries = st.offset > before ? 0 : tries + 1;
      if (tries >= 4) { abandon(); throw e; }
    }
  }
}
function uploadOnce(agentId: string, file: Blob, name: string, onProgress: (p: number) => void, st: UpState, onState?: (s: UpState) => void, signal?: AbortSignal, key?: string): Promise<Upload> {
  const id = ++upId >>> 0;
  return new Promise<Upload>((resolve, reject) => {
    let done = false, sentAt = 0, acked = st.offset;
    const seen = { from: st.offset, at: performance.now(), waitMs: 0, piece: 0, ping: 0 };
    const base = rtt; // the round trip measured before our chunks started to share the link
    let stall: ReturnType<typeof setTimeout> | null = null;
    const finish = (err: unknown, up?: Upload) => {
      if (done) return; done = true;
      // For the box's log: what this link really did (sizes and times only).
      const s = (performance.now() - seen.at) / 1000, n = acked - seen.from;
      if (n > 500_000) reportEvent('upload', `direct: ${(n / 1e6).toFixed(1)} MB in ${s.toFixed(1)} s (${(n * 8 / 1e6 / s).toFixed(1)} Mbps), largest piece ${Math.round(seen.piece / 1024)} KB, longest wait ${Math.round(seen.waitMs)} ms, slowest ping ${Math.round(seen.ping)} ms${err ? ', not finished' : ''}`);
      uploads.delete(id); if (stall) clearTimeout(stall);
      clearInterval(watch); signal?.removeEventListener('abort', onAbort);
      if (err) reject(err); else resolve(up!);
    };
    // The socket closed (or the page fell back to Funnel) under this upload.
    const ws0 = direct.ws;
    const watch = setInterval(() => { if (!direct.open || direct.ws !== ws0) finish(directOn ? new ApiError(0, 'connection lost') : new UseHttp()); }, 250);
    const onAbort = () => finish(new DOMException('cancelled', 'AbortError'));
    signal?.addEventListener('abort', onAbort, { once: true });
    const armStall = () => {
      if (stall) clearTimeout(stall);
      let buf = direct.buffered;
      const check = () => {
        // Our own chunk still draining out is the link being slow, not the box being silent: keep waiting.
        const b = direct.buffered;
        if (b > 0 && b < buf) { buf = b; stall = setTimeout(check, Math.max(DEAD_MS, 4 * base)); return; }
        upChunk = UP_MIN; // whatever size we were sending was too much for this link
        finish(new ApiError(0, 'no answer'));
      };
      stall = setTimeout(check, Math.max(DEAD_MS, 4 * base));
    };
    const next = async () => {
      if (done) return;
      if (acked >= file.size) { direct.send({ type: 'up.end', id }); armStall(); return; }
      const len = Math.min(upChunk, file.size - acked);
      const at = acked;
      const data = await file.slice(at, at + len).arrayBuffer();
      if (done) return;
      // (+0.5: told apart from the channel's own pings, which are whole milliseconds.)
      upPing = { t: Date.now() + 0.5, at: performance.now(), ms: null };
      direct.send({ type: 'ping', t: upPing.t });
      sentAt = performance.now();
      if (!direct.sendBinary(upFrame(id, at, data))) { finish(new ApiError(0, 'connection lost')); return; }
      armStall();
    };
    const go = () => { next().catch((e) => finish(e instanceof Error ? e : new Error(String(e)))); };
    uploads.set(id, (m) => {
      if (done) return;
      if (m.type === 'up.err') { finish(new ApiError(Number(m.status) || 500, String(m.error ?? 'upload failed'))); return; }
      if (m.type === 'up.done') {
        let body: any = {}; try { body = JSON.parse(m.body); } catch { /* not JSON */ }
        if (m.status >= 200 && m.status < 300) { onProgress(1); finish(null, body as Upload); }
        else finish(new ApiError(Number(m.status) || 500, body?.error ?? `upload failed (${m.status})`));
        return;
      }
      if (m.type !== 'up.ack') return;
      if (typeof m.token === 'string') st.token = m.token;
      const off = Number(m.offset) || 0;
      if (sentAt && off > acked) {
        const ms = performance.now() - sentAt, clean = upPing?.ms ?? null;
        seen.waitMs = Math.max(seen.waitMs, ms); seen.piece = Math.max(seen.piece, off - acked); if (clean !== null) seen.ping = Math.max(seen.ping, clean);
        // The last piece is whatever was left, often tiny: too small to judge the link by.
        if (off < file.size) upChunk = nextPiece(upChunk, off - acked, ms, clean);
        sentAt = 0;
      }
      acked = off; st.offset = off;
      onState?.({ ...st });
      onProgress(file.size ? Math.min(0.99, acked / file.size) : 0.99);
      go();
    });
    direct.send({ type: 'up.start', id, agent: agentId, name, ctype: file.type || 'application/octet-stream', size: file.size, ...(key ? { key } : {}), ...(st.token ? { token: st.token } : {}) });
    armStall();
  });
}

/** Where the live connection goes now (Settings shows it). */
export const linkInfo = () => ({ link: getState().link, rtt: Math.round(rttShown), host: directHost });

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
    bypassSkips: s.bypassSkips ?? [], vapidPublicKey: s.vapidPublicKey ?? null, pushSubscriptions: s.pushSubscriptions ?? 0, limits: s.limits ?? null, signin: s.signin ?? null,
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
  if (getState().demo) { if (!getState().chats[id]) void api.chat(id).then((items) => setState((s) => ({ chats: { ...s.chats, [id]: s.chats[id] ?? items } }))); return; }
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
  // The direct socket about to open (#29) is much faster than a Funnel round trip: wait for it (it opens, or within
  // 8 s the page falls back to Funnel and this goes on at once).
  (directOn && !direct.open && !http ? directReady(9000) : Promise.resolve(false))
    .then(() => realCall<any>('GET', `/api/agents/${enc(id)}/chat?since=${seq}${epoch ? `&epoch=${enc(epoch)}` : ''}&limit=${PAGE}`))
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
      // An answer whose approval the box no longer lists has arrived (or the request ended some other way).
      const decisions: State['decisions'] = {};
      const gone: [string, Decision][] = [];
      for (const [k, d] of Object.entries(s.decisions)) { if (ids.has(k)) decisions[k] = d; else if (d.state !== 'failed') gone.push([k, d]); }
      if (gone.length) pruneRecentSoon();
      return { approvals: m.approvals, decisions, recent: gone.length ? [...s.recent, ...gone.map(([k, d]) => recentOf(s, k, d.kind)).filter((r): r is Recent => !!r)] : s.recent };
    }); break;
    case 'host': setState({ host: m.host }); break;
    case 'signin': setState({ signin: m.signin ?? null }); break;
    case 'mcp': window.dispatchEvent(new CustomEvent('ccc:mcp', { detail: m.agentId })); break;
    case 'claude.login': if (m.login && typeof m.login === 'object') setState({ claudeLogin: m.login }); break;
    case 'limits': setState({ limits: m.limits ?? null }); break;
    case 'artifacts': window.dispatchEvent(new CustomEvent('ccc:artifacts', { detail: m.agentId })); break;
    case 'previews': window.dispatchEvent(new CustomEvent('ccc:previews')); window.dispatchEvent(new CustomEvent('ccc:procs')); break;
    case 'links': window.dispatchEvent(new CustomEvent('ccc:links')); break;
    case 'procs': window.dispatchEvent(new CustomEvent('ccc:procs')); break;
    case 'notes': window.dispatchEvent(new CustomEvent('ccc:notes', { detail: m.agentId })); break;
    case 'toast': toast(m.text, m.level === 'warn' ? 'warn' : m.level === 'error' ? 'error' : 'info', m.agentId); break;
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
  if (directOn) direct.kick(); else if (Date.now() >= directOffUntil && !direct.wanted) probeDirect();
  control.kick(); chatCh.kick(); termCh.kick();
}

/** First start: the state over HTTP (also tells us whether we're signed in), then the live channels. */
async function open(attempt = 0) {
  if (control.wanted || retryState) return;
  // The last visit said this box has a direct channel (#29): ask for its ticket now, alongside the state, rather than
  // one slow Funnel round trip later.
  const early = attempt === 0 && !!getState().config?.direct;
  if (early) startLive();
  try { await loadState(); } catch (e: any) {
    if (e?.status === 401) return; // login screen
    markOffline();
    if (!early) retryState = setTimeout(() => { retryState = null; void open(attempt + 1); }, Math.min(15000, 500 * 2 ** attempt));
    return;
  }
  // The server has a direct channel again (or is starting one): an "off" this device remembered no longer holds.
  if (getState().config?.direct && directOffWhy === 'off') {
    directOffUntil = 0; directOffWhy = 'fail';
    try { localStorage.removeItem(DIRECT_OFF_KEY); } catch { /* blocked */ }
    if (early && !directOn) { if (probeTimer) { clearTimeout(probeTimer); probeTimer = null; } probeDirect(); }
  }
  if (!early) startLive();
  else if (!getState().config?.direct) useFunnel(DIRECT_OFF_MS, 'off'); // turned off since
}
/** Show a server notification from the open page (fallback for browsers with no push service).
 *  Only when the app is not in front: in front, the UI itself shows it. The service worker handles clicks. */
async function localNotify(p: any) {
  if (getState().demo || typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  if (document.visibilityState === 'visible' && document.hasFocus()) return;
  const actions: { action: string; title: string }[] = [];
  if (p.approvalId && p.answers) p.answers.slice(0, 2).forEach((a: any, i: number) => actions.push({ action: 'answer:' + i, title: String(a.label).slice(0, 30) }));
  else if (p.approvalId) actions.push({ action: 'allow', title: 'Allow' }, { action: 'deny', title: 'Deny' });
  else if (p.denyId) actions.push({ action: 'deny', title: 'Deny' }); // risky: allowed only in the app, by holding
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
  if (document.visibilityState === 'visible') { reconnectNow(); retryDirect('visible'); }
  control.send({ type: 'focus', agentId: document.visibilityState === 'visible' ? focusId : null });
});

// Back online (Wi-Fi ↔ mobile data) or the page restored from the back/forward cache: reconnect at once.
window.addEventListener('online', () => { reconnectNow(); retryDirect('online'); });
// A new network (Wi-Fi to mobile data) may reach the direct address where the last one couldn't: try it now.
(navigator as any).connection?.addEventListener?.('change', () => retryDirect('net'));
window.addEventListener('pageshow', (e) => { if ((e as PageTransitionEvent).persisted) reconnectNow(); });
