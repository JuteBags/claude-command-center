// Monitor test (Linux): a fake agent in tmux (`ccc-<id>`) that starts child processes. Checks the process
// list, the agent's tree and its sums, and the stop rules (child: yes; the agent's own process: no; root: no).
// Run: node scripts/monitor-test.mjs
import { execFileSync } from 'node:child_process';
import os from 'node:os';

if (process.platform !== 'linux') { console.log('skip: Linux only'); process.exit(0); }
const mon = await import('../server/monitor.ts');
const ID = 'f00dfeed01';
let fail = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ' ' + info}`); if (!ok) fail++; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
try {
  execFileSync('tmux', ['-L', 'ccc', 'new-session', '-d', '-s', `ccc-${ID}`, 'sh', '-c', 'sleep 301 & sleep 302 & wait']);
  await wait(800);
  const snap = await mon.snapshot([{ id: ID, name: 'fake' }]);
  check('snapshot is supported on Linux', snap.supported === true);
  check('process list has rows with pid/user/cpu/rss/command', snap.processes.length > 5 && snap.processes.every((p) => p.pid > 0 && p.user && typeof p.cpu === 'number' && p.command !== undefined));
  const a = snap.agents.find((x) => x.agentId === ID);
  check('the fake agent is found by its tmux pane', !!a, JSON.stringify(snap.agents.map((x) => x.agentId)));
  const kids = a?.procs.filter((p) => /^sleep 30[12]$/.test(p.command)) ?? [];
  check('its tree holds both children', kids.length === 2, JSON.stringify(a?.procs.map((p) => p.command)));
  check('sums are numbers', typeof a?.cpu === 'number' && a.rssKb > 0);
  check('system rates and load are there', Array.isArray(snap.system.load) && snap.system.cpus > 0);
  const err = async (f) => { try { await f(); return null; } catch (e) { return e.message; } };
  check("the agent's own process can't be stopped", /itself/.test(await err(() => mon.stopProcess(a.panePid, false)) ?? ''));
  check('pid 1 (root) is never stopped', /root|CCC user|own process tree/.test(await err(() => mon.stopProcess(1, false)) ?? ''));
  check('a process outside any agent is refused', /own process tree/.test(await err(() => mon.stopProcess(process.pid, false)) ?? ''));
  const victim = kids[0];
  check('a child of the agent can be stopped', (await err(() => mon.stopProcess(victim.pid, false))) === null);
  await wait(300);
  const after = await mon.processes();
  check('…and it is gone', !after.some((p) => p.pid === victim.pid));
  check('ran as', true, os.userInfo().username);
  // Waking an agent whose tmux session is still running (CCC had lost track of it) attaches, never "duplicate session".
  const { TmuxBackend } = await import('../server/backend/tmux.ts');
  let h = null, why = null;
  try { h = new TmuxBackend().spawn({ id: ID, cwd: os.homedir(), file: 'sh', args: ['-c', 'sleep 5'], env: { ...process.env }, cols: 80, rows: 24 }); } catch (e) { why = e.message; }
  check('starting an agent that is already running attaches to it', !!h && !why, why ?? '');
  try { h?.detach(); } catch { /* fine */ }
} finally {
  try { execFileSync('tmux', ['-L', 'ccc', 'kill-session', '-t', `ccc-${ID}`], { stdio: 'ignore' }); } catch { /* gone */ }
}
console.log(fail ? `\n${fail} failed` : '\nall passed');
process.exit(fail ? 1 : 0);
