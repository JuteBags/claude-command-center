// Read Claude Code's own transcript (~/.claude/projects/<slug>/<session-id>.jsonl) and turn it into chat items.
// This is the stable output channel: never parse the screen for Claude's answers.
import fs from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { claudeConfigDir } from './config.ts';

export type ChatItem =
  /** `midTurn`: sent while a turn ran; Claude handed it to that turn instead of starting a new one. */
  | { kind: 'user'; id: string; ts: string; text: string; midTurn?: boolean }
  | { kind: 'assistant'; id: string; ts: string; text: string }
  | { kind: 'command'; id: string; ts: string; text: string }
  | { kind: 'tool'; id: string; ts: string; name: string; summary: string; input: unknown; result?: string; error?: boolean; agentType?: string }
  /** A note from Claude Code itself. `compact` marks a compaction; `summary` is the text Claude carried over. */
  | { kind: 'system'; id: string; ts: string; text: string; compact?: boolean; summary?: string }
  /** A message from another agent (Claude Code's cross-session messages): `from` is its name. */
  | { kind: 'peer'; id: string; ts: string; from: string; text: string }
  /** End of one turn (Claude's own turn_duration record). */
  | { kind: 'turn'; id: string; ts: string; ms: number }
  /** A tool call that didn't run. `what` in plain words, `why` as Claude Code put it. `declined`: someone said no or
   *  stopped it, so nothing is wrong; otherwise a rule, hook or safety check blocked it. */
  | { kind: 'notice'; id: string; ts: string; level: 'block' | 'ask' | 'info'; text: string; what?: string; why?: string; declined?: boolean };

const BLOCK_RE = /(permission.{0,40}denied|denied by|blocked by|was blocked|not allowed|has been denied|user doesn't want to proceed|rejected)/i;

export interface Usage { contextTokens: number; outputTokens: number; model?: string }

/** Claude Code's project folder name for a cwd: every character outside [A-Za-z0-9] becomes "-". */
export const projectSlug = (cwd: string) => cwd.replace(/[^A-Za-z0-9]/g, '-');

/** Where `claude --resume <id>` run in `cwd` looks for the session. */
export const expectedTranscript = (cwd: string, sessionId: string) => path.join(claudeConfigDir(), 'projects', projectSlug(cwd), sessionId + '.jsonl');

/** Find a session's transcript by id (the folder slug differs per OS, so search). */
export function findTranscript(sessionId: string): string | null {
  const root = path.join(claudeConfigDir(), 'projects');
  let dirs: string[] = [];
  try { dirs = fs.readdirSync(root); } catch { return null; }
  for (const d of dirs) {
    const f = path.join(root, d, sessionId + '.jsonl');
    if (fs.existsSync(f)) return f;
  }
  return null;
}

/** A big transcript (an adopted 150 MB session) is read from its last TAIL_BYTES only; older turns stay on disk. */
export const TAIL_BYTES = 12 * 1024 * 1024;
/** Read in chunks so a large catch-up never holds the whole file in memory. */
const CHUNK = 4 * 1024 * 1024;

/** The offset to start a first read of a file this size: 0, or just after a line break inside the last TAIL_BYTES. */
export function tailStart(fd: number, size: number, tail = TAIL_BYTES): number {
  if (size <= tail) return 0;
  let pos = size - tail;
  const buf = Buffer.alloc(64 * 1024);
  while (pos < size) {
    const n = fs.readSync(fd, buf, 0, Math.min(buf.length, size - pos), pos);
    if (n <= 0) break;
    const nl = buf.subarray(0, n).indexOf(10);
    if (nl >= 0) return pos + nl + 1;
    pos += n;
  }
  return size;
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) + '…' : s);

