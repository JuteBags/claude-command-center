// ccc: command line client for the daemon (same API as the web UI).
import fs from 'node:fs';
import { loadConfig, readSecretsSync } from './config.ts';

const HELP = `ccc: Claude Command Center

  ccc serve                          start the daemon (cccd)
  ccc url                            print the login URL
  ccc list                           agents and their status
  ccc new <name> [--cwd DIR] [--mode manual|acceptEdits|plan|auto|bypassPermissions]
                 [--model M] [--prompt TEXT] [--mkdir]
  ccc adopt <name> --cwd DIR --session UUID [--mode M] [--model M]
                                     add an existing Claude session (e.g. moved from a laptop) as an asleep agent;
                                     its transcript must be in ~/.claude/projects/<cwd with / as ->/<UUID>.jsonl
  ccc preview [list]                 dev sites agents run, opened on the phone (box with --data-channel --previews)
  ccc preview <agent> <port> [name]  add one (a port the agent's processes listen on)
  ccc preview close <id|port>        close one;  ccc preview link <id|port>: a one-time sign-in link (60 s)
  ccc preview add <port> [name] [--pin]  one that is yours (no agent); --pin: never idle-closes;  ccc preview pin|unpin <id|port>
  ccc preview ask-public <id|port> [--days 1|3|7|30] [--why "…"]  ask the owner to share it publicly (only the owner can, from the app)
  ccc preview unshare <id|port>          turn its public link off
  ccc proc [list] [--agent NAME]     processes agents started (dev servers…), recorded even after the agent sleeps
  ccc proc kill <id|port>            stop one (SIGTERM, then SIGKILL after 5 s); its agent gets a note with its next message
  ccc link [list]                    the owner's other computers (CCC Link) and the projects they share
  ccc link info <computer>/<project> its folder, brief and latest sessions (with their ids)
  ccc link send <computer>/<project> <text|-> [--session ID] [--wait]
                                     write to Claude there; the answer comes back as a message (--wait: print it here).
                                     --session: carry on from a copy of that session. <computer>/ccc-link: passes a
                                     message on to a session that is open there
  ccc link open <computer>/<project> --name N --brief FILE [--first TEXT]
                                     ask the owner, in the CCC Link window there, to open a Claude session with that briefing
  ccc link skill <computer> --name N --file FILE   ask them to add a skill there. Their answer comes back to you
  ccc link reply <id> <text|->       answer what an agent on a computer asked you
  ccc open <name> [--mode M]         wake an agent (claude --resume <session>)
  ccc set <name> [--mode M] [--model M]
                                     change an asleep agent's mode or model without waking it (--model default: Claude's own)
  ccc send <name> <text...>          send a message or /command (wakes it if asleep)
  ccc key <name> <esc|enter|up|down|tab|shift-tab|ctrl-c>
  ccc close <name> [--kill]          /exit (or kill now)
  ccc chat <name> [-n 20]            last messages
  ccc approvals                      pending permission requests
  ccc allow <id> [--always]          answer one
  ccc deny <id> [reason...]

  ccc update                         on the box: git pull + re-run the installer (keeps everything you set up)
  ccc deploy [name] [--run]          the SSH command that installs/updates CCC on a box (from $CCC_HOME/deploy.toml)
  ccc doctor [--ci]                  check everything a CCC box needs, with the fix for each problem
  ccc gc-uploads [--dry-run] [--verify]  keep every upload once: duplicates become links to one copy (safe any time)

  Public login (Tailscale Funnel):
  ccc totp [--label EMAIL] [--period 30|60]
                                     set up sign-in codes: QR for an authenticator app + recovery codes (shown once)
                                     (codes are accepted ±1 period, so 30 s codes stay valid ~90 s)
  ccc unlock                         clear the wrong-code counters
  ccc passkeys [rm <name|id>]        list passkeys, or remove one (signs out its sessions); works with a lost phone
  ccc sessions [rm <id>] [--revoke]  list public sessions, sign one out, or all
  ccc totp --reset                   new QR and recovery codes; the old app entry stops working
`;

async function ask(prompt: string): Promise<string> {
  const rl = (await import('node:readline')).createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => rl.question(prompt, (a) => { rl.close(); resolve(a.trim()); }));
}

