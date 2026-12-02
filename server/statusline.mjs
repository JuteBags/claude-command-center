// Claude Code statusLine for CCC agents (plain JS: it runs on every status update, so it must start fast).
// 1. Sends the session JSON Claude gives the status line (model, context_window, rate_limits, cost) to the
//    daemon, so the phone can show context use and the 5-hour / weekly limits.
// 2. Prints the owner's own status line (their statusLine command from ~/.claude/settings.json, fed the same
//    JSON), so the terminal looks exactly as before. Without one, a short default line.
// Usage (set by CCC through --settings): node statusline.mjs <agentId> <port>
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const [agentId, port] = process.argv.slice(2);
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => { input += c; });
process.stdin.on('end', main);

function report() {
  return new Promise((resolve) => {
    if (!agentId || !port || !process.env.CCC_HOOK_TOKEN) return resolve();
    const req = http.request({ host: '127.0.0.1', port: Number(port), path: `/hook/${agentId}/status`, method: 'POST', timeout: 800,
      headers: { 'content-type': 'application/json', 'x-ccc-token': process.env.CCC_HOOK_TOKEN } }, (res) => { res.resume(); res.on('end', resolve); });
    req.on('error', () => resolve());
    req.on('timeout', () => { req.destroy(); resolve(); });
    req.end(input);
  });
}

function ownerCommand() {
  try {
    const dir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
    const s = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'));
    return s?.statusLine?.type === 'command' && typeof s.statusLine.command === 'string' ? s.statusLine.command : null;
  } catch { return null; }
}

function fallback() {
  try {
    const d = JSON.parse(input);
    const parts = [d?.model?.display_name, d?.context_window?.used_percentage != null ? `ctx ${Math.round(d.context_window.used_percentage)}%` : null,
      d?.rate_limits?.five_hour?.used_percentage != null ? `5h ${Math.round(d.rate_limits.five_hour.used_percentage)}%` : null,
      d?.rate_limits?.seven_day?.used_percentage != null ? `wk ${Math.round(d.rate_limits.seven_day.used_percentage)}%` : null];
    return parts.filter(Boolean).join(' · ');
  } catch { return ''; }
}

async function main() {
  const sent = report();
  const cmd = ownerCommand();
  if (!cmd) { process.stdout.write(fallback()); await sent; return; }
  const p = spawn(cmd, { shell: true, stdio: ['pipe', 'pipe', 'ignore'] });
  let out = '';
  p.stdout.on('data', (c) => { out += c; });
  const done = new Promise((r) => p.on('close', r));
  const kill = setTimeout(() => p.kill(), 3000);
  p.stdin.on('error', () => {});
  p.stdin.end(input);
  await done;
  clearTimeout(kill);
  process.stdout.write(out || fallback());
  await sent;
}
