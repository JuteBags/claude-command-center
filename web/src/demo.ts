// Demo mode (?demo): the whole UI on sample data with no daemon. Every action works against this local
// simulation, so the design can be reviewed and screenshotted anywhere. Sample data only; replace nothing here.
import { getState, setState, toast, upsertAgent, mergeChat } from './store.ts';
import type { LinksView } from './api.ts';
import type { AgentView, ApprovalView, ChatItem, ClaudeLogin, ClaudeSettings, HostInfo, McpServer, McpView, PermissionMode } from './types.ts';

const now = Date.now();
const min = 60_000;
const iso = (t: number) => new Date(t).toISOString();
let seq = 0;
const nid = () => `d${++seq}`;

function agent(p: Partial<AgentView> & { id: string; name: string; cwd: string }): AgentView {
  return {
    sessionId: crypto.randomUUID?.() ?? p.id, mode: 'manual', model: 'opus', createdAt: now - 300 * min,
    lastActive: now - 5 * min, lastText: null, status: 'idle', running: true, activity: null, dialog: null,
    footer: [], usage: { contextTokens: 42_000, outputTokens: 9_800 }, subagents: [], needsSince: null, queued: 0,
    background: null, pinned: false, notify: true, label: null, unread: false, seenAt: now - 60 * min, folder: p.cwd.replace('/home/me', '~'), ...p,
  };
}

const AGENTS: AgentView[] = [
  agent({ id: 'a1', name: 'ludo-web', cwd: '/home/me/work/ludo', status: 'needs-you', needsSince: now - 2 * min, stats: { model: 'Opus 5.5', modelId: 'claude-opus-5-5', contextPct: 12, contextSize: 1_000_000, costUsd: 1.84, at: now },
    activity: 'Waiting: Bash git push', mode: 'acceptEdits', label: 'release 2.5', pinned: true,
    usage: { contextTokens: 118_000, outputTokens: 31_000 }, lastActive: now - 2 * min }),
  agent({ id: 'a2', name: 'kernels', cwd: '/home/me/work/triton-gemm', status: 'working', stats: { model: 'Sonnet 5.5', contextPct: 74, contextSize: 200_000, costUsd: 0.62, at: now }, activity: 'Bash pytest -q tests/test_gemm.py',
    lastActive: now - 1 * min, subagents: [{ id: 's1', type: 'Explore', startedAt: now - 3 * min }], background: '1 shell', mode: 'auto',
    usage: { contextTokens: 64_000, outputTokens: 12_400 } }),
  agent({ id: 'a3', name: 'docs', cwd: '/home/me/work/new-docs', status: 'needs-you', needsSince: now - 6 * min, model: 'sonnet',
    dialog: { key: 'k-trust', title: 'Do you trust the files in this folder?', body: ['/home/me/work/new-docs'], cursor: 0, multi: false, footer: 'Enter to confirm · Esc to exit',
      options: [{ index: 0, label: 'Yes, proceed', checkbox: false, checked: false }, { index: 1, label: 'No, exit', checkbox: false, checked: false }] },
    lastActive: now - 6 * min, usage: { contextTokens: 0, outputTokens: 0 } }),
  agent({ id: 'a4', name: 'api-tests', cwd: '/home/me/work/billing-api', status: 'idle', unread: true, lastActive: now - 12 * min,
    lastText: 'All 214 tests pass. I fixed the two flaky ones in `test_invoices.py`: they depended on the wall clock, so both now freeze time at 2026-01-01. Nothing else changed.' }),
  agent({ id: 'a5', name: 'infra', cwd: '/home/me/work/infra', status: 'needs-you', needsSince: now - 40_000, activity: 'Waiting: Edit terraform/gpu.tf', lastActive: now, mode: 'manual',
    usage: { contextTokens: 22_000, outputTokens: 3_100 } }),
  agent({ id: 'a6', name: 'notebook', cwd: '/home/me/work/triton-gemm', status: 'needs-you', needsSince: now - 4 * min, lastActive: now - 4 * min, mode: 'bypassPermissions',
    activity: 'Waiting: javascript_tool', lastText: 'Plotted the eval curves; the 8B run plateaus after step 12k.' }),
  agent({ id: 'a7', name: 'scraper', cwd: '/home/me/work/scraper', status: 'closed', running: false, lastActive: now - 26 * 60 * min,
    lastText: 'Done. The crawler now respects robots.txt and backs off on 429.' }),
  agent({ id: 'a8', name: 'site', cwd: '/home/me/work/ludo', status: 'closed', running: false, lastActive: now - 3 * 24 * 60 * min, model: 'sonnet' }),
];

