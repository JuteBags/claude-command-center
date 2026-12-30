// Claude Code's own account and defaults on this machine, for Settings → Claude. Not tied to any agent: the sign-in is
// done by `claude auth login`, run here in the background. It prints a link, the owner signs in on Claude's page and
// pastes the one-time code. CCC never sees a password, and never logs or stores the link or the code.
import { EventEmitter } from 'node:events';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { claudeConfigDir, resolveClaude } from './config.ts';

export interface Login { phase: 'idle' | 'starting' | 'code' | 'checking' | 'done' | 'failed'; method: 'claudeai' | 'console' | null; url: string | null; error: string | null; startedAt: number | null }
const IDLE: Login = { phase: 'idle', method: null, url: null, error: null, startedAt: null };
/** A sign-in nobody finishes ends after this long. */
const LOGIN_MS = 15 * 60_000;
class Refused extends Error { status: number; constructor(status: number, m: string) { super(m); this.status = status; } }

/** The terminal's escapes (Claude prints the link as a terminal hyperlink) out of `s`. */
export const plain = (s: string) => s.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, ' ').replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');
/** The sign-in link in what `claude auth login` printed: https, and on Claude's own sites only. */
export function signInLink(out: string): string | null {
  for (const m of out.matchAll(/https:\/\/[^\s\x07\x1b]+/g)) {
    try { const u = new URL(m[0]); if (/(^|\.)(claude\.ai|claude\.com|anthropic\.com)$/.test(u.hostname) && /\/oauth\//.test(u.pathname) && u.search) return u.href; } catch { /* not a link */ }
  }
  return null;
}
/** Why it failed, in Claude's words. */
export const loginError = (out: string) => (/(?:Couldn't log in|Login failed|Error):?\s*([^\n]+)/i.exec(plain(out))?.[1]?.trim() ?? 'Claude ended the sign-in. Get a new link and try again.').slice(0, 300);

/** Half a code was pasted: Claude says so and goes on waiting for the whole one (the sign-in doesn't end). */
export const wantsFullCode = (out: string) => /doesn['’]t look like the full code/i.test(out);

export class ClaudeLogin extends EventEmitter {
  state: Login = IDLE;
  private p: ChildProcess | null = null;
  private timer: NodeJS.Timeout | null = null;
  private bin: string;
  constructor(bin: string) { super(); this.bin = bin; }
  private set(s: Partial<Login>) { this.state = { ...this.state, ...s }; this.emit('change', this.state); }
  private end() { if (this.timer) clearTimeout(this.timer); this.timer = null; const p = this.p; this.p = null; if (p && p.exitCode === null) p.kill('SIGTERM'); }
  start(method: 'claudeai' | 'console') {
    const bin = resolveClaude(this.bin);
    if (!bin) throw new Refused(501, 'Claude Code is not installed on this machine');
    this.end();
    this.state = { ...IDLE, phase: 'starting', method, startedAt: Date.now() }; this.emit('change', this.state);
    // The page is opened on the owner's own device, not on this machine.
    const p = this.p = spawn(bin, ['auth', 'login', `--${method}`], { cwd: os.homedir(), stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, BROWSER: 'true', NO_COLOR: '1' } });
    let out = '';
    const got = (d: Buffer) => {
      if (this.p !== p) return;
      out = (out + d.toString('utf8')).slice(-20_000);
      if (this.state.phase === 'starting' && /paste code/i.test(out)) { const url = signInLink(out); if (url) this.set({ phase: 'code', url }); }
      if (this.state.phase === 'checking' && wantsFullCode(out)) { out = ''; this.set({ phase: 'code', error: 'That isn’t the whole code. Copy all of it, including the # in the middle.' }); }
    };
    p.stdout!.on('data', got); p.stderr!.on('data', got);
    p.stdin!.on('error', () => { /* it ended first: 'close' says why */ });
    p.on('error', () => { if (this.p === p) { this.end(); this.set({ phase: 'failed', url: null, error: 'Claude could not be started' }); } });
    p.on('close', (code) => {
      if (this.p !== p) return; // cancelled, or a newer one
      this.end();
      if (code === 0) this.set({ phase: 'done', url: null, error: null }); else this.set({ phase: 'failed', url: null, error: loginError(out) });
    });
    this.timer = setTimeout(() => { if (this.p === p) { this.end(); this.set({ phase: 'failed', url: null, error: 'The sign-in was not finished in 15 minutes. Get a new link.' }); } }, LOGIN_MS);
    this.timer.unref();
    return this.state;
  }
  code(code: unknown) {
    const c = typeof code === 'string' ? code.trim() : '';
    if (!this.p || this.state.phase !== 'code') throw new Refused(409, 'no sign-in is waiting for a code');
    if (!/^[\x21-\x7e]{6,2000}$/.test(c)) throw new Refused(400, 'that does not look like the code');
    this.set({ phase: 'checking', error: null });
    this.p.stdin!.write(`${c}\n`);
    return this.state;
  }
  cancel() { this.end(); this.state = IDLE; this.emit('change', this.state); return this.state; }
  logout(): Promise<void> {
    const bin = resolveClaude(this.bin);
    if (!bin) throw new Refused(501, 'Claude Code is not installed on this machine');
    this.cancel();
    return new Promise((resolve, reject) => execFile(bin, ['auth', 'logout'], { timeout: 30_000 }, (e) => (e ? reject(new Refused(502, 'Claude could not sign out. Try /logout in a Terminal.')) : resolve())));
  }
}

const configFile = () => (process.env.CLAUDE_CONFIG_DIR ? path.join(claudeConfigDir(), '.claude.json') : path.join(os.homedir(), '.claude.json'));
const readJson = (f: string) => { try { const v = JSON.parse(fs.readFileSync(f, 'utf8')); return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, any> : null; } catch { return null; } };

export function account(): { email: string | null; org: string | null; plan: string | null } | null {
  const o = readJson(path.join(claudeConfigDir(), '.credentials.json'))?.claudeAiOauth;
  if (!o?.accessToken && !o?.refreshToken) return null;
  const a = readJson(configFile())?.oauthAccount, s = (v: unknown) => (typeof v === 'string' && v ? v : null);
  return { email: s(a?.emailAddress), org: s(a?.organizationName), plan: s(o.subscriptionType) };
}

// ---- defaults for new sessions (~/.claude/settings.json) ----
// Only these: nothing that decides what an agent may do (permissions, hooks, environment) is changed from here.
const bool = (v: unknown) => typeof v === 'boolean';
export const SETTINGS: Record<string, (v: unknown) => boolean> = {
  model: (v) => typeof v === 'string' && /^[a-z0-9][a-z0-9.\-]{1,60}(\[1m\])?$/i.test(v),
  outputStyle: (v) => typeof v === 'string' && v.length <= 80 && !/[\x00-\x1f]/.test(v) && v.trim() !== '',
  language: (v) => typeof v === 'string' && /^[\p{L}\p{M} ()\-]{2,40}$/u.test(v),
  effortLevel: (v) => ['low', 'medium', 'high', 'xhigh'].includes(v as string),
  alwaysThinkingEnabled: bool, autoCompactEnabled: bool, showThinkingSummaries: bool,
  cleanupPeriodDays: (v) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 3650,
};
const settingsFile = () => path.join(claudeConfigDir(), 'settings.json');
export function claudeSettings(): Record<string, unknown> {
  const s = readJson(settingsFile()) ?? {};
  return Object.fromEntries(Object.entries(SETTINGS).map(([k, ok]) => [k, ok(s[k]) ? s[k] : null]));
}
/** Change one key and nothing else; null takes it out (Claude's own default). */
export function setClaudeSetting(key: unknown, value: unknown): Record<string, unknown> {
  if (typeof key !== 'string' || !Object.hasOwn(SETTINGS, key)) throw new Refused(400, 'that setting cannot be changed here');
  if (value !== null && !SETTINGS[key](value)) throw new Refused(400, `not a value for ${key}`);
  // Follow a link (dotfiles): the file it points to is the one to replace.
  let f = settingsFile(); try { f = fs.realpathSync(f); } catch { /* not there yet */ }
  let s: Record<string, any> = {}, mode = 0o600;
  if (fs.existsSync(f)) {
    const was = readJson(f); // a file Claude can't read either: never replace it
    if (!was) throw new Refused(409, 'Claude’s settings file has a mistake in it. Ask an agent to fix it first.');
    s = was; mode = fs.statSync(f).mode & 0o777;
  }
  if (value === null) delete s[key]; else s[key] = value;
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = `${f}.ccc-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2) + '\n', { mode }); fs.renameSync(tmp, f);
  return claudeSettings();
}
export function outputStyles(): string[] {
  const own: string[] = [];
  try {
    for (const n of fs.readdirSync(path.join(claudeConfigDir(), 'output-styles'))) if (n.endsWith('.md')) {
      const head = fs.readFileSync(path.join(claudeConfigDir(), 'output-styles', n), 'utf8').slice(0, 2000);
      own.push(/^---[\s\S]*?^name:\s*["']?([^"'\n]+)/m.exec(head)?.[1].trim() || n.slice(0, -3));
    }
  } catch { /* none */ }
  return ['default', 'Proactive', 'Explanatory', 'Learning', ...own.filter((x, i) => own.indexOf(x) === i)];
}
let version: { bin: string; at: number; v: string } | null = null;
export async function claudeVersion(cfgBin: string): Promise<string | null> {
  const bin = resolveClaude(cfgBin); if (!bin) return null;
  let at = 0; try { at = fs.statSync(bin).mtimeMs; } catch { /* gone */ }
  if (version?.bin === bin && version.at === at) return version.v;
  return new Promise((r) => execFile(bin, ['--version'], { timeout: 8000 }, (e, out) => { const v = /^\S+/.exec(out ?? '')?.[0]; if (!e && v) version = { bin, at, v }; r(e || !v ? null : v); }));
}
