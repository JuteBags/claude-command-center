// Configuration and secrets. Nothing host-specific lives in the repo:
// the real config is $CCC_HOME/config.json (default ~/.config/ccc), created on first run.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

export const CCC_HOME = process.env.CCC_HOME ?? path.join(os.homedir(), '.config', 'ccc');

export type PermissionMode = 'manual' | 'acceptEdits' | 'plan' | 'auto' | 'bypassPermissions';
export const PERMISSION_MODES: PermissionMode[] = ['manual', 'acceptEdits', 'plan', 'auto', 'bypassPermissions'];

export interface HealthCheck { name: string; url: string }

export interface Config {
  /** Host name shown in the UI. */
  hostLabel: string;
  /** Interface to bind. Keep 127.0.0.1 (use an SSH tunnel or Tailscale serve). */
  bind: string;
  port: number;
  /** 'tmux' keeps sessions alive across daemon restarts (Linux/macOS). 'pty' works everywhere. */
  backend: 'pty' | 'tmux';
  /** The claude executable. */
  claudeBin: string;
  /** Default folder for new agents and the root of the folder picker. */
  workRoot: string;
  defaultMode: PermissionMode;
  /** Modes offered on this host. Drop 'bypassPermissions' on a production box. */
  allowedModes: PermissionMode[];
  /** How long a phone approval may take before the terminal prompt is left to answer it. */
  approvalTimeoutSec: number;
  /**
   * Away mode: minutes after which an unanswered approval or question is denied with a note telling the agent to go
   * on without you (AWAY_CHOICES). 0 = never: the terminal prompt stays, as before.
   */
  awayAfterMin: number;
  /** Extra Host header values allowed (e.g. a Tailscale name "box.tailnet.ts.net"). */
  allowedHosts: string[];
  disks: string[];
  gpu: boolean | 'auto';
  health: HealthCheck[];
  terminal: { cols: number; rows: number };
  /** A second disk for agents' temp files and caches (TMPDIR, XDG_CACHE_HOME, npm/pip/uv caches under <it>/<user>/). null = off. */
  scratchRoot: string | null;
  /** Preview links (#30): how many p<n>.<data host> names the data channel serves (0 = off; box-install --previews). */
  previewSlots: number;
  /** Ports never previewed besides CCC's own and those under 1024: the box's services (vLLM, Grafana, Prometheus…). */
  previewDenyPorts: number[];
  /** A preview unused this long closes (also the life of its sign-in cookie). */
  previewIdleHours: number;
  /** Added to every agent's system prompt (empty string to turn off). */
  appendSystemPrompt: string;
  /** Public listener (127.0.0.1 only) for Tailscale Funnel: passkey or authenticator-code sign-in. null = off. */
  publicPort: number | null;
  /** Host names the public listener answers to (the Funnel name, e.g. box.tailnet.ts.net). Set by box-install. */
  publicHosts: string[];
  /** Public sessions: lifetime after a code sign-in, after a passkey sign-in, and how long one may sit unused. */
  sessionHours: number;
  passkeySessionHours: number;
  sessionIdleHours: number;
  /** After 5 wrong codes in a row, block that IP for this long. */
  ipBlockMinutes: number;
  /**
   * Direct data channel (#29): one secure WebSocket straight to the box for everything live, skipping Funnel's slow
   * relays. Funnel still serves the app and the sign-in, and issues a short single-use ticket for this socket.
   * dataPort: the loopback port a reverse proxy (nginx) forwards wss://<dataUrl host> to. null = off.
   */
  dataPort: number | null;
  /** Interface the data listener binds. 127.0.0.1 behind nginx; 0.0.0.0 only when it terminates TLS itself. */
  dataBind: string;
  /**
   * The URL pages open, e.g. wss://203-0-113-7.sslip.io/ws, set by hand (a proxy and certificate of your own, or a
   * test). Set: used as it is, with no IP detection and no certificate work. null: worked out (see acmeDirectory).
   */
  dataUrl: string | null;
  /**
   * The direct channel's own certificate, from Let's Encrypt (HTTP-01 through the data listener). null = none: the
   * channel is off unless dataUrl is set. 'production', 'staging' (tests: separate, higher limits; phones don't
   * trust it) or an ACME directory URL.
   */
  acmeDirectory: string | null;
  /** The host name in the URL. null = <public IPv4 with dashes>.sslip.io, from the box's detected public address. */
  dataHost: string | null;
  /** The port pages connect to (443 behind nginx). Also where CCC checks that the proxy serves its certificate. */
  dataPublicPort: number;
  /** Where the box learns its public IPv4 (it may be behind NAT). Each answers with the caller's address as text. */
  publicIpUrls: string[];
  /** Voice notes through Claude's own /voice dictation (Linux + tmux + PulseAudio). 'auto' = on when possible. */
  voice: boolean | 'auto';
}

