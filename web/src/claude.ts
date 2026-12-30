// Claude on this machine: who is signed in, the sign-in in progress, and Claude's own defaults (Settings → Claude).
// The sign-in runs on the box, so it goes on when the phone drops this page. Its link and code stay in memory: never
// in localStorage, a log or a report.
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api.ts';
import { getState, setState, useStore } from './store.ts';
import type { ClaudeInfo, ClaudeSettings } from './types.ts';

let kept: ClaudeInfo | null = null; // so the page paints whole when you come back to it

export function useClaude(on = true) {
  const [info, setInfo] = useState<ClaudeInfo | null>(kept);
  const [failed, setFailed] = useState<null | 'old' | 'error'>(null);
  const login = useStore((s) => s.claudeLogin), signin = useStore((s) => s.signin);
  const live = useStore((s) => s.conn === 'live');
  const turn = useRef(0);
  const load = useCallback(async () => {
    const mine = ++turn.current;
    try {
      const was = getState().claudeLogin;
      const i = await api.claude();
      if (mine !== turn.current) return;
      kept = i; setInfo(i); setFailed(null);
      // News from the socket while this was on its way is newer than what it says.
      if (getState().claudeLogin === was) setState({ claudeLogin: i.login });
    } catch (e: any) { if (mine === turn.current) setFailed(e?.status === 404 ? 'old' : 'error'); }
  }, []);
  // Again when the connection comes back, the sign-in ends, or the box says Claude is in or out.
  const ended = login?.phase === 'done' ? login.startedAt : 0;
  useEffect(() => { if (on && live) void load(); return () => { turn.current++; }; }, [on, live, ended, signin?.state, signin?.until, load]);
  const set = useCallback(async <K extends keyof ClaudeSettings>(key: K, value: ClaudeSettings[K]) => {
    const put = (v: ClaudeSettings[K]) => setInfo((x) => (kept = x ? { ...x, settings: { ...x.settings, [key]: v } } : x));
    const before = kept?.settings[key] ?? null;
    put(value);
    try { await api.claudeSet(key, value); return true; } catch { put(before as ClaudeSettings[K]); return false; } // the reason is toasted
  }, []);
  return { info, failed, load, set };
}
