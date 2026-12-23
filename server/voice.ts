// Voice notes through Claude Code's own dictation (/voice), not Whisper.
//
// Claude records with SoX (`rec`), which reads from PulseAudio. We run a private PulseAudio daemon with one
// null sink per agent; each agent's mic is that sink's monitor (PULSE_SOURCE), so playing a phone recording
// into the sink is the same as speaking into the agent's microphone. Recipe tested on the box by ih-pm:
//  - module-null-sink, not module-pipe-source: a null sink streams silence when idle, so `rec` never stalls;
//  - the daemon lives in the agents' tmux server (survives SSH logout; systemd-user units don't without linger);
//  - espeak lost its first word; real speech did not, so clips get only a short pause first (leadIn() is kept for tests).
// Linux + tmux only. Elsewhere `available` is false and the UI hides the mic.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { CCC_HOME } from './config.ts';
import { TMUX_SOCKET, tmuxMaybeStartingServer } from './backend/tmux.ts';

export const RATE = 16000;
const PULSE_SESSION = 'ccc-pulse';
const sinkName = (id: string) => `ccc_${id}`;

/** Mono 16-bit PCM at 16 kHz from a WAV file. Anything else is refused (the browser converts first). */
export function parseWav(buf: Buffer): Buffer {
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') throw new Error('not a WAV file');
  let off = 12, fmtOk = false;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    const body = off + 8;
    if (id === 'fmt ') {
      const format = buf.readUInt16LE(body), channels = buf.readUInt16LE(body + 2), rate = buf.readUInt32LE(body + 4), bits = buf.readUInt16LE(body + 14);
      if (format !== 1 || channels !== 1 || rate !== RATE || bits !== 16) throw new Error(`need 16 kHz mono 16-bit PCM, got format ${format}, ${channels} ch, ${rate} Hz, ${bits} bit`);
      fmtOk = true;
    } else if (id === 'data') {
      if (!fmtOk) throw new Error('WAV data before fmt');
      return buf.subarray(body, Math.min(buf.length, body + size) & ~1);
    }
    off = body + size + (size & 1);
  }
  throw new Error('WAV has no data');
}

/** Quiet 440 Hz lead-in that wakes Claude's recorder so the first words aren't clipped. */
export function leadIn(seconds = 1.2, amp = 0.2): Buffer {
  const n = Math.round(seconds * RATE);
  const out = Buffer.alloc(n * 2);
  const fade = Math.round(0.02 * RATE);
  for (let i = 0; i < n; i++) {
    const env = Math.min(1, i / fade, (n - 1 - i) / fade);
    out.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / RATE) * amp * env * 32767), i * 2);
  }
  return out;
}

export const silence = (seconds: number) => Buffer.alloc(Math.round(seconds * RATE) * 2);

/** ms of a 16 kHz s16le chunk that are louder than silence (its 10 ms blocks over a low RMS floor). */
export function voiced(pcm: Buffer): number {
  let ms = 0;
  for (let o = 0; o + 320 <= pcm.length; o += 320) {
    let sq = 0;
    for (let i = o; i < o + 320; i += 2) { const v = pcm.readInt16LE(i); sq += v * v; }
    if (Math.sqrt(sq / 160) > 300) ms += 10;
  }
  return ms;
}

/** RMS of a s16le chunk. */
function rms(pcm: Buffer): number {
  let sq = 0;
  const n = pcm.length >> 1;
  for (let i = 0; i < n; i++) { const v = pcm.readInt16LE(i * 2); sq += v * v; }
  return n ? Math.sqrt(sq / n) : 0;
}

const BLOCK_MS = 20;
const BLOCK = (RATE * 2 * BLOCK_MS) / 1000;
/** More than this waiting to be played: the note is behind, and pauses are cut short until it isn't. */
export const BEHIND_MS = 1000;
/** What stays of each pause while catching up, so words don't run together. */
const KEEP_PAUSE_MS = 240;
/** The end of a pause is kept too: a word's soft first sound is in it. */
const LEAD_MS = 60;

/**
 * The audio waiting to be played into the agent's mic. The mic runs in real time, so audio that arrives late (the
 * phone's connection stalled) would leave the rest of the note behind by that much, and the owner waiting for it
 * after Stop. While more than BEHIND_MS waits, long pauses are cut to KEEP_PAUSE_MS; speech is never touched.
 * Quiet is judged against the room (the quietest blocks of the last seconds), not a fixed level.
 */
export class PlayQueue {
  private blocks: { pcm: Buffer; level: number }[] = [];
  private rest: Buffer = Buffer.alloc(0);
  private floor: number[] = [];
  private quietMs = 0;
  /** ms of pauses left out so far. */
  skippedMs = 0;

