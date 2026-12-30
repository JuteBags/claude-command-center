// The agent manager. An agent is a name + folder + Claude session id + permission mode.
// Opening it runs the real interactive `claude` (new: --session-id, later: --resume); closing it ends the process.
// No manager agent, no wrapper: input goes in as keystrokes, output comes from the transcript and hooks.
import { findLinks, uniqueLinks } from '../web/src/termLinks.ts';
import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import type { Config, PermissionMode, Secrets } from './config.ts';
import { PERMISSION_MODES, awayMessage } from './config.ts';
import type { AgentRow, Store } from './db.ts';
import type { Backend, SessionHandle } from './backend/types.ts';
import { Screen, expandPastes, type Dialog } from './screen.ts';
import { withNotesText } from './procs.ts';
import { TranscriptReader, describeTool, expectedTranscript, findTranscript, summarizeTool, type ChatItem, type ChatDelta, type ChatSince, type Usage } from './transcript.ts';
import type { Pusher, PushPayload } from './push.ts';
import { plainText, DEFAULT_NOTIFY, type NotifyPrefs } from './push.ts';
import { riskTags, isDangerous, type RiskTag } from './risk.ts';
import { VoiceRig, silence, voiced, RATE } from './voice.ts';
import { fetchLimits } from './limits.ts';
import { SigninWatch, type Signin } from './signin.ts';
import { McpLogin, askMcp, choiceKey, cleanAdd, mcpArgs, mcpDenied, merged, noChoice, type McpChoice, type McpServer } from './mcp.ts';
import { CCC_HOME } from './config.ts';
import { agentCommands } from './commands.ts';
import { scratchEnv } from './scratch.ts';

/** The longest note (Settings can only lower it). Claude's hold-to-talk has no cap of its own (tap mode stops at 10 min). */
export const MAX_VOICE_SECONDS = 30 * 60;
/** Everything that must outlast a note (the held key, the box kept to ourselves): the note, a slow link's backlog, the reading. */
const VOICE_SPAN_MS = (MAX_VOICE_SECONDS + 10 * 60) * 1000;
/** A live note with no audio at all for this long lost its page (the phone always sends, silence too). */
const VOICE_GONE_MS = 45_000;
/** Space repeats while CCC holds the dictation key (Claude lets go ~200 ms after the last one). */
const HOLD_REPEAT_MS = 60;
/** Dictation needs Claude's own sign-in. */
const SIGNED_OUT = 'Claude is signed out on this machine. Sign in under Settings, Claude, then talk again';
/** A note with at least this much sound in it said something: an empty read of it is never taken as "nothing". */
const VOICED_MIN_MS = 300;
/** After an empty read of a note with sound, how long Claude may still take to write the words into its box. */
const TRANSCRIBE_GRACE_MS = 15_000;
/**
 * Test hook (CCC_TEST_HOOKS=1 only): $CCC_HOME/test-voice-blind holds a count; each read of a note's words while it is
 * above 0 comes back empty (and counts down). It makes a note Claude "didn't write down in time" on demand, so the
 * pending/Retry path can be tried on the real TUI.
 */
function testBlind(): boolean {
  if (process.env.CCC_TEST_HOOKS !== '1') return false;
  const f = path.join(CCC_HOME, 'test-voice-blind');
  try {
    const n = Number(fs.readFileSync(f, 'utf8').trim()) || 0;
    if (n <= 0) return false;
    fs.writeFileSync(f, String(n - 1));
    return true;
  } catch { return false; }
}
/** A note Claude didn't write down in time is kept this long for a retry (then dropped: it is audio of the owner). */
const KEEP_VOICE_MS = 15 * 60_000;
/** Presses of the dictation key before a note gives up (4 s each). */
const START_TRIES = 2;
/** Claude's external editor for agents (see editor.sh): hands CCC the input box's exact text on Ctrl-G. */
const EDITOR_SH = path.join(import.meta.dirname, 'editor.sh');
const grabFile = (id: string) => path.join(CCC_HOME, 'run', `grab-${id}.txt`);
export type VoiceState =
  | { state: 'preparing' }
  | { state: 'listening' | 'transcribing' }
  | { state: 'done'; heard: string; submitted: boolean; held?: boolean; capped?: boolean; stopped?: string; pending?: boolean }
  | { state: 'error'; error: string };
export interface VoiceTake {
  push(pcm: Buffer): void;
  /** No more audio. `why`: what ended it (stop, send, cap, silence, stalled…), for the log. */
  end(why?: string): void;
  cancel(): void;
  /** The page went away mid-note: write down what was said and keep it for retryVoice(). */
  drop(): void;
  result: Promise<VoiceResult>;
}
/**
 * `heard`: the words, never sent (`submitted` is always false; kept for older pages). `stopped`: what ended it.
 * `pending`: the note had sound but Claude hadn't written it down in time; its audio is kept, retryVoice() tries again.
 */
export interface VoiceResult { heard: string; submitted: boolean; held?: boolean; capped?: boolean; stopped?: string; pending?: boolean }

/** A short notification for a waiting approval. Claude's question form is shown as the question, with its
 *  options as buttons when there is one single-choice question with at most two options. */
function approvalNotice(name: string, agentId: string, a: { id: string; tool: string; summary: string; input: unknown }, risk: string[]): PushPayload {
  const base = { kind: 'needs' as const, tag: `agent-${agentId}`, url: `/#/agent/${agentId}`, urgent: true, agentId };
  if (a.tool === 'AskUserQuestion') {
    const qs = ((a.input as { questions?: { question: string; options?: { label: string }[]; multiSelect?: boolean }[] })?.questions ?? []);
    const q = qs[0];
    const more = qs.length > 1 ? ` (+${qs.length - 1} more)` : '';
    const opts = (q?.options ?? []).map((o) => o.label);
    const quick = qs.length === 1 && q && !q.multiSelect && opts.length >= 1 && opts.length <= 2;
    return { ...base, title: `${name} asks${more}`, body: `${q?.question ?? 'A question'}
${opts.join(' · ')}`.slice(0, 200),
      ...(quick ? { approvalId: a.id, answers: opts.map((label) => ({ question: q.question, label })) } : {}) };
  }
  const short = a.summary.replace(/s+/g, ' ').slice(0, 110);
  // A risky request is never allowed from a notification (docs/VISUAL.md: Allow is a press-and-hold in the app). It
  // carries `denyId`, not `approvalId`: this service worker offers Deny only, and an older one, which doesn't know
  // denyId, offers no buttons at all.
  const ids = isDangerous(risk as RiskTag[]) ? { denyId: a.id } : { approvalId: a.id };
  return { ...base, ...ids, title: `${name}: allow ${a.tool}?`, body: (risk.length ? `⚠ ${risk.join(', ')}
` : '') + short };
}

