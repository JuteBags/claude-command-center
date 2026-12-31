// Mirrors of the daemon's view types (server/agents.ts, transcript.ts, screen.ts, host.ts).
export type Status = 'starting' | 'needs-you' | 'working' | 'idle' | 'closing' | 'closed';
export type PermissionMode = 'manual' | 'acceptEdits' | 'plan' | 'auto' | 'bypassPermissions';
export type RiskTag = 'cant-undo' | 'leaves-box' | 'installs' | 'privileged' | 'secrets' | 'changes-files';

export interface DialogOption { index: number; label: string; checkbox: boolean; checked: boolean; keys?: string }
export interface Dialog { key: string; title: string; body: string[]; options: DialogOption[]; cursor: number; multi: boolean; footer: string; held?: { from: string; preview: string; shortened?: boolean } }
export interface Usage { contextTokens: number; outputTokens: number; model?: string }
export interface Subagent { id: string; type: string; startedAt: number }

export interface AgentView {
  id: string; name: string; cwd: string; sessionId: string;
  /** cwd for display and grouping, home as ~ (older servers: absent, use cwd). */
  folder?: string; mode: PermissionMode; model: string | null;
  createdAt: number; lastActive: number; lastText: string | null; status: Status; running: boolean;
  activity: string | null;
  /** The same in plain words ("Run the invoice tests"); null or absent when there are none (older servers too). */
  doing?: string | null; dialog: Dialog | null; footer: string[]; usage: Usage; subagents: Subagent[];
  needsSince: number | null; queued: number; background: string | null; pinned: boolean; notify: boolean;
  label: string | null; unread: boolean; seenAt: number;
  /** Text Claude put back into its input box after an interrupt, waiting for send or discard. */
  draft?: string | null;
  /** Claude's input box right now (pastes expanded, no ghost text): the composer mirrors it. */
  input?: string;
  /** When the running turn started (ms), for the elapsed time in the chat. */
  turnStart?: number | null;
  /** The chat seq/epoch this view goes with (#23): show the status once the chat has caught up to it. */
  chatSeq?: number; chatEpoch?: string | null;
  /** Fixed at creation: icon index (0-23) and hue index (0-11). */
  look?: { icon: number; hue: number };
  /** From Claude's own status line; null until its first update. */
  stats?: { model: string; modelId?: string; contextPct: number; contextSize?: number; costUsd?: number; at: number } | null;
}

export interface ApprovalView {
  id: string; agentId: string; agentName: string; tool: string; summary: string; input: any;
  canAlways: boolean; alwaysLabel: string; risk: RiskTag[]; quickAllow: boolean; createdAt: number;
}

export type ChatItem =
  /** `midTurn`: sent while a turn ran; Claude handed it to that turn instead of starting a new one.
   *  `taggedFrom` (frames.ts): written in that agent's chat with an @tag. */
  | { kind: 'user'; id: string; ts: string; text: string; midTurn?: boolean; taggedFrom?: string }
  | { kind: 'assistant'; id: string; ts: string; text: string }
  | { kind: 'command'; id: string; ts: string; text: string }
  | { kind: 'tool'; id: string; ts: string; name: string; summary: string; input: any; result?: string; error?: boolean; agentType?: string }
  /** A note from Claude Code itself. `compact` marks a compaction; `summary` is the text Claude carried over. */
  | { kind: 'system'; id: string; ts: string; text: string; compact?: boolean; summary?: string }
  /** A message from another agent (Claude Code's cross-session messages): `from` is its name. */
  /** `via` (frames.ts): it came over CCC Link from this computer, so `from` is no agent of this box, whatever its name.
   *  `notes`: the process notes that went in front of it (Procs.tsx, NotesTab). */
  | { kind: 'peer'; id: string; ts: string; from: string; text: string; via?: string; notes?: string }
  /** Told to one of the owner's computers over CCC Link (link-sent.ts); not in the transcript. */
  | { kind: 'sent'; id: string; ts: string; to: string; via: string; text: string }
  /** End of a turn, from Claude's own turn_duration record. */
  | { kind: 'turn'; id: string; ts: string; ms: number }
  /** A tool call that didn't run. `declined`: someone said no or stopped it; otherwise a rule, hook or safety check did. */
  | { kind: 'notice'; id: string; ts: string; level: 'block' | 'ask' | 'info'; text: string; what?: string; why?: string; declined?: boolean };

export interface HostInfo {
  label: string; platform: string; cpuPct: number;
  /** The machine's own name, and the OS in short ("Linux 6.8"); older servers send neither. */
  hostname?: string; os?: string; cpus: number; memUsed: number; memTotal: number;
  disks: { path: string; free: number; total: number }[];
  gpus: { name: string; memUsed: number; memTotal: number; util: number }[];
  health: { name: string; ok: boolean; ms: number }[];
  uptime: number;
}

export interface ServerConfig {
  hostLabel: string; workRoot: string; defaultMode: PermissionMode; modes: PermissionMode[];
  backend: string; approvalTimeoutSec: number;
  /** Away mode: an unanswered request is denied after this many minutes, telling the agent to go on. 0 = never. */
  awayAfterMin?: number;
  /** Voice notes available (Linux box with PulseAudio); voiceReason says why not. */
  voice?: boolean; voiceReason?: string | null;
  /** Server started with CCC_TEST_HOOKS=1: test-only switches such as window.__cccCrash. */
  testHooks?: boolean;
  /** This box has a direct data channel (#29): the page asks Funnel for a ticket and opens it. */
  direct?: boolean;
}

export interface AuditRow { id: number; ts: number; actor: string; action: string; agent_id: string | null; detail: string | null }

