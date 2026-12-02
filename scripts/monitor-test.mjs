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

  // Secrets never on a command line (ps shows argv to every user), but the agent still gets them.
  const ID2 = 'f00dfeed02', SECRET = 'tok-' + Math.random().toString(36).slice(2);
  const fsm = await import('node:fs'), pathm = await import('node:path');
  const outFile = pathm.join(os.tmpdir(), `ccc-env-${ID2}`);
  try { fsm.rmSync(outFile, { force: true }); } catch { /* none */ }
  let h2 = null;
  try {
    h2 = new TmuxBackend().spawn({ id: ID2, cwd: os.tmpdir(), file: 'sh', args: ['-c', `printf %s "$CCC_HOOK_TOKEN" > ${outFile}; sleep 20`], env: { ...process.env, CCC_HOOK_TOKEN: SECRET, CCC_AGENT: 'x' }, cols: 80, rows: 24 });
    await wait(800);
    const startCmd = execFileSync('tmux', ['-L', 'ccc', 'list-panes', '-t', `ccc-${ID2}`, '-F', '#{pane_start_command}'], { encoding: 'utf8' });
    check('the tmux command line has no secret', !startCmd.includes(SECRET), startCmd.slice(0, 200));
    const psAll = execFileSync('ps', ['-eo', 'args'], { encoding: 'utf8' });
    check('no process argv has the secret', !psAll.includes(SECRET));
    let globalEnv = '';
    try { globalEnv = execFileSync('tmux', ['-L', 'ccc', 'show-environment', '-g'], { encoding: 'utf8' }); } catch { /* none */ }
    check("the tmux server's environment has no secret", !globalEnv.includes(SECRET));
    check('the agent still receives it', fsm.existsSync(outFile) && fsm.readFileSync(outFile, 'utf8') === SECRET);
    const ccchome = process.env.CCC_HOME ?? pathm.join(os.homedir(), '.config', 'ccc');
    const left = fsm.existsSync(pathm.join(ccchome, 'run')) ? fsm.readdirSync(pathm.join(ccchome, 'run')).filter((f) => f.startsWith(ID2)) : [];
    check('the env file is deleted after start', left.length === 0, left.join(','));
  } finally {
    try { h2?.kill(); } catch { /* fine */ }
    try { execFileSync('tmux', ['-L', 'ccc', 'kill-session', '-t', `ccc-${ID2}`], { stdio: 'ignore' }); } catch { /* gone */ }
    try { fsm.rmSync(outFile, { force: true }); } catch { /* none */ }
  }
} finally {
  try { execFileSync('tmux', ['-L', 'ccc', 'kill-session', '-t', `ccc-${ID}`], { stdio: 'ignore' }); } catch { /* gone */ }
}
console.log(fail ? `\n${fail} failed` : '\nall passed');
process.exit(fail ? 1 : 0);