  push(pcm: Buffer) {
    const b = this.rest.length ? Buffer.concat([this.rest, pcm]) : pcm;
    let o = 0;
    for (; o + BLOCK <= b.length; o += BLOCK) { const x = b.subarray(o, o + BLOCK); this.blocks.push({ pcm: x, level: rms(x) }); }
    this.rest = b.subarray(o);
  }
  /** No more audio is coming: the last partial block may go too. */
  finish() { if (this.rest.length) { this.blocks.push({ pcm: this.rest, level: Infinity }); this.rest = Buffer.alloc(0); } }
  get waitingMs() { return this.blocks.length * BLOCK_MS; }

  /** The next block to play, or null when none waits. */
  next(): Buffer | null {
    for (;;) {
      const b = this.blocks.shift();
      if (!b) return null;
      if (Number.isFinite(b.level)) { this.floor.push(b.level); if (this.floor.length > 400) this.floor.shift(); }
      this.quietMs = this.quiet(b.level) ? this.quietMs + BLOCK_MS : 0;
      if (this.quietMs <= KEEP_PAUSE_MS || this.waitingMs <= BEHIND_MS || this.speechWithin(LEAD_MS)) return b.pcm;
      this.skippedMs += BLOCK_MS;
    }
  }
  private quiet(level: number) {
    let min = Infinity;
    for (const x of this.floor) if (x < min) min = x;
    // Twice the room's level; capped, so that a stretch of unbroken speech is never taken for the room.
    return level < Math.min(400, Math.max(120, min * 2));
  }
  private speechWithin(ms: number) {
    for (let i = 0; i < ms / BLOCK_MS && i < this.blocks.length; i++) if (!this.quiet(this.blocks[i].level)) return true;
    return false;
  }
}

function has(bin: string): boolean {
  try { execFileSync('sh', ['-c', `command -v ${bin}`], { stdio: 'ignore' }); return true; } catch { return false; }
}

export class VoiceRig {
  available: boolean;
  /** Why voice is off, for the UI. */
  reason: string | null;
  private dir = path.join(CCC_HOME, 'pulse');
  private sock = path.join(CCC_HOME, 'pulse', 'native');

  constructor(backend: 'pty' | 'tmux', enabled: boolean | 'auto') {
    let reason: string | null = null;
    if (enabled === false) reason = 'turned off in config';
    else if (process.platform !== 'linux') reason = 'voice needs the Linux box';
    else if (backend !== 'tmux') reason = 'voice needs the tmux backend';
    else for (const b of ['pulseaudio', 'pactl', 'pacat', 'rec']) if (!has(b)) { reason = `${b} is not installed`; break; }
    this.available = reason === null;
    this.reason = reason;
  }

  /** Extra environment for an agent so its microphone is its own sink. */
  env(id: string): Record<string, string> {
    if (!this.available) return {};
    return { PULSE_SERVER: `unix:${this.sock}`, PULSE_SOURCE: `${sinkName(id)}.monitor` };
  }

