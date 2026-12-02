// cccd: the daemon.
import { loadConfig, loadSecrets, resolveClaude, CCC_HOME } from './config.ts';
import { Store } from './db.ts';
import { Pusher } from './push.ts';
import { AgentManager } from './agents.ts';
import { PtyBackend } from './backend/pty.ts';
import { TmuxBackend } from './backend/tmux.ts';
import { startServer } from './http.ts';

export async function serve() {
  const cfg = loadConfig();
  const claude = resolveClaude(cfg.claudeBin);
  if (!claude) {
    console.error(`[ccc] cannot find "${cfg.claudeBin}". Install Claude Code, or set claudeBin in ${CCC_HOME}/config.json to its full path.`);
    process.exit(1);
  }
  cfg.claudeBin = claude;
  const secrets = await loadSecrets();
  const store = new Store();
  const pusher = new Pusher(store, secrets);
  const backend = cfg.backend === 'tmux' ? new TmuxBackend() : new PtyBackend();
  const mgr = new AgentManager(cfg, secrets, store, backend, pusher);
  mgr.restore();
  const server = startServer(cfg, secrets, store, mgr, pusher);

  const loopback = ['127.0.0.1', 'localhost', '::1'].includes(cfg.bind);
  server.on('listening', () => {
    console.log(`[ccc] claude: ${cfg.claudeBin}`);
    console.log(`[ccc] Claude Command Center on http://${cfg.bind}:${cfg.port}  (backend: ${backend.kind}, data: ${CCC_HOME})`);
    // The login URL carries the owner token: keep it out of journals and log files.
    if (process.stdout.isTTY) console.log(`[ccc] open: http://127.0.0.1:${cfg.port}/login?token=${secrets.token}`);
    else console.log('[ccc] login URL: run `ccc url`');
    if (!loopback) console.warn(`[ccc] WARNING: bound to ${cfg.bind}. Make sure this port is not reachable from the internet (firewall / private network only).`);
    if (backend.kind === 'pty') console.log('[ccc] note: pty backend: agents stop when this process stops. Use tmux on a long-lived box.');
  });
  server.on('error', (e) => { console.error('[ccc] server error:', e.message); process.exit(1); });

  const stop = () => {
    console.log('[ccc] shutting down');
    mgr.shutdown();
    server.close();
    setTimeout(() => process.exit(0), 300);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
