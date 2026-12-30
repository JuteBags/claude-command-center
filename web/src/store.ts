// One store for the whole app: the daemon's state, kept live over the WebSocket, plus UI toasts.
// Components read it with useStore(selector). Writes go through api(), which is swapped for a local
// simulation in demo mode (?demo).
import { useRef, useSyncExternalStore } from 'react';
import type { AgentView, ApprovalView, ChatItem, HostInfo, ServerConfig, Limits, Signin, ClaudeLogin } from './types.ts';
import { clearChats, writeChat } from './chatdb.ts';
import { CHAT_KEEP } from './sync.ts';
import { toast as sonner } from 'sonner';

export type Conn = 'connecting' | 'live' | 'offline' | 'login';
export interface Toast { id: number; text: string; level: 'info' | 'warn' | 'error' }

export interface State {
  conn: Conn;
  agents: AgentView[];
  approvals: ApprovalView[];
  host: HostInfo | null;
  config: ServerConfig | null;
  bypassSkips: string[];
  vapidPublicKey: string | null;
  pushSubscriptions: number;
  chats: Record<string, ChatItem[] | undefined>;
  /** Where each held chat is in the server's stream (#23): its epoch and the last delta seq applied. */
  chatSeq: Record<string, { epoch: string; seq: number }>;
  /** The server has older items of this chat than the page holds (#27: fetched when the owner scrolls up). */
  chatMore: Record<string, boolean>;
  /**
   * Answers sent from this page, by approval id, until the box confirms them (docs/VISUAL.md rule 5: nothing says
   * allowed or sent before that). 'sending': on its way. 'failed': the box refused it, nothing ran. 'unsure': the
   * connection dropped, so it may or may not have arrived; the next approvals list from the box settles it.
   */
  decisions: Record<string, Decision>;
  /** Answers the box confirmed in the last few seconds: the Inbox shows them as Done before the row goes. */
  recent: Recent[];
  toasts: Toast[];
  demo: boolean;
  limits: Limits | null;
  signin: Signin | null;
  /** The sign-in in progress on the box. In memory only (its link is a secret). */
  claudeLogin: ClaudeLogin | null;
  /** How the live connection reaches the box (#29): straight to it, or through Tailscale Funnel. null: not yet known. */
  link: 'direct' | 'funnel' | null;
  /** What's on screen came from this device's cache (the last visit) and is being refreshed. */
  cached: boolean;
  /** The box runs a newer web build than this page (from the socket hello): offer a reload. */
  updateReady: boolean;
}

let state: State = {
  conn: 'connecting', agents: [], approvals: [], host: null, config: null, bypassSkips: [], limits: null, signin: null, claudeLogin: null,
  vapidPublicKey: null, pushSubscriptions: 0, chats: {}, chatSeq: {}, chatMore: {}, link: null, decisions: {}, recent: [], toasts: [], demo: false, cached: false, updateReady: false,
};

// ---- the last view, kept on this device so a cold start or a resume never shows an empty screen ----
// Agents, limits and machine info, read synchronously so the first paint has them. Not approvals (they may be
// answered by now). Chats are kept in IndexedDB instead (chatdb.ts, #27), read when one is opened. Cleared on
// sign-out and when the server says "login required". Never written in demo mode.
const CACHE_KEY = 'ccc.cache.v1';
/** Read the last view. Called at the end of this module: clean() needs the helpers defined below it (calling it up
 *  here threw a TDZ ReferenceError that the catch swallowed, so the cache was never shown). */
function hydrate() {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (raw) {
      const c = JSON.parse(raw);
      if (c && Array.isArray(c.agents)) {
        state = { ...state, ...clean({ agents: c.agents, host: c.host ?? null, config: c.config ?? null, limits: c.limits ?? null }, state), cached: true };
      }
    }
  } catch { /* private window, quota, or bad JSON: start empty */ }
}
let saveTimer: ReturnType<typeof setTimeout> | null = null;
function saveSoon() {
  if (saveTimer || state.demo) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    if (state.demo || state.conn === 'login') return;
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), agents: state.agents, host: state.host, config: state.config, limits: state.limits }));
    } catch { /* full or blocked: the cache is only a nicety */ }
  }, 1000);
}
/** Forget everything kept on this device (sign-out, "login required"). Resolves when the chats are gone too. */
export function clearCache(): Promise<void> {
  try { localStorage.removeItem(CACHE_KEY); } catch { /* blocked */ }
  dirty.clear(); kept.clear();
  if (chatTimer) { clearTimeout(chatTimer); chatTimer = null; }
  return clearChats();
}

