// Slash commands an agent understands, as Claude Code itself lists them: we ask a short-lived `claude -p`
// for its command list over the SDK control protocol (the `initialize` reply and `commands_changed`), with
// no prompt, so no turn and no tokens. That covers new built-ins (/advisor, /fast…), plugins, skills and MCP
// prompts. A static list adds the interactive-only built-ins it leaves out (/exit, /resume…), and the
// user's and project's .claude/commands and skills cover the time before the first answer.
// The list is cached per folder (in CCC_HOME, so an asleep agent has it too) and refreshed when stale.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { CCC_HOME, claudeConfigDir } from './config.ts';

export interface SlashCommand { name: string; description: string; source: 'built-in' | 'user' | 'project' | 'skill' | 'plugin'; hint?: string }

const BUILT_IN: [string, string][] = [
  ['compact', 'Summarise the conversation to free context'], ['clear', 'Start a fresh conversation'],
  ['context', 'Show what is using the context window'], ['cost', 'Token usage and cost'],
  ['model', 'Switch model'], ['effort', 'Set reasoning effort'], ['rename', 'Rename this session'],
  ['resume', 'Resume another session'], ['review', 'Review the current changes'], ['status', 'Account and session status'],
  ['permissions', 'View or change permission rules'], ['mcp', 'Manage MCP servers'], ['memory', 'Edit memory files'],
  ['todos', 'Show the todo list'], ['agents', 'Manage subagents'], ['hooks', 'View hooks'], ['config', 'Settings'],
  ['doctor', 'Check the installation'], ['init', 'Create a CLAUDE.md for this project'], ['export', 'Export the conversation'],
  ['login', 'Sign in to Claude'], ['logout', 'Sign out of Claude'], ['usage', 'Plan limits and who used what'],
  ['voice', 'Voice dictation'], ['exit', 'End the session'],
];

function frontmatter(file: string): Record<string, string> {
  try {
    const head = fs.readFileSync(file, 'utf8').slice(0, 4000);
    const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(head);
    const out: Record<string, string> = {};
    if (m) for (const line of m[1].split(/\r?\n/)) { const kv = /^(\w[\w-]*):\s*(.*)$/.exec(line); if (kv) out[kv[1]] = kv[2].replace(/^["']|["']$/g, '').trim(); }
    if (!out.description) out.description = head.replace(/^---[\s\S]*?---/, '').split(/\r?\n/).find((l) => l.trim() && !l.startsWith('#'))?.trim() ?? '';
    return out;
  } catch { return {}; }
}

function scanCommands(dir: string, source: SlashCommand['source'], out: SlashCommand[], prefix = '') {
  let entries: fs.Dirent[] = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) scanCommands(p, source, out, `${prefix}${e.name}:`);
    else if (e.name.endsWith('.md')) out.push({ name: prefix + e.name.slice(0, -3), description: frontmatter(p).description?.slice(0, 120) ?? '', source });
  }
}

function scanSkills(dir: string, out: SlashCommand[]) {
  let entries: fs.Dirent[] = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const f = path.join(dir, e.name, 'SKILL.md');
    if (!fs.existsSync(f)) continue;
    const fm = frontmatter(f);
    out.push({ name: fm.name || e.name, description: (fm.description ?? '').slice(0, 120), source: 'skill' });
  }
}

/** What `claude -p` reports: name, description, argument hint, built-in or not. */
interface ClaudeCommand { name: string; description?: string; argumentHint?: string; builtin?: boolean }

/**
 * Ask Claude Code for its command list in `cwd`: start it in SDK mode, send `initialize`, keep the latest
 * list (the reply, then any `commands_changed` while MCP servers connect), and end it. Never sends a prompt.
 */
