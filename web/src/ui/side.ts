// Desktop: whether the left sidebar (Inbox / Agents / Monitor…) is open. Remembered per browser (owner, 6 Dec 2026:
// "no collapsable thing"). The agent header's panel button and the [ key toggle it.
import { useSyncExternalStore } from 'react';

const KEY = 'ccc.side';
const subs = new Set<() => void>();
let open = localStorage.getItem(KEY) !== '0';

export function setSideOpen(v: boolean) {
  open = v;
  localStorage.setItem(KEY, v ? '1' : '0');
  subs.forEach((f) => f());
}
export const toggleSide = () => setSideOpen(!open);
export function useSideOpen() {
  return useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => open);
}