// ---- chats kept on this device (#27) ----
// A chat that changed is written two seconds later (a burst of deltas is one write), and at once when the page is hidden
// (a phone may never come back to finish a timer). Its items and its seq are written together, so the kept seq never
// claims items that aren't kept.
const dirty = new Set<string>();
/** The items array last read from or written to the device per chat: setting it again is not a change. */
const kept = new Map<string, ChatItem[]>();
let chatTimer: ReturnType<typeof setTimeout> | null = null;
function flushChats() {
  if (chatTimer) { clearTimeout(chatTimer); chatTimer = null; }
  if (state.demo || state.conn === 'login') { dirty.clear(); return; }
  for (const id of dirty) {
    const items = state.chats[id], at = state.chatSeq[id];
    if (!items || !at) continue;
    kept.set(id, items);
    void writeChat({ id, items: items.length > CHAT_KEEP ? items.slice(-CHAT_KEEP) : items, epoch: at.epoch, seq: at.seq, more: !!state.chatMore[id] || items.length > CHAT_KEEP, at: Date.now() });
  }
  dirty.clear();
}
function chatsChanged(prev: State) {
  if (state.demo) return;
  for (const [id, items] of Object.entries(state.chats)) if (items && items !== prev.chats[id] && items !== kept.get(id)) dirty.add(id);
  if (dirty.size && !chatTimer) chatTimer = setTimeout(flushChats, 2000);
}
/** A chat just read from the device: shown as is, not written back. */
export function markKept(id: string, items: ChatItem[]) { kept.set(id, items); }
try { document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushChats(); }); } catch { /* not a browser (tests) */ }

// ---- shape checks at the store boundary ----
// Everything the screens iterate (agents, approvals, chats, an agent's menu) must be an array. A reply cut off on
// resume, an old cache or a malformed frame once put {} or undefined there, and the next render threw
// "e is not iterable" / "reading 'filter'" (#22). A bad field keeps its previous value instead.
const arr = Array.isArray;
const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !arr(v);
/** An agent view fit to render, or null. Bad nested lists are emptied, a malformed menu is dropped. */
export function cleanAgent(a: unknown): AgentView | null {
  if (!isObj(a) || typeof a.id !== 'string') return null;
  const d = a.dialog;
  const dialog = isObj(d) && arr(d.options) ? { ...d, body: arr(d.body) ? d.body : [], title: String(d.title ?? '') } : null;
  return { ...a, name: String(a.name ?? a.id), footer: arr(a.footer) ? a.footer : [], subagents: arr(a.subagents) ? a.subagents : [], usage: isObj(a.usage) ? a.usage : { contextTokens: 0, outputTokens: 0 }, dialog } as AgentView;
}
const cleanItems = (v: unknown): ChatItem[] | null => (arr(v) ? v.filter((i) => isObj(i) && typeof i.id === 'string' && typeof i.kind === 'string') : null);
function clean(p: Partial<State>, prev: State): Partial<State> {
  const out: Partial<State> = { ...p };
  if ('agents' in p) { if (p.agents === prev.agents) { /* unchanged */ } else if (arr(p.agents)) out.agents = p.agents.map((a) => (prev.agents.includes(a) ? a : cleanAgent(a))).filter((a): a is AgentView => !!a); else delete out.agents; }
  if ('decisions' in p && !isObj(p.decisions)) delete out.decisions;
  if ('recent' in p && !arr(p.recent)) delete out.recent;
  if ('approvals' in p) { if (arr(p.approvals)) out.approvals = p.approvals.filter((a) => isObj(a) && typeof a.id === 'string'); else delete out.approvals; }
  if ('chats' in p) {
    if (!isObj(p.chats)) delete out.chats;
    else {
      const chats: State['chats'] = {};
      for (const [id, v] of Object.entries(p.chats)) { if (v === prev.chats[id]) { chats[id] = v; continue; } const c = v === undefined ? undefined : cleanItems(v); chats[id] = c === null ? prev.chats[id] : c; }
      out.chats = chats;
    }
  }
  if ('toasts' in p && !arr(p.toasts)) delete out.toasts;
  if ('bypassSkips' in p && !arr(p.bypassSkips)) out.bypassSkips = [];
  if ('chatSeq' in p && !isObj(p.chatSeq)) delete out.chatSeq;
  if ('chatMore' in p && !isObj(p.chatMore)) delete out.chatMore;
  if ('signin' in p && p.signin !== null && !isObj(p.signin)) delete out.signin;
  if ('config' in p && p.config !== null && !isObj(p.config)) delete out.config;
  return out;
}