/** "1m 20s" / "45s". */
function fmtDuration(ms: number): string {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60 ? `${s % 60}s` : ''}`.trim();
}

/** 2–5 short lines from a final answer for a notification: its bullet points, else its first sentences. */
export function summaryPoints(md: string, max = 5): string {
  const text = md.replace(/```[\s\S]*?```/g, ' ');
  const bullets = text.split(/\r?\n/).map((l) => /^\s{0,3}(?:[-*+]|\d+[.)])\s+(.*)$/.exec(l)?.[1]?.trim()).filter((l): l is string => !!l && l.length > 2);
  const pick = bullets.length >= 2 ? bullets : plainText(text).split(/(?<=[.!?])\s+/).filter((s) => s.length > 2);
  return pick.slice(0, max).map((l) => `• ${plainText(l).slice(0, 90)}`).join('\n');
}

/** The menu the UI should show: not one we are already answering, nor the trust prompt we auto-answer. */
function shownDialog(l: Live): Dialog | null {
  const d = l.dialog;
  if (!d || l.answering === d.key || (l.autoTrust && isTrustPrompt(d))) return null;
  return d;
}

function isTrustPrompt(d: Dialog): boolean {
  return /trust this folder/i.test(d.body.join(' ') + ' ' + d.title + ' ' + d.options.map((o) => o.label).join(' '));
}

function backgroundFrom(footer: string[]): string | null {
  const parts: string[] = [];
  for (const l of footer) for (const m of l.matchAll(/(\d+)\s+(shells?|monitors?|loops?|background tasks?|agents? running)/gi)) parts.push(`${m[1]} ${m[2]}`);
  return parts.length ? [...new Set(parts)].join(' · ') : null;
}

function describeSuggestion(s: any): string {
  switch (s?.type) {
    case 'addRules': return `allow ${(s.rules ?? []).map((r: any) => r.ruleContent ? `${r.toolName}(${r.ruleContent})` : r.toolName).join(', ')} (${s.destination ?? 'session'})`;
    case 'addDirectories': return `allow access to ${(s.directories ?? []).join(', ')} (${s.destination ?? 'session'})`;
    case 'setMode': return `switch to ${s.mode} mode`;
    default: return s?.type ?? 'remember this';
  }
}

export type Status = 'starting' | 'needs-you' | 'working' | 'idle' | 'closing' | 'closed';

export interface ApprovalView {
  id: string;
  agentId: string;
  agentName: string;
  tool: string;
  summary: string;
  input: unknown;
  canAlways: boolean;
  alwaysLabel: string;
  risk: RiskTag[];
  /** Safe enough to answer from a lock-screen notification. */
  quickAllow: boolean;
  createdAt: number;
}

interface Approval extends ApprovalView {
  suggestions: unknown[];
  resolve: (out: object | undefined) => void;
}

export interface Subagent { id: string; type: string; startedAt: number }

export interface AgentStats { model: string | null; modelId: string | null; contextPct: number | null; contextSize: number | null; costUsd: number | null; at: number }
/** Account-wide plan limits (the same for every agent), from Claude's status line. */
export interface Limits { fiveHour: { pct: number; resetsAt: number | null } | null; week: { pct: number; resetsAt: number | null } | null; at: number }

export interface AgentView {
  id: string;
  name: string;
  cwd: string;
  /** cwd for display and grouping (home shown as ~): agents are grouped by folder in the app. */
  folder: string;
  sessionId: string;
  mode: PermissionMode;
  model: string | null;
  createdAt: number;
  lastActive: number;
  lastText: string | null;
  status: Status;
  running: boolean;
  activity: string | null;
  /** The same in plain words ("Run the invoice tests"), for the app; `activity` keeps the command itself. */
  doing: string | null;
  dialog: Dialog | null;
  footer: string[];
  usage: Usage;
  /** From Claude's status line: model, context used, session cost. Null until the first update. */
  stats: AgentStats | null;
  subagents: Subagent[];
  needsSince: number | null;
  queued: number;
  /** Background work Claude reports in its status line ("1 shell", "2 monitors"). */
  background: string | null;
  pinned: boolean;
  notify: boolean;
  label: string | null;
  /** New activity since the owner last looked. */
  unread: boolean;
  /** Text Claude put back into its input box after an interrupt, waiting for send or discard. */
  draft: string | null;
  /** What is in Claude's input box right now (typed in the Terminal, put back after Esc, ↑ history), pastes
   *  expanded, ghost suggestions left out. The composer mirrors it. */
  input: string;
  /** When the running turn started (ms), for the elapsed time in the chat; null when not working. */
  turnStart: number | null;
  seenAt: number;
  look: { icon: number; hue: number };
  /** The chat this view goes with (#23): a page shows the status once its chat has reached this seq. */
  chatSeq: number;
  chatEpoch: string | null;
}

interface Live {
  handle: SessionHandle;
  screen: Screen;
  reader: TranscriptReader;
  everReady: boolean;
  ready: boolean;
  hookBusy: boolean;
  screenBusy: boolean;
  idleChecks: number;
  dialog: Dialog | null;
  footer: string[];
  activity: string | null;
  /** Plain words for one `activity` value: they stop counting as soon as that changes. */
  doing?: { of: string; text: string };
  queue: string[];
  closing: boolean;
  killed: boolean;
  autoTrust: boolean;
  subagents: Map<string, Subagent>;
  analyzeTimer: NodeJS.Timeout | null;
  closeTimer: NodeJS.Timeout | null;
  needsSince: number | null;
  turnStart: number | null;
  /** First time the current on-screen menu was seen (to let a PermissionRequest hook claim it first). */
  dialogKey: string | null;
  dialogAt: number;
  /** Last time the terminal produced output (send queued text only once the screen is quiet). */
  lastOutputAt: number;
  /** Key of the menu we are sending keys to; a second answer to it is refused. */
  answering: string | null;
  /** A voice note is being dictated: nothing else may type into this agent. */
  voiceBusy: boolean;
  /** A message being typed into Claude's box (paste, then Enter ~1 s later): a voice note waits for it to finish. */
  typing: Promise<void> | null;
  /** Started with editor.sh (CCC_GRAB): Ctrl-G hands over the input box's exact text. undefined: not checked. */
  grab?: boolean;
  /** Started with hold-to-talk dictation (see hookSettings). undefined: not checked. */
  hold?: boolean;
  /** UserPromptSubmit count and the last prompt text (to see what dictation produced). */
  submits: number;
  lastPrompt: string;
  /** When the owner last interrupted a turn (Esc / Ctrl-C from CCC); 0 if not recently. */
  interruptAt: number;
  /** Text Claude put back into its input box after an interrupt (its queued prompts), until it is sent or cleared. */
  draft: string | null;
  /** Long texts CCC pasted into Claude (newest last): they come back as "[Pasted text #n]" placeholders. */
  pasted: { text: string; at: number }[];
  /** Mirror of Claude's input box (see AgentView.input). */
  input: string;
  /** CCC itself is writing into the box until then (ms): don't mirror our own keystrokes back. */
  syncHold: number;
  /** Stop fired but its final reply is not in the transcript yet: stay "working" until it is (chat before Idle, #23). */
  replyWait: { text: string; timer: NodeJS.Timeout } | null;
}

/** Distinct agent icons the UI has (look.icon is 0..ICONS-1). */
const ICONS = 14;
const homeTilde = (p: string) => { const h = os.homedir(); return p === h ? '~' : p.startsWith(h + path.sep) ? '~' + p.slice(h.length).split(path.sep).join('/') : p; };
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;
const KEYS: Record<string, string> = {
  esc: '\x1b', enter: '\r', tab: '\t', 'shift-tab': '\x1b[Z', up: '\x1b[A', down: '\x1b[B', left: '\x1b[D', right: '\x1b[C',
  space: ' ', backspace: '\x7f', 'ctrl-c': '\x03', 'ctrl-d': '\x04', 'ctrl-o': '\x0f', 'ctrl-r': '\x12', 'ctrl-b': '\x02', 'ctrl-t': '\x14',
};
/** Prompts that are not the owner's: another agent's message, a task notification, a system note. */
const NOT_OWNERS_RE = /<cross-session-message\b|^\s*<(task-notification|system-reminder|local-command-)/;
const HOOK_EVENTS = ['PermissionDenied', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'PermissionRequest', 'Notification', 'Stop', 'StopFailure', 'SubagentStart', 'SubagentStop', 'SessionEnd'];
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class HttpError extends Error {
  status: number;
  constructor(status: number, msg: string) { super(msg); this.status = status; }
}

export class AgentManager extends EventEmitter {
  private live = new Map<string, Live>();
  private history = new Map<string, TranscriptReader>();
  /** Set by shutdown(): terminal clients ending now are not agents exiting. */
  private stopping = false;
  private reattaches = new Map<string, number[]>();
  /** Notes being typed right now (procs.ts): not offered to a second message meanwhile. */
  private notesInFlight = new Set<string>();
  /** The audio of each agent's last note that Claude didn't write down in time (see VoiceResult.pending). */
  private keptVoice = new Map<string, { pcm: Buffer; at: number; text?: string }>();
  /** Notes whose page went away, still being written down (then in keptVoice). */
  private dropped = new Map<string, Promise<unknown>>();
  private approvals = new Map<string, Approval>();

  private cfg: Config;
  private secrets: Secrets;
  private store: Store;
  private backend: Backend;
  private push: Pusher;
  voice: VoiceRig;

  constructor(cfg: Config, secrets: Secrets, store: Store, backend: Backend, push: Pusher) {
    super();
    this.cfg = cfg; this.secrets = secrets; this.store = store; this.backend = backend; this.push = push;
    this.voice = new VoiceRig(cfg.backend, cfg.voice ?? 'auto');
    // The last known numbers survive restarts and quiet times (shown with their "as of" time).
    this.limits = store.setting<Limits | null>('limits', null as unknown as Limits) ?? null;
    if (this.limits && !('at' in this.limits)) this.limits = null;
    for (const [id, st] of Object.entries(store.setting<Record<string, AgentStats>>('agentStats', {}))) this.stats.set(id, st);
    this.setMaxListeners(100);
    this.signin = this.signinWatch.now();
    setInterval(() => this.checkSignin(), 20_000).unref();
  }

  private signinWatch = new SigninWatch();
  /** Claude's own sign-in on this machine (not CCC's). */
  signin: Signin;
  /** Look now (a sign-in just ended), not at the next tick. */
  checkSignin() {
    const was = this.signin, s = this.signin = this.signinWatch.now();
    if (s.state === was.state && s.until === was.until) return;
    this.emit('signin', s);
    if (s.state === was.state) return;
    console.log(`[ccc] Claude's sign-in: ${was.state} -> ${s.state}`);
    if (s.state === 'out') void this.notifyBox({ title: 'Claude is signed out', body: 'Agents and voice notes stop until you sign in again: Settings, Claude.', tag: 'signin', url: '/#/settings/claude' });
  }

  /** Re-attach agents whose sessions outlived the daemon (tmux). Others are marked closed. */
  restore() {
    // Trust what is really running, not what was recorded: any agent whose tmux session is alive gets
    // attached (and marked open), even if an earlier bug recorded it as closed.
    for (const row of this.store.agents()) {
      const h = this.backend.reattach(row.id, this.cfg.terminal.cols, this.cfg.terminal.rows);
      if (h) {
        if (!row.want_open) this.store.updateAgent(row.id, { want_open: 1 });
        this.attachLive(row, h, false);
        console.log(`[ccc] re-attached ${row.name}`);
      } else if (row.want_open) this.store.updateAgent(row.id, { want_open: 0 });
    }
  }

  // ---------- views ----------

  view(row: AgentRow): AgentView {
    const l = this.live.get(row.id);
    const reader = l?.reader ?? this.history.get(row.id);
    return {
      id: row.id, name: row.name, cwd: row.cwd, folder: homeTilde(row.cwd), sessionId: row.session_id, mode: row.mode, model: row.model,
      createdAt: row.created_at, lastActive: row.last_active, lastText: row.last_text,
      status: this.status(row.id), running: !!l, activity: l?.activity ?? null, doing: l?.doing && l.doing.of === l.activity ? l.doing.text : null,
      dialog: l && !this.hasApproval(row.id) ? shownDialog(l) : null, footer: l?.footer ?? [],
      usage: reader?.usage ?? { contextTokens: 0, outputTokens: 0 },
      stats: this.stats.get(row.id) ?? null,
      subagents: l ? [...l.subagents.values()] : [], needsSince: l?.needsSince ?? null, queued: l?.queue.length ?? 0,
      background: l ? backgroundFrom(l.footer) : null, pinned: !!row.pinned, notify: !!row.notify, label: row.label, seenAt: row.seen_at,
      look: this.ensureLook(row),
      unread: !!row.last_text && (row.last_reply_at ?? 0) > row.seen_at,
      draft: l?.draft ?? null,
      input: l?.input ?? '',
      turnStart: l && (l.hookBusy || l.screenBusy) ? l.turnStart : null,
      // The chat this status goes with: a page shows the status once its chat has reached this seq (chat before Idle).
      chatSeq: reader?.seq ?? 0, chatEpoch: reader?.epoch ?? null,
    };
  }
  views(): AgentView[] { return this.store.agents().map((r) => this.view(r)); }
  approvalViews(): ApprovalView[] {
    return [...this.approvals.values()].map(({ suggestions: _s, resolve: _r, ...v }) => v);
  }

  private hasApproval(id: string) { for (const a of this.approvals.values()) if (a.agentId === id) return true; return false; }

  status(id: string): Status {
    const l = this.live.get(id);
    if (!l) return 'closed';
    if (this.hasApproval(id) || shownDialog(l)) return 'needs-you';
    if (l.closing) return 'closing';
    if (!l.everReady) return 'starting';
    if (l.hookBusy || l.screenBusy || l.replyWait) return 'working';
    return 'idle';
  }

  private emitAgent(id: string) {
    // Chat before status: anything new in the transcript goes out before the status that follows from it.
    this.live.get(id)?.reader.poll();
    const row = this.store.agent(id);
    if (row) this.emit('agent', this.view(row));
  }

  private row(idOrName: string): AgentRow {
    const r = this.store.agent(idOrName) ?? this.store.agentByName(idOrName);
    if (!r) throw new HttpError(404, `no agent "${idOrName}"`);
    return r;
  }

  // ---------- lifecycle ----------

  create(opts: { name: string; cwd?: string; mode?: PermissionMode; model?: string | null; prompt?: string; mkdir?: boolean; trust?: boolean; label?: string }, actor = 'owner'): AgentView {
    const name = opts.name?.trim();
    if (!name || !NAME_RE.test(name)) throw new HttpError(400, 'name: letters, digits, . _ - (max 40)');
    if (this.store.agentByName(name)) throw new HttpError(409, `an agent named "${name}" already exists`);
    const cwd = path.resolve(opts.cwd?.trim() || this.cfg.workRoot);
    if (!fs.existsSync(cwd)) {
      if (!opts.mkdir) throw new HttpError(400, `folder does not exist: ${cwd}`);
      fs.mkdirSync(cwd, { recursive: true });
    }
    if (!fs.statSync(cwd).isDirectory()) throw new HttpError(400, `not a folder: ${cwd}`);
    const mode = opts.mode && PERMISSION_MODES.includes(opts.mode) ? opts.mode : this.cfg.defaultMode;
    if (!this.cfg.allowedModes.includes(mode)) throw new HttpError(403, `mode ${mode} is turned off on this host`);
    const now = Date.now();
    const row: AgentRow = {
      id: crypto.randomBytes(5).toString('hex'), name, cwd, session_id: crypto.randomUUID(), mode,
      model: opts.model?.trim() || null, created_at: now, last_active: now, want_open: 1, archived: 0, last_text: null,
      seen_at: now, pinned: 0, notify: 1, label: opts.label?.trim() || null, last_reply_at: 0, icon: -1, hue: -1,
    };
    Object.assign(row, this.pickLook(row.id));
    this.store.insertAgent(row);
    this.store.audit(actor, 'create', row.id, { name, cwd, mode, model: row.model });
    this.spawn(row, false, opts.trust !== false);
    if (opts.prompt?.trim()) this.live.get(row.id)!.queue.push(opts.prompt.trim());
    this.emit('agents');
    return this.view(row);
  }

  /**
   * Take in an existing Claude Code session (e.g. one moved from a laptop) as an asleep agent with its whole history.
   * It isn't started: the first open runs `claude --resume <session>` in `cwd`. Claude looks for the session in
   * the project folder of that cwd, so the transcript must be there.
   */
  adopt(opts: { name: string; cwd: string; sessionId: string; mode?: PermissionMode; model?: string | null; label?: string }, actor = 'owner'): AgentView {
    const name = opts.name?.trim();
    if (!name || !NAME_RE.test(name)) throw new HttpError(400, 'name: letters, digits, . _ - (max 40)');
    if (this.store.agentByName(name)) throw new HttpError(409, `an agent named "${name}" already exists`);
    const sessionId = opts.sessionId?.trim().toLowerCase() ?? '';
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(sessionId)) throw new HttpError(400, 'session: a session id (uuid), e.g. the name of its .jsonl file');
    const taken = this.store.agents().find((a) => a.session_id === sessionId);
    if (taken) throw new HttpError(409, `session ${sessionId} is already the agent "${taken.name}"`);
    if (!opts.cwd?.trim()) throw new HttpError(400, 'cwd: the folder the session works in');
    const cwd = path.resolve(opts.cwd.trim());
    if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) throw new HttpError(400, `folder does not exist: ${cwd}`);
    // A folder reached through a symlink has two names; Claude may use either for its project folder.
    let real = cwd;
    try { real = fs.realpathSync(cwd); } catch { /* keep cwd */ }
    const wants = [...new Set([expectedTranscript(cwd, sessionId), expectedTranscript(real, sessionId)])];
    const want = wants.find((w) => fs.existsSync(w));
    if (!want) {
      const elsewhere = findTranscript(sessionId);
      throw new HttpError(400, `transcript not found. claude --resume looks for it at ${wants.join(' or ')}` +
        (elsewhere ? ` (it is at ${elsewhere}: move it into ${path.dirname(wants[0])})` : ''));
    }
    const mode = opts.mode && PERMISSION_MODES.includes(opts.mode) ? opts.mode : this.cfg.defaultMode;
    if (!this.cfg.allowedModes.includes(mode)) throw new HttpError(403, `mode ${mode} is turned off on this host`);
    const st = fs.statSync(want), now = Date.now();
    const row: AgentRow = {
      id: crypto.randomBytes(5).toString('hex'), name, cwd, session_id: sessionId, mode,
      model: opts.model?.trim() || null, created_at: now, last_active: Math.round(st.mtimeMs), want_open: 0, archived: 0, last_text: null,
      seen_at: now, pinned: 0, notify: 1, label: opts.label?.trim() || null, last_reply_at: 0, icon: -1, hue: -1,
    };
    Object.assign(row, this.pickLook(row.id));
    this.store.insertAgent(row);
    this.store.audit(actor, 'adopt', row.id, { name, cwd, mode, session: sessionId, bytes: st.size });
    this.emit('agents');
    return this.view(row);
  }

  /** Re-open a closed agent: `claude --resume <session-id>` with its saved mode. */
  open(idOrName: string, actor = 'owner', overrides: { mode?: PermissionMode } = {}): AgentView {
    const row = this.row(idOrName);
    if (this.live.has(row.id)) return this.view(row);
    if (overrides.mode && !this.cfg.allowedModes.includes(overrides.mode)) throw new HttpError(403, `mode ${overrides.mode} is turned off on this host`);
    if (!overrides.mode && !this.cfg.allowedModes.includes(row.mode)) throw new HttpError(403, `this agent's mode (${row.mode}) is turned off on this host; wake it with another mode`);
    // Warm the / menu for this folder (Claude Code's own command list, cached), so the first "/" is instant.
    void agentCommands(this.cfg.claudeBin, row.cwd, { wait: false }).catch(() => {});
    if (overrides.mode && PERMISSION_MODES.includes(overrides.mode)) { row.mode = overrides.mode; this.store.updateAgent(row.id, { mode: row.mode }); }
    if (!fs.existsSync(row.cwd)) throw new HttpError(400, `folder is gone: ${row.cwd}`);
    this.store.updateAgent(row.id, { want_open: 1, archived: 0, last_active: Date.now() });
    this.store.audit(actor, 'open', row.id, { mode: row.mode });
    this.spawn(row, true, true);
    this.emit('agents');
    return this.view(row);
  }

  /** New agent that starts from a copy of this one's conversation. */
  fork(idOrName: string, name: string, actor = 'owner'): AgentView {
    const parent = this.row(idOrName);
    if (!NAME_RE.test(name)) throw new HttpError(400, 'bad name');
    if (this.store.agentByName(name)) throw new HttpError(409, `an agent named "${name}" already exists`);
    const now = Date.now();
    const row: AgentRow = { ...parent, id: crypto.randomBytes(5).toString('hex'), name, session_id: crypto.randomUUID(), created_at: now, last_active: now, want_open: 1, archived: 0, last_text: null, seen_at: now, pinned: 0, last_reply_at: 0, icon: -1, hue: -1 };
    Object.assign(row, this.pickLook(row.id));
    this.store.insertAgent(row);
    this.store.audit(actor, 'fork', row.id, { from: parent.id });
    this.spawn(row, false, true, parent.session_id);
    this.emit('agents');
    return this.view(row);
  }

  /** Least-used icon (of 24) and hue (of 12) among visible agents; ties broken by the id's hash. */
  private pickLook(id: string): { icon: number; hue: number } {
    const others = this.store.agents().filter((a) => !a.archived && a.id !== id && a.icon >= 0);
    const seed = crypto.createHash('sha1').update(id).digest();
    const least = (n: number, used: number[], s: number) => {
      const count = Array.from({ length: n }, (_, i) => used.filter((u) => u === i).length);
      const min = Math.min(...count);
      const free = count.map((c, i) => (c === min ? i : -1)).filter((i) => i >= 0);
      return free[s % free.length];
    };
    return { icon: least(ICONS, others.map((a) => a.icon), seed[0]), hue: least(12, others.map((a) => a.hue), seed[1]) };
  }

  /** Agents made before looks existed get one now, once, and keep it. */
  private ensureLook(row: AgentRow): { icon: number; hue: number } {
    if (row.icon < 0 || row.icon >= ICONS || row.hue < 0) {
      const look = this.pickLook(row.id);
      this.store.updateAgent(row.id, look);
      Object.assign(row, look);
    }
    return { icon: row.icon, hue: row.hue };
  }

  private childEnv(row: AgentRow): Record<string, string> {
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (v === undefined) continue;
      // Drop the variables of whatever Claude session started the daemon, so children are clean top-level sessions.
      if (/^(CLAUDECODE|CLAUDE_CODE_|CLAUDE_PID$|CLAUDE_EFFORT$|CCR_|MCP_)/.test(k)) continue;
      env[k] = v;
    }
    env.TERM = 'xterm-256color';
    env.COLORTERM = 'truecolor';
    env.CCC_HOOK_TOKEN = this.secrets.hookToken;
    env.CCC_AGENT = row.name;
    Object.assign(env, this.voice.env(row.id));
    // Temp files and caches on the scratch disk when it is mounted (else the usual /tmp, ~/.cache).
    const scratch = scratchEnv(this.cfg.scratchRoot);
    Object.assign(env, scratch.env);
    if (scratch.env.TMPDIR) env.CLAUDE_CODE_TMPDIR = scratch.env.TMPDIR;
    else if (this.cfg.scratchRoot) this.store.audit('system', 'scratch-fallback', row.id, { why: scratch.why });
    // Ctrl-G opens editor.sh: it gives CCC a voice note's words straight from Claude's box (any length, no
    // screen wrapping) and otherwise runs the owner's own editor, as before.
    if (this.voice.available && !/\s/.test(EDITOR_SH)) {
      env.CCC_GRAB = grabFile(row.id);
      env.CCC_OWN_VISUAL = process.env.VISUAL ?? '';
      env.CCC_OWN_EDITOR = process.env.EDITOR ?? '';
      env.VISUAL = `sh ${EDITOR_SH}`;
    }
    return env;
  }

  private hookSettings(row: AgentRow): string {
    const hookHost = this.cfg.bind === '0.0.0.0' || this.cfg.bind === '::' ? '127.0.0.1' : this.cfg.bind;
    const url = `http://${hookHost}:${this.cfg.port}/hook/${row.id}`;
    const hooks: Record<string, unknown[]> = {};
    for (const ev of HOOK_EVENTS) {
      hooks[ev] = [{ hooks: [{
        type: 'http', url, headers: { 'x-ccc-token': '$CCC_HOOK_TOKEN' }, allowedEnvVars: ['CCC_HOOK_TOKEN'],
        timeout: ev === 'PermissionRequest' ? this.cfg.approvalTimeoutSec + 30 : 10,
      }] }];
    }
    // Tap-to-talk dictation for this process only (the same keys /voice tap would write to the user's settings).
    // Hold-to-talk with autoSubmit off: Claude writes the words into its box and never sends them itself (tap mode
    // sends 3+ words on the second tap). CCC holds the key for the length of the note.
    const voice = this.voice.available ? { voiceEnabled: true, voice: { enabled: true, mode: 'hold', autoSubmit: false } } : {};
    // Our status line reports model / context / 5-hour and weekly limits to the daemon, then prints the owner's
    // own status line, so the terminal looks the same.
    const q = (s: string) => `"${s.replace(/"/g, '\\"')}"`;
    const statusLine = { type: 'command', command: `${q(process.execPath)} ${q(path.join(import.meta.dirname, 'statusline.mjs'))} ${row.id} ${this.cfg.port}`, padding: 0 };
    return JSON.stringify({ hooks, statusLine, ...voice, ...mcpDenied(this.mcpChoice(row.id)) });
  }

  // ---- MCP servers, per chat (mcp.ts) ----
  private mcpChoice(id: string): McpChoice { return { ...noChoice(), ...this.store.setting<Partial<McpChoice>>(`mcp:${id}`, {}) }; }
  private saveMcp(id: string, c: McpChoice) { this.store.setSetting(`mcp:${id}`, c); }
  private mcpFound = new Map<string, { at: number; list: McpServer[]; checking: boolean; again: boolean }>();
  private mcpLogins = new Map<string, McpLogin>();
  /** The last known list, at once; when it is over a minute old (or `fresh`) a check runs and 'mcp' says when it is in. */
  mcp(idOrName: string, fresh = false) {
    const row = this.row(idOrName), f = this.mcpFound.get(row.id) ?? { at: 0, list: [], checking: false, again: false };
    this.mcpFound.set(row.id, f);
    if (fresh && f.checking) f.again = true; // the one under way may have missed the change
    else if (!f.checking && (fresh || Date.now() - f.at > 60_000)) this.checkMcp(row, f);
    const c = this.mcpChoice(row.id);
    return { at: f.at || null, checking: f.checking, restart: this.live.has(row.id) && (c.started ?? choiceKey(noChoice())) !== choiceKey(c), servers: merged(f.list, c), login: this.mcpLogins.get(row.id)?.state ?? null };
  }
  private checkMcp(row: AgentRow, f: { at: number; list: McpServer[]; checking: boolean; again: boolean }) {
    f.checking = true; f.again = false;
    // With this chat's own servers but without what it switched off, so those keep their name and place in the list.
    void askMcp(this.cfg.claudeBin, row.cwd, mcpArgs(`${row.id}.check`, this.mcpChoice(row.id))).then((l) => { if (l) f.list = l; f.at = Date.now(); f.checking = false; if (f.again) this.checkMcp(row, f); this.emit('mcp', row.id); });
  }
  mcpToggle(idOrName: string, server: unknown, on: unknown) {
    const row = this.row(idOrName), c = this.mcpChoice(row.id);
    if (typeof server !== 'string' || !merged(this.mcpFound.get(row.id)?.list ?? [], c).some((s) => s.id === server)) throw new HttpError(404, 'no such MCP server');
    this.saveMcp(row.id, { ...c, off: on ? c.off.filter((x) => x !== server) : [...new Set([...c.off, server])] });
    this.store.audit('owner', 'mcp:toggle', row.id, { server, on: !!on });
    return this.mcp(row.id);
  }
  mcpAdd(idOrName: string, b: unknown) {
    const row = this.row(idOrName), c = this.mcpChoice(row.id);
    const a = cleanAdd(b, merged(this.mcpFound.get(row.id)?.list ?? [], c).map((s) => s.id));
    if (typeof a === 'string') throw new HttpError(400, a);
    this.saveMcp(row.id, { ...c, add: [...c.add, a] });
    this.store.audit('owner', 'mcp:add', row.id, { server: a.name, host: new URL(a.url).host }); // not the address: it can hold a key
    return this.mcp(row.id, true);
  }
  mcpRemove(idOrName: string, server: unknown) {
    const row = this.row(idOrName), c = this.mcpChoice(row.id);
    if (!c.add.some((a) => a.name === server)) throw new HttpError(409, 'only servers added to this chat can be removed here; the others can be switched off');
    this.saveMcp(row.id, { ...c, add: c.add.filter((a) => a.name !== server), off: c.off.filter((x) => x !== server) });
    const f = this.mcpFound.get(row.id); if (f) f.list = f.list.filter((s) => s.id !== server);
    this.store.audit('owner', 'mcp:remove', row.id, { server });
    return this.mcp(row.id);
  }
  mcpLogin(idOrName: string, server: unknown) {
    const row = this.row(idOrName), c = this.mcpChoice(row.id), s = merged(this.mcpFound.get(row.id)?.list ?? [], c).find((x) => x.id === server);
    if (!s) throw new HttpError(404, 'no such MCP server');
    if (s.kind !== 'http' && s.kind !== 'sse') throw new HttpError(409, s.kind === 'connector' ? 'connectors are signed in on claude.ai' : 'this server has no sign-in');
    this.mcpLogins.get(row.id)?.cancel();
    this.store.audit('owner', 'mcp:login', row.id, { server: s.id });
    const l: McpLogin = new McpLogin(this.cfg.claudeBin, row.cwd, s.id, c.add.find((a) => a.name === s.id) ?? null, () => {
      if (this.mcpLogins.get(row.id) !== l) return;
      if (l.state.phase === 'done') this.mcp(row.id, true);
      this.emit('mcp', row.id);
    });
    this.mcpLogins.set(row.id, l);
    return this.mcp(row.id);
  }
  mcpCode(idOrName: string, code: unknown) {
    const row = this.row(idOrName), bad = this.mcpLogins.get(row.id) ? this.mcpLogins.get(row.id)!.code(code) : 'no sign-in is waiting';
    if (bad) throw new HttpError(400, bad);
    return this.mcp(row.id);
  }
  mcpCancel(idOrName: string) { const row = this.row(idOrName); this.mcpLogins.get(row.id)?.cancel(); this.mcpLogins.delete(row.id); this.emit('mcp', row.id); return this.mcp(row.id); }
  /** Sleep and wake the agent, so it starts with its servers as they are now. Its conversation goes on. */
  async mcpApply(idOrName: string, stopTurn: boolean) {
    const row = this.row(idOrName), l = this.live.get(row.id);
    if (l) {
      const s = this.status(row.id);
      if (s !== 'idle' && !stopTurn) throw new HttpError(409, `${row.name} is ${s === 'needs-you' ? 'waiting for your answer' : 'working'}: this would stop it`);
      this.close(row.id);
      for (let i = 0; i < 150 && this.live.get(row.id) === l; i++) await wait(200);
      if (this.live.get(row.id) === l) throw new HttpError(504, `${row.name} is slow to stop. It picks up the changes when it next wakes.`);
      this.open(row.id);
    }
    return this.mcp(row.id, true);
  }

  private spawn(row: AgentRow, resume: boolean, autoTrust: boolean, forkFrom?: string) {
    const args: string[] = [];
    if (forkFrom) args.push('--resume', forkFrom, '--fork-session', '--session-id', row.session_id);
    else if (resume) args.push('--resume', row.session_id);
    else args.push('--session-id', row.session_id);
    // Its own MCP servers (before --name: --mcp-config takes every word up to the next flag).
    const mcp = this.mcpChoice(row.id);
    args.push(...mcpArgs(row.id, mcp));
    this.saveMcp(row.id, { ...mcp, started: choiceKey(mcp) });
    args.push('--name', row.name, '--permission-mode', row.mode, '--settings', this.hookSettings(row));
    const teamNote = `You are the agent "${row.name}" in CCC (Claude Command Center). Other agents run as separate Claude sessions on this machine; reach one by its name with your SendMessage tool (ListAgents shows who is running). When the owner tags you with another agent, coordinate with it that way.`;
    args.push('--append-system-prompt', [this.cfg.appendSystemPrompt, teamNote].filter(Boolean).join('\n\n'));
    if (row.model) args.push('--model', row.model);
    const { cols, rows } = this.cfg.terminal;
    let handle: SessionHandle;
    try { handle = this.backend.spawn({ id: row.id, cwd: row.cwd, file: this.cfg.claudeBin, args, env: this.childEnv(row), cols, rows }); }
    catch (e: any) {
      this.store.updateAgent(row.id, { want_open: 0 });
      this.store.audit('system', 'spawn-failed', row.id, { error: String(e?.message ?? e).slice(0, 300) });
      throw new HttpError(502, `couldn't start ${row.name}: ${e?.message ?? e}`);
    }
    this.attachLive(row, handle, autoTrust);
    const nl = this.live.get(row.id)!;
    nl.grab = this.voice.available && !/\s/.test(EDITOR_SH);
    nl.hold = this.voice.available;
  }

  /** Was this agent's claude started with hold-to-talk dictation (not the old tap mode, which sends)? */
  private holdMode(id: string, l: Live): boolean {
    if (l.hold === undefined) {
      l.hold = false;
      const pid = this.backend.claudePid?.(id);
      try { if (pid) l.hold = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes('"mode":"hold"'); } catch { /* can't tell: assume not */ }
    }
    return l.hold;
  }

  /** Was this agent's claude started with editor.sh (agents from before it, or re-attached ones, may not be)? */
  private canGrab(id: string, l: Live): boolean {
    if (l.grab === undefined) {
      l.grab = false;
      const pid = this.backend.claudePid?.(id);
      try { if (pid) l.grab = fs.readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').includes(`CCC_GRAB=${grabFile(id)}`); } catch { /* not ours to read */ }
    }
    return l.grab;
  }

  /** The exact text in Claude's input box, through Ctrl-G and editor.sh; null if this agent can't do that. */
  private async grabInput(id: string, l: Live): Promise<string | null> {
    if (!this.canGrab(id, l)) return null;
    const f = grabFile(id);
    fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
    fs.rmSync(f, { force: true });
    // The request stands for a minute (editor.sh checks the time and removes it once used): Claude may run the
    // editor later than we wait, and then it must still not open a real editor in the agent's pane.
    fs.writeFileSync(`${f}.want`, String(Math.floor(Date.now() / 1000) + 60), { mode: 0o600 });
    try {
      l.handle.write('\x07');
      for (let end = Date.now() + 3000; !fs.existsSync(f) && Date.now() < end;) await wait(60);
      if (!fs.existsSync(f)) return null;
      const t = fs.readFileSync(f, 'utf8');
      // Claude redraws its screen when the editor returns: wait for the input box to be back.
      for (let end = Date.now() + 2000; l.screen.typedText() === null && Date.now() < end;) await wait(60);
      return t.replace(/\s+$/, '');
    } finally { fs.rmSync(f, { force: true }); }
  }

  private attachLive(row: AgentRow, handle: SessionHandle, autoTrust: boolean) {
    const { cols, rows } = this.cfg.terminal;
    const reader = new TranscriptReader(row.session_id, (added, updated, delta) => this.onChat(row.id, added, updated, delta));
    const old = this.history.get(row.id);
    if (old) { old.stop(); this.history.delete(row.id); }
    const l: Live = {
      handle, screen: new Screen(cols, rows), reader, everReady: false, ready: false, hookBusy: false, screenBusy: false,
      idleChecks: 0, dialog: null, footer: [], activity: null, queue: [], closing: false, killed: false, autoTrust,
      subagents: new Map(), analyzeTimer: null, closeTimer: null, needsSince: null, turnStart: null, dialogKey: null, dialogAt: 0, lastOutputAt: Date.now(), answering: null,
      voiceBusy: false, typing: null, submits: 0, lastPrompt: '', interruptAt: 0, draft: null, pasted: [], input: '', syncHold: 0, replyWait: null,
    };
    this.live.set(row.id, l);
    reader.start();
    handle.onData((d) => {
      l.lastOutputAt = Date.now();
      this.emit('term', row.id, d);
      void l.screen.write(d).then(() => this.scheduleAnalyze(row.id));
    });
    handle.onExit((code) => this.onExit(row.id, code));
  }

  private onExit(id: string, code: number | null) {
    // The daemon is stopping: our terminal clients end, the agents (tmux) don't. Record nothing.
    if (this.stopping) return;
    const l = this.live.get(id);
    if (!l) return;
    // tmux: our attached client ending is not Claude ending. If the session is still there, attach again.
    // (At most 3 times a minute, so a client that can't stay attached doesn't spin.)
    const recent = (this.reattaches.get(id) ?? []).filter((t) => Date.now() - t < 60_000);
    if (this.backend.kind === 'tmux' && !l.closing && !l.killed && recent.length < 3) {
      this.reattaches.set(id, [...recent, Date.now()]);
      const row = this.store.agent(id);
      const h = row ? this.backend.reattach(id, this.cfg.terminal.cols, this.cfg.terminal.rows) : null;
      if (row && h) {
        if (l.analyzeTimer) clearTimeout(l.analyzeTimer);
        if (l.closeTimer) clearTimeout(l.closeTimer);
        l.reader.stop();
        this.live.delete(id);
        this.attachLive(row, h, false);
        this.store.audit('system', 'reattach', id, { code });
        return;
      }
    }
    if (l.analyzeTimer) clearTimeout(l.analyzeTimer);
    if (l.closeTimer) clearTimeout(l.closeTimer);
    this.voice.dropSink(id);
    l.reader.poll();
    l.reader.stop();
    this.history.set(id, l.reader);
    this.live.delete(id);
    for (const a of [...this.approvals.values()]) if (a.agentId === id) { a.resolve(undefined); this.approvals.delete(a.id); }
    const row = this.store.agent(id);
    const expected = l.closing || l.killed;
    this.store.updateAgent(id, { want_open: 0, last_active: Date.now() });
    this.store.audit('system', 'exit', id, { code, expected });
    if (row && !expected) {
      void this.notify(id, { kind: 'problems', title: `${row.name} exited`, body: `Claude stopped (code ${code ?? '?'}).`, tag: `agent-${id}`, url: `/#/agent/${id}` });
      if (!this.muted(id)) this.emit('toast', { level: 'warn', text: `${row.name} exited (code ${code ?? '?'})`, agentId: id });
    }
    this.emit('approvals');
    this.emit('agents');
  }

  close(idOrName: string, how: 'graceful' | 'kill' = 'graceful', actor = 'owner') {
    const row = this.row(idOrName);
    const l = this.live.get(row.id);
    if (!l) return this.view(row);
    this.store.audit(actor, how === 'kill' ? 'kill' : 'close', row.id);
    if (how === 'kill') { l.killed = true; l.handle.kill(); return this.view(row); }
    l.closing = true;
    l.queue = [];
    void (async () => {
      // A dictation still running would take /exit as speech's neighbour: stop it first.
      if (l.screenBusy || l.screen.recording() || l.screen.transcribing()) { l.handle.write('\x1b'); await wait(500); }
      // Whatever is in Claude's box (a voice note's words, a draft) would go out as "<text>/exit". It is mirrored
      // in the composer already, so empty the box rather than send it.
      await this.clearInput(l);
      l.handle.write('/exit');
      await wait(300);
      l.handle.write('\r');
    })();
    // If Claude asks something on the way out (background tasks…), the dialog shows on the phone.
    // If it is still alive after 30 s with no dialog, stop treating it as closing so Kill is offered.
    l.closeTimer = setTimeout(() => { if (this.live.get(row.id) === l && !l.dialog) { l.closing = false; this.emitAgent(row.id); } }, 30000);
    this.emitAgent(row.id);
    return this.view(row);
  }

  /** Viewers report which agent they have on screen; we stay quiet for those. */
  private focused = new Map<string, string>();
  setFocus(clientId: string, agentId: string | null) {
    if (agentId) this.focused.set(clientId, agentId); else this.focused.delete(clientId);
    if (agentId) this.markSeen(agentId);
  }
  private isWatched(agentId: string) { for (const v of this.focused.values()) if (v === agentId) return true; return false; }

  private stats = new Map<string, AgentStats>();
  limits: Limits | null = null;

  /**
   * An agent published a claude.ai artifact from a local file: remember url → file, so CCC can preview it
   * itself (claude.ai pages need the claude.ai login and refuse to be framed). Typed artifacts made without
   * a local page (type_url) have nothing to preview and are skipped.
   */
  private recordArtifact(agentId: string, input: any, response: unknown) {
    const filePath = typeof input?.file_path === 'string' ? input.file_path : null;
    if (!filePath || !/\.(html?|md)$/i.test(filePath) || input?.asset) return;
    const text = typeof response === 'string' ? response : JSON.stringify(response ?? '');
    const url = (typeof input?.url === 'string' && input.url) || /https:\/\/claude\.ai\/(?:code\/)?artifact\/[\w-]+/.exec(text)?.[0];
    if (!url) return;
    const files: Record<string, string> = {};
    if (input?.files && typeof input.files === 'object' && !Array.isArray(input.files)) {
      for (const [k, v] of Object.entries(input.files)) {
        const src = typeof v === 'string' ? v : (v as any)?.from;
        if (typeof src === 'string') files[k] = src;
      }
    }
    const title = (/<title>([^<]{1,120})<\/title>/i.exec(fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8').slice(0, 4000) : '')?.[1] ?? path.basename(filePath)).trim();
    this.store.saveArtifact({ url: url.replace(/[?#].*$/, ''), agent_id: agentId, file_path: filePath, files: JSON.stringify(files), title, updated_at: Date.now() });
    this.emit('artifacts', agentId);
  }

  private limitsFetchedAt = 0;
  /** Ask Claude's account for the current limits (the app calls this when it opens). At most once a minute. */
  async refreshLimits(): Promise<Limits | null> {
    if (Date.now() - this.limitsFetchedAt < 60_000) return this.limits;
    this.limitsFetchedAt = Date.now();
    const lim = await fetchLimits();
    if (lim) this.setLimits(lim);
    return this.limits;
  }

  private setLimits(lim: Limits) {
    this.limits = lim;
    this.store.setSetting('limits', lim);
    // Always tell the app: the "as of" time moved even when the numbers didn't.
    this.emit('limits', lim);
  }

  /** Claude's status line JSON for an agent (see statusline.mjs). */
  statusLine(id: string, d: Record<string, any>) {
    if (!this.store.agent(id)) return;
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    const resets = (v: unknown) => { const n = typeof v === 'string' ? Date.parse(v) : num(v); return n === null || Number.isNaN(n) ? null : n < 1e12 ? n * 1000 : n; };
    const next: AgentStats = {
      model: typeof d?.model?.display_name === 'string' ? d.model.display_name : null,
      modelId: typeof d?.model?.id === 'string' ? d.model.id : null,
      contextPct: num(d?.context_window?.used_percentage),
      contextSize: num(d?.context_window?.context_window_size) ?? num(d?.context_window?.size),
      costUsd: num(d?.cost?.total_cost_usd), at: Date.now(),
    };
    const prev = this.stats.get(id);
    this.stats.set(id, next);
    const rl = d?.rate_limits;
    if (rl && typeof rl === 'object') {
      const win = (w: any) => (w && num(w.used_percentage) !== null ? { pct: num(w.used_percentage)!, resetsAt: resets(w.resets_at ?? w.reset_at ?? w.resets) } : null);
      const lim: Limits = { fiveHour: win(rl.five_hour), week: win(rl.seven_day ?? rl.weekly), at: Date.now() };
      const changed = JSON.stringify([lim.fiveHour, lim.week]) !== JSON.stringify([this.limits?.fiveHour, this.limits?.week]);
      if (changed || !this.limits || Date.now() - this.limits.at > 60_000) this.setLimits(lim);
    }
    if (!prev || prev.contextPct !== next.contextPct || prev.model !== next.model || prev.costUsd !== next.costUsd) {
      this.store.setSetting('agentStats', Object.fromEntries(this.stats));
      this.emitAgent(id);
    }
  }

  notifyPrefs(): NotifyPrefs { return this.store.setting('notify', DEFAULT_NOTIFY); }
  setNotifyPrefs(p: Partial<NotifyPrefs>) {
    const cur = this.notifyPrefs();
    for (const k of ['needs', 'done', 'problems'] as const) if (typeof p[k] === 'boolean') cur[k] = p[k]!;
    this.store.setSetting('notify', cur);
    this.store.audit('owner', 'notify-prefs', null, cur);
    return cur;
  }

  /** Muted agent = `notify` off: no notifications and no toasts from it. */
  private muted(agentId: string) { return !this.store.agent(agentId)?.notify; }

  private async notify(agentId: string, p: PushPayload) {
    const row = this.store.agent(agentId);
    if (!row || !row.notify || this.isWatched(agentId)) return;
    if (p.kind && this.notifyPrefs()[p.kind] === false) return;
    // Plain text, but keep line breaks (the idle summary is a few bullet lines).
    p = { ...p, title: plainText(p.title).slice(0, 120), body: p.body.split('\n').map((l) => plainText(l)).filter(Boolean).join('\n').slice(0, 400) };
    // Also to open pages: browsers without a push service (e.g. Chromium forks such as Comet) can still
    // show it as a system notification while the app is open in a background tab.
    this.emit('notify', p);
    await this.push.send(p);
  }

  /** A problem with the box itself (not one agent), e.g. the direct channel's certificate: same switch as agents'. */
  async notifyBox(p: PushPayload) {
    if (this.notifyPrefs().problems === false) return;
    p = { ...p, kind: 'problems', title: plainText(p.title).slice(0, 120), body: plainText(p.body).slice(0, 400) };
    this.emit('notify', p);
    await this.push.send(p);
  }

  markSeen(idOrName: string) {
    const row = this.row(idOrName);
    this.store.updateAgent(row.id, { seen_at: Date.now() });
    this.emitAgent(row.id);
  }

  /**
   * Change an asleep agent's permission mode or model without waking it (`ccc set`): they apply on its next wake.
   * An awake one is refused: its running session wouldn't follow (use Shift+Tab or /model in it).
   */
  setSettings(idOrName: string, s: { mode?: unknown; model?: unknown }, actor = 'owner'): AgentView {
    const row = this.row(idOrName);
    if (this.live.has(row.id)) throw new HttpError(409, `${row.name} is awake: change it there (Shift+Tab for the mode, /model), or close it first`);
    const patch: Partial<AgentRow> = {};
    if (s.mode !== undefined) {
      const mode = String(s.mode) as PermissionMode;
      if (!PERMISSION_MODES.includes(mode)) throw new HttpError(400, `mode: ${PERMISSION_MODES.join(' | ')}`);
      if (!this.cfg.allowedModes.includes(mode)) throw new HttpError(403, `mode ${mode} is turned off on this host`);
      patch.mode = mode;
    }
    if (s.model !== undefined) {
      const model = s.model === null ? '' : String(s.model).trim();
      if (model && !/^[A-Za-z0-9][A-Za-z0-9._\-\[\]:/]{0,79}$/.test(model)) throw new HttpError(400, 'model: a model name or alias, e.g. sonnet, opus, haiku');
      patch.model = model || null; // '' or null: Claude's default
    }
    if (!Object.keys(patch).length) throw new HttpError(400, 'nothing to change: give a mode and/or a model');
    this.store.updateAgent(row.id, patch);
    this.store.audit(actor, 'settings', row.id, patch);
    this.emitAgent(row.id);
    return this.view(this.store.agent(row.id)!);
  }

  setPrefs(idOrName: string, prefs: { pinned?: boolean; notify?: boolean; label?: string | null }, actor = 'owner') {
    const row = this.row(idOrName);
    const patch: Partial<AgentRow> = {};
    if (prefs.pinned !== undefined) patch.pinned = prefs.pinned ? 1 : 0;
    if (prefs.notify !== undefined) patch.notify = prefs.notify ? 1 : 0;
    if (prefs.label !== undefined) patch.label = prefs.label?.trim().slice(0, 60) || null;
    this.store.updateAgent(row.id, patch);
    this.store.audit(actor, 'prefs', row.id, prefs);
    this.emitAgent(row.id);
  }

  archive(idOrName: string, actor = 'owner') {
    const row = this.row(idOrName);
    if (this.live.has(row.id)) throw new HttpError(409, 'close the agent first');
    this.store.updateAgent(row.id, { archived: 1 });
    this.store.audit(actor, 'archive', row.id);
    this.emit('agents');
  }

  rename(idOrName: string, newName: string, actor = 'owner') {
    const row = this.row(idOrName);
    const name = newName.trim();
    if (!NAME_RE.test(name)) throw new HttpError(400, 'name: letters, digits, . _ - (max 40)');
    const clash = this.store.agentByName(name);
    if (clash && clash.id !== row.id) throw new HttpError(409, `an agent named "${name}" already exists`);
    this.store.updateAgent(row.id, { name });
    this.store.audit(actor, 'rename', row.id, { from: row.name, to: name });
    if (this.live.has(row.id)) void this.typeText(row.id, `/rename ${name}`);
    this.emit('agents');
  }

  // ---------- input ----------

  /** Send a message (or slash command). Opens the agent first if it is closed; queues until Claude is ready. */
  /** `replace`: the text comes from the composer, which mirrors Claude's input box: it replaces the box. */
  send(idOrName: string, text: string, actor = 'owner', replace = false) {
    const row = this.row(idOrName);
    const t = text.replace(/\r\n/g, '\n');
    if (!t.trim()) throw new HttpError(400, 'empty message');
    if (!this.live.has(row.id)) this.open(row.id, actor);
    const l = this.live.get(row.id)!;
    this.store.audit(actor, 'send', row.id, { text: t.slice(0, 500) });
    this.store.updateAgent(row.id, { last_active: Date.now() });
    // @name tags: bring the tagged agents in too, and tell both sides how to reach each other
    // (Claude Code's own SendMessage between sessions; agent names are their session names).
    const tagged = t.startsWith('/') || actor.startsWith('link:') ? [] /* another computer's agent can't tag as the owner */ : this.taggedAgents(t, row.id);
    const out = tagged.length
      ? `${t}\n\n(Also tagged: ${tagged.map((a) => a.name).join(', ')}. They got this message too. Talk to them directly with your SendMessage tool, to: ${tagged.map((a) => `"${a.name}"`).join(' / ')}.)`
      : t;
    // Text Claude put back after an interrupt is in its box: typing now would send it along. Queue instead
    // (also in the moment between the interrupt and the draft showing up).
    if (l.ready && !l.dialog && !l.closing && !l.voiceBusy && (replace || (l.draft === null && !(l.interruptAt && Date.now() - l.interruptAt < 60_000)))) {
      if (replace) { l.draft = null; l.interruptAt = 0; }
      void this.typeText(row.id, out, replace);
    }
    else l.queue.push(out);
    this.emitAgent(row.id);
    for (const a of tagged) {
      this.store.audit(actor, 'tag', a.id, { from: row.name });
      try {
        this.send(a.id, `[Tagged by the owner from agent "${row.name}" (folder ${row.cwd})]\n\n${t}\n\n(Work on this together with "${row.name}": message it with your SendMessage tool, to: "${row.name}". It was told about you too.)`, actor);
      } catch (e: any) { this.emit('toast', { level: 'warn', text: `Could not reach ${a.name}: ${e?.message ?? e}` }); }
    }
  }

  /** Agents named with @name in a message (not the sender, not archived). Case-insensitive, whole names. */
  taggedAgents(text: string, senderId: string): AgentRow[] {
    const names = new Set([...text.matchAll(/(?:^|[\s(,])@([A-Za-z0-9][A-Za-z0-9._-]{0,39})/g)].map((m) => m[1].replace(/[.]+$/, '').toLowerCase()));
    if (!names.size) return [];
    return this.store.agents().filter((a) => a.id !== senderId && !a.archived && names.has(a.name.toLowerCase()));
  }

  /** Texts a "[Pasted text #n]" placeholder may stand for, oldest first. */
  private pasteCandidates(l: Live): string[] {
    // Also the owner's recent prompts from the transcript: ↑ in Claude's box brings back a long one as
    // "[Pasted text #n]", and after a restart CCC no longer remembers what it pasted.
    const prompts = l.reader.items.filter((i) => i.kind === 'user').slice(-20).map((i) => ({ text: (i as { text: string }).text, at: Date.parse(i.ts) || 0 }));
    return [...prompts, ...l.pasted, ...l.reader.recentEnqueued].sort((a, b) => a.at - b.at).map((c) => c.text.trim());
  }

  private async typeText(id: string, text: string, replace = false) {
    const l = this.live.get(id);
    if (!l) return;
    // Notes queued for this agent (a process of its was stopped, or exited) go in front of its next message: never a
    // turn of their own, never a wake. Delivered only once the text is really typed; until then they stay queued.
    const pending = this.store.notes(id, true).filter((n) => !this.notesInFlight.has(n.id));
    const { text: full, used } = withNotesText(text, pending);
    for (const n of used) this.notesInFlight.add(n.id);
    // Our own keystrokes must not come back to the composer as "typed in the box".
    l.syncHold = Date.now() + 60_000;
    const typing = this.typeInto(l, id, full, replace);
    const mine = typing.catch(() => {});
    l.typing = mine;
    let typed = false;
    try { await typing; typed = true; } finally {
      for (const n of used) this.notesInFlight.delete(n.id);
      if (typed && used.length) { this.store.markNotesDelivered(used.map((n) => n.id)); this.emit('notes', id); }
      if (l.typing === mine) l.typing = null;
      l.syncHold = Date.now() + 1500; l.input = '';
      setTimeout(() => this.scheduleAnalyze(id), 1600); // look again once the hold is over, output or not
    }
  }

  private async typeInto(l: Live, id: string, text: string, replace: boolean) {
    // The composer mirrors the box and is what the owner sends: empty the box first, or it would go twice.
    if (replace) await this.clearInput(l);
    // Working from the moment we type, not from when Claude's hook fires, so nobody sees a false "idle".
    l.hookBusy = true;
    l.idleChecks = 0;
    l.turnStart = Date.now();
    l.activity = 'Sending…';
    this.emitAgent(id);
    if (/^\/[\w:-]+(\s.*)?$/.test(text) && !text.includes('\n')) {
      l.handle.write(text);
      await wait(350);
      l.handle.write('\r');
    } else {
      l.pasted = [...l.pasted.slice(-19), { text, at: Date.now() }];
      l.handle.write(`\x1b[200~${text}\x1b[201~`);
      await wait(Math.min(1200, 250 + text.length / 20));
      l.handle.write('\r');
    }
  }

  key(idOrName: string, key: string, actor = 'owner') {
    const row = this.row(idOrName);
    const l = this.live.get(row.id);
    if (!l) throw new HttpError(409, 'agent is not running');
    const seq = KEYS[key];
    if (!seq) throw new HttpError(400, `unknown key ${key}`);
    if (key === 'esc' || key === 'ctrl-c') {
      this.store.audit(actor, `key:${key}`, row.id);
      // An interrupt: the Stop hook won't fire, so watch the screen closely for the turn to end.
      if (l.hookBusy || l.screenBusy) { l.interruptAt = Date.now(); l.idleChecks = 0; }
    }
    l.handle.write(seq);
    this.scheduleAnalyze(row.id);
  }

  /** Empty Claude's input box: Ctrl-U clears back to the start of a line, Backspace joins the line above. */
  private async clearInput(l: Live) {
    for (let i = 0; i < 80 && l.screen.typedText(); i++) {
      l.handle.write('\x15\x7f');
      await wait(40);
    }
  }

  /**
   * What to do with the text Claude put back into its input box after an interrupt:
   * send it as it stands, or clear it (the owner may have copied it into CCC's composer to edit).
   */
  async resolveDraft(idOrName: string, action: 'send' | 'discard', actor = 'owner') {
    const row = this.row(idOrName);
    const l = this.live.get(row.id);
    if (!l) throw new HttpError(409, 'agent is not running');
    if (l.voiceBusy) throw new HttpError(409, 'a voice note is being taken');
    const text = l.screen.inputText() ?? '';
    this.store.audit(actor, `draft:${action}`, row.id, { text: text.slice(0, 500) });
    l.draft = null;
    l.interruptAt = 0;
    if (action === 'send') {
      if (!text) { this.emitAgent(row.id); return; }
      l.hookBusy = true; l.idleChecks = 0; l.turnStart = Date.now(); l.activity = 'Sending…';
      l.handle.write('\r');
    } else await this.clearInput(l);
    this.emitAgent(row.id);
    this.scheduleAnalyze(row.id);
  }

  /**
   * Dictate a whole recording at once (the upload path): the same as a live take that gets all its audio
   * up front. Returns what Claude heard ('' if nothing); nothing is sent.
   */
  async dictate(idOrName: string, pcm: Buffer, actor = 'owner', why?: string): Promise<VoiceResult> {
    const seconds = pcm.length / 2 / RATE;
    if (seconds < 0.3) throw new HttpError(400, 'that recording is empty');
    if (seconds > MAX_VOICE_SECONDS + 5) throw new HttpError(413, `keep voice notes under ${MAX_VOICE_SECONDS / 60} minutes`);
    const take = this.startVoice(idOrName, () => {}, actor);
    take.push(pcm);
    take.end(why ? `${why} (upload)` : 'upload');
    return take.result;
  }

  /**
   * Dictate the agent's kept note again (one Claude didn't write down in time): the same flow as an upload, from the
   * audio CCC kept. Refused when there is none (taken already, or older than KEEP_VOICE_MS).
   */
  retryVoice(idOrName: string, onState: (s: VoiceState) => void, actor = 'owner'): VoiceTake {
    const row = this.row(idOrName);
    // A note cut off by the connection: its words are ready, or will be in a moment.
    const text = () => this.keptVoice.get(row.id)?.text;
    const finishing = this.dropped.get(row.id);
    if (finishing || text()) {
      let gone = false;
      const state = (s: VoiceState) => { if (!gone) try { onState(s); } catch { /* listener gone */ } };
      state({ state: 'transcribing' });
      const result = (async (): Promise<VoiceResult> => {
        await finishing?.catch(() => {});
        const heard = text() ?? '';
        const out: VoiceResult = { heard, submitted: false, held: !!heard, stopped: 'dropped', ...(!heard && this.keptVoice.has(row.id) ? { pending: true } : {}) };
        state({ state: 'done', ...out });
        return out;
      })();
      return { push() {}, end() {}, cancel() { gone = true; }, drop() { gone = true; }, result };
    }
    const k = this.keptVoice.get(row.id);
    if (!k || Date.now() - k.at > KEEP_VOICE_MS) { this.keptVoice.delete(row.id); throw new HttpError(410, 'that note is no longer kept; please say it again'); }
    // Claude may have written it down since: the words are then in its box, and the page's message already has them.
    if (this.live.get(row.id)?.input.trim()) { this.keptVoice.delete(row.id); throw new HttpError(409, 'Claude has written that note down since: the words are in your message'); }
    const take = this.startVoice(row.id, onState, actor, { retry: true });
    take.push(k.pcm);
    take.end('retry');
    return take;
  }

  /**
   * A live voice note with Claude's own /voice in hold-to-talk mode (autoSubmit off). Audio can be pushed while
   * Claude is still getting ready: it is buffered, then streamed into the agent's virtual mic in real time while
   * CCC holds Space (a key repeat every HOLD_REPEAT_MS, as a held key would). Letting go makes Claude write the
   * words into its input box and nothing is sent: CCC takes them out of the box and hands them back to the page,
   * which puts them in the composer at the owner's cursor (and sends only if the owner tapped Send).
   * Busy or not makes no difference: Claude's input box takes dictation mid-turn too.
   * `onState` reports preparing → listening → transcribing → done (heard, never submitted) | error.
   */
  startVoice(idOrName: string, onState: (s: VoiceState) => void, actor = 'owner', opts: { retry?: boolean } = {}): VoiceTake {
    if (!this.voice.available) throw new HttpError(501, this.voice.reason ?? 'voice is not available');
    // Signed out, Claude ignores the held key: say so before anything is said, not after.
    if (this.signinWatch.onFile().state === 'out') { this.checkSignin(); throw new HttpError(409, SIGNED_OUT); }
    const row = this.row(idOrName);
    if (!this.live.has(row.id)) this.open(row.id, actor);
    const l = this.live.get(row.id)!;
    if (l.voiceBusy) throw new HttpError(409, 'already taking a voice note for this agent');
    // Agents started before hold-to-talk run Claude's tap mode, which sends what it hears: no notes there.
    if (!this.holdMode(row.id, l)) throw new HttpError(409, `${row.name} was started before this CCC update: put it to sleep and wake it, then talk`);
    l.voiceBusy = true;

    const pending: Buffer[] = [];
    // All of the note's audio, kept until Claude has written it down: a note Claude hasn't transcribed in time can be
    // tried again (retryVoice) instead of being lost. voicedMs: how much of it had sound (not silence).
    const kept: Buffer[] = [];
    let bytes = 0, ended = false, cancelled = false, capped = false, dropped = false, voicedMs = 0;
    let why = '';
    const startedAt = Date.now();
    let lastPush = startedAt, maxGap = 0;
    let line: ReturnType<VoiceRig['stream']> | null = null;
    let wake: (() => void) | null = null;
    const poke = () => { wake?.(); wake = null; };
    const take: VoiceTake = {
      push: (pcm) => {
        if (ended || cancelled || !pcm.length) return;
        maxGap = Math.max(maxGap, Date.now() - lastPush);
        lastPush = Date.now();
        // Up to the limit; the rest is dropped and the note ends there (its words are kept, not sent).
        const room = MAX_VOICE_SECONDS * RATE * 2 - bytes;
        if (room <= 0) { capped = true; take.end('cap'); return; }
        if (pcm.length > room) pcm = pcm.subarray(0, room - (room % 2));
        bytes += pcm.length;
        kept.push(pcm);
        voicedMs += voiced(pcm);
        if (line) line.write(pcm); else pending.push(pcm);
        if (pcm.length === room) { capped = true; take.end('cap'); }
      },
      end: (w) => { if (!ended) why = w || 'stop'; ended = true; poke(); },
      cancel: () => { cancelled = true; poke(); },
      drop: () => {
        if (ended || cancelled) return;
        if (voicedMs < VOICED_MIN_MS) { take.cancel(); return; }
        dropped = true;
        const p = take.result;
        this.dropped.set(row.id, p);
        const over = () => { if (this.dropped.get(row.id) === p) this.dropped.delete(row.id); };
        p.then(over, over);
        take.end('dropped');
      },
      result: null as unknown as Promise<VoiceResult>,
    };

    // The input box must be there (it is during a turn too); no menu open; not closing.
    const inputOk = () => l.ready && !l.dialog && !l.closing;
    let recording = false;
    let holding: (() => void) | null = null;
    const letGo = () => { if (holding) { holding(); holding = null; } };
    const until = async (ok: () => boolean, ms: number) => {
      const end = Date.now() + ms;
      while (!ok()) {
        if (this.live.get(row.id) !== l) throw new HttpError(409, 'the agent stopped');
        if (recording && l.screen.micLost()) { this.voice.stopDaemon(); throw new HttpError(502, 'Claude lost the microphone; try again'); }
        if (Date.now() > end) return false;
        await wait(120);
      }
      return true;
    };
    const setActivity = (a: string | null) => { l.activity = a; this.emitAgent(row.id); };
    const state = (s: VoiceState) => { try { onState(s); } catch { /* listener gone */ } };

    take.result = (async () => {
      try {
        state({ state: 'preparing' });
        // Only waking from sleep (or an open menu) waits; a working agent takes dictation straight away.
        if (!(await until(() => inputOk() || cancelled, 90_000))) throw new HttpError(409, l.dialog ? 'answer the open question first' : 'Claude is not ready for input');
        if (cancelled) { state({ state: 'done', heard: '', submitted: false }); return { heard: '', submitted: false }; }
        // A message still being typed into the box (pasted, its Enter not yet pressed: ~1 s): let it go first.
        // Clearing the box under it lost the message, and its late Enter landed in the middle of the note (#26 V8).
        if (l.typing) { await l.typing; await wait(300); }
        // While a turn runs, its own activity line stays; ours only shows on an idle agent.
        const mine = !l.hookBusy && !l.screenBusy;
        const setOwn = (a: string | null) => { if (mine) setActivity(a); };
        await this.voice.ensureSink(row.id);
        // Text in Claude's box (put back after Esc, typed in the Terminal) is mirrored in the composer, which
        // keeps it: empty the box so the words Claude writes are only this note's.
        l.syncHold = Date.now() + VOICE_SPAN_MS;
        await this.clearInput(l);
        l.handle.write('\x15');
        l.draft = null; l.interruptAt = 0;
        await wait(200);
        const baseline = l.screen.dictationText(); // a greyed suggestion is not speech
        // Hold Space: the first press starts recording, the repeats keep it going (Claude lets go ~200 ms after
        // the last one). The extra spaces are Claude's key repeat, which it strips itself.
        const hold = () => {
          l.handle.write(' ');
          const held = this.backend.holdKey?.(row.id, ' ', HOLD_REPEAT_MS, VOICE_SPAN_MS);
          const tick = setInterval(() => {
            if (this.live.get(row.id) !== l) return;
            // A menu or question opened: Space would answer it. Let go; the note ends with what was said.
            if (l.dialog) { letGo(); if (!ended) { why = 'dialog'; ended = true; poke(); } return; }
            if (!held) l.handle.write(' ');
          }, HOLD_REPEAT_MS);
          holding = () => { clearInterval(tick); held?.(); };
        };
        // Claude may miss the first press (busy redrawing, just woken): let go, empty the box and press again. The
        // page goes on recording meanwhile, and its audio waits in `pending`.
        let up = false;
        for (let i = 0; i < START_TRIES && !up && !cancelled; i++) {
          if (i) { await wait(300); l.handle.write('\x15'); await wait(200); if (l.dialog) break; }
          hold();
          up = await until(() => l.screen.recording() || cancelled || !!l.dialog, 4000) && l.screen.recording();
          if (!up) { letGo(); console.log(`[voice] ${row.name}: Claude did not start recording (try ${i + 1})`); }
        }
        if (cancelled) throw new HttpError(499, 'cancelled');
        if (!up) {
          l.handle.write('\x15');
          // What was said is kept, like a note not written down in time: the page offers Retry.
          if (!opts.retry && voicedMs >= VOICED_MIN_MS) {
            const at = Date.now();
            this.keptVoice.set(row.id, { pcm: Buffer.concat(kept), at });
            setTimeout(() => { if (this.keptVoice.get(row.id)?.at === at) this.keptVoice.delete(row.id); }, KEEP_VOICE_MS).unref();
            const out: VoiceResult = { heard: '', submitted: false, held: false, stopped: 'nostart', pending: true };
            state({ state: 'done', ...out });
            return out;
          }
          throw new HttpError(502, this.signin.state === 'out' ? SIGNED_OUT : 'Claude did not start listening. Try again; if it keeps happening, check Terminal');
        }
        recording = true;
        // Claude shows "listening…" before its recorder runs (it sets the state, then starts SoX), and audio played
        // into the mic before that is lost: the note's first words. Hold the audio back until the recorder reads it.
        const asked = Date.now();
        const capture = await until(() => this.voice.capturing(row.id), 5000);
        console.log(`[voice] ${row.name}: recorder ${capture ? `up ${Date.now() - asked} ms after "listening…"` : 'not seen within 5 s (going on)'}`);
        const listeningAt = Date.now();
        setOwn('Listening…');
        state({ state: 'listening' });
        line = this.voice.stream(row.id);
        line.write(silence(0.3));
        for (const b of pending.splice(0)) line.write(b);
        // Claude may end the dictation itself (lost its connection or the prompt): then so does the note.
        let gone = 0;
        while (!ended && !cancelled) {
          await new Promise<void>((r) => { wake = r; setTimeout(r, 1000); });
          gone = l.screen.recording() ? 0 : gone + 1;
          if (gone >= 2 && !ended) { why = 'claude'; ended = true; }
          if (!ended && Date.now() - lastPush > VOICE_GONE_MS) take.drop();
        }
        if (cancelled) throw new HttpError(499, 'cancelled');
        const endedAt = Date.now(), behind = line.waitingMs();
        line.write(silence(0.6));
        await line.end();
        console.log(`[voice] ${row.name}: ready after ${listeningAt - startedAt} ms; ${Math.round(behind / 100) / 10} s still to play at the end, played in ${Math.round((Date.now() - endedAt) / 100) / 10} s; ${Math.round(line.skippedMs() / 100) / 10} s of pauses skipped, longest wait for audio ${Math.round(maxGap / 100) / 10} s`);
        line = null;
        if (bytes / 2 / RATE < 0.3) throw new HttpError(400, 'that recording is empty');
        const secs = Math.round((bytes / 2 / RATE) * 10) / 10;
        this.store.audit(actor, 'voice', row.id, { seconds: secs, stopped: why });
        console.log(`[voice] ${row.name}: ${secs} s, stopped by ${why}`);
        // Let go of the key: Claude finishes the recording and writes the words into its box, unsent.
        letGo();
        recording = false;
        setOwn('Transcribing…');
        state({ state: 'transcribing' });
        await wait(400);
        // Claude has finished when its voice state is gone (it draws that state in one of two places: see
        // Screen.recording/transcribing). Only then are the words in the box; reading earlier gets nothing, or the
        // interim words. (Its recorder is no signal here: SoX exits ~1.5 s after the words are in.)
        const drawn = new Set<string>();
        const finished = () => { const at = l.screen.voiceDrawnAt(); if (at) drawn.add(at); return !l.screen.recording() && !l.screen.transcribing(); };
        const letGoAt = Date.now();
        await until(finished, 30_000);
        console.log(`[voice] ${row.name}: Claude done ${Date.now() - letGoAt} ms after letting go (its state drawn ${[...drawn].join(' + ') || 'nowhere seen'})`);
        // Then the box must stop changing for half a second.
        const settle = async (ms: number) => {
          let last = l.screen.dictationText(), since = Date.now();
          await until(() => {
            const t = l.screen.dictationText();
            if (t !== last || !finished()) { last = t; since = Date.now(); }
            return Date.now() - since >= 500;
          }, ms);
        };
        await settle(4000);
        // The box shows ~15 rows and wraps lines: take the exact text through Ctrl-G when the agent can.
        // (A box taller than that has no ❯ row on screen, so ask even when the screen shows nothing.)
        const read = async () => {
          if (testBlind()) return { heard: '', how: 'nothing (test hook: read blanked)' };
          const shown = l.screen.dictationText();
          const got = await this.grabInput(row.id, l);
          const text = (got ?? shown.replace(/\n/g, ' ')).trim();
          return { heard: text && text !== baseline ? text : '', how: got !== null ? 'Ctrl-G' : 'the screen' };
        };
        let { heard, how } = await read();
        const hadSound = voicedMs >= VOICED_MIN_MS;
        // Nothing, though the note had sound: Claude may still be writing it down. Never call that empty: wait for the
        // words (up to TRANSCRIBE_GRACE_MS more) and read again.
        if (!heard && hadSound) {
          console.log(`[voice] ${row.name}: empty read after ${voicedMs} ms of sound; waiting for Claude's words`);
          // Read again each time the box shows words (what shows may be interim words not yet in the box itself).
          const deadline = Date.now() + TRANSCRIBE_GRACE_MS;
          while (!heard && Date.now() < deadline) {
            const shows = () => { const t = l.screen.dictationText(); return finished() && t !== '' && t !== baseline; };
            if (!(await until(shows, deadline - Date.now()))) break;
            await settle(4000);
            ({ heard, how } = await read());
            if (!heard) await wait(1000);
          }
        }
        const pendingNote = !heard && hadSound;
        console.log(`[voice] ${row.name}: ${heard.length} chars, read with ${how}${pendingNote ? ' (no words yet: kept for a retry)' : ''}`);
        if ((pendingNote || (dropped && heard)) && !opts.retry) {
          const at = Date.now();
          this.keptVoice.set(row.id, heard ? { pcm: Buffer.alloc(0), at, text: heard } : { pcm: Buffer.concat(kept), at });
          setTimeout(() => { if (this.keptVoice.get(row.id)?.at === at) this.keptVoice.delete(row.id); }, KEEP_VOICE_MS).unref();
        }
        // A new note that worked replaces a kept one (the page dropped its Retry). A retry never discards the audio:
        // if its result doesn't reach the page, the note can still be tried again until it expires.
        else if (heard && !opts.retry) this.keptVoice.delete(row.id);
        // Empty the box (a box taller than the screen shows no ❯ row: typedText() is null then, not '').
        for (let i = 0; i < 40 && l.screen.typedText() !== ''; i++) { l.handle.write('\x15\x7f'); await wait(60); }
        setOwn(null);
        const out: VoiceResult = { heard, submitted: false, held: !!heard, stopped: why, ...(capped ? { capped: true } : {}), ...(pendingNote ? { pending: true } : {}) };
        state({ state: 'done', ...out });
        return out;
      } catch (e: any) {
        letGo();
        line?.kill(); line = null;
        // Esc abandons a recording.
        if (recording) { l.handle.write('\x1b'); await wait(800); l.handle.write('\x15'); }
        if (l.activity === 'Listening…' || l.activity === 'Transcribing…') setActivity(null);
        if (e instanceof HttpError && e.status === 499) { state({ state: 'done', heard: '', submitted: false }); return { heard: '', submitted: false }; }
        state({ state: 'error', error: e?.message ?? String(e) });
        throw e;
      } finally {
        letGo();
        l.voiceBusy = false;
        l.syncHold = 0; // the box is ours again: mirror it on the next look (scheduled just below)
        this.scheduleAnalyze(row.id);
      }
    })();
    take.result.catch(() => { /* reported through onState; callers that await it get the error */ });
    return take;
  }

  /** Raw terminal input from the live terminal view. */
  input(id: string, data: string) { this.live.get(id)?.handle.write(data); }

  resize(id: string, cols: number, rows: number) {
    const l = this.live.get(id);
    if (!l || cols < 20 || rows < 5 || cols > 400 || rows > 200) return;
    l.handle.resize(cols, rows);
    l.screen.resize(cols, rows);
  }

  /** Pick an option in the menu Claude is showing (mirrors arrow keys + Enter / Space). */
  async choose(idOrName: string, dialogKey: string, index: number, action: 'select' | 'toggle' | 'submit' | 'cancel' = 'select', actor = 'owner', label?: string) {
    const row = this.row(idOrName);
    const l = this.live.get(row.id);
    // Use what is on screen right now (l.dialog may be held back from the UI for a moment).
    const d = l ? l.screen.dialog() : null;
    if (!l || !d) throw new HttpError(409, 'no question is open');
    if (d.key !== dialogKey) throw new HttpError(409, 'the question changed, look again');
    // One answer per menu: a second tap (or the owner racing the auto-trust) must not send more keys.
    if (l.answering === dialogKey) throw new HttpError(409, 'already answered');
    if (label !== undefined && action !== 'cancel' && action !== 'submit' && d.options[index]?.label !== label) {
      throw new HttpError(409, 'the options changed, look again');
    }
    l.answering = dialogKey;
    try { await this.answer(l, d, dialogKey, index, action); }
    finally { setTimeout(() => { if (l.answering === dialogKey) l.answering = null; }, action === 'toggle' ? 0 : 1500); }
    this.store.audit(actor, 'choose', row.id, { title: d.title, option: d.options[index]?.label, action });
  }

  private async answer(l: Live, d: Dialog, dialogKey: string, index: number, action: 'select' | 'toggle' | 'submit' | 'cancel') {
    // A menu that has only just been drawn may not be taking keys yet: give it a moment.
    const age = Date.now() - l.dialogAt;
    if (age < 700) await wait(700 - age);
    if (action === 'cancel') { l.handle.write('\x1b'); return; }
    if (action === 'submit') { l.handle.write('\r'); return; }
    if (index < 0 || index >= d.options.length) throw new HttpError(400, 'bad option');
    // An answer that is a key chord, not a menu row (Claude's "ctrl+x a to always deliver" on a held message).
    const keys = d.options[index].keys;
    if (keys) { for (const k of keys) { l.handle.write(k); await wait(120); } return; }
    // Move the cursor, then confirm on screen that it really moved before pressing Enter/Space:
    // a lost arrow key would otherwise pick the wrong option ("No, exit" on the trust prompt).
    for (let attempt = 0; ; attempt++) {
      const now = l.screen.dialog();
      if (!now || now.key !== dialogKey) throw new HttpError(409, 'the question changed, look again');
      const delta = index - now.cursor;
      if (delta === 0) break;
      if (attempt >= 4) throw new HttpError(409, 'could not move the cursor; use the terminal');
      l.handle.write((delta > 0 ? KEYS.down : KEYS.up).repeat(Math.abs(delta)));
      await wait(300);
    }
    l.handle.write(action === 'toggle' ? ' ' : '\r');
  }

  /** Plain text of the visible screen (debugging and a text fallback for unknown menus). */
  screenText(idOrName: string): string[] {
    const row = this.row(idOrName);
    return this.live.get(row.id)?.screen.lines() ?? [];
  }

  /** Links in the agent's terminal, history included, whole even when Claude wrapped them; newest first. */
  links(idOrName: string): string[] {
    const row = this.row(idOrName);
    const h = this.backend.history?.(row.id);
    const lines = h ? h.text.split('\n').map((text) => ({ text })) : this.screenText(row.id).map((text) => ({ text }));
    return uniqueLinks(findLinks(lines, h?.cols ?? this.live.get(row.id)?.screen.cols ?? 120));
  }

  terminalSnapshot(id: string) {
    const l = this.live.get(id);
    return l ? { data: l.screen.snapshot(), cols: l.screen.cols, rows: l.screen.rows } : null;
  }

  /** Chat history; reads the transcript of closed agents on demand. */
  chat(idOrName: string): ChatItem[] {
    const row = this.row(idOrName);
    const l = this.live.get(row.id);
    if (l) { l.reader.poll(); return l.reader.items; }
    let r = this.history.get(row.id);
    if (!r) { r = new TranscriptReader(row.session_id, () => {}); this.history.set(row.id, r); }
    r.poll();
    return r.items;
  }

  /** What a page that last saw `since` (in `epoch`) is missing from this agent's chat. */
  chatSince(idOrName: string, since: number, epoch: string | null, limit?: number): ChatSince {
    return this.reader(idOrName).since(since, epoch, limit);
  }

  /** Older chat items, before the item `before` (#27: the page asks when the owner scrolls up). */
  chatOlder(idOrName: string, before: string, limit: number) {
    return this.reader(idOrName).older(before, limit);
  }

  private reader(idOrName: string): TranscriptReader {
    const row = this.row(idOrName);
    this.chat(row.id);
    return this.live.get(row.id)?.reader ?? this.history.get(row.id)!;
  }

  /** Is this final reply text (Stop's last_assistant_message) in the chat yet? */
  private replyIn(l: Live, text: string): boolean {
    for (let i = l.reader.items.length - 1; i >= 0 && i >= l.reader.items.length - 30; i--) {
      const it = l.reader.items[i];
      if (it.kind === 'assistant') { const t = it.text.trim(); return t === text || text.endsWith(t) || t.endsWith(text); }
      if (it.kind === 'user') return false;
    }
    return false;
  }

  private onChat(id: string, added: ChatItem[], updated: ChatItem[], delta: ChatDelta) {
    // One failed write (the database busy past its timeout, say) must not take the daemon and every agent down.
    try { this.chatArrived(id, added, delta); } catch (e: any) { console.error(`[ccc] chat update for ${id} failed:`, e?.message ?? e); }
  }
  private chatArrived(id: string, added: ChatItem[], delta: ChatDelta) {
    const lw = this.live.get(id);
    if (lw?.replyWait && this.replyIn(lw, lw.replyWait.text)) { clearTimeout(lw.replyWait.timer); lw.replyWait = null; }
    const last = [...added].reverse().find((i) => i.kind === 'assistant');
    if (last && last.kind === 'assistant') {
      // Use the record's own time: re-reading history on wake must not mark old replies unread.
      const at = Date.parse(last.ts) || 0;
      const row = this.store.agent(id);
      if (row && at >= row.last_reply_at) this.store.updateAgent(id, { last_text: last.text.slice(0, 400), last_reply_at: at });
    }
    this.emit('chat', id, delta);
    if (last) this.emitAgent(id);
    const row = this.store.agent(id);
    // Blocks show inline, as a toast, and as a push when nobody is looking. Skip history replays on wake.
    for (const n of added) {
      if (n.kind !== 'notice' || n.level !== 'block' || n.declined || !row) continue; // declined: the owner stopped or refused it themselves
      if (Date.now() - (Date.parse(n.ts) || 0) > 60_000) continue;
      if (!this.muted(id)) this.emit('toast', { level: 'warn', text: plainText(`${row.name}: ${n.text}`).slice(0, 160), agentId: id });
      void this.notify(id, { kind: 'problems', title: `${row.name}: blocked`, body: n.text.slice(0, 180), tag: `agent-${id}`, url: `/#/agent/${id}` });
    }
  }

  // ---------- screen analysis ----------

  private scheduleAnalyze(id: string) {
    const l = this.live.get(id);
    if (!l || l.analyzeTimer) return;
    l.analyzeTimer = setTimeout(() => { l.analyzeTimer = null; this.analyze(id); }, 200);
  }

  private analyze(id: string) {
    const l = this.live.get(id);
    const row = this.store.agent(id);
    if (!l || !row) return;
    const lines = l.screen.lines();
    const before = `${this.status(id)}|${l.dialog?.key}|${l.footer.join('/')}|${l.draft}|${l.input}`;
    const seen = l.screen.dialog(lines);
    if (seen && seen.key !== l.dialogKey) { l.dialogKey = seen.key; l.dialogAt = Date.now(); }
    if (!seen) l.dialogKey = null;
    // A menu drawn mid-turn is usually a permission prompt whose PermissionRequest hook is a moment behind:
    // hold it back briefly so the structured approval card claims it. If no hook comes, the menu shows anyway.
    const young = seen && l.hookBusy && Date.now() - l.dialogAt < 1500;
    const dialog = young ? null : seen;
    if (young) setTimeout(() => this.scheduleAnalyze(id), 1600);
    l.dialog = dialog;
    l.ready = l.screen.ready(lines);
    l.screenBusy = l.screen.busy(lines);
    l.footer = l.screen.footer(lines);
    if (l.ready) l.everReady = true;
    // Interrupts (Esc) don't fire Stop: if the screen is calm for a while, the turn is over.
    // Right after an interrupt from CCC we know why it went calm, so a short look is enough.
    const interrupted = l.interruptAt > 0 && Date.now() - l.interruptAt < 60_000;
    // Recording mid-turn hides "esc to interrupt" too: that is not the turn ending.
    if (l.hookBusy && l.ready && !l.screenBusy && !l.voiceBusy) {
      if (++l.idleChecks >= (interrupted ? 2 : 8)) { l.hookBusy = false; l.idleChecks = 0; l.activity = null; }
    } else l.idleChecks = 0;
    // After an interrupt Claude puts its queued prompts back into the input box. Never let them vanish
    // silently: show them as a draft (send / edit / discard), and don't type queued text on top of them.
    if (!l.hookBusy && !l.screenBusy && l.ready && !l.voiceBusy && (interrupted || l.draft !== null)) {
      const t = l.screen.recording(lines) || l.screen.transcribing(lines) ? '' : (l.screen.inputText(lines) ?? '');
      l.draft = t ? expandPastes(t, this.pasteCandidates(l)).slice(0, 20000) : null;
      if (!t) l.interruptAt = 0;
    }
    // Mirror Claude's input box for the composer: only the box (not the spinner or reply above it), only
    // real text (not the dim suggestion), never while dictation or CCC's own typing is in it.
    if (l.ready && !l.dialog && !l.voiceBusy && Date.now() > l.syncHold && !l.screen.recording(lines) && !l.screen.transcribing(lines)) {
      const box = l.screen.typedText(lines);
      if (box !== null) l.input = box ? expandPastes(box, this.pasteCandidates(l)).slice(0, 20000) : '';
    }

    if (dialog && l.autoTrust && isTrustPrompt(dialog)) {
      const yes = dialog.options.findIndex((o) => /^yes,? i trust/i.test(o.label));
      if (yes >= 0) { l.autoTrust = false; void this.choose(id, dialog.key, yes, 'select', 'system').catch((e) => console.warn('[ccc] auto-trust failed:', e.message)); }
    }
    const quiet = Date.now() - l.lastOutputAt > 600;
    if (l.queue.length && !quiet) setTimeout(() => this.scheduleAnalyze(id), 700);
    if (l.ready && quiet && !l.dialog && !l.closing && !l.voiceBusy && l.draft === null && !interrupted && l.queue.length && !l.screen.recording(lines) && !l.screen.transcribing(lines)) {
      const next = l.queue.shift()!;
      void this.typeText(id, next);
    }
    const st = this.status(id);
    if (st === 'needs-you' && l.needsSince === null) {
      l.needsSince = Date.now();
      if (dialog && !this.hasApproval(id)) {
        const keyNow = dialog.key;
        // Only notify for questions that stay up (not the flash of a menu being answered).
        setTimeout(() => {
          if (this.live.get(id)?.dialog?.key !== keyNow) return;
          void this.notify(id, {
            kind: 'needs', title: `${row.name} asks: ${dialog.title}`.slice(0, 120), body: dialog.options.map((o) => o.label).join(' · ').slice(0, 180),
            tag: `agent-${id}`, url: `/#/agent/${id}`, urgent: true, agentId: id, dialogKey: keyNow,
            choices: dialog.multi ? undefined : dialog.options.slice(0, 2).map((o) => ({ index: o.index, label: o.label.slice(0, 24) })),
          });
        }, 2500);
      }
    } else if (st !== 'needs-you') l.needsSince = null;
    const after = `${st}|${l.dialog?.key}|${l.footer.join('/')}|${l.draft}|${l.input}`;
    if (after !== before) this.emitAgent(id);
    // Keep checking while something is pending, even with no output.
    if (l.hookBusy || l.queue.length || l.closing || (l.interruptAt && !l.draft)) setTimeout(() => this.scheduleAnalyze(id), 400);
  }

  // ---------- hooks ----------

  async hook(id: string, p: Record<string, any>, signal: AbortSignal): Promise<object | undefined> {
    const l = this.live.get(id);
    const row = this.store.agent(id);
    if (!row) return undefined;
    const ev = p.hook_event_name as string;
    this.store.updateAgent(id, { last_active: Date.now() });
    // Every hook is a sign the transcript just moved: read it now (and start watching it once it exists).
    l?.reader.kick();
    switch (ev) {
      case 'UserPromptSubmit': {
        // Another agent's message or a task notification fires this hook too. It is not the owner's prompt (#24).
        // (Dictation never fires it: hold-to-talk with autoSubmit off leaves the words in the box, #19.)
        const notOwners = NOT_OWNERS_RE.test(String(p.prompt ?? ''));
        if (l && !notOwners) { l.submits++; l.lastPrompt = String(p.prompt ?? ''); }
        // A prompt queued or handed to a running turn fires this too: that turn's clock keeps running.
        if (l) { if (!l.hookBusy || !l.turnStart) l.turnStart = Date.now(); l.hookBusy = true; l.activity = 'Thinking…'; }
        break;
      }
      case 'PreToolUse':
        if (l) { l.hookBusy = true; l.activity = `${p.tool_name} ${summarizeTool(p.tool_name, p.tool_input)}`.slice(0, 200); l.doing = { of: l.activity, text: describeTool(p.tool_name, p.tool_input) }; }
        break;
      case 'PostToolUse': case 'PostToolUseFailure':
        if (l) l.hookBusy = true;
        if (ev === 'PostToolUse' && p.tool_name === 'Artifact') this.recordArtifact(id, p.tool_input, p.tool_response);
        break;
      case 'SubagentStart':
        if (l && p.agent_id) l.subagents.set(p.agent_id, { id: p.agent_id, type: p.agent_type ?? 'agent', startedAt: Date.now() });
        break;
      case 'SubagentStop':
        if (l && p.agent_id) l.subagents.delete(p.agent_id);
        break;
      case 'Stop': case 'StopFailure': {
        if (l) { l.hookBusy = false; l.activity = null; }
        // Claude can fire Stop a moment before it writes the reply to the transcript. Idle waits for the reply
        // (inotify brings it within milliseconds), at most 2 s, so a page never shows Idle above an older chat.
        const final = (p.last_assistant_message as string | undefined)?.trim();
        if (l && final && !this.replyIn(l, final)) {
          if (l.replyWait) clearTimeout(l.replyWait.timer);
          l.replyWait = { text: final, timer: setTimeout(() => { if (l.replyWait?.text === final) { l.replyWait = null; this.emitAgent(id); } }, 2000) };
        }
        const took = l?.turnStart ? Date.now() - l.turnStart : 0;
        if (l) l.turnStart = null;
        const text = (p.last_assistant_message as string | undefined)?.trim();
        if (text) this.store.updateAgent(id, { last_text: text.slice(0, 400), last_reply_at: Date.now() });
        if (ev === 'StopFailure') this.signinWatch.failed(`${p.error ?? ''} ${p.error_details ?? ''} ${text ?? ''}`); else this.signinWatch.worked();
        this.checkSignin();
        if (ev === 'StopFailure') void this.notify(id, { kind: 'problems', title: `${row.name}: error`, body: String(p.error ?? 'The turn failed').slice(0, 180), tag: `agent-${id}`, url: `/#/agent/${id}`, urgent: true });
        else if (took > 10000) void this.notify(id, { kind: 'done', title: `${row.name} is idle · done in ${fmtDuration(took)}`, body: summaryPoints(text ?? '') || 'Finished.', tag: `agent-${id}`, url: `/#/agent/${id}` });
        break;
      }
      case 'Notification':
        if (p.notification_type === 'idle_prompt' || p.notification_type === 'permission_prompt') break; // covered by Stop / PermissionRequest
        if (/elicitation|needs_input/.test(p.notification_type ?? '')) void this.notify(id, { kind: 'needs', title: `${row.name} needs you`, body: String(p.message ?? '').slice(0, 180), tag: `agent-${id}`, url: `/#/agent/${id}`, urgent: true });
        break;
      case 'PermissionRequest':
        return this.permission(row, p, signal);
      case 'PermissionDenied': {
        const text = `Denied: ${p.tool_name ?? 'tool'} ${summarizeTool(p.tool_name, p.tool_input)}`.slice(0, 200);
        if (!this.muted(id)) this.emit('toast', { level: 'warn', text: `${row.name}: ${text}`, agentId: id });
        void this.notify(id, { kind: 'problems', title: `${row.name}: denied`, body: String(p.reason ?? text).slice(0, 180), tag: `agent-${id}`, url: `/#/agent/${id}` });
        break;
      }
    }
    this.scheduleAnalyze(id);
    this.emitAgent(id);
    return undefined;
  }

  private permission(row: AgentRow, p: Record<string, any>, signal: AbortSignal): Promise<object | undefined> {
    const suggestions: unknown[] = Array.isArray(p.permission_suggestions) ? p.permission_suggestions : [];
    // Never offer a mode switch as "Always" (that's a bigger decision); keep rule and directory grants.
    const keep = suggestions.filter((s: any) => s?.type === 'addRules' || s?.type === 'addDirectories');
    const risk = riskTags(p.tool_name, p.tool_input);
    const danger = isDangerous(risk);
    const alwaysLabel = keep.map(describeSuggestion).join('; ');
    return new Promise((resolve) => {
      const a: Approval = {
        id: crypto.randomBytes(6).toString('hex'), agentId: row.id, agentName: row.name, tool: p.tool_name,
        summary: summarizeTool(p.tool_name, p.tool_input), input: p.tool_input, canAlways: keep.length > 0 && !danger, alwaysLabel,
        risk, quickAllow: !danger, createdAt: Date.now(), suggestions: keep, resolve: () => {},
      };
      let done = false;
      const finish = (out: object | undefined) => {
        if (done) return; done = true;
        clearTimeout(timer);
        this.approvals.delete(a.id);
        resolve(out);
        this.emit('approvals');
        this.emitAgent(row.id);
      };
      a.resolve = finish;
      // Nobody answered in time. Away mode on: deny, telling the agent to carry on without you (never an allow).
      // Off: return no decision, so the normal terminal prompt stays and nothing is auto-approved. The away wait is
      // capped by approvalTimeoutSec, since the hook itself gives up 30 s after that.
      const awayMs = this.cfg.awayAfterMin > 0 ? Math.min(this.cfg.awayAfterMin * 60_000, this.cfg.approvalTimeoutSec * 1000) : 0;
      const timer = setTimeout(() => {
        if (!awayMs) return finish(undefined);
        const min = Math.max(1, Math.round(awayMs / 60_000));
        this.store.audit('away', 'approval:away-deny', a.agentId, { tool: a.tool, summary: a.summary, awayAfterMin: min });
        if (!this.muted(row.id)) this.emit('toast', { level: 'info', text: `${row.name}: denied ${a.tool} (away ${min} min)`.slice(0, 200), agentId: row.id });
        const lv = this.live.get(row.id);
        if (lv) lv.activity = null;
        finish({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'deny', message: awayMessage(min) } } });
      }, awayMs || this.cfg.approvalTimeoutSec * 1000);
      // Answered in the terminal (Claude cancels the hook request).
      signal.addEventListener('abort', () => finish(undefined));
      this.approvals.set(a.id, a);
      const l = this.live.get(row.id);
      if (l) { l.hookBusy = true; l.activity = `Waiting: ${a.tool} ${a.summary}`.slice(0, 200); }
      this.emit('approvals');
      this.emitAgent(row.id);
      void this.notify(row.id, approvalNotice(row.name, row.id, a, risk));
    });
  }

  decide(approvalId: string, decision: 'allow' | 'always' | 'deny', message?: string, interrupt = false, actor = 'owner', answers?: Record<string, string>) {
    const a = this.approvals.get(approvalId);
    if (!a) throw new HttpError(410, 'this request was already answered or expired');
    this.store.audit(actor, `approval:${decision}`, a.agentId, { tool: a.tool, summary: a.summary, message, answers });
    let d: Record<string, unknown>;
    if (decision === 'deny') d = { behavior: 'deny', message: message?.trim() || 'Denied from CCC.', ...(interrupt ? { interrupt: true } : {}) };
    else if (a.tool === 'AskUserQuestion') {
      // Claude's question form, answered from the phone: the answers go back as the tool's input
      // ({question text: chosen label(s), comma-separated for multi-select, or free text}).
      const qs = ((a.input as { questions?: { question: string }[] })?.questions ?? []);
      const clean: Record<string, string> = {};
      for (const q of qs) { const v = answers?.[q.question]; if (typeof v === 'string' && v.trim()) clean[q.question] = v.trim().slice(0, 2000); }
      if (!Object.keys(clean).length) throw new HttpError(400, 'answers required: {"<question>": "<choice>"}');
      d = { behavior: 'allow', updatedInput: { ...(a.input as object), answers: clean } };
    }
    else if (decision === 'always') {
      if (!a.canAlways) throw new HttpError(400, 'Always is not offered for this request');
      d = { behavior: 'allow', updatedPermissions: a.suggestions };
    }
    else d = { behavior: 'allow' };
    const l = this.live.get(a.agentId);
    if (l) {
      l.activity = decision === 'deny' ? null : `${a.tool} ${a.summary}`.slice(0, 200);
      if (l.activity) l.doing = { of: l.activity, text: describeTool(a.tool, a.input as Record<string, unknown>) };
    }
    a.resolve({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: d } });
  }

  shutdown() {
    this.stopping = true;
    for (const [id, l] of this.live) {
      // tmux sessions keep running; direct PTYs end with us.
      if (this.backend.kind === 'tmux') l.handle.detach(); else { l.killed = true; l.handle.kill(); this.store.updateAgent(id, { want_open: 0 }); }
    }
  }
}