export const MODE_LABEL: Record<PermissionMode, string> = {
  manual: 'Ask', acceptEdits: 'Accept edits', plan: 'Plan', auto: 'Auto', bypassPermissions: 'Bypass',
};
export const MODE_HINT: Record<PermissionMode, string> = {
  manual: 'Asks you before every edit and command.',
  acceptEdits: 'Edits files on its own; asks before commands.',
  plan: 'Reads and plans only; changes nothing until you approve the plan.',
  auto: 'Decides on its own; still asks for risky actions.',
  bypassPermissions: 'Skips your ask rules; may still ask for some tools. Deny rules still apply.',
};
export const RISK_LABEL: Record<RiskTag, string> = {
  'cant-undo': "can't undo", 'leaves-box': 'leaves this machine', installs: 'installs software',
  privileged: 'needs root', secrets: 'touches secrets', 'changes-files': 'changes files',
};
export const DANGER: RiskTag[] = ['cant-undo', 'leaves-box', 'installs', 'privileged', 'secrets'];

/** Claude's own sign-in on the machine. `until`: when it ends by itself. */
/** Claude's own sign-in on the machine, run by the box (Settings → Claude). A wrong code ends it: a retry needs a new link. */
export interface ClaudeLogin extends SignInState { method: 'claudeai' | 'console' | null }
export interface SignInState { phase: 'idle' | 'starting' | 'code' | 'checking' | 'done' | 'failed'; url: string | null; error: string | null; startedAt: number | null }
/** An MCP server as one chat sees it. `on`: used in this chat. Only those added to this chat can be removed here. */
export interface McpServer {
  id: string; name: string; kind: 'http' | 'sse' | 'stdio' | 'connector'; from: 'chat' | 'project' | 'machine' | 'plugin' | 'claude.ai';
  state: 'connected' | 'needs-auth' | 'failed' | 'pending' | 'off' | 'unknown'; tools: number | null; host: string | null; error: string | null;
  on: boolean; canRemove: boolean; canSignIn: boolean;
}
/** A chat's servers as last known. checking: a fresh look is running. restart: changes the agent hasn't picked up yet. */
export interface McpView { at: number | null; checking: boolean; restart: boolean; servers: McpServer[]; login?: (SignInState & { id: string }) | null }
/** Claude's defaults for every agent; null is Claude's own default. */
export interface ClaudeSettings {
  model: string | null; outputStyle: string | null; language: string | null; effortLevel: string | null;
  alwaysThinkingEnabled: boolean | null; autoCompactEnabled: boolean | null; showThinkingSummaries: boolean | null; cleanupPeriodDays: number | null;
}
export interface ClaudeInfo {
  signin: Signin; account: { email: string | null; org: string | null; plan: string | null } | null; version: string | null;
  login: ClaudeLogin; settings: ClaudeSettings; outputStyles: string[];
}
/** What /usage shows, and where the tokens went on this machine in the last 7 days (counted from its chats: an estimate). */
export interface ClaudeUsage {
  at: number;
  /** false: the plan's limits couldn't be read (signed out, no network). */
  plan?: boolean;
  limits: { kind: 'session' | 'weekly_all' | 'weekly_scoped'; label: string; pct: number; resetsAt: number | null; severity: string | null }[];
  extra: { enabled: boolean; reason: string | null } | null;
  byAgent: { id: string | null; name: string; tokens: number; output: number; models: Record<string, number> }[];
  byDay: { day: string; tokens: number }[];
}
export interface Signin { state: 'in' | 'out' | 'unknown'; until: number | null }

/** The account's plan limits (5-hour and weekly use), from Claude's status line. Null until an agent has run. */
export interface Limits { fiveHour: { pct: number; resetsAt: number | null } | null; week: { pct: number; resetsAt: number | null } | null; at: number }

/** Preview links (#30). */
export interface PreviewInfo {
  id: string; slot: number; port: number; name: string; agentId: string | null; agentName?: string | null;
  /** Found in the agent's processes (false: added by the owner). */
  tree: boolean; by: string; createdAt: number; lastUsed: number;
  /** p<slot>.<box name>: the preview's own origin. */
  host?: string | null;
  /** The recorded process it follows (procs), and Pin (never idle-closes). */
  procId?: string | null; pinned?: boolean;
  /** Its public link, when it has one (§6). The link itself comes from shareLink (owner only). */
  share?: ShareInfo | null;
}
export type ShareDays = 1 | 3 | 7 | 30;
export interface ShareInfo { days: ShareDays; createdAt: number; expiresAt: number; password: boolean; visits: { requests: number; ips: number } }
/** An agent asked the owner to make its preview public. */
export interface ShareAsk { previewId: string; by: string; agentName: string; days: ShareDays; why: string; at: number; name: string | null }
/** A process an agent started (a dev server…), recorded by CCC so it stays visible after the agent sleeps. */
export interface ProcInfo {
  id: string; agentId: string | null; agentName: string | null; pid: number; command: string; cwd: string | null; ports: number[];
  name: string; startedAt: number; status: 'running' | 'exited' | 'killed'; endedAt: number | null; endedBy: string | null;
  rssKb: number; uptimeSec: number | null;
  preview: { id: string; slot: number; pinned: boolean; port: number; lastUsed?: number; name?: string; share?: ShareInfo | null; ask?: ShareAsk | null } | null;
}
export interface AgentNote { id: string; text: string; at: number; deliveredAt: number | null }
export interface PreviewsView {
  available: boolean; why: string | null; slots: number;
  previews: PreviewInfo[];
  /** Ports an agent's processes listen on that aren't previewed yet: offer "Open preview". */
  suggested: { agentId: string; agentName: string | null; port: number; pid: number | null }[];
  asks?: ShareAsk[];
}