/** Set up code sign-in: a TOTP secret shown once as a QR, confirmed with a first code; recovery codes shown once. */
async function totpSetup(label: string | undefined, period = 30, reset = false) {
  if (![30, 60].includes(period)) throw new Error('--period must be 30 or 60');
  if (!process.stdin.isTTY) throw new Error('run `ccc totp` in a terminal (it shows secrets once)');
  const auth = await import('./auth.ts');
  if (auth.readAuth() && !reset && (await ask('Code sign-in is already set up. Replace it (old app entry and recovery codes stop working)? [y/N] ')).toLowerCase() !== 'y') return;
  const QR = (await import('qrcode')).default;
  const name = (label ?? (await ask('Label for the authenticator app (e.g. your email) [owner]: '))) || 'owner';
  const secret = auth.newTotpSecret();
  const uri = auth.otpauthUri(secret, name, period);
  if (period !== 30) console.log(`
Note: ${period}-second codes. Google Authenticator ignores this and always makes 30-second codes, which will NOT work; use Aegis, 2FAS or another app that honours the period.`);
  console.log('\nScan this with Google Authenticator (or any authenticator app):\n');
  console.log(await QR.toString(uri, { type: 'terminal', small: true }));
  console.log(`Or enter the key by hand: ${secret.replace(/(.{4})/g, '$1 ').trim()}\n`);
  for (let tries = 0; ; tries++) {
    const code = await ask('Code from the app (to confirm): ');
    const step = auth.matchTotp(secret, code.replace(/\s/g, ''), Date.now(), period);
    if (step >= 0) {
      const rec = auth.newRecoveryCodes();
      auth.writeAuth({ label: name, totpSecret: secret, lastStep: step, recoveryHashes: rec.hashes, period });
      console.log('\nSaved. Recovery codes, shown ONCE (each works once in place of an app code). Keep them safe:\n');
      for (const c of rec.codes) console.log(`   ${c}`);
      console.log('\nSign in at the public URL with a code, then add your fingerprint (passkey) from there.');
      console.log('Restart cccd if the public listener was waiting for a sign-in method.');
      return;
    }
    if (tries >= 2) throw new Error('codes did not match; nothing saved. Check the phone clock and run `ccc totp` again');
    console.log('That code does not match; try the next one.');
  }
}

/**
 * `ccc deploy [name] [--run]`: the one SSH command that installs or updates CCC on a box, from
 * $CCC_HOME/deploy.toml (on the laptop; never in the repo):
 *
 *   address = "203.0.113.7"        # or a Host alias from ~/.ssh/config
 *   user = "ubuntu"
 *   ssh_key = "C:/Users/me/.ssh/box"   # optional
 *   [other-box]                    # optional extra boxes: ccc deploy other-box
 *   address = "…"
 *
 * Prints the command (works as-is in PowerShell, cmd and bash), or runs it with --run. Interactive (ssh -t):
 * the installer asks about linger, shows the sign-in QR and the Tailscale/Funnel links.
 */