const APPROVALS: ApprovalView[] = [
  { id: 'p1', agentId: 'a1', agentName: 'ludo-web', tool: 'Bash', summary: 'git push origin release/2.5',
    input: { command: 'git push origin release/2.5', description: 'Push the release branch' },
    canAlways: false, alwaysLabel: '', risk: ['leaves-box'], quickAllow: false, createdAt: now - 2 * min },
  { id: 'p2', agentId: 'a5', agentName: 'infra', tool: 'Edit', summary: 'terraform/gpu.tf',
    input: { file_path: '/home/me/work/infra/terraform/gpu.tf', old_string: '  instance_type = "g5.xlarge"\n  count         = 1', new_string: '  instance_type = "g6e.xlarge"\n  count         = 2\n  spot          = true' },
    canAlways: true, alwaysLabel: 'Edit in terraform/', risk: ['changes-files'], quickAllow: true, createdAt: now - 40_000 },
  { id: 'p3', agentId: 'a6', agentName: 'notebook', tool: 'mcp__claude-in-chrome__javascript_tool', summary: '{"action":"javascript_exec","tabId":412,"text":"[...document.querySelectorAll(\'table tr\')].length"}',
    input: { action: 'javascript_exec', tabId: 412, text: "const rows = [...document.querySelectorAll('table.results tr')];\nreturn rows.map((r) => r.innerText).slice(0, 20);" },
    canAlways: true, alwaysLabel: 'javascript_tool', risk: [], quickAllow: false, createdAt: now - 4 * min },
  { id: 'p4', agentId: 'a1', agentName: 'ludo-web', tool: 'AskUserQuestion', summary: 'Questions for you',
    input: { questions: [
      { header: 'Release', question: 'Which channel should 2.5 go to first?', multiSelect: false,
        options: [{ label: 'Beta testers', description: 'About 40 people, feedback in a day. Crash reports come back before anyone else sees the build.' },
          { label: 'Staged rollout', description: 'Ten percent of players first, the rest after two quiet days.' },
          { label: 'Everyone', description: 'Ship to all players now. Fastest, but a bad bug reaches everybody at once.' },
          { label: 'Hold the release', description: 'Wait for the next build; nothing changes for players this week.' }] },
      { header: 'Notes', question: 'What goes in the release notes?', multiSelect: true,
        options: [{ label: 'Team chat' }, { label: 'Bot difficulty' }, { label: 'Bug fixes' }] },
    ] }, canAlways: false, alwaysLabel: '', risk: [], quickAllow: false, createdAt: now - 1 * min },
];

const t0 = now - 40 * min;
const CHAT_A1: ChatItem[] = [
  { kind: 'user', id: 'c1', ts: iso(t0), text: "Since your last message:\n- vite :5173 (`vite --port 5173`, pid 4121) exited at 17:19 IST (CCC didn't stop it).\n- shop-test :39159 (`node test.mjs`, pid 4122) exited at 17:19 IST (CCC didn't stop it).\n\nCut release 2.5: bump the version, update the changelog, run the tests, and push the branch." },
  { kind: 'assistant', id: 'c2', ts: iso(t0 + 20_000), text: "I'll bump the version in `package.json`, write the changelog from the merged PRs since 2.4, then run the suite." },
  { kind: 'tool', id: 'c3', ts: iso(t0 + 30_000), name: 'Bash', summary: 'git log --oneline v2.4..HEAD', input: { command: 'git log --oneline v2.4..HEAD' }, result: 'a1c9e02 Team chat in lobby\n77d01b3 Fix double-six bonus\n4be2f10 Bot difficulty levels\n…' },
  { kind: 'tool', id: 'c4', ts: iso(t0 + 50_000), name: 'Edit', summary: '/home/me/work/ludo/package.json', input: { file_path: '/home/me/work/ludo/package.json', old_string: '"version": "2.4.3"', new_string: '"version": "2.5.0"' }, result: 'ok' },
  { kind: 'tool', id: 'c5', ts: iso(t0 + 70_000), name: 'Edit', summary: '/home/me/work/ludo/CHANGELOG.md', input: { file_path: '/home/me/work/ludo/CHANGELOG.md', old_string: '# Changelog\n', new_string: '# Changelog\n\n## 2.5.0\n- Team chat in the lobby\n- Bots with three difficulty levels\n- Fix: a double six now grants exactly one bonus roll\n' }, result: 'ok' },
  { kind: 'tool', id: 'c6', ts: iso(t0 + 140_000), name: 'Bash', summary: 'npm test', input: { command: 'npm test' }, result: 'Test Files  38 passed (38)\n     Tests  412 passed (412)\n  Duration  21.4s' },
  { kind: 'tool', id: 'c6a', ts: iso(t0 + 145_000), name: 'Write', summary: '/home/me/work/ludo/docs/release-2.5.html', input: { file_path: '/home/me/work/ludo/docs/release-2.5.html', content: '<h1>Ludo 2.5</h1><p>Team chat, smarter bots.</p>' }, result: 'ok' },
  { kind: 'tool', id: 'c6b', ts: iso(t0 + 150_000), name: 'Bash', summary: 'git commit -am "Release 2.5.0"', input: { command: 'git commit -am "Release 2.5.0"' }, result: '[release/2.5 9f2c1aa] Release 2.5.0\n 2 files changed, 7 insertions(+), 1 deletion(-)' },
  { kind: 'assistant', id: 'c7', ts: iso(t0 + 160_000), text: '## Release 2.5.0 is ready\n\n- Version bumped to **2.5.0** in `package.json`\n- Changelog has three entries\n- All **412** tests pass\n\nTo try it on your machine:\n\n```bash\ngit fetch origin && git checkout release/2.5.0\nnpm ci && npm run build -- --mode staging --sourcemap --outDir dist/release-2.5.0\nnpm start\n```\n\n![The new lobby with team chat](/home/me/work/ludo/docs/lobby.png)\n\n| Check | Result |\n|---|---|\n| Unit tests | 412 passed |\n| Build | 21.4 s |\n\nRelease notes page: [release-2.5.html](docs/release-2.5.html) · Announcement draft: [on claude.ai](https://claude.ai/artifact/9f3e2a1b-demo)\n\nThe commit is ready. Pushing `release/2.5` needs your OK.' },
];
const CHAT_A4: ChatItem[] = [
  { kind: 'user', id: 'e1', ts: iso(now - 30 * min), text: 'Two invoice tests fail about once a week. Find out why and fix them.' },
  { kind: 'tool', id: 'e2', ts: iso(now - 29 * min), name: 'Grep', summary: 'datetime.now in tests/', input: { pattern: 'datetime.now', path: 'tests/' }, result: 'tests/test_invoices.py:41\ntests/test_invoices.py:88' },
  { kind: 'tool', id: 'e3', ts: iso(now - 25 * min), name: 'Edit', summary: '/home/me/work/billing-api/tests/test_invoices.py', input: { file_path: '/home/me/work/billing-api/tests/test_invoices.py', old_string: 'def test_due_date():\n    inv = make_invoice()', new_string: '@freeze_time("2026-01-01")\ndef test_due_date():\n    inv = make_invoice()' }, result: 'ok' },
  { kind: 'tool', id: 'e4', ts: iso(now - 14 * min), name: 'Bash', summary: 'pytest -q', input: { command: 'pytest -q' }, result: '214 passed in 9.82s' },
  { kind: 'notice', id: 'e4b', ts: iso(now - 13 * min), level: 'block', text: 'Blocked: Bash rm -rf .pytest_cache · denied by your rule Bash(rm:*)' },
  { kind: 'assistant', id: 'e5', ts: iso(now - 12 * min), text: AGENTS[3].lastText! },
  { kind: 'turn', id: 'e6', ts: iso(now - 12 * min), ms: 18 * min },
];