const subs = new Set<() => void>();
export const getState = () => state;
export function setState(patch: Partial<State> | ((s: State) => Partial<State>)) {
  const p = clean(typeof patch === 'function' ? patch(state) : patch, state);
  const prev = state;
  state = { ...state, ...p };
  if (p.conn === 'login') void clearCache();
  else {
    if (p.agents || p.limits || p.host) saveSoon();
    if (p.chats) chatsChanged(prev);
  }
  for (const f of subs) f();
}
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
/** Read a slice of the store. The result is cached per state snapshot, so selectors may build new arrays. */
export function useStore<T>(sel: (s: State) => T): T {
  const memo = useRef<{ s: State; v: T } | null>(null);
  return useSyncExternalStore(subscribe, () => {
    if (memo.current?.s === state) return memo.current.v;
    const v = sel(state);
    // Keep the old value when it is shallow-equal, so components don't re-render for nothing.
    const old = memo.current?.v;
    memo.current = { s: state, v: old !== undefined && shallowEq(old, v) ? old : v };
    return memo.current.v;
  });
}
function shallowEq(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
  return false;
}

/** Raise a toast (rendered by Sonner, see ui/toaster.tsx). Errors stay longer. */
export function toast(text: string, level: Toast['level'] = 'info', agentId?: string) {
  // About an agent: one tap opens it, unless it's the one on screen.
  const open = agentId && !location.hash.startsWith(`#/agent/${agentId}`) ? { action: { label: 'Open', onClick: () => { location.hash = `#/agent/${agentId}`; } } } : {};
  const opts = { id: text, duration: level === 'error' ? 6000 : agentId ? 5000 : 3200, ...open }; // same text: one toast, not a stack
  if (level === 'error') sonner.error(text, opts);
  else if (level === 'warn') sonner.warning(text, opts);
  else sonner(text, opts);
}

/** Take down the toast showing this exact text, when the screen now explains it inline. */
export function dismissToast(text: string) { sonner.dismiss(text); }

export function upsertAgent(a: AgentView) {
  setState((s) => {
    const i = s.agents.findIndex((x) => x.id === a.id);
    const agents = i < 0 ? [...s.agents, a] : s.agents.map((x) => (x.id === a.id ? a : x));
    return { agents };
  });
}

/** Apply chat changes by id: updated items replace theirs, new ones are appended once. `at`: the seq this brings us to. */
export function mergeChat(id: string, added: ChatItem[], updated: ChatItem[], at?: { epoch: string; seq: number }) {
  setState((s) => {
    const cur = s.chats[id];
    if (!cur) return {};
    const add = Array.isArray(added) ? added : [], upd = new Map((Array.isArray(updated) ? updated : []).concat(add).map((u) => [u.id, u]));
    const seen = new Set(cur.map((c) => c.id));
    const next = cur.map((c) => upd.get(c.id) ?? c).concat(add.filter((a) => !seen.has(a.id) && (seen.add(a.id), true)));
    return { chats: { ...s.chats, [id]: next }, ...(at ? { chatSeq: { ...s.chatSeq, [id]: at } } : {}) };
  });
}

/** Approvals still waiting on you: everything the box lists, minus answers on their way from this page. */
export const pendingApprovals = (s: State) => s.approvals.filter((a) => s.decisions[a.id]?.state !== 'sending');

export type DecisionKind = 'allow' | 'always' | 'deny' | 'answer';
/** `args`: what was sent, so "Try again" repeats exactly that (safe: the box answers 410 to a second answer). */
export interface DecisionArgs { decision: 'allow' | 'always' | 'deny'; message?: string; interrupt?: boolean; answers?: Record<string, string> }
export interface Decision { kind: DecisionKind; state: 'sending' | 'failed' | 'unsure'; error?: string; at: number; args: DecisionArgs }
export interface Recent { id: string; agentId: string; agentName: string; text: string; at: number }
/** How long a confirmed answer stays visible as Done. */
export const RECENT_MS = 3500;

hydrate();
