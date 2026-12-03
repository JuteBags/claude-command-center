// One store for the whole app: the daemon's state, kept live over the WebSocket, plus UI toasts.
// Components read it with useStore(selector). Writes go through api(), which is swapped for a local
// simulation in demo mode (?demo).
import { useRef, useSyncExternalStore } from 'react';
import type { AgentView, ApprovalView, ChatItem, HostInfo, ServerConfig, Limits } from './types.ts';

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
  /** Approval ids answered locally, hidden until the server confirms (optimistic UI). */
  answered: Record<string, true>;
  toasts: Toast[];
  demo: boolean;
  limits: Limits | null;
  /** What's on screen came from this device's cache (the last visit) and is being refreshed. */
  cached: boolean;
}

let state: State = {
  conn: 'connecting', agents: [], approvals: [], host: null, config: null, bypassSkips: [], limits: null,
  vapidPublicKey: null, pushSubscriptions: 0, chats: {}, chatSeq: {}, answered: {}, toasts: [], demo: false, cached: false,
};

// ---- the last view, kept on this device so a cold start or a resume never shows an empty screen ----
// Agents, limits, machine info and the last few chats. Not approvals (they may be answered by now). Cleared on
// sign-out and when the server says "login required". Never written in demo mode.
const CACHE_KEY = 'ccc.cache.v1';
try {
  const raw = localStorage.getItem(CACHE_KEY);
  if (raw) {
    const c = JSON.parse(raw);
    if (c && Array.isArray(c.agents)) {
      state = { ...state, ...clean({ agents: c.agents, host: c.host ?? null, config: c.config ?? null, limits: c.limits ?? null, chats: c.chats ?? {}, chatSeq: c.chatSeq ?? {} }, state), cached: true };
    }
  }
} catch { /* private window, quota, or bad JSON: start empty */ }
let saveTimer: ReturnType<typeof setTimeout> | null = null;
function saveSoon() {
  if (saveTimer || state.demo) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    if (state.demo || state.conn === 'login') return;
    try {
      const recent = [...state.agents].sort((a, b) => b.lastActive - a.lastActive).slice(0, 6).map((a) => a.id);
      const chats: Record<string, ChatItem[]> = {}, chatSeq: State['chatSeq'] = {};
      for (const id of recent) { const c = state.chats[id]; if (c?.length) { chats[id] = c.slice(-60); if (state.chatSeq[id]) chatSeq[id] = state.chatSeq[id]; } }
      localStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), agents: state.agents, host: state.host, config: state.config, limits: state.limits, chats, chatSeq }));
    } catch { /* full or blocked: the cache is only a nicety */ }
  }, 1000);
}
export function clearCache() { try { localStorage.removeItem(CACHE_KEY); } catch { /* blocked */ } }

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
  if ('answered' in p && !isObj(p.answered)) delete out.answered;
  if ('chatSeq' in p && !isObj(p.chatSeq)) delete out.chatSeq;
  if ('config' in p && p.config !== null && !isObj(p.config)) delete out.config;
  return out;
}

const subs = new Set<() => void>();
export const getState = () => state;
export function setState(patch: Partial<State> | ((s: State) => Partial<State>)) {
  const p = clean(typeof patch === 'function' ? patch(state) : patch, state);
  state = { ...state, ...p };
  if (p.conn === 'login') clearCache();
  else if (p.agents || p.chats || p.limits || p.host) saveSoon();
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

let toastId = 0;
export function toast(text: string, level: Toast['level'] = 'info') {
  const id = ++toastId;
  setState((s) => ({ toasts: [...s.toasts.slice(-2), { id, text, level }] }));
  setTimeout(() => setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), level === 'error' ? 6000 : 3200);
}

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

/** Approvals still waiting, minus the ones answered here a moment ago. */
export const pendingApprovals = (s: State) => s.approvals.filter((a) => !s.answered[a.id]);