const HOST: HostInfo = {
  label: 'gpu-box', hostname: 'gpu-box-l40s-7f3a9c21e0b4', os: 'Linux 6.8', platform: 'linux 6.8.0-139-generic', cpuPct: 37, cpus: 32, memUsed: 71e9, memTotal: 128e9,
  disks: [{ path: '/', free: 88e9, total: 512e9 }, { path: '/mnt/scratch', free: 0.21e12, total: 2e12 }],
  gpus: [{ name: 'NVIDIA L40S', memUsed: 41.2e9, memTotal: 48e9, util: 93 }],
  health: [{ name: 'vllm :8000', ok: true, ms: 12 }, { name: 'grafana :3000', ok: false, ms: 0 }],
  uptime: 9 * 24 * 3600,
};

export function startDemo() {
  setState({
    conn: 'live', agents: AGENTS, approvals: APPROVALS, host: HOST, pushSubscriptions: 0, vapidPublicKey: null,
    config: { hostLabel: 'gpu-box', workRoot: '/home/me/work', defaultMode: 'manual', modes: ['manual', 'acceptEdits', 'plan', 'auto', 'bypassPermissions'], backend: 'tmux', approvalTimeoutSec: 600, voice: true },
    bypassSkips: ['Bash(git push:*)', 'Bash(rm -rf:*)', 'mcp__slack__send_message'],
    signin: { state: demoOut() ? 'out' : 'in', until: demoOut() ? null : now + 12 * 864e5 },
    limits: { fiveHour: { pct: 48, resetsAt: now + 3 * 3600e3 }, week: { pct: 81, resetsAt: now + 4 * 864e5 }, at: now },
  });
  // A little life: the working agents change what they are doing.
  const acts = ['Bash pytest -q tests/test_gemm.py', 'Read kernels/gemm.py', 'Edit kernels/gemm.py', 'Bash python bench.py --m 4096'];
  let i = 0;
  setInterval(() => {
    const a = getState().agents.find((x) => x.id === 'a2');
    if (a && a.status === 'working') upsertAgent({ ...a, activity: acts[++i % acts.length], lastActive: Date.now() });
  }, 4000);
}

const A = (id: string) => getState().agents.find((a) => a.id === id || a.name === id);
const patch = (id: string, p: Partial<AgentView>) => { const a = A(id); if (a) upsertAgent({ ...a, ...p }); };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));


