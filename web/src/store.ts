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
  vapidPublicKey: null, pushSubscriptions: 0, chats: {}, answered: {}, toasts: [], demo: false, cached: false,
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
      state = { ...state, agents: c.agents, host: c.host ?? null, config: c.config ?? null, limits: c.limits ?? null, chats: c.chats ?? {}, cached: true };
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
      const chats: Record<string, ChatItem[]> = {};
      for (const id of recent) { const c = state.chats[id]; if (c?.length) chats[id] = c.slice(-60); }
      localStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), agents: state.agents, host: state.host, config: state.config, limits: state.limits, chats }));
    } catch { /* full or blocked: the cache is only a nicety */ }
  }, 1000);
}
export function clearCache() { try { localStorage.removeItem(CACHE_KEY); } catch { /* blocked */ } }

const subs = new Set<() => void>();
export const getState = () => state;
export function setState(patch: Partial<State> | ((s: State) => Partial<State>)) {
  const p = typeof patch === 'function' ? patch(state) : patch;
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

export function mergeChat(id: string, added: ChatItem[], updated: ChatItem[]) {
  setState((s) => {
    const cur = s.chats[id];
    if (!cur) return {};
    const upd = new Map(updated.map((u) => [u.id, u]));
    const seen = new Set(cur.map((c) => c.id));
    const next = cur.map((c) => upd.get(c.id) ?? c).concat(added.filter((a) => !seen.has(a.id)));
    return { chats: { ...s.chats, [id]: next } };
  });
}

/** Approvals still waiting, minus the ones answered here a moment ago. */
export const pendingApprovals = (s: State) => s.approvals.filter((a) => !s.answered[a.id]);
