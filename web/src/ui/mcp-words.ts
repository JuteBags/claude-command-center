// The words for a chat's MCP servers. No DOM, so they are tested (web/test).
import type { McpServer } from '../types.ts';

export const FROM: Record<McpServer['from'], string> = { chat: 'Only this chat', project: 'This project', machine: 'Every chat here', plugin: 'From a plugin', 'claude.ai': 'From claude.ai' };

/** Yours to do: it is on here and you can sign in to it here. A claude.ai connector nobody connected is not a request. */
export const yours = (s: McpServer) => s.on && s.state === 'needs-auth' && s.canSignIn;
export function stateWord(s: McpServer, checking: boolean): { text: string; tone: '' | 'need' | 'ok' } {
  if (!s.on || s.state === 'off') return { text: 'Off', tone: '' };
  if (s.state === 'needs-auth') return yours(s) ? { text: 'Sign in', tone: 'need' } : { text: 'Not connected', tone: '' };
  if (s.state === 'connected') return { text: 'Connected', tone: 'ok' };
  if (s.state === 'failed') return { text: 'Not working', tone: '' };
  if (s.state === 'pending') return { text: 'Not approved', tone: '' };
  return { text: checking ? 'Checking' : 'After a restart', tone: '' };
}
const RANK: Record<McpServer['state'], number> = { 'needs-auth': 0, failed: 1, pending: 2, unknown: 3, connected: 4, off: 5 };
/** What needs you first, what is off last; the box's order otherwise. */
const rank = (s: McpServer) => (!s.on ? RANK.off : s.state === 'needs-auth' && !yours(s) ? RANK.connected + .5 : RANK[s.state]);
export const inOrder = (a: McpServer[]) => [...a].sort((x, y) => rank(x) - rank(y));

const TITLE: [McpServer['from'], string][] = [['chat', 'Only this chat'], ['project', 'This project'], ['machine', 'Every chat here'], ['plugin', 'From plugins'], ['claude.ai', 'From claude.ai']];
export interface McpGroup { id: string; title: string | null; servers: McpServer[]; /** Said beside a folded group's name. */ sum: string; folds: boolean }
/** A short list stays one list. A long one is grouped by where servers come from, what needs you first; claude.ai's many
 *  connectors fold. While searching nothing folds. */
export function mcpGroups(all: McpServer[], q = ''): McpGroup[] {
  const t = q.trim().toLowerCase(), hit = inOrder(t ? all.filter((s) => s.name.toLowerCase().includes(t)) : all);
  if (all.length <= 8) return hit.length ? [{ id: 'all', title: null, servers: hit, sum: '', folds: false }] : [];
  const need = hit.filter(yours), rest = hit.filter((s) => !yours(s));
  const make = (id: string, title: string, servers: McpServer[]): McpGroup => ({ id, title, servers, sum: `${servers.filter((s) => s.on && s.state === 'connected').length} of ${servers.length} connected`, folds: !t && id === 'claude.ai' && servers.length > 6 });
  return [make('need', 'Needs you', need), ...TITLE.map(([from, title]) => make(from, title, rest.filter((s) => s.from === from)))].filter((g) => g.servers.length);
}

/** "3 on. One needs you to sign in." While a fresh look runs: "3 on. Checking them now." */
export function mcpLine(a: McpServer[], checking = false): string {
  const on = a.filter((s) => s.on), n = on.filter(yours).length, bad = on.filter((s) => s.state === 'failed').length;
  if (!a.length) return 'None yet.';
  if (checking) return `${on.length || 'None'} on. Checking them now.`;
  return [`${on.length || 'None'} on.`, n ? `${n === 1 ? 'One needs' : `${n} need`} you to sign in.` : '', !n && bad ? `${bad === 1 ? 'One isn’t' : `${bad} aren’t`} working.` : ''].filter(Boolean).join(' ');
}

// As the box checks them (server/mcp.ts cleanAdd), said before you send.
const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/, LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])$/;
/** Why this can't be added yet, or null. */
export function addProblem(name: string, url: string, have: string[]): string | null {
  let u: URL;
  try { u = new URL(url.trim()); } catch { return 'Enter the server’s full address, starting with https://'; }
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && LOCAL.test(u.hostname))) return 'The address must start with https://';
  if (u.username || u.password) return 'Leave the user name and password out of the address';
  if (!NAME.test(name.trim())) return 'Use letters, numbers, - and _ for the name, up to 40';
  if (have.some((h) => h.toLowerCase() === name.trim().toLowerCase())) return `This chat already has a server called ${name.trim()}`;
  return null;
}
/** A name to start from: https://mcp.linear.app/sse → "linear". */
export function nameFrom(url: string): string {
  try {
    const parts = new URL(url.trim()).hostname.split('.').filter((p) => !/^(www|mcp|api|app)$/.test(p));
    return (parts.length > 1 ? parts[parts.length - 2] : parts[0] ?? '').replace(/[^A-Za-z0-9_-]/g, '');
  } catch { return ''; }
}
export const transportOf = (url: string): 'http' | 'sse' => (/\/sse\/?(\?|$)/i.test(url.trim()) ? 'sse' : 'http');
