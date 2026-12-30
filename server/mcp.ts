// MCP servers, per chat. Claude has no per-session list of its own, so CCC keeps what each agent adds or switches off
// and hands it to Claude when the agent starts: `--mcp-config` adds servers for that session only, `deniedMcpServers`
// in its `--settings` hides them for that session only. Nothing in Claude's own files changes. The list and its states
// come from a short-lived `claude -p` in the agent's folder (`mcp_status`, no prompt, so no tokens).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pty from '@lydell/node-pty';
import { CCC_HOME, resolveClaude } from './config.ts';
import { plain } from './claude.ts';

export type McpState = 'connected' | 'needs-auth' | 'failed' | 'pending' | 'off' | 'unknown';
export interface McpServer {
  id: string; name: string; kind: 'http' | 'sse' | 'stdio' | 'connector'; from: 'chat' | 'project' | 'machine' | 'plugin' | 'claude.ai';
  state: McpState; tools: number | null; host: string | null; error: string | null; on: boolean; canRemove: boolean; canSignIn: boolean;
}
export interface McpAdded { name: string; url: string; transport: 'http' | 'sse' }
/** What one agent changed, and what it was last started with. */
export interface McpChoice { off: string[]; add: McpAdded[]; started?: string }
export const noChoice = (): McpChoice => ({ off: [], add: [] });
/** What an agent is started with, to tell whether it has picked up its choices. */
export const choiceKey = (c: McpChoice) => JSON.stringify([[...c.off].sort(), c.add.map((a) => [a.name, a.url, a.transport]).sort()]);

const host = (u: unknown) => { try { const x = new URL(String(u)); return /^(https?|wss?):$/.test(x.protocol) ? x.host : null; } catch { return null; } };
/** One entry of `mcp_status`, without its config: that can hold keys in its headers, address or environment. */
export function shown(s: any): McpServer | null {
  if (!s || typeof s.name !== 'string') return null;
  const connector = s.scope === 'claudeai' || s.source === 'claudeai', t = String(s.transport ?? s.config?.type ?? 'stdio');
  const from = connector ? 'claude.ai' : s.source === 'plugin' || s.name.startsWith('plugin:') ? 'plugin' : s.scope === 'user' ? 'machine' : s.scope === 'project' || s.scope === 'local' ? 'project' : 'machine';
  const kind = connector ? 'connector' : t === 'sse' ? 'sse' : t === 'http' || t === 'ws' ? 'http' : 'stdio';
  const state = (['connected', 'needs-auth', 'failed', 'pending'] as const).find((x) => x === s.status) ?? 'unknown';
  // Claude's reason can quote the address it tried: say only its first line, without any address.
  const error = typeof s.error === 'string' && s.error ? s.error.split('\n')[0].replace(/\b\w+:\/\/\S+/g, '…').slice(0, 160) : null;
  return { id: s.name, name: connector ? s.name.replace(/^claude\.ai /, '') : s.name.replace(/^plugin:[^:]+:/, ''), kind, from, state, tools: Array.isArray(s.tools) ? s.tools.length : null, host: connector ? null : host(s.config?.url), error, on: true, canRemove: false, canSignIn: (kind === 'http' || kind === 'sse') && state === 'needs-auth' };
}
/** The list as the page shows it: what Claude found, with this chat's own servers and what it switched off. */
export function merged(found: McpServer[], c: McpChoice): McpServer[] {
  const out = found.map((s) => {
    const mine = c.add.some((a) => a.name === s.id), off = c.off.includes(s.id);
    return { ...s, ...(mine ? { from: 'chat' as const, canRemove: true } : {}), ...(off ? { on: false, state: 'off' as const, canSignIn: false } : {}) };
  });
  for (const a of c.add) if (!out.some((s) => s.id === a.name)) out.push({ id: a.name, name: a.name, kind: a.transport, from: 'chat', state: c.off.includes(a.name) ? 'off' : 'unknown', tools: null, host: host(a.url), error: null, on: !c.off.includes(a.name), canRemove: true, canSignIn: false });
  for (const o of c.off) if (!out.some((s) => s.id === o)) out.push({ id: o, name: o.replace(/^claude\.ai |^plugin:[^:]+:/, ''), kind: o.startsWith('claude.ai ') ? 'connector' : 'http', from: o.startsWith('claude.ai ') ? 'claude.ai' : o.startsWith('plugin:') ? 'plugin' : 'machine', state: 'off', tools: null, host: null, error: null, on: false, canRemove: false, canSignIn: false });
  return out;
}
/** A server typed in on the page: an https address (or http on this machine), and a name Claude accepts. */
export function cleanAdd(b: any, taken: string[]): McpAdded | string {
  const name = typeof b?.name === 'string' ? b.name.trim() : '', transport = b?.transport === 'sse' ? 'sse' : 'http';
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/.test(name)) return 'The name can have letters, numbers, - and _ (up to 40)';
  if (taken.some((t) => t.toLowerCase() === name.toLowerCase())) return `There is already a server called ${name}`;
  let u: URL; try { u = new URL(String(b?.url ?? '').trim()); } catch { return 'That is not a web address'; }
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname))) return 'The address must start with https://';
  if (u.username || u.password) return 'Leave the user name and password out of the address';
  return { name, url: u.href, transport };
}