// A tiny in-memory folder per agent for the Files tab.
const VFS: Record<string, string> = {
  'README.md': '# Ludo\n\nTag-team Ludo for the web.\n\n## Run\n\n    npm install\n    npm run dev\n',
  'package.json': '{\n  "name": "ludo",\n  "version": "2.5.0",\n  "scripts": { "dev": "vite", "test": "vitest" }\n}\n',
  'CHANGELOG.md': '# Changelog\n\n## 2.5.0\n- Team chat in the lobby\n- Bots with three difficulty levels\n- Fix: a double six now grants exactly one bonus roll\n',
  'src/main.ts': "import { start } from './game';\n\nstart(document.getElementById('app')!);\n",
  'src/game.ts': 'export function start(el: HTMLElement) {\n  el.textContent = "Ludo";\n}\n',
  'docs/lobby.png': '',
  'docs/board.png': '',
};
const hashOf = (t: string) => String([...t].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) | 0, 7));
export const demoFileUrl = (p: string) => (/\.(png|jpe?g|gif|webp|svg)$/i.test(p) ? '/icon-512.png' : '#');
function rel(root: string, p: string) { return p.startsWith(root) ? p.slice(root.length).replace(/^\/+/, '') : p.replace(/^\/+/, ''); }

const NOTIFY = { needs: true, done: true, problems: true };

function demoFiles(method: string, path: string, body: any): unknown {
  const fm = /^\/api\/(?:agents\/([^/?]+)|workspace)\/(files|fileop|file)(?:\?path=(.*))?$/.exec(path);
  if (!fm) return undefined;
  const a = fm[1] ? A(decodeURIComponent(fm[1])) : undefined;
  const root = a?.cwd ?? '/home/me/work';
  const p = rel(root, decodeURIComponent(fm[3] ?? body?.path ?? ''));
  if (fm[2] === 'files') {
    const pre = p && p !== '.' ? p.replace(/\/$/, '') + '/' : '';
    const names = new Map<string, boolean>();
    for (const k of Object.keys(VFS)) {
      if (!k.startsWith(pre)) continue;
      const [head, ...more] = k.slice(pre.length).split('/');
      if (!head) continue;
      names.set(head, more.length > 0 || names.get(head) === true);
    }
    const entries = [...names].map(([name, dir]) => ({ name, dir, size: dir ? 0 : (VFS[pre + name] || 'x'.repeat(48_213)).length, mtime: now - 3_600_000 }))
      .sort((x, y) => Number(y.dir) - Number(x.dir) || x.name.localeCompare(y.name));
    const parent = p && p !== '.' ? (p.includes('/') ? p.replace(/\/[^/]+$/, '') : '.') : null;
    return { root, path: p || '.', parent, entries };
  }
  if (fm[2] === 'fileop') {
    const q = rel(root, String(body.path ?? ''));
    const exists = (x: string) => x in VFS || Object.keys(VFS).some((k) => k.startsWith(x + '/'));
    if (body.op === 'mkdir') { if (exists(q)) throw Object.assign(new Error('already there'), { status: 409 }); VFS[q + '/'] = ''; return { path: q }; }
    if (body.op === 'create') { if (exists(q)) throw Object.assign(new Error('already there'), { status: 409 }); VFS[q] = String(body.content ?? ''); return { path: q, hash: hashOf(VFS[q]) }; }
    if (body.op === 'rename') {
      const to = rel(root, String(body.to));
      if (exists(to)) throw Object.assign(new Error('already there'), { status: 409 });
      for (const k of Object.keys(VFS)) if (k === q || k.startsWith(q + '/')) { VFS[to + k.slice(q.length)] = VFS[k]; delete VFS[k]; }
      return { path: to };
    }
    if (body.op === 'trash') { for (const k of Object.keys(VFS)) if (k === q || k.startsWith(q + '/')) delete VFS[k]; return { trashedTo: '~/.ccc/trash' }; }
  }
  if (method === 'GET') {
    if (/\.(png|jpe?g|gif|webp)$/i.test(p)) return { text: '', hash: 'img', type: 'image/png', size: 48_213 };
    if (!(p in VFS)) throw Object.assign(new Error('no such file'), { status: 404 });
    return { text: VFS[p], hash: hashOf(VFS[p]), type: 'text/plain', size: VFS[p].length };
  }
  if (body.hash !== hashOf(VFS[p] ?? '')) throw Object.assign(new Error('changed on disk'), { status: 409 });
  VFS[p] = String(body.content);
  return { hash: hashOf(VFS[p]) };
}