async function deploy(name: string | undefined, runIt: boolean) {
  const fsm = await import('node:fs');
  const pathm = await import('node:path');
  const { CCC_HOME } = await import('./config.ts');
  const file = pathm.join(CCC_HOME, 'deploy.toml');
  if (!fsm.existsSync(file)) {
    throw new Error(`no ${file}. Create it with:\n\naddress = "<box address or ssh alias>"\nuser = "ubuntu"\nssh_key = "<path to the key>"   # optional\n`);
  }
  const sections: Record<string, Record<string, string>> = { '': {} };
  let cur = '';
  for (const raw of fsm.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.replace(/\s+#.*$/, '').trim();
    if (!line || line.startsWith('#')) continue;
    const sec = /^\[([^\]]+)\]$/.exec(line);
    if (sec) { cur = sec[1].trim(); sections[cur] ??= {}; continue; }
    const kv = /^([\w-]+)\s*=\s*"?(.*?)"?$/.exec(line);
    if (kv) sections[cur][kv[1]] = kv[2];
  }
  const h = name ? sections[name] : sections[''];
  if (!h) throw new Error(`no [${name}] in ${file}`);
  if (!h.address) throw new Error(`address is missing${name ? ` in [${name}]` : ''} in ${file}`);
  const repo = h.repo || 'https://github.com/JuteBags/claude-command-center';
  const dir = h.dir || '~/claude-command-center';
  const target = h.user ? `${h.user}@${h.address}` : h.address;
  // No $, quotes or backslashes inside, so the same string is safe in PowerShell, cmd and POSIX shells.
  const remote = `git clone -q ${repo} ${dir} 2>/dev/null || git -C ${dir} pull -q --ff-only; ${dir}/scripts/box-install.sh`;
  const args = ['-t', ...(h.ssh_key ? ['-i', h.ssh_key] : []), target, remote];
  const shown = ['ssh', ...args.map((a) => (/[\s;|&<>~]/.test(a) ? `"${a}"` : a))].join(' ');
  if (!runIt) {
    console.log('Run this on your LAPTOP (PowerShell, cmd or bash), not inside an SSH session on the box.');
    console.log('It logs in to the box, then installs or updates CCC there:\n');
    console.log(`  ${shown}\n`);
    console.log('Already logged in to the box? Run this there instead:\n');
    console.log(`  ${remote}\n`);
    console.log('Or: ccc deploy' + (name ? ` ${name}` : '') + ' --run');
    return;
  }
  const { spawnSync } = await import('node:child_process');
  console.log(`> ${shown}\n`);
  const r = spawnSync('ssh', args, { stdio: 'inherit' });
  process.exitCode = r.status ?? 1;
}

function args(argv: string[]) {
  const pos: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--') && !['mkdir', 'kill', 'always', 'dev', 'revoke', 'ci', 'run', 'reset', 'pin', 'wait'].includes(k)) { flags[k] = next; i++; } else flags[k] = true;
    } else if (a === '-n') { flags.n = argv[++i]; } else pos.push(a);
  }
  return { pos, flags };
}