const configJson = (add: McpAdded[]) => JSON.stringify({ mcpServers: Object.fromEntries(add.map((a) => [a.name, { type: a.transport, url: a.url }])) });
/** The arguments that give an agent its own servers. In a file: an address can hold a key, and arguments are public. */
export function mcpArgs(id: string, c: McpChoice): string[] {
  const f = path.join(CCC_HOME, 'mcp', `${id}.json`);
  if (!c.add.length) { fs.rmSync(f, { force: true }); return []; }
  fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 }); fs.writeFileSync(f, configJson(c.add), { mode: 0o600 });
  return ['--mcp-config', f];
}
export const mcpDenied = (c: McpChoice) => (c.off.length ? { deniedMcpServers: c.off.map((serverName) => ({ serverName })) } : {});

/** Every server a session in `cwd` would have (with `add`), and its state. null: Claude didn't say. */
export function askMcp(claudeBin: string, cwd: string, args: string[], { everyMs = 1200, timeoutMs = 20_000 } = {}): Promise<McpServer[] | null> {
  return new Promise((resolve) => {
    const bin = resolveClaude(claudeBin); if (!bin) return resolve(null);
    const t0 = Date.now(); let list: McpServer[] | null = null, last = '', buf = '', done = false, n = 0;
    const p = spawn(bin, ['-p', '--output-format', 'stream-json', '--verbose', '--input-format', 'stream-json', ...args], { cwd, stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, CLAUDE_CODE_ENTRYPOINT: 'ccc-mcp' } });
    const finish = () => { if (done) return; done = true; clearTimeout(timer); try { p.stdin.end(); } catch { /* gone */ } setTimeout(() => { if (p.exitCode === null) p.kill('SIGTERM'); }, 500); resolve(list); };
    const timer = setTimeout(finish, timeoutMs);
    const ask = (id: string, request: object) => { if (!done) p.stdin.write(JSON.stringify({ type: 'control_request', request_id: id, request }) + '\n'); };
    p.stdin.on('error', () => { /* it ended */ }); p.on('error', finish); p.on('close', finish);
    p.stdout.on('data', (d: Buffer) => {
      buf += d.toString('utf8');
      for (let i; (i = buf.indexOf('\n')) >= 0;) {
        let m: any = null; try { m = JSON.parse(buf.slice(0, i)); } catch { /* not a frame */ } buf = buf.slice(i + 1);
        if (m?.type !== 'control_response') continue;
        const got = m.response?.response?.mcpServers;
        if (Array.isArray(got)) {
          list = got.map(shown).filter((s): s is McpServer => !!s);
          // The claude.ai connectors join a second or two after the rest: settled is the same list twice, past that.
          const now = JSON.stringify(list.map((s) => [s.id, s.state, s.tools]));
          if (now === last && Date.now() - t0 > 3500 && !list.some((s) => s.state === 'pending')) { finish(); return; }
          last = now;
        }
        setTimeout(() => ask(`s${n++}`, { subtype: 'mcp_status' }), n ? everyMs : 0);
      }
    });
    ask('i', { subtype: 'initialize' });
  });
}