const LINKS: LinksView = { agents: ['notebook'], code: null, computers: [{ id: 'c1', name: 'work-laptop', online: true, createdAt: now - 60 * min, lastSeen: now, waiting: 0,
  info: { os: 'Windows_NT 10.0 x64', claude: '2.1.358 (Claude Code)', mode: 'acceptEdits', relay: true, projects: [
    { name: 'shop-app', folder: 'C:\\Users\\me\\code\\shop-app', brief: '', busy: true, sessions: [{ id: 's1', title: 'Checkout page', at: now, live: 'busy' }, { id: 's4', title: 'shop-ui-ux', at: now - 4 * min, live: 'idle' }, { id: 's2', title: 'Fix login', at: now - 900 * min }] },
    { name: 'notes', folder: 'C:\\Users\\me\\notes', brief: '', busy: false, sessions: [{ id: 's3', title: 'Weekly notes', at: now - 3000 * min }] }] } }] };
// Claude's sign-in, defaults and usage. ?demo&signedout starts signed out; the code "wrong" is refused, any other works.
const demoOut = () => new URLSearchParams(location.search).has('signedout');
const LOGIN0: ClaudeLogin = { phase: 'idle', method: null, url: null, error: null, startedAt: null };
const DEFAULTS: ClaudeSettings = { model: 'opus', outputStyle: null, language: null, effortLevel: null, alwaysThinkingEnabled: null, autoCompactEnabled: null, showThinkingSummaries: null, cleanupPeriodDays: null };
let loginRun = 0;
function demoClaude(method: string, path: string, body: any): unknown {
  const login = (p: Partial<ClaudeLogin>) => setState((s) => ({ claudeLogin: { ...(s.claudeLogin ?? LOGIN0), ...p } }));
  const later = (ms: number, f: () => void) => { const mine = ++loginRun; setTimeout(() => { if (mine === loginRun) f(); }, ms); };
  if (path === '/api/claude') {
    const s = getState();
    return { signin: s.signin, account: s.signin?.state === 'in' ? { email: 'maya@example.com', org: 'Example Studio', plan: 'max' } : null, version: '2.1.360',
      login: s.claudeLogin ?? LOGIN0, settings: { ...DEFAULTS }, outputStyles: ['default', 'Proactive', 'Explanatory', 'Learning', 'plain-words'] };
  }
  if (path.startsWith('/api/claude/usage')) {
    const day = (d: number) => { const t = new Date(now - d * 864e5); return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`; };
    const out = getState().signin?.state === 'out';
    return { at: Date.now(), plan: !out, limits: out ? [] : [
      { kind: 'session', label: 'Current session', pct: 48, resetsAt: now + 1.9 * 3600e3, severity: 'normal' },
      { kind: 'weekly_all', label: 'Current week (all models)', pct: 81, resetsAt: now + 2.6 * 864e5, severity: 'warning' },
      { kind: 'weekly_scoped', label: 'Opus, this week', pct: 34, resetsAt: now + 2.6 * 864e5, severity: 'normal' }],
      extra: { enabled: false, reason: null },
      byAgent: [
        { id: 'a2', name: 'kernels', tokens: 9_840_000, output: 412_000, models: { 'claude-opus-5-6': 9_100_000, 'claude-haiku-5-5': 740_000 } },
        { id: 'a1', name: 'ludo-web', tokens: 6_210_000, output: 288_000, models: { 'claude-opus-5-6': 6_210_000 } },
        { id: 'a5', name: 'infra', tokens: 2_950_000, output: 97_000, models: { 'claude-sonnet-5-6': 2_950_000 } },
        { id: 'a4', name: 'api-tests', tokens: 1_120_000, output: 51_000, models: { 'claude-opus-5-6': 1_120_000 } },
        { id: null, name: 'Other sessions', tokens: 430_000, output: 12_000, models: { 'claude-sonnet-5-6': 430_000 } }],
      byDay: [2_100_000, 3_400_000, 1_250_000, 380_000, 5_200_000, 4_720_000, 3_500_000].map((tokens, i) => ({ day: day(6 - i), tokens })) };
  }
  if (path === '/api/claude/settings') { (DEFAULTS as any)[body.key] = body.value; return { ok: true }; }
  if (path === '/api/claude/login') { login({ ...LOGIN0, phase: 'starting', method: body.method, startedAt: Date.now() }); later(700, () => login({ phase: 'code', url: 'https://claude.example/sign-in?request=demo-1234' })); return { ok: true }; }
  if (path === '/api/claude/login/code') {
    login({ phase: 'checking', error: null });
    later(900, () => { if (body.code === 'half') login({ phase: 'code', error: 'That isn’t the whole code. Copy all of it, including the # in the middle.' });
      else if (body.code === 'wrong') login({ phase: 'failed', url: null, error: 'That code wasn’t accepted. It may be incomplete, expired, already used, or from an earlier sign-in attempt.' });
      else { login({ phase: 'done', url: null }); setState({ signin: { state: 'in', until: Date.now() + 30 * 864e5 } }); } });
    return { ok: true };
  }
  if (path === '/api/claude/login/cancel') { loginRun++; login({ ...LOGIN0 }); return { ok: true }; }
  if (path === '/api/claude/logout') { login({ ...LOGIN0 }); setState({ signin: { state: 'out', until: null } }); return { ok: true }; }
  return undefined;
}
// One chat's MCP servers. "half" and "wrong" behave as in Claude's sign-in.
const MCP: Record<string, McpView> = {};
const srv = (id: string, from: McpServer['from'], state: McpServer['state'], p: Partial<McpServer> = {}): McpServer => ({ id, name: id, kind: 'http', from, state, tools: null, host: `${id}.example.com`, error: null, on: state !== 'off', canRemove: from === 'chat', canSignIn: state === 'needs-auth', ...p });
function demoMcp(id: string, what: string | undefined, b: any, fresh = false): McpView {
  const v = MCP[id] ??= id === 'a5' ? { at: now, checking: false, restart: false, login: null, servers: [] } : { at: now - 40 * min, checking: false, restart: false, login: null, servers: [
    srv('tickets', 'project', 'needs-auth'), srv('design-files', 'machine', 'connected', { tools: 12 }), srv('team-wiki', 'project', 'connected', { tools: 4 }),
    srv('metrics', 'project', 'failed', { error: 'metrics.example.com did not answer in 10 s' }), srv('browser', 'plugin', 'off', { kind: 'stdio', host: null })] };
  const say = () => window.dispatchEvent(new CustomEvent('ccc:mcp', { detail: id }));
  // One agent with a real account's long list; the box has never looked at it, so the first answer is empty.
  if (id === 'a1' && !what && v.at && !v.servers.some((x) => x.from === 'claude.ai' && x.id === 'c1')) {
    v.servers = []; v.at = null; v.checking = true;
    const names = ['Calendar', 'Mail', 'Drive', 'Whiteboard', 'Design tool', 'Issue tracker', 'Notes', 'CRM', 'Help desk', 'Forms', 'Payments', 'Analytics', 'Papers', 'Trials', 'Compounds', 'Preprints', 'Meetings', 'Recorder', 'Slides', 'Sheets', 'Docs', 'Chat', 'Tasks', 'Boards', 'Storage', 'Signatures', 'Surveys'];
    setTimeout(() => { v.checking = false; v.at = Date.now(); v.servers = [srv('design-files', 'machine', 'connected', { tools: 12 }), srv('ludo-tools', 'project', 'connected', { tools: 4 }), srv('tickets', 'project', 'needs-auth'), srv('browser', 'plugin', 'off', { kind: 'stdio', host: null }),
      ...names.map((name, i) => srv(`c${i + 1}`, 'claude.ai', i % 2 ? 'needs-auth' : 'connected', { name, kind: 'connector', host: null, tools: i % 2 ? null : 5 + i, canSignIn: false }))]; say(); }, 1500);
    return structuredClone(v);
  }
  const s = v.servers.find((x) => x.id === (b?.id ?? v.login?.id));
  const a = A(id), awake = a && a.status !== 'closed';
  if (!what) { if (!v.checking && v.at! < Date.now() - 60_000 || fresh) { v.checking = true; setTimeout(() => { v.checking = false; v.at = Date.now(); say(); }, 1500); } }
  else if (what === 'toggle' && s) { s.on = b.on; s.state = b.on ? 'unknown' : 'off'; v.restart = !!awake; }
  else if (what === 'add') { if (v.servers.some((x) => x.name === b.name)) throw Object.assign(new Error(`This chat already has a server called ${b.name}`), { status: 409 }); v.servers.push(srv(b.name, 'chat', 'unknown', { kind: b.transport, host: new URL(b.url).host })); v.restart = !!awake; }
  else if (what === 'remove') { v.servers = v.servers.filter((x) => x.id !== b.id); v.restart = !!awake; }
  else if (what === 'login') { v.login = { id: b.id, phase: 'starting', url: null, error: null, startedAt: Date.now() }; setTimeout(() => { if (v.login?.phase === 'starting') { v.login = { ...v.login, phase: 'code', url: `https://${b.id}.example.com/authorize?request=demo-1234` }; say(); } }, 600); }
  else if (what === 'login/code' && v.login) { v.login = { ...v.login, phase: 'checking', error: null }; setTimeout(() => { if (!v.login) return;
    if (b.code === 'half') v.login = { ...v.login, phase: 'code', error: 'That isn’t the whole address. Copy all of it.' };
    else if (b.code === 'wrong') v.login = { ...v.login, phase: 'failed', url: null, error: 'The sign-in was refused.' };
    else { v.login = { ...v.login, phase: 'done', url: null }; if (s) Object.assign(s, { state: 'connected', tools: 7, canSignIn: false }); v.restart = !!awake; } say(); }, 700); }
  else if (what === 'login/cancel') v.login = null;
  else if (what === 'apply') { if (a && (a.status === 'working' || a.status === 'needs-you') && !b?.stopTurn) throw Object.assign(new Error(`${a.name} is busy`), { status: 409 }); v.restart = false; for (const x of v.servers) if (x.state === 'unknown') Object.assign(x, { state: 'connected', tools: 3 }); }
  return structuredClone(v);
}
export async function demoApi(method: string, path: string, body: any): Promise<unknown> {
  await wait(120);
  const mcp = /^\/api\/agents\/([^/]+)\/mcp(?:\/(.+))?$/.exec(path.split('?')[0]);
  if (mcp) return demoMcp(decodeURIComponent(mcp[1]), mcp[2], body, path.includes('fresh=1'));
  if (path.startsWith('/api/claude')) return demoClaude(method, path, body);
  const files = demoFiles(method, path, body);
  if (path === '/api/notify-prefs') { if (method === 'POST') Object.assign(NOTIFY, body); return { ...NOTIFY }; }
  if (path === '/api/update') return method === 'POST' ? { ok: true, note: 'demo' } : { canUpdate: true, current: 'e9f00d3', latest: '7b1c2aa', running: false,
    changes: [{ sha: '7b1c2aa', date: new Date(now - 2 * 3600e3).toISOString(), subject: 'Live voice: words appear as you talk' }, { sha: '5d0e911', date: new Date(now - 26 * 3600e3).toISOString(), subject: "Answer Claude's questions from the notification" }] };
  if (method === 'POST' && path === '/api/box/label') { HOST.label = String(body?.label ?? '').trim().slice(0, 32) || HOST.hostname!; return { ok: true, hostLabel: HOST.label }; }
  if (path === '/api/links/code') { LINKS.code = { until: Date.now() + 10 * min }; return { code: 'K7QM-4XHP', until: LINKS.code.until, host: 'ccc-box.example.ts.net' }; }
  if (path === '/api/links/remove') LINKS.computers = LINKS.computers.filter((c) => c.id !== body?.id);
  if (path === '/api/links/agents') LINKS.agents = body?.agents ?? [];
  if (path.startsWith('/api/links/recent')) return [
    { id: 'm2', dir: 'in', from: 'Claude in shop-app', to: 'notebook', text: 'Which chart type fits monthly sales by region?', state: 'done', created: now - 6 * min, reply: 'Small multiples: one line per region, same scale.', error: null, denied: null },
    { id: 'm1', dir: 'out', from: 'notebook', to: 'shop-app', text: 'Is the checkout page ready for a review?', state: 'done', created: now - 25 * min, reply: 'Almost. The error state for a declined card is missing; the rest is done and tested at phone size.', error: null, denied: null }];
  if (path.startsWith('/api/links')) return structuredClone(LINKS);
  if (path === '/api/update/log') return { log: ['git pull', 'npm ci', 'restarting ccc…'].join('\n') };
  if (files !== undefined) return files;
  const m = /^\/api\/agents\/([^/]+)\/([a-z]+)$/.exec(path);
  if (method === 'GET' && m?.[2] === 'chat') {
    return ({ a1: CHAT_A1, a4: CHAT_A4 } as Record<string, ChatItem[]>)[m[1]] ?? [];
  }
  if (method === 'GET' && path.startsWith('/api/fs')) {
    const p = new URLSearchParams(path.split('?')[1] ?? '').get('path') ?? '/home/me/work';
    return { path: p, parent: p === '/' ? null : p.replace(/\/[^/]+$/, '') || '/', dirs: p.endsWith('work') ? ['billing-api', 'eval-notebooks', 'infra', 'ludo', 'new-docs', 'portfolio', 'scraper', 'triton-gemm'] : ['src', 'tests', 'docs'] };
  }
  if (method === 'GET' && path.startsWith('/api/rules')) return { user: { allow: ['Bash(npm test:*)', 'Bash(pytest:*)', 'Read'], ask: getState().bypassSkips, deny: ['Bash(sudo:*)', 'Read(./.env)'] } };
  if (method === 'GET' && path === '/api/audit') return [
    { id: 3, ts: now - 2 * min, actor: 'owner', action: 'approve', agent_id: 'a4', detail: '{"decision":"allow","tool":"Bash"}' },
    { id: 2, ts: now - 30 * min, actor: 'owner', action: 'prompt', agent_id: 'a4', detail: null },
    { id: 1, ts: now - 41 * min, actor: 'owner', action: 'create', agent_id: 'a1', detail: null },
  ];
  if (method === 'POST' && path === '/api/away') return { ok: true, awayAfterMin: Number(body.min) };
  const ap = /^\/api\/approvals\/([^/]+)$/.exec(path);
  if (ap) {
    const a = getState().approvals.find((x) => x.id === ap[1]);
    setState((s) => ({ approvals: s.approvals.filter((x) => x.id !== ap[1]) }));
    if (a) {
      const rest = getState().approvals.some((x) => x.agentId === a.agentId);
      patch(a.agentId, rest ? {} : { status: body.decision === 'deny' && body.interrupt ? 'idle' : 'working', needsSince: null, activity: body.decision === 'deny' ? null : `${a.tool} ${a.summary}` });
      if (a.agentId === 'a1' && body.decision !== 'deny') setTimeout(() => {
        mergeChat('a1', [
          { kind: 'tool', id: nid(), ts: iso(Date.now()), name: 'Bash', summary: 'git push origin release/2.5', input: { command: 'git push origin release/2.5' }, result: 'To github.com:me/ludo.git\n * [new branch]      release/2.5 -> release/2.5' },
          { kind: 'assistant', id: nid(), ts: iso(Date.now()), text: 'Pushed. `release/2.5` is on the remote.' },
        ], []);
        patch('a1', { status: 'idle', activity: null, lastText: 'Pushed. `release/2.5` is on the remote.', lastActive: Date.now() });
      }, 1600);
    }
    return { ok: true };
  }
  if (method === 'POST' && path === '/api/agents/adopt') {
    if (!/^[0-9a-f-]{36}$/i.test(String(body.sessionId))) throw Object.assign(new Error('session id must be a uuid'), { status: 400 });
    if (getState().agents.some((x) => x.name === body.name)) throw Object.assign(new Error(`an agent named "${body.name}" already exists`), { status: 409 });
    const a = agent({ id: nid(), name: body.name, cwd: body.cwd, status: 'closed', running: false, lastActive: Date.now(), createdAt: Date.now(), lastText: 'Adopted session (demo).' });
    upsertAgent(a);
    return a;
  }
  if (method === 'POST' && path === '/api/agents') {
    const cwd = body.cwd || '/home/me/work';
    const a = agent({ id: nid(), name: body.name, cwd, mode: (body.mode ?? 'manual') as PermissionMode, model: body.model || null,
      status: body.prompt ? 'working' : 'starting', activity: body.prompt ? 'Thinking' : null, lastActive: Date.now(), createdAt: Date.now(), usage: { contextTokens: 0, outputTokens: 0 } });
    upsertAgent(a);
    setState((s) => ({ chats: { ...s.chats, [a.id]: body.prompt ? [{ kind: 'user', id: nid(), ts: iso(Date.now()), text: body.prompt }] : [] } }));
    setTimeout(() => patch(a.id, { status: 'idle', activity: null }), 2500);
    return a;
  }
  if (method === 'POST' && m) {
    const [, id, verb] = m;
    const a = A(id);
    if (!a) throw Object.assign(new Error('no such agent'), { status: 404 });
    switch (verb) {
      case 'send': {
        const text = String(body.text ?? '');
        mergeChat(a.id, [{ kind: text.startsWith('/') ? 'command' : 'user', id: nid(), ts: iso(Date.now()), text }], []);
        patch(a.id, { status: 'working', running: true, activity: 'Thinking', lastActive: Date.now() });
        setTimeout(() => {
          const reply = `Got it. (Demo mode: a real agent would now work on “${text.slice(0, 60)}”.)`;
          mergeChat(a.id, [{ kind: 'assistant', id: nid(), ts: iso(Date.now()), text: reply }], []);
          patch(a.id, { status: 'idle', activity: null, lastText: reply, lastActive: Date.now() });
        }, 1800);
        return { ok: true };
      }
      case 'key': if (body.key === 'esc') patch(a.id, { status: 'idle', activity: null }); toast(`Sent ${body.key} to ${a.name}`); return { ok: true };
      case 'open': patch(a.id, { status: 'starting', running: true }); setTimeout(() => patch(a.id, { status: 'idle' }), 2500); return A(id);
      case 'close':
        patch(a.id, { status: 'closing' });
        setTimeout(() => patch(a.id, { status: 'closed', running: false, activity: null, dialog: null }), body.how === 'kill' ? 200 : 1200);
        return A(id);
      case 'choose':
        patch(a.id, { dialog: null, status: body.action === 'cancel' ? 'idle' : 'starting', needsSince: null });
        setTimeout(() => patch(a.id, { status: 'idle' }), 900);
        return { ok: true };
      case 'rename': patch(a.id, { name: body.name }); return { ok: true };
      case 'archive': setState((s) => ({ agents: s.agents.filter((x) => x.id !== a.id) })); return { ok: true };
      case 'seen': patch(a.id, { unread: false, seenAt: Date.now() }); return { ok: true };
      case 'prefs': patch(a.id, { ...('pinned' in body ? { pinned: !!body.pinned } : {}), ...('notify' in body ? { notify: !!body.notify } : {}), ...('label' in body ? { label: body.label || null } : {}) }); return { ok: true };
      case 'fork': { const f = { ...a, id: nid(), name: body.name, status: 'idle' as const, createdAt: Date.now() }; upsertAgent(f); return f; }
    }
  }
  if (path.startsWith('/api/push')) { toast('Notifications need the real daemon'); return { ok: true, count: 0 }; }
  throw Object.assign(new Error(`demo: ${method} ${path} not simulated`), { status: 404 });
}
