// Slash commands an agent understands: Claude Code built-ins, plus the user's and project's custom
// commands (.claude/commands/**/*.md) and skills (.claude/skills/*/SKILL.md). Names and descriptions only.
import fs from 'node:fs';
import path from 'node:path';
import { claudeConfigDir } from './config.ts';

export interface SlashCommand { name: string; description: string; source: 'built-in' | 'user' | 'project' | 'skill' }

const BUILT_IN: [string, string][] = [
  ['compact', 'Summarise the conversation to free context'], ['clear', 'Start a fresh conversation'],
  ['context', 'Show what is using the context window'], ['cost', 'Token usage and cost'],
  ['model', 'Switch model'], ['effort', 'Set reasoning effort'], ['rename', 'Rename this session'],
  ['resume', 'Resume another session'], ['review', 'Review the current changes'], ['status', 'Account and session status'],
  ['permissions', 'View or change permission rules'], ['mcp', 'Manage MCP servers'], ['memory', 'Edit memory files'],
  ['todos', 'Show the todo list'], ['agents', 'Manage subagents'], ['hooks', 'View hooks'], ['config', 'Settings'],
  ['doctor', 'Check the installation'], ['init', 'Create a CLAUDE.md for this project'], ['export', 'Export the conversation'],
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