export function summarizeTool(name: string, input: Record<string, unknown> | undefined): string {
  const i = input ?? {};
  const str = (k: string) => (typeof i[k] === 'string' ? (i[k] as string) : '');
  switch (name) {
    case 'Bash': case 'PowerShell': case 'Monitor': return clip(str('command'), 200);
    case 'Read': case 'Write': case 'Edit': case 'NotebookEdit': return str('file_path') || str('notebook_path');
    case 'Glob': case 'Grep': return `${str('pattern')}${str('path') ? ' in ' + str('path') : ''}`;
    case 'WebFetch': return str('url');
    case 'WebSearch': return str('query');
    case 'Agent': case 'Task': return clip(str('description') || str('prompt'), 160);
    case 'TodoWrite': return 'update todo list';
    default: return clip(JSON.stringify(i), 160);
  }
}

/** What a tool call does, in plain words for the owner: Claude's own description of a command, never the command. */
export function describeTool(name: string, input: Record<string, unknown> | undefined): string {
  const str = (k: string) => (typeof input?.[k] === 'string' ? (input[k] as string).replace(/\s+/g, ' ').trim() : '');
  const file = () => (str('file_path') || str('notebook_path')).split(/[\\/]/).pop() || 'a file';
  switch (name) {
    case 'Bash': case 'PowerShell': case 'Monitor': return clip(str('description'), 120) || 'Running a command';
    case 'Read': return `Reading ${file()}`;
    case 'Write': return `Writing ${file()}`;
    case 'Edit': case 'MultiEdit': case 'NotebookEdit': return `Editing ${file()}`;
    case 'Glob': case 'Grep': return 'Searching the files';
    case 'WebFetch': return 'Reading a web page';
    case 'WebSearch': return clip(`Searching the web: ${str('query')}`, 120);
    case 'Agent': case 'Task': return clip(str('description'), 120) || 'Running a sub-agent';
    case 'TodoWrite': return 'Updating its to-do list';
    case 'SendMessage': return 'Messaging another agent';
    case 'AskUserQuestion': return 'Asking you a question';
  }
  // mcp__claude_ai_Google_Drive__read_file: the service is what means something to the owner.
  const service = /^mcp__(?:claude_ai_|plugin_)?(.+?)__/.exec(name)?.[1].replace(/[_-]+/g, ' ').trim();
  return service ? `Using ${service}` : `Using ${name}`;
}

function toolResultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((c) => (c && typeof c === 'object' && 'text' in c ? String((c as { text: unknown }).text) : '')).join('\n');
  return '';
}

/** Strip Claude Code's internal wrappers from user text; returns null for records that are not real user input. */
function cleanUserText(t: string): { kind: 'user' | 'command'; text: string } | null {
  const cmd = /<command-name>([^<]*)<\/command-name>[\s\S]*?(?:<command-args>([^<]*)<\/command-args>)?/.exec(t);
  if (cmd) return { kind: 'command', text: `${cmd[1].trim()} ${(cmd[2] ?? '').trim()}`.trim() };
  if (/^<(local-command-stdout|local-command-caveat|system-reminder|task-notification)/.test(t.trim())) return null;
  return { kind: 'user', text: unwrapPastes(t) };
}

/** How Claude Code opens the summary it carries over after a compaction (older transcripts lack isCompactSummary). */
const COMPACT_RE = /^\s*This session is being continued from a previous conversation/;

/** The plain text of a user record's content (a string, or text blocks). */
/** Claude records a bracketed paste as <pasted_content id="…">text</pasted_content id="…">: show just the text. */
export function unwrapPastes(t: string): string {
  const out = t.replace(/<pasted_content id="[^"]*">\s*([\s\S]*?)\s*<\/pasted_content(?: id="[^"]*")?>/g, '$1');
  return out === t ? t : out.trim();
}

function userText(content: unknown): string {
  return unwrapPastes(rawUserText(content));
}
function rawUserText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((c) => (c && typeof c === 'object' && (c as { type?: unknown }).type === 'text' ? String((c as { text?: unknown }).text ?? '') : '')).filter(Boolean).join('\n');
}