async function call(method: string, path: string, body?: unknown) {
  const cfg = loadConfig();
  const s = readSecretsSync();
  if (!s) throw new Error('no secrets yet: run `ccc serve` once first');
  const host = cfg.bind === '0.0.0.0' || cfg.bind === '::' ? '127.0.0.1' : cfg.bind;
  const r = await fetch(`http://${host}:${cfg.port}${path}`, {
    // An agent running the CLI says who it is (CCC sets CCC_AGENT in its terminal): it may only stop its own processes.
    method, headers: { authorization: `Bearer ${s.token}`, 'content-type': 'application/json', ...(process.env.CCC_AGENT ? { 'x-ccc-agent': process.env.CCC_AGENT } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).catch(() => { throw new Error(`cannot reach the daemon on ${host}:${cfg.port}. Is \`ccc serve\` running?`); });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as any).error ?? `HTTP ${r.status}`);
  return j as any;
}

const ago = (t: number) => { const s = Math.round((Date.now() - t) / 1000); return s < 60 ? `${s}s` : s < 3600 ? `${Math.round(s / 60)}m` : s < 86400 ? `${Math.round(s / 3600)}h` : `${Math.round(s / 86400)}d`; };

export async function cli(argv: string[]) {
  const [cmd, ...rest] = argv;
  const { pos, flags } = args(rest);
  switch (cmd) {
    case 'serve': { const { serve } = await import('./main.ts'); return serve(); }
    case 'url': {
      const cfg = loadConfig(); const s = readSecretsSync();
      if (!s) throw new Error('run `ccc serve` once first');
      return console.log(`http://127.0.0.1:${cfg.port}/login?token=${s.token}`);
    }
    case 'list': case 'ls': {
      const st = await call('GET', '/api/state');
      if (!st.agents.length) return console.log('no agents yet: ccc new <name> --cwd <folder>');
      for (const a of st.agents) console.log(`${a.status.padEnd(9)} ${a.name.padEnd(16)} ${a.mode.padEnd(17)} ${ago(a.lastActive).padStart(4)}  ${a.cwd}${a.activity ? `  · ${a.activity}` : ''}`);
      return;
    }
    case 'new': {
      if (!pos[0]) throw new Error('usage: ccc new <name> [--cwd DIR] [--mode M]');
      const a = await call('POST', '/api/agents', { name: pos[0], cwd: flags.cwd, mode: flags.mode, model: flags.model, prompt: flags.prompt, mkdir: !!flags.mkdir });
      return console.log(`created ${a.name} (${a.mode}) in ${a.cwd}, session ${a.sessionId}`);
    }
    case 'adopt': {
      if (!pos[0] || !flags.cwd || !flags.session) throw new Error('usage: ccc adopt <name> --cwd DIR --session UUID [--mode M]');
      const a = await call('POST', '/api/agents/adopt', { name: pos[0], cwd: (await import('node:path')).resolve(String(flags.cwd)), sessionId: flags.session, mode: flags.mode, model: flags.model });
      return console.log(`adopted ${a.name} (${a.mode}) in ${a.cwd}, session ${a.sessionId}: asleep; ccc open ${a.name} resumes it`);
    }
    case 'link': {
      const sub = pos[0] ?? 'list';
      const text = async (p: string[]) => { const t = p.join(' '); if (t !== '-') return t; let s = ''; for await (const d of process.stdin) s += d; return s; };
      if (sub === 'send') {
        if (!pos[1] || !pos[2]) throw new Error('usage: ccc link send <computer>/<project> <text|-> [--session ID] [--wait]');
        const r = await call('POST', '/api/links/send', { to: pos[1], text: await text(pos.slice(2)), session: typeof flags.session === 'string' ? flags.session : undefined });
        if (!flags.wait) return console.log(r.online ? `sent (message ${r.id}); the answer will come to you as a message` : `message ${r.id} is waiting: that computer is off or not connected. It goes out when it is back (within a day)`);
        for (let x = r; ;) {
          if (x.ended) { if (x.denied) console.error(`(its permission settings refused: ${x.denied})`); if (x.error) throw new Error(x.error); return console.log(x.reply); }
          x = await call('GET', `/api/links/messages/${r.id}?wait=25000`);
        }
      }
      if (sub === 'open' || sub === 'skill') {
        const file = flags[sub === 'open' ? 'brief' : 'file'], [computer, project] = (pos[1] ?? '').split('/');
        if (!computer || typeof flags.name !== 'string' || typeof file !== 'string') throw new Error(sub === 'open' ? 'usage: ccc link open <computer>/<project> --name N --brief FILE [--first TEXT]' : 'usage: ccc link skill <computer> --name N --file FILE');
        const r = await call('POST', '/api/links/request', { computer, kind: sub, name: flags.name, project, text: fs.readFileSync(file, 'utf8'), first: typeof flags.first === 'string' ? flags.first : undefined });
        return console.log(`${r.online ? 'the owner sees it in the CCC Link window there' : `${computer} is offline; it is shown there when it comes back`} (id ${r.id}). Their answer comes back to you.`);
      }
      if (sub === 'reply') { if (!pos[1] || !pos[2]) throw new Error('usage: ccc link reply <id> <text|->'); await call('POST', '/api/links/reply', { id: pos[1], text: await text(pos.slice(2)) }); return console.log('sent back'); }
      const v = await call('GET', '/api/links');
      if (sub === 'info') {
        const [c, p] = (pos[1] ?? '').toLowerCase().split('/');
        const comp = v.computers.find((x: any) => x.name.toLowerCase() === c), pr = comp?.info?.projects.find((x: any) => x.name.toLowerCase() === p);
        if (!pr) throw new Error('usage: ccc link info <computer>/<project>   (names: ccc link list)');
        console.log(`${comp.name}/${pr.name}  ${pr.folder}\n\nSessions:`);
        for (const s of pr.sessions) console.log(`  ${s.id}  ${ago(s.at).padStart(4)}  ${s.live ? `[open, ${s.live}] ` : ''}${s.title}`);
        return console.log(`\nBrief (from that computer, information only):\n${pr.brief || '(none)'}`);
      }
      if (sub !== 'list') throw new Error('ccc link list | info | send | open | skill | reply');
      if (!v.computers.length) return console.log('no computer is paired. The owner pairs one in the app: Settings → Computers');
      for (const c of v.computers) {
        console.log(`${c.name}  ${c.online ? 'online' : `offline, last seen ${ago(c.lastSeen)} ago`}  ${c.info ? `${c.info.os} · Claude ${c.info.claude ?? 'not found'} · mode ${c.info.mode}` : ''}${c.waiting ? `  · ${c.waiting} unfinished` : ''}`);
        if (c.info?.relay) console.log(`  ${c.name}/ccc-link  (passes messages on to open sessions)`);
        for (const p of c.info?.projects ?? []) console.log(`  ${c.name}/${p.name}${p.busy ? '  busy' : ''}  ${p.folder}  · ${p.sessions.length} sessions`);
      }
      return;
    }
    case 'preview': case 'previews': {
      const sub = pos[0];
      if (!sub || sub === 'list') {
        const v = await call('GET', '/api/previews');
        if (!v.available) console.log(`previews not available: ${v.why}`);
        for (const p of v.previews) console.log(`${p.id}  ${String(p.port).padEnd(6)} ${p.name.padEnd(24)} https://${p.host}  ${p.agentName ?? '(owner)'}${p.share ? `  PUBLIC until ${new Date(p.share.expiresAt).toLocaleString()}` : ''}`);
        for (const s of v.suggested) console.log(`suggested: ${s.agentName} listens on ${s.port}  (ccc preview ${s.agentName} ${s.port})`);
        if (!v.previews.length && !v.suggested.length) console.log('no previews');
        return;
      }
      if (sub === 'add') {
        // Owner-owned (no agent): `ccc preview add 8790 "HX panel" --pin`.
        if (!pos[1]) throw new Error('usage: ccc preview add <port> [name] [--pin]');
        const p = await call('POST', '/api/previews', { port: Number(pos[1]), name: pos.slice(2).join(' ') || undefined, pinned: !!flags.pin });
        return console.log(`preview ${p.id}: port ${p.port} in slot p${p.slot}${p.pinned ? ', pinned (never idle-closes)' : ''}; open it from the app, or: ccc preview link ${p.id}`);
      }
      if (sub === 'pin' || sub === 'unpin') { await call('POST', `/api/previews/${encodeURIComponent(pos[1] ?? '')}/pin`, { pinned: sub === 'pin' }); return console.log(sub === 'pin' ? 'pinned' : 'unpinned'); }
      if (sub === 'ask-public') {
        // An agent can only ask: the owner sees a card (and a push) and decides in the app.
        if (!pos[1]) throw new Error('usage: ccc preview ask-public <id|port> [--days 1|3|7|30] [--why "what it is for"]');
        await call('POST', `/api/previews/${encodeURIComponent(pos[1])}/ask-public`, { days: Number(flags.days ?? 1), why: typeof flags.why === 'string' ? flags.why : '' });
        return console.log('asked: the owner decides in the app. You get a note with the answer.');
      }
      if (sub === 'unshare' || sub === 'private') { await call('POST', `/api/previews/${encodeURIComponent(pos[1] ?? '')}/unshare`, {}); return console.log('the public link is off'); }
      if (sub === 'close') { await call('POST', `/api/previews/${encodeURIComponent(pos[1] ?? '')}/close`, {}); return console.log('closed'); }
      if (sub === 'link') return console.log((await call('POST', `/api/previews/${encodeURIComponent(pos[1] ?? '')}/enter`, {})).url);
      if (!pos[1]) throw new Error('usage: ccc preview <agent> <port> [name]');
      const p = await call('POST', '/api/previews', { agent: sub, port: Number(pos[1]), name: pos.slice(2).join(' ') || undefined });
      return console.log(`preview ${p.id}: port ${p.port} in slot p${p.slot}${p.tree ? '' : " (not in the agent's processes: added as yours)"}; open it from the app, or: ccc preview link ${p.id}`);
    }
    case 'proc': case 'procs': {
      const sub = pos[0];
      if (!sub || sub === 'list' || sub === 'ls') {
        const v = await call('GET', `/api/procs${flags.agent ? `?agent=${encodeURIComponent(String(flags.agent))}` : ''}`);
        if (!v.procs.length) return console.log('no recorded processes (an agent\'s dev server shows up here once it listens on a port)');
        for (const r of v.procs) {
          const state = r.status === 'running' ? `running ${ago(r.startedAt)}` : `${r.status} ${ago(r.endedAt)} ago`;
          console.log(`${r.id}  ${String(r.ports.join(',') || '-').padEnd(7)} ${state.padEnd(16)} pid ${String(r.pid).padEnd(8)} ${(r.agentName ?? '-').padEnd(14)} ${r.name}${r.preview ? `  · preview p${r.preview.slot}${r.preview.pinned ? ' (pinned)' : ''}` : ''}`);
        }
        return;
      }
      if (sub === 'kill' || sub === 'stop') {
        if (!pos[1]) throw new Error('usage: ccc proc kill <id|port>');
        const out = await call('POST', `/api/procs/${encodeURIComponent(pos[1])}/kill`, { from: 'the CLI' });
        return console.log(`stopped ${out.proc.name} (pid ${out.proc.pid}, ${out.signal}); ${out.proc.agentName ?? 'its agent'} gets a note with its next message`);
      }
      throw new Error('usage: ccc proc list [--agent NAME] | ccc proc kill <id|port>');
    }
    case 'set': {
      if (!pos[0] || (flags.mode === undefined && flags.model === undefined)) throw new Error('usage: ccc set <name> [--mode M] [--model M]');
      const body: Record<string, unknown> = {};
      if (flags.mode !== undefined) body.mode = flags.mode;
      if (flags.model !== undefined) body.model = flags.model === 'default' ? null : flags.model;
      const a = await call('POST', `/api/agents/${encodeURIComponent(pos[0])}/settings`, body);
      return console.log(`${a.name}: ${a.mode}, ${a.model ?? "Claude's default model"} (from its next wake)`);
    }
    case 'open': return console.log((await call('POST', `/api/agents/${pos[0]}/open`, { mode: flags.mode })).status);
    case 'send': {
      if (!pos[0] || pos.length < 2) throw new Error('usage: ccc send <name> <text>');
      await call('POST', `/api/agents/${pos[0]}/send`, { text: pos.slice(1).join(' ') });
      return console.log('sent');
    }
    case 'key': await call('POST', `/api/agents/${pos[0]}/key`, { key: pos[1] }); return console.log('ok');
    case 'close': return console.log((await call('POST', `/api/agents/${pos[0]}/close`, { how: flags.kill ? 'kill' : 'graceful' })).status);
    case 'chat': {
      const items = await call('GET', `/api/agents/${pos[0]}/chat`);
      const n = Number(flags.n ?? 20);
      for (const i of items.slice(-n)) {
        if (i.kind === 'turn') { console.log(`  — turn ${Math.round(i.ms / 1000)}s`); continue; }
        if (i.kind === 'notice') { console.log(`  ! ${i.text}`); continue; }
        if (i.kind === 'tool') console.log(`  [${i.name}] ${i.summary}${i.result !== undefined ? (i.error ? '  ✗' : '  ✓') : '  …'}`);
        else console.log(`${i.kind === 'user' ? '>' : i.kind === 'assistant' ? '●' : '·'} ${i.text}`);
      }
      return;
    }
    case 'approvals': {
      const st = await call('GET', '/api/state');
      if (!st.approvals.length) return console.log('nothing waiting');
      for (const a of st.approvals) console.log(`${a.id}  ${a.agentName}: ${a.tool} ${a.summary}`);
      return;
    }
    case 'allow': await call('POST', `/api/approvals/${pos[0]}`, { decision: flags.always ? 'always' : 'allow' }); return console.log('allowed');
    case 'deny': await call('POST', `/api/approvals/${pos[0]}`, { decision: 'deny', message: pos.slice(1).join(' ') || undefined }); return console.log('denied');
    case 'update': {
      // On the box: pull the clone and re-run the installer. Keeps config, sign-in, passkeys, agents and data;
      // the running agents survive the service restart.
      const fsm = await import('node:fs'); const pathm = await import('node:path'); const { CCC_HOME } = await import('./config.ts');
      let repo = '';
      try { repo = fsm.readFileSync(pathm.join(CCC_HOME, 'install-state'), 'utf8').split(/\r?\n/).find((l) => l.startsWith('repo:'))?.slice(5).trim() ?? ''; } catch { /* none */ }
      if (!repo || !fsm.existsSync(pathm.join(repo, 'scripts', 'box-install.sh'))) throw new Error('no clone recorded; run scripts/box-install.sh from your clone once');
      const { spawnSync } = await import('node:child_process');
      const pull = spawnSync('git', ['-C', repo, 'pull', '--ff-only'], { stdio: 'inherit' });
      if (pull.status !== 0) throw new Error('git pull failed (local changes in the clone?)');
      process.exitCode = spawnSync(pathm.join(repo, 'scripts', 'box-install.sh'), process.argv.slice(3), { stdio: 'inherit' }).status ?? 1;
      return;
    }
    case 'deploy': return deploy(pos[0], !!flags.run);
    case 'gc-uploads': { const { printGcUploads } = await import('./gcuploads.ts'); return printGcUploads(flags); }
    case 'doctor': { const { printDoctor } = await import('./doctor.ts'); process.exitCode = (await printDoctor({ ci: !!flags.ci })) ? 1 : 0; return; }
    case 'totp': return totpSetup(typeof flags.label === 'string' ? flags.label : undefined, flags.period ? Number(flags.period) : 30, !!flags.reset);
    case 'unlock': { (await import('./auth.ts')).unlockGuard(); return console.log('wrong-code counters cleared (restart cccd to apply)'); }
    case 'sessions': {
      // Box-side, so it is the trust anchor: works even when the phone is lost.
      const { Store } = await import('./db.ts');
      const { sessionView } = await import('./passkeys.ts');
      const store = new Store();
      if (flags.revoke === true && !pos[0]) { store.dropAllSessions(); store.audit('owner', 'sessions:revoke-all', null, { via: 'cli' }); return console.log('every public session is signed out'); }
      if (pos[0] === 'rm' && pos[1]) { const n = store.dropSessionByPrefix(pos[1]); store.audit('owner', 'session:revoke', null, { id: pos[1], via: 'cli' }); return console.log(n ? 'signed out' : 'no such session'); }
      const rows = store.sessions().map((s) => sessionView(s, null, (id) => store.passkey(id)?.name ?? null));
      if (!rows.length) return console.log('no public sessions');
      for (const r of rows) console.log(`${r.id}  ${r.how.padEnd(7)} ${(r.passkey ?? '').padEnd(18)} ${r.device.padEnd(17)} ${String(r.ip ?? '').padEnd(16)} last seen ${ago(r.lastSeen)} ago`);
      return console.log('\nccc sessions rm <id>  signs one out;  ccc sessions --revoke  signs out all');
    }
    case 'passkeys': {
      const { Store } = await import('./db.ts');
      const store = new Store();
      if (pos[0] === 'rm' && pos[1]) {
        const k = store.passkeys().find((x) => x.id === pos[1] || x.name.toLowerCase() === pos.slice(1).join(' ').toLowerCase());
        if (!k) throw new Error('no such passkey (use its name or id from `ccc passkeys`)');
        const n = store.dropPasskey(k.id);
        store.audit('owner', 'passkey:delete', null, { name: k.name, sessionsEnded: n, via: 'cli' });
        return console.log(`removed "${k.name}" and signed out ${n} session(s) that used it`);
      }
      const ks = store.passkeys();
      if (!ks.length) return console.log('no passkeys');
      for (const k of ks) console.log(`${k.name.padEnd(22)} ${(k.device ?? '').padEnd(17)} ${k.backed_up ? 'synced ' : 'device '} added ${ago(k.created_at)} ago, last used ${k.last_used ? `${ago(k.last_used)} ago from ${k.last_ip ?? '?'}` : 'never'}\n  id ${k.id}`);
      return console.log('\nccc passkeys rm <name|id>  removes one (and signs out its sessions)');
    }
    case undefined: case 'help': case '--help': case '-h': return console.log(HELP);
    default: throw new Error(`unknown command "${cmd}"\n\n${HELP}`);
  }
}
