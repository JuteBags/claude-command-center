// ccc: command line client for the daemon (same API as the web UI).
import { loadConfig, readSecretsSync } from './config.ts';

const HELP = `ccc: Claude Command Center

  ccc serve                          start the daemon (cccd)
  ccc url                            print the login URL
  ccc list                           agents and their status
  ccc new <name> [--cwd DIR] [--mode manual|acceptEdits|plan|auto|bypassPermissions]
                 [--model M] [--prompt TEXT] [--mkdir]
  ccc open <name> [--mode M]         wake an agent (claude --resume <session>)
  ccc send <name> <text...>          send a message or /command (wakes it if asleep)
  ccc key <name> <esc|enter|up|down|tab|shift-tab|ctrl-c>
  ccc close <name> [--kill]          /exit (or kill now)
  ccc chat <name> [-n 20]            last messages
  ccc approvals                      pending permission requests
  ccc allow <id> [--always]          answer one
  ccc deny <id> [reason...]

  ccc doctor [--ci]                  check everything a CCC box needs, with the fix for each problem

  Public login (Tailscale Funnel):
  ccc totp [--label EMAIL]          set up sign-in codes: QR for Google Authenticator + recovery codes (shown once)
  ccc unlock                         clear the wrong-code counters
  ccc sessions --revoke              sign out every browser
`;

async function ask(prompt: string): Promise<string> {
  const rl = (await import('node:readline')).createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => rl.question(prompt, (a) => { rl.close(); resolve(a.trim()); }));
}

/** Set up code sign-in: a TOTP secret shown once as a QR, confirmed with a first code; recovery codes shown once. */
async function totpSetup(label: string | undefined) {
  if (!process.stdin.isTTY) throw new Error('run `ccc totp` in a terminal (it shows secrets once)');
  const auth = await import('./auth.ts');
  if (auth.readAuth() && (await ask('Code sign-in is already set up. Replace it (old app entry and recovery codes stop working)? [y/N] ')).toLowerCase() !== 'y') return;
  const QR = (await import('qrcode')).default;
  const name = (label ?? (await ask('Label for the authenticator app (e.g. your email) [owner]: '))) || 'owner';
  const secret = auth.newTotpSecret();
  const uri = auth.otpauthUri(secret, name);
  console.log('\nScan this with Google Authenticator (or any authenticator app):\n');
  console.log(await QR.toString(uri, { type: 'terminal', small: true }));
  console.log(`Or enter the key by hand: ${secret.replace(/(.{4})/g, '$1 ').trim()}\n`);
  for (let tries = 0; ; tries++) {
    const code = await ask('Code from the app (to confirm): ');
    const step = auth.matchTotp(secret, code.replace(/\s/g, ''));
    if (step >= 0) {
      const rec = auth.newRecoveryCodes();
      auth.writeAuth({ label: name, totpSecret: secret, lastStep: step, recoveryHashes: rec.hashes });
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

function args(argv: string[]) {
  const pos: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--') && !['mkdir', 'kill', 'always', 'dev', 'revoke', 'ci'].includes(k)) { flags[k] = next; i++; } else flags[k] = true;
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
    method, headers: { authorization: `Bearer ${s.token}`, 'content-type': 'application/json' },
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
    case 'doctor': { const { printDoctor } = await import('./doctor.ts'); process.exitCode = (await printDoctor({ ci: !!flags.ci })) ? 1 : 0; return; }
    case 'totp': return totpSetup(typeof flags.label === 'string' ? flags.label : undefined);
    case 'unlock': { (await import('./auth.ts')).unlockGuard(); return console.log('wrong-code counters cleared (restart cccd to apply)'); }
    case 'sessions': {
      if (!flags.revoke) throw new Error('usage: ccc sessions --revoke');
      const { Store } = await import('./db.ts');
      new Store().dropAllSessions();
      return console.log('every public session is signed out');
    }
    case undefined: case 'help': case '--help': case '-h': return console.log(HELP);
    default: throw new Error(`unknown command "${cmd}"\n\n${HELP}`);
  }
}