export interface McpLoginState { id: string; phase: 'starting' | 'code' | 'checking' | 'done' | 'failed'; url: string | null; error: string | null; startedAt: number }
/** The service's sign-in page in what `claude mcp login --no-browser` printed (a wrapped link is joined again). */
export function authLink(out: string): string | null {
  // The hyperlink's own target is never wrapped; the text may be.
  const m = /\x1b\]8;[^;]*;(https:\/\/[^\x07\x1b]+)(?:\x07|\x1b\\)/.exec(out)?.[1] ?? /https:\/\/\S+/.exec(plain(out))?.[0];
  try { const u = new URL(m ?? ''); return u.protocol === 'https:' && u.search ? u.href : null; } catch { return null; }
}
/**
 * Sign in to one server with `claude mcp login`. It wants a real terminal, so it gets one nobody sees. The sign-in is
 * kept by Claude for the server's name and address, so it holds for every chat on this machine that uses it.
 */
export class McpLogin {
  state: McpLoginState;
  private p: pty.IPty | null = null;
  private timer: NodeJS.Timeout;
  private onChange: () => void;
  private tidy: () => void = () => {};
  constructor(claudeBin: string, cwd: string, server: string, added: McpAdded | null, onChange: () => void) {
    this.onChange = onChange; this.state = { id: server, phase: 'starting', url: null, error: null, startedAt: Date.now() };
    this.timer = setTimeout(() => this.fail('The sign-in was not finished in 15 minutes. Try again.'), 15 * 60_000); this.timer.unref();
    void this.run(claudeBin, cwd, server, added).catch(() => this.fail('Claude could not start the sign-in'));
  }
  private set(s: Partial<McpLoginState>) { this.state = { ...this.state, ...s }; this.onChange(); }
  private get over() { return this.state.phase === 'done' || this.state.phase === 'failed'; }
  private fail(error: string) { if (this.over) return; this.stop(); this.set({ phase: 'failed', url: null, error }); }
  private stop() { clearTimeout(this.timer); const p = this.p; this.p = null; try { p?.kill(); } catch { /* ended */ } this.tidy(); this.tidy = () => {}; }
  private async run(claudeBin: string, cwd: string, server: string, added: McpAdded | null) {
    const bin = resolveClaude(claudeBin); if (!bin) throw new Error('no claude');
    if (added) {
      // This chat's own server isn't in Claude's files, where `mcp login` looks: list it for an empty folder meanwhile.
      const d = cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ccc-mcp-'));
      const mcp = (a: string[]) => new Promise<void>((ok, no) => { const c = spawn(bin, ['mcp', ...a], { cwd: d, stdio: 'ignore' }); c.on('error', no); c.on('close', (x) => (x ? no(new Error('mcp add')) : ok())); });
      this.tidy = () => { void mcp(['remove', '--scope', 'local', added.name]).catch(() => {}).then(() => fs.rmSync(d, { recursive: true, force: true })); };
      await mcp(['add', '--scope', 'local', '--transport', added.transport, added.name, added.url]);
      if (this.over) { this.tidy(); return; }
    }
    let out = '';
    const p = this.p = pty.spawn(bin, ['mcp', 'login', server, '--no-browser'], { cwd, cols: 4000, rows: 50, env: { ...process.env, BROWSER: 'true', NO_COLOR: '1' } as Record<string, string> });
    p.onData((d) => { if (this.p !== p) return; out = (out + d).slice(-40_000); if (this.state.phase === 'starting') { const url = authLink(out); if (url && /paste/i.test(plain(out))) { out = ''; this.set({ phase: 'code', url }); } }
      // Not the address it waits for: Claude says so and goes on waiting, on the same link.
      if (this.state.phase === 'checking' && /look like a redirect URL/i.test(plain(out))) { out = ''; this.set({ phase: 'code', error: 'That isn’t the address of the page you ended on. Copy all of it from the browser’s address bar.' }); }
    });
    p.onExit(({ exitCode }) => {
      if (this.p !== p) return;
      if (exitCode === 0) { this.stop(); this.set({ phase: 'done', url: null, error: null }); return; }
      const why = plain(out).split(/\r?\n/).map((l) => l.trim()).filter(Boolean).at(-1)?.replace(/\b\w+:\/\/\S+/g, '…').slice(0, 240);
      this.fail(why || 'Claude ended the sign-in. Try again.');
    });
  }
  code(v: unknown): string | null {
    const c = typeof v === 'string' ? v.trim() : '';
    if (!this.p || this.state.phase !== 'code') return 'no sign-in is waiting';
    if (!/^[\x21-\x7e]{6,4000}$/.test(c)) return 'Copy the whole address of the page you ended on';
    this.set({ phase: 'checking', error: null }); this.p.write(`${c}\r`); return null;
  }
  cancel() { this.stop(); }
}