export function askClaudeCommands(claudeBin: string, cwd: string, { settleMs = 3000, timeoutMs = 15000 } = {}): Promise<ClaudeCommand[] | null> {
  return new Promise((resolve) => {
    let list: ClaudeCommand[] | null = null;
    let settle: NodeJS.Timeout | null = null;
    let buf = '';
    let done = false;
    const p = spawn(claudeBin, ['-p', '--output-format', 'stream-json', '--verbose', '--input-format', 'stream-json'], {
      cwd, stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, CLAUDE_CODE_ENTRYPOINT: 'ccc-commands' },
    });
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer); if (settle) clearTimeout(settle);
      try { p.stdin.end(); } catch { /* gone */ }
      setTimeout(() => { if (p.exitCode === null) p.kill('SIGTERM'); }, 500);
      resolve(list);
    };
    const timer = setTimeout(finish, timeoutMs);
    const got = (cmds: unknown) => {
      if (!Array.isArray(cmds)) return;
      list = cmds.filter((c) => c && typeof c.name === 'string') as ClaudeCommand[];
      if (settle) clearTimeout(settle);
      settle = setTimeout(finish, settleMs);
    };
    p.stdout.on('data', (d: Buffer) => {
      buf += d.toString('utf8');
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        let m: any;
        try { m = JSON.parse(line); } catch { continue; }
        if (m.type === 'control_response') got(m.response?.response?.commands ?? m.response?.commands);
        else if (m.type === 'system' && m.subtype === 'commands_changed') got(m.commands);
      }
    });
    p.on('error', finish);
    p.on('exit', finish);
    p.stdin.on('error', () => {});
    p.stdin.write(JSON.stringify({ type: 'control_request', request_id: 'ccc-commands', request: { subtype: 'initialize' } }) + '\n');
  });
}

const CACHE_FILE = path.join(CCC_HOME, 'commands-cache.json');
const STALE_MS = 10 * 60_000;
let cache: Record<string, { at: number; list: ClaudeCommand[] }> | null = null;
const asking = new Map<string, Promise<void>>();
function loadCache() {
  if (cache) return cache;
  try { cache = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')); } catch { cache = {}; }
  return cache!;
}
function refresh(claudeBin: string, cwd: string): Promise<void> {
  let job = asking.get(cwd);
  if (!job) {
    job = askClaudeCommands(claudeBin, cwd).then((list) => {
      if (!list?.length) return;
      const c = loadCache();
      c[cwd] = { at: Date.now(), list };
      try { fs.writeFileSync(CACHE_FILE, JSON.stringify(c), { mode: 0o600 }); } catch { /* read-only */ }
    }).finally(() => asking.delete(cwd));
    asking.set(cwd, job);
  }
  return job;
}

/** The menu for an agent in `cwd`: Claude Code's own list (cached; waits for it only the first time). */
export async function agentCommands(claudeBin: string, cwd: string, { wait = true } = {}): Promise<SlashCommand[]> {
  const hit = loadCache()[cwd];
  if (!hit || Date.now() - hit.at > STALE_MS) {
    const job = refresh(claudeBin, cwd);
    if (!hit && wait) await job;
  }
  return mergeCommands(loadCache()[cwd]?.list ?? [], slashCommands(cwd));
}

/** Claude's own list first (it knows plugins, skills, MCP and new built-ins), then what only we know. */
export function mergeCommands(claude: ClaudeCommand[], local: SlashCommand[]): SlashCommand[] {
  const localBy = new Map(local.map((c) => [c.name, c]));
  const out: SlashCommand[] = claude.filter((c) => !c.name.startsWith('_')).map((c) => ({
    name: c.name,
    description: (c.description ?? '').replace(/\s+/g, ' ').trim().slice(0, 160),
    source: c.builtin && !c.name.includes(':') ? 'built-in' : localBy.get(c.name)?.source ?? (c.name.includes(':') ? 'plugin' : 'skill'),
    ...(c.argumentHint ? { hint: c.argumentHint } : {}),
  }));
  const seen = new Set(out.map((c) => c.name));
  for (const c of local) if (!seen.has(c.name)) { seen.add(c.name); out.push(c); }
  return out;
}

export function slashCommands(cwd: string): SlashCommand[] {
  const out: SlashCommand[] = BUILT_IN.map(([name, description]) => ({ name, description, source: 'built-in' }));
  const home = claudeConfigDir();
  scanCommands(path.join(home, 'commands'), 'user', out);
  scanCommands(path.join(cwd, '.claude', 'commands'), 'project', out);
  scanSkills(path.join(home, 'skills'), out);
  scanSkills(path.join(cwd, '.claude', 'skills'), out);
  const seen = new Set<string>();
  return out.filter((c) => (seen.has(c.name) ? false : (seen.add(c.name), true)));
}