  private pactl(args: string[]): string {
    return execFileSync('pactl', args, { encoding: 'utf8', env: { ...process.env, PULSE_SERVER: `unix:${this.sock}` }, timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'] });
  }

  private running(): boolean {
    try { this.pactl(['info']); return true; } catch { return false; }
  }

  private starting: Promise<void> | null = null;

  /** Start the private PulseAudio daemon (in the agents' tmux server) if it isn't up. One start at a time. */
  ensureDaemon(): Promise<void> {
    if (!this.starting) this.starting = this.startDaemon().finally(() => { this.starting = null; });
    return this.starting;
  }

  /** pid of our PulseAudio (from its pidfile), if that process is alive. */
  pid(): number | null {
    try {
      const pid = Number(fs.readFileSync(path.join(this.dir, 'pulse.pid'), 'utf8').trim());
      if (!pid) return null;
      process.kill(pid, 0);
      return pid;
    } catch { return null; }
  }

  /** Stop our PulseAudio (by pidfile, never by pattern). */
  stopDaemon() {
    const pid = this.pid();
    if (pid) try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ }
    try { fs.rmSync(path.join(this.dir, 'pulse.pid'), { force: true }); } catch { /* none */ }
  }

  private async startDaemon() {
    if (this.running()) return;
    // A PulseAudio of ours that is alive but not answering (orphaned by a dead tmux server): replace it.
    this.stopDaemon();
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    fs.chmodSync(this.dir, 0o700);
    try { fs.rmSync(this.sock, { force: true }); } catch { /* stale socket */ }
    const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
    // No session D-Bus: the daemon needs none, and a second CCC (a test instance) could not start its own
    // while another PulseAudio holds the bus name org.PulseAudio1.
    const cmd = `echo $$ > ${q(path.join(this.dir, 'pulse.pid'))}; DBUS_SESSION_BUS_ADDRESS=unix:path=/nonexistent XDG_RUNTIME_DIR=${q(this.dir)} exec pulseaudio -n --daemonize=no --exit-idle-time=-1 --use-pid-file=no --disallow-exit `
      + `-L ${q(`module-native-protocol-unix socket=${this.sock} auth-anonymous=1`)}`;
    try { execFileSync('tmux', [...TMUX_SOCKET, 'kill-session', '-t', PULSE_SESSION], { stdio: 'ignore' }); } catch { /* none */ }
    tmuxMaybeStartingServer(['new-session', '-d', '-s', PULSE_SESSION, 'sh', '-c', cmd]);
    for (let i = 0; i < 30; i++) {
      if (this.running()) return;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('the PulseAudio daemon did not start');
  }

  /** One null sink per agent; its monitor is the agent's mic. */
  async ensureSink(id: string) {
    await this.ensureDaemon();
    if (this.pactl(['list', 'short', 'sinks']).split('\n').some((l) => l.split('\t')[1] === sinkName(id))) return;
    this.pactl(['load-module', 'module-null-sink', `sink_name=${sinkName(id)}`, `rate=${RATE}`, 'channels=1']);
  }

  /**
   * Is something recording from the agent's mic right now? Claude shows "listening…" before its recorder has started
   * (it sets the state first, then starts the capture), and audio played into the sink before that is lost: the
   * first words of a note. Its recorder is a source-output on the sink's monitor.
   */
  capturing(id: string): boolean {
    try {
      const src = this.pactl(['list', 'short', 'sources']).split('\n').find((l) => l.split('\t')[1] === `${sinkName(id)}.monitor`)?.split('\t')[0];
      if (src === undefined) return false;
      return this.pactl(['list', 'short', 'source-outputs']).split('\n').some((l) => l.split('\t')[1] === src);
    } catch { return false; }
  }

  /**
   * An open line into the agent's mic: write PCM as it arrives (live voice), then end() and wait for it to play out.
   * At most AHEAD_MS goes to pacat early; the rest waits in a PlayQueue, which catches up when it falls behind.
   */
  stream(id: string): { write: (pcm: Buffer) => void; end: () => Promise<void>; kill: () => void; waitingMs: () => number; skippedMs: () => number } {
    const AHEAD_MS = 800;
    const q = new PlayQueue();
    const p = spawn('pacat', ['--playback', '--raw', `--device=${sinkName(id)}`, '--format=s16le', `--rate=${RATE}`, '--channels=1', '--latency-msec=100'], {
      env: { ...process.env, PULSE_SERVER: `unix:${this.sock}` }, stdio: ['pipe', 'ignore', 'pipe'],
    });
    let err = '';
    p.stderr.on('data', (d) => { err += d; });
    p.stdin.on('error', () => { /* reported by exit */ });
    const exited = new Promise<void>((resolve, reject) => {
      p.on('error', reject);
      p.on('exit', (code, sig) => (code === 0 || sig === 'SIGTERM' ? resolve() : reject(new Error(`pacat exited ${code}: ${err.trim().slice(0, 200)}`))));
    });
    let playedTo = 0, ending = false; // when what pacat has will have been played
    const pump = () => {
      const now = Date.now();
      if (playedTo < now) playedTo = now;
      while (playedTo - now < AHEAD_MS) {
        const b = q.next();
        if (!b) { if (ending) { clearInterval(timer); p.stdin.end(); } return; }
        if (!p.stdin.destroyed) p.stdin.write(b);
        playedTo += b.length / 2 / RATE * 1000;
      }
    };
    const timer = setInterval(pump, 50);
    const over = () => clearInterval(timer);
    exited.then(over, over);
    return {
      write: (pcm) => { q.push(pcm); pump(); },
      end: () => { q.finish(); ending = true; pump(); return exited; },
      kill: () => { clearInterval(timer); try { p.kill('SIGTERM'); } catch { /* gone */ } },
      waitingMs: () => q.waitingMs + Math.max(0, playedTo - Date.now()),
      skippedMs: () => q.skippedMs,
    };
  }

  /** Play PCM into the agent's mic, in real time. Resolves when it has all been played. */
  play(id: string, pcm: Buffer): Promise<void> {
    return new Promise((resolve, reject) => {
      const p = spawn('pacat', ['--playback', '--raw', `--device=${sinkName(id)}`, '--format=s16le', `--rate=${RATE}`, '--channels=1'], {
        env: { ...process.env, PULSE_SERVER: `unix:${this.sock}` }, stdio: ['pipe', 'ignore', 'pipe'],
      });
      let err = '';
      p.stderr.on('data', (d) => { err += d; });
      p.on('error', reject);
      p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`pacat exited ${code}: ${err.trim().slice(0, 200)}`))));
      p.stdin.on('error', () => { /* reported by exit */ });
      p.stdin.end(pcm);
    });
  }

  dropSink(id: string) {
    if (!this.available || !this.running()) return;
    try {
      const line = this.pactl(['list', 'short', 'modules']).split('\n').find((l) => l.includes(`sink_name=${sinkName(id)}`));
      if (line) this.pactl(['unload-module', line.split('\t')[0]]);
    } catch { /* gone */ }
  }
}