/** Another agent's text wrapped the way Claude Code wraps cross-session messages (slash commands stay bare). */
export function peerEnvelope(fromName: string, text: string): string {
  const name = fromName.replace(/[^\w .-]/g, '').trim().slice(0, 60) || 'another agent';
  if (/^\s*\//.test(text)) return text;
  const body = text.replace(/<\/?cross-session-message\b[^>]*>/gi, '');
  return `<cross-session-message from="ccc:${name}" from-name="${name}">\n${body.trim()}\n</cross-session-message>`;
}

/** Messages from other agents inside a text: <cross-session-message from="…" from-name="…">body</cross-session-message>. */
export function peerMessages(t: string): { from: string; text: string }[] {
  const out: { from: string; text: string }[] = [];
  for (const m of t.matchAll(/<cross-session-message\b([^>]*)>([\s\S]*?)<\/cross-session-message>/g)) {
    const attr = (k: string) => new RegExp(`\\b${k}="([^"]*)"`).exec(m[1])?.[1];
    const text = m[2].trim();
    const from = attr('from');
    if (text) out.push({ from: attr('from-name') || (from && !/^(uds:|\/)/.test(from) ? from : '') || 'another agent', text });
  }
  return out;
}

/** One batch of chat changes. `seq` counts batches per reader; `epoch` changes whenever the reader starts over. */
export interface ChatDelta { epoch: string; prev: number; seq: number; added: ChatItem[]; updated: ChatItem[] }
/** What a client that last saw `since` is missing: the deltas after it, or (reset) the whole chat. */
export type ChatSince = { epoch: string; seq: number; reset: true; items: ChatItem[]; more?: boolean } | { epoch: string; seq: number; reset: false; added: ChatItem[]; updated: ChatItem[] };

/** Where a turn starts: the chat page groups items into turns from here (AgentView's turns()). */
const startsTurn = (it: ChatItem) => it.kind === 'user' || it.kind === 'command' || it.kind === 'peer' || (it.kind === 'system' && !!it.compact);

/**
 * At most about `limit` items ending just before index `end` (#27: latest first, older on scroll). The cut is moved
 * back to where a turn starts, so a page never begins in the middle of one, but never past twice the limit.
 */
export function pageOf(items: ChatItem[], end: number, limit: number): { items: ChatItem[]; more: boolean } {
  const n = Math.max(1, Math.min(limit, 500));
  let start = Math.max(0, end - n);
  for (let i = start; i >= Math.max(0, end - 2 * n); i--) if (i === 0 || startsTurn(items[i])) { start = i; break; }
  return { items: items.slice(start, end), more: start > 0 };
}

const newEpoch = () => Math.random().toString(36).slice(2, 10);
/** Safety net only: inotify (fs.watch) and Claude's hooks drive reading; this catches an event either missed. */
const SAFETY_NET_MS = 5000;

/**
 * Split a prompt into other agents' messages and what is left of it (#24). Claude Code's own framing around a
 * peer message (the "Another Claude session sent a message:" lead-in, the "This came from another Claude
 * session…" caveat, system reminders) is dropped; what remains is the owner's own text, if any.
 * `peerFirst`: the first message came before the owner's text.
 */
export function splitPeers(t: string): { peers: { from: string; text: string }[]; rest: string; peerFirst: boolean } {
  const peers = peerMessages(t);
  if (!peers.length && !/<cross-session-message\b/.test(t)) return { peers, rest: t, peerFirst: false };
  const at = t.search(/<cross-session-message\b/);
  const before = t.slice(0, at).replace(/Another Claude session sent a message:\s*$/, '').trim();
  const rest = t
    .replace(/<cross-session-message\b[^>]*>[\s\S]*?<\/cross-session-message>/g, '\n')
    .replace(/<cross-session-message\b[\s\S]*$/, '\n') // an unclosed one (cut off): never show raw markup
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '\n')
    .replace(/Another Claude session sent a message:/g, '')
    .replace(/This came from another Claude session[\s\S]*?(?:\n\s*\n|$)/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { peers, rest, peerFirst: !before };
}

export class TranscriptReader {
  items: ChatItem[] = [];
  usage: Usage = { contextTokens: 0, outputTokens: 0 };
  /** Prompts put in Claude's own queue (typed or dictated while a turn runs), and the last one's text. */
  enqueued = 0;
  lastEnqueued = '';
  /** The latest queued prompts' full text (newest last): Claude shows long ones as "[Pasted text #n]". */
  recentEnqueued: { text: string; at: number }[] = [];
  private file: string | null = null;
  private offset = 0;
  private partial = '';
  /** Keeps a UTF-8 character split across two reads whole. */
  private decoder = new StringDecoder('utf8');
  private tools = new Map<string, Extract<ChatItem, { kind: 'tool' }>>();
  /** Session addresses ("uds:/run/user/…/cc-socks/<pid>.sock") → agent names, learnt from incoming peer messages. */
  private addrs = new Map<string, string>();
  private timer: NodeJS.Timeout | null = null;
  private watcher: fs.FSWatcher | null = null;
  private soon = false;
  private max = 800;
  /** Sequence numbers for gap-free delivery: one per emitted batch, with the recent batches kept for since=. */
  epoch = newEpoch();
  seq = 0;
  private log: ChatDelta[] = [];
  private logMax = 400;
  /** Peer messages already shown (one can be recorded twice: queued mid-turn, then as a meta prompt). */
  private peersSeen: string[] = [];
  /** The last compaction row, until its summary record arrives. */
  private compacted: Extract<ChatItem, { kind: 'system' }> | null = null;

  private sessionId: string;
  private onItems: (items: ChatItem[], updated: ChatItem[], delta: ChatDelta) => void;
  private live = false;
  constructor(sessionId: string, onItems: (items: ChatItem[], updated: ChatItem[], delta: ChatDelta) => void) {
    this.sessionId = sessionId;
    this.onItems = onItems;
  }

  /**
   * Follow the transcript live, event-driven: inotify on the file (fs.watch) plus kick() from Claude's hooks.
   * A slow timer is only a safety net for a missed event (and for the file not existing yet).
   */
  start() {
    this.live = true;
    this.kick();
    const net = () => { this.timer = setTimeout(() => { if (!this.live) return; this.kick(); net(); }, SAFETY_NET_MS); };
    net();
  }
  stop() {
    this.live = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.watcher?.close();
    this.watcher = null;
  }
  /** Read now (a hook fired, or the file changed), and make sure the file is watched. */
  kick() {
    this.poll();
    if (this.live && !this.watcher && this.file) {
      try {
        const w = fs.watch(this.file, { persistent: false }, (ev) => {
          // Coalesce a burst of writes into one read; a rename means the file was replaced: find it again.
          if (ev === 'rename') { w.close(); if (this.watcher === w) this.watcher = null; this.file = null; }
          if (this.soon) return;
          this.soon = true;
          setImmediate(() => { this.soon = false; if (this.live) this.kick(); });
        });
        w.on('error', () => { w.close(); if (this.watcher === w) this.watcher = null; });
        this.watcher = w;
      } catch { /* no inotify: the safety net still reads */ }
    }
  }

  /** The changes after `since` (same epoch), or the whole chat when the client is from another epoch or too far behind. */
  since(since: number, epoch: string | null, limit?: number): ChatSince {
    this.poll();
    const first = this.log[0];
    const covered = epoch === this.epoch && since <= this.seq && (since >= this.seq || (first && since >= first.prev));
    if (!covered) {
      // With a limit (#27) only the latest page: the page asks for older ones when the owner scrolls up.
      if (limit) return { epoch: this.epoch, seq: this.seq, reset: true, ...pageOf(this.items, this.items.length, limit) };
      return { epoch: this.epoch, seq: this.seq, reset: true, items: this.items };
    }
    const added: ChatItem[] = [], updated = new Map<string, ChatItem>();
    for (const d of this.log) {
      if (d.seq <= since) continue;
      added.push(...d.added);
      for (const u of d.updated) updated.set(u.id, u);
    }
    for (const a of added) updated.delete(a.id); // an item added in the range goes out once, in its latest state
    return { epoch: this.epoch, seq: this.seq, reset: false, added, updated: [...updated.values()] };
  }

  /** The page of items just before the item `id` (#27, scrolling up). Unknown id: nothing older is held here. */
  older(id: string, limit: number): { items: ChatItem[]; more: boolean } {
    this.poll();
    const at = this.items.findIndex((i) => i.id === id);
    return at < 0 ? { items: [], more: false } : pageOf(this.items, at, limit);
  }

  /** Read everything now (used for closed agents' history). */
  poll() {
    if (!this.file) this.file = findTranscript(this.sessionId);
    if (!this.file) return;
    let st: fs.Stats;
    try { st = fs.statSync(this.file); } catch { return; }
    if (st.size < this.offset) { this.offset = 0; this.partial = ''; this.decoder = new StringDecoder('utf8'); this.items = []; this.tools.clear(); this.compacted = null; this.epoch = newEpoch(); this.seq = 0; this.log = []; }
    if (st.size === this.offset) return;
    const fd = fs.openSync(this.file, 'r');
    const added: ChatItem[] = [];
    const updated: ChatItem[] = [];
    try {
      if (this.offset === 0) this.offset = tailStart(fd, st.size);
      const buf = Buffer.alloc(Math.min(CHUNK, Math.max(0, st.size - this.offset)));
      while (this.offset < st.size) {
        const n = fs.readSync(fd, buf, 0, Math.min(buf.length, st.size - this.offset), this.offset);
        if (n <= 0) break;
        this.offset += n;
        const lines = (this.partial + this.decoder.write(buf.subarray(0, n))).split('\n');
        this.partial = lines.pop() ?? '';
        for (const line of lines) {
          if (!line.trim()) continue;
          let rec: Record<string, any>;
          try { rec = JSON.parse(line); } catch { continue; }
          this.ingest(rec, added, updated);
        }
        if (this.items.length > this.max * 2) this.items = this.items.slice(-this.max);
      }
    } finally { fs.closeSync(fd); }
    if (this.items.length > this.max) this.items = this.items.slice(-this.max);
    if (added.length || updated.length) {
      const delta: ChatDelta = { epoch: this.epoch, prev: this.seq, seq: ++this.seq, added, updated };
      this.log.push(delta);
      if (this.log.length > this.logMax) this.log.shift();
      this.onItems(added, updated, delta);
    }
  }

  private learnAddrs(t: string, updated: ChatItem[]) {
    if (!t.includes('<cross-session-message')) return;
    for (const m of t.matchAll(/<cross-session-message\b([^>]*)>/g)) {
      const from = /\bfrom="([^"]*)"/.exec(m[1])?.[1]; const name = /\bfrom-name="([^"]*)"/.exec(m[1])?.[1];
      if (!from || !name || from === name || this.addrs.get(from) === name) continue;
      this.addrs.set(from, name);
      // Messages already sent there (a chat read from its tail can miss the one that gave the name): name them too.
      for (const x of this.tools.values()) {
        const input = x.input as { to?: unknown } | undefined;
        if (x.name === 'SendMessage' && input?.to === from) { x.input = { ...input, to: name }; updated.push(x); }
      }
    }
  }
  private push(item: ChatItem, added: ChatItem[]) { this.items.push(item); added.push(item); }

  private pushPeers(list: { from: string; text: string }[], id: string, ts: string, added: ChatItem[]) {
    list.forEach((p, n) => {
      const key = `${p.from}\u0000${p.text.slice(0, 300)}`;
      if (this.peersSeen.includes(key)) return;
      this.peersSeen.push(key);
      if (this.peersSeen.length > 200) this.peersSeen.shift();
      this.push({ kind: 'peer', id: `${id}:p${n}`, ts, from: p.from, text: p.text }, added);
    });
  }

  private ingest(rec: Record<string, any>, added: ChatItem[], updated: ChatItem[]) {
    if (rec.isSidechain) return;
    // Claude's own queue: a prompt sent while a turn runs. Its UserPromptSubmit only comes when it is dequeued,
    // so this is the first sign that a dictated note went in. Task notifications are queued too: not prompts.
    if (rec.type === 'queue-operation') {
      const queued = typeof rec.content === 'string' ? unwrapPastes(rec.content) : '';
      if (rec.operation === 'enqueue' && queued && !queued.trimStart().startsWith('<')) { this.enqueued++; this.lastEnqueued = queued; this.recentEnqueued = [...this.recentEnqueued.slice(-19), { text: queued, at: Date.parse(rec.timestamp ?? '') || Date.now() }]; }
      return;
    }
    const ts: string = rec.timestamp ?? new Date().toISOString();
    const uuid: string = rec.uuid ?? `${ts}-${Math.random()}`;
    const msg = rec.message;
    if (rec.type === 'assistant' && msg) {
      const u = msg.usage;
      if (u) {
        this.usage.contextTokens = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
        this.usage.outputTokens += u.output_tokens ?? 0;
      }
      if (msg.model && msg.model !== '<synthetic>') this.usage.model = msg.model;
      const content = Array.isArray(msg.content) ? msg.content : [{ type: 'text', text: String(msg.content ?? '') }];
      content.forEach((c: any, n: number) => {
        if (c.type === 'text' && c.text?.trim()) this.push({ kind: 'assistant', id: `${uuid}:${n}`, ts, text: c.text }, added);
        else if (c.type === 'tool_use') {
          // A reply goes to the sender's session address, not its name: show the name learnt from its message.
          if (c.name === 'SendMessage' && typeof c.input?.to === 'string' && this.addrs.has(c.input.to)) c.input = { ...c.input, to: this.addrs.get(c.input.to) };
          const item = { kind: 'tool' as const, id: c.id ?? `${uuid}:${n}`, ts, name: c.name, summary: summarizeTool(c.name, c.input), input: c.input, agentType: c.input?.subagent_type };
          this.tools.set(item.id, item);
          this.push(item, added);
        }
      });
    } else if (rec.type === 'user' && msg) {
      const content = msg.content;
      this.learnAddrs(rawUserText(content), updated);
      // After a compaction Claude Code writes its summary as a user record. It is not the owner's words:
      // fold it into the compaction row instead of showing it as a giant user message.
      const after = this.compacted;
      if (rec.isCompactSummary || (after && COMPACT_RE.test(userText(content)))) {
        const text = userText(content).trim();
        this.compacted = null;
        if (after) {
          after.summary = text;
          if (!added.includes(after)) updated.push(after);
        } else {
          this.push({ kind: 'system', id: uuid, ts, text: 'Conversation compacted', compact: true, summary: text }, added);
        }
        return;
      }
      // Another agent's message arrives as a meta prompt wrapped in <cross-session-message>. A prompt can also
      // carry one inside the owner's own text (#24): the message becomes a peer bubble, the rest stays his.
      const split = splitPeers(userText(content));
      if (split.peers.length || split.rest !== userText(content)) {
        const own = rec.isMeta ? null : split.rest ? cleanUserText(split.rest) : null;
        const images = Array.isArray(content) ? content.filter((c: any) => c?.type === 'image').length : 0;
        if (!split.peerFirst && own) this.push({ kind: own.kind, id: uuid, ts, text: own.text }, added);
        this.pushPeers(split.peers, uuid, ts, added);
        if (split.peerFirst && own) this.push({ kind: own.kind, id: uuid, ts, text: own.text }, added);
        if (!rec.isMeta) for (let n = 0; n < images; n++) this.push({ kind: 'user', id: `${uuid}:img${n}`, ts, text: '[image]' }, added);
        return;
      }
      if (rec.isMeta) return;
      if (typeof content === 'string') {
        const c = cleanUserText(content);
        if (c) this.push({ kind: c.kind, id: uuid, ts, text: c.text }, added);
        return;
      }
      if (!Array.isArray(content)) return;
      content.forEach((c: any, n: number) => {
        if (c.type === 'tool_result') {
          const t = this.tools.get(c.tool_use_id);
          if (t) {
            t.result = clip(toolResultText(c.content), 4000);
            t.error = !!c.is_error;
            if (!added.includes(t)) updated.push(t);
            // A command that ran and failed ("Exit code 1 … rejected") wasn't blocked, whatever its output says.
            if (t.error && !/^Exit code \d/.test(t.result) && BLOCK_RE.test(t.result)) {
              const why = t.result.split(/\r?\n/).find((x) => x.trim())?.trim() ?? 'blocked';
              this.push({ kind: 'notice', id: `${t.id}:block`, ts, level: 'block', text: `Blocked: ${t.name} ${t.summary}`.slice(0, 200) + ` · ${why}`.slice(0, 300), what: describeTool(t.name, t.input as Record<string, unknown>), why: why.slice(0, 400), ...(/user doesn't want to proceed/i.test(why) ? { declined: true } : {}) }, added);
            }
          }
        } else if (c.type === 'text' && c.text?.trim()) {
          const cl = cleanUserText(c.text);
          if (cl) this.push({ kind: cl.kind, id: `${uuid}:${n}`, ts, text: cl.text }, added);
        } else if (c.type === 'image') {
          this.push({ kind: 'user', id: `${uuid}:${n}`, ts, text: '[image]' }, added);
        }
      });
    } else if (rec.type === 'attachment' && rec.attachment?.type === 'queued_command') {
      // A prompt sent while a turn ran, delivered into that turn: Claude writes no user record for it.
      // Only the owner's own (origin human); task notifications and other agents' messages are not.
      const a = rec.attachment;
      const kind = a.origin?.kind;
      const text = userText(a.prompt);
      this.learnAddrs(text, updated);
      if (kind === 'peer' || (kind !== 'human' && /^\s*<cross-session-message\b/.test(text))) {
        const body = typeof a.origin?.body === 'string' ? a.origin.body.trim() : '';
        const from = String(a.origin?.name ?? '') || peerMessages(text)[0]?.from || 'another agent';
        this.pushPeers(body ? [{ from, text: body }] : peerMessages(text), uuid, a.timestamp ?? ts, added);
        return;
      }
      const human = kind === 'human' || (!kind && a.commandMode === 'prompt' && !/^\s*<task-notification\b/.test(text));
      if (!human || a.isMeta || !text.trim()) return;
      // The owner's queued prompt with another agent's message inside it (#24): split it.
      const split = splitPeers(text);
      if (split.peers.length) {
        const own = split.rest ? cleanUserText(split.rest) : null;
        const ownItem = own ? (own.kind === 'user' ? { kind: 'user' as const, id: uuid, ts: a.timestamp ?? ts, text: own.text, midTurn: true } : { kind: own.kind, id: uuid, ts, text: own.text }) : null;
        if (!split.peerFirst && ownItem) this.push(ownItem, added);
        this.pushPeers(split.peers, uuid, a.timestamp ?? ts, added);
        if (split.peerFirst && ownItem) this.push(ownItem, added);
        return;
      }
      const c = cleanUserText(text);
      if (c?.kind === 'user') this.push({ kind: 'user', id: uuid, ts: a.timestamp ?? ts, text: c.text, midTurn: true }, added);
      else if (c) this.push({ kind: c.kind, id: uuid, ts, text: c.text }, added);
    } else if (rec.type === 'system' && rec.subtype === 'turn_duration') {
      this.push({ kind: 'turn', id: uuid, ts, ms: Number(rec.durationMs) || 0 }, added);
    } else if (rec.type === 'system' && rec.subtype === 'compact_boundary') {
      const item = { kind: 'system' as const, id: uuid, ts, text: 'Conversation compacted', compact: true };
      this.compacted = item;
      this.push(item, added);
    }
  }
}