export interface Secrets {
  /** Owner token for the web UI and CLI. */
  token: string;
  /** Token Claude Code's HTTP hooks send back to us. */
  hookToken: string;
  vapidPublicKey: string;
  vapidPrivateKey: string;
}

function hasTmux(): boolean {
  if (process.platform === 'win32') return false;
  try { execFileSync('tmux', ['-V'], { stdio: 'ignore' }); return true; } catch { return false; }
}

/** What every agent is told about CCC (appended to Claude's system prompt). */
export const DEFAULT_PROMPT = 'You are being supervised from a phone through Claude Command Center. Write your final answer to the user in Markdown: short headings, lists and tables where they help. To show an image (a chart, screenshot or plot you made or found), embed it with its absolute path, like ![caption](/absolute/path/to/image.png), so it shows inline without the user opening files. To highlight a key state, verdict or decision, wrap a short phrase in <Ok>, <Warn>, <Bad>, <Asleep>, <Live> or <Decide> (raw tags, not in code); CCC shows them in colour. Use them sparingly.';
/**
 * Earlier defaults. A config.json written on first run holds the default of that day word for word: that is no
 * choice of the owner's, so it gets today's default. A prompt the owner changed is kept as it is.
 */
const OLD_DEFAULT_PROMPTS = ['You are being supervised from a phone through Claude Command Center. Write your final answer to the user in Markdown: short headings, lists and tables where they help. To show an image (a chart, screenshot or plot you made or found), embed it with its absolute path, like ![caption](/absolute/path/to/image.png), so it shows inline without the user opening files.'];

/** Away mode's choices, in minutes; 0 = never. */
export const AWAY_CHOICES = [0, 2, 4, 10];

/** What an agent is told when you don't answer in time with Away mode on. */
export const awayMessage = (min: number) =>
  `The owner is away and didn't answer in ${min} min. Don't wait on him: pick the best option that doesn't need his approval, note the decision in your report, and carry on.`;

export function defaultConfig(): Config {
  return {
    hostLabel: os.hostname(),
    bind: '127.0.0.1',
    port: 7700,
    backend: hasTmux() ? 'tmux' : 'pty',
    claudeBin: process.platform === 'win32' ? 'claude.exe' : 'claude',
    workRoot: os.homedir(),
    defaultMode: 'manual',
    allowedModes: [...PERMISSION_MODES],
    approvalTimeoutSec: 600,
    awayAfterMin: 0,
    allowedHosts: [],
    disks: [process.platform === 'win32' ? path.parse(os.homedir()).root : '/'],
    gpu: 'auto',
    health: [],
    terminal: { cols: 120, rows: 40 },
    voice: 'auto',
    scratchRoot: null,
    previewSlots: 0,
    previewDenyPorts: [3000, 8000, 9090],
    previewIdleHours: 12,
    publicPort: null,
    publicHosts: [],
    dataPort: null,
    dataBind: '127.0.0.1',
    dataUrl: null,
    acmeDirectory: null,
    dataHost: null,
    dataPublicPort: 443,
    publicIpUrls: ['https://api.ipify.org', 'https://ipv4.icanhazip.com'],
    sessionHours: 12,
    passkeySessionHours: 24 * 7,
    sessionIdleHours: 24,
    ipBlockMinutes: 60,
    appendSystemPrompt: DEFAULT_PROMPT,
  };
}

function writePrivate(file: string, data: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, data, { mode: 0o600 });
}

/** Find the claude executable: as configured, on PATH, or in the usual install places (a systemd unit or a
 *  non-interactive ssh shell often lacks ~/.local/bin on PATH). Null when it can't be found. */
export function resolveClaude(bin: string): string | null {
  const exe = process.platform === 'win32';
  if (path.isAbsolute(bin)) return fs.existsSync(bin) ? bin : null;
  const dirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  dirs.push(path.join(os.homedir(), '.local', 'bin'), path.join(os.homedir(), '.claude', 'local'), '/usr/local/bin');
  const names = exe && !/\.\w+$/.test(bin) ? [bin + '.exe', bin + '.cmd', bin] : [bin];
  for (const d of dirs) for (const n of names) {
    const f = path.join(d, n);
    try { if (fs.statSync(f).isFile()) return f; } catch { /* next */ }
  }
  return null;
}

/**
 * Change one key of config.json and nothing else (the file as written, not the merged config: defaults and the
 * CCC_* environment overrides stay out of it). `undefined` removes the key, so the default applies again.
 * Refuses a file that doesn't parse rather than replacing it.
 */
export function saveConfigKey<K extends keyof Config>(key: K, value: Config[K] | undefined) {
  const file = path.join(CCC_HOME, 'config.json');
  let user: Record<string, unknown> = {};
  if (fs.existsSync(file)) {
    const v = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('config.json is not an object');
    user = v;
  }
  if (value === undefined) delete user[key]; else user[key] = value;
  const tmp = `${file}.${process.pid}.tmp`;
  try { fs.rmSync(tmp, { force: true }); } catch { /* none */ }
  fs.writeFileSync(tmp, JSON.stringify(user, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  fs.renameSync(tmp, file);
}

/** A box name as shown in the app: trimmed, no control characters, at most 32 characters. Empty: the hostname. */
export function cleanHostLabel(v: unknown): string {
  return String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 32).trim();
}

export function loadConfig(): Config {
  const file = path.join(CCC_HOME, 'config.json');
  const base = defaultConfig();
  let user: Partial<Config> = {};
  if (fs.existsSync(file)) {
    user = JSON.parse(fs.readFileSync(file, 'utf8'));
  } else {
    writePrivate(file, JSON.stringify(base, null, 2) + '\n');
  }
  const cfg: Config = { ...base, ...user, terminal: { ...base.terminal, ...(user.terminal ?? {}) } };
  if (typeof user.appendSystemPrompt === 'string' && OLD_DEFAULT_PROMPTS.includes(user.appendSystemPrompt)) cfg.appendSystemPrompt = DEFAULT_PROMPT;
  if (process.env.CCC_BIND) cfg.bind = process.env.CCC_BIND;
  if (process.env.CCC_PORT) cfg.port = Number(process.env.CCC_PORT);
  if (process.env.CCC_BACKEND === 'pty' || process.env.CCC_BACKEND === 'tmux') cfg.backend = process.env.CCC_BACKEND;
  if (process.env.CCC_WORK_ROOT) cfg.workRoot = process.env.CCC_WORK_ROOT;
  if (!AWAY_CHOICES.includes(cfg.awayAfterMin)) cfg.awayAfterMin = 0;
  cfg.allowedModes = (cfg.allowedModes ?? PERMISSION_MODES).filter((m) => PERMISSION_MODES.includes(m));
  if (!cfg.allowedModes.length) cfg.allowedModes = ['manual'];
  if (!cfg.allowedModes.includes(cfg.defaultMode)) cfg.defaultMode = cfg.allowedModes[0];
  return cfg;
}

export async function loadSecrets(): Promise<Secrets> {
  const file = path.join(CCC_HOME, 'secrets.json');
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  const webpush = await import('web-push');
  const vapid = webpush.generateVAPIDKeys();
  const s: Secrets = {
    token: crypto.randomBytes(24).toString('base64url'),
    hookToken: crypto.randomBytes(24).toString('base64url'),
    vapidPublicKey: vapid.publicKey,
    vapidPrivateKey: vapid.privateKey,
  };
  writePrivate(file, JSON.stringify(s, null, 2) + '\n');
  return s;
}

export function readSecretsSync(): Secrets | null {
  const file = path.join(CCC_HOME, 'secrets.json');
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
}

/** Where Claude Code keeps its data (transcripts live under projects/). */
export function claudeConfigDir(): string {
  return process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), '.claude');
}
