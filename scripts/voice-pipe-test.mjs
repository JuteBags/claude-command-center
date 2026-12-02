// Voice plumbing test (Linux, no Claude needed): start CCC's PulseAudio, make an agent sink, record from its
// monitor with SoX exactly the way Claude Code does, play the WAV fixture into the sink, and check the
// recording carries the speech. Run on the box or in CI: node scripts/voice-pipe-test.mjs
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

if (process.platform !== 'linux') { console.log('skip: Linux only'); process.exit(0); }
process.env.CCC_HOME ??= fs.mkdtempSync(path.join(os.tmpdir(), 'ccc-voice-'));
const { VoiceRig, parseWav, silence, RATE } = await import('../server/voice.ts');

const rig = new VoiceRig('tmux', true);
if (!rig.available) { console.error(`FAIL voice unavailable: ${rig.reason}`); process.exit(1); }
const id = 'pipetest';
let ok = false;
try {
  await rig.ensureSink(id);
  console.log(`PASS PulseAudio up (pid ${rig.pid()}), sink ccc_${id}`);
  const env = { ...process.env, ...rig.env(id) };
  // The command Claude Code falls back to on Linux.
  const rec = spawn('rec', ['-q', '--buffer', '1024', '-t', 'raw', '-r', String(RATE), '-e', 'signed', '-b', '16', '-c', '1', '-'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  const chunks = [];
  rec.stdout.on('data', (c) => chunks.push(c));
  let recErr = '';
  rec.stderr.on('data', (c) => { recErr += c; });
  await new Promise((r) => setTimeout(r, 500));
  const pcm = parseWav(fs.readFileSync(path.join(import.meta.dirname, '..', 'server', 'test', 'fixtures', 'voice-test.wav')));
  await rig.play(id, Buffer.concat([silence(0.3), pcm, silence(0.6)]));
  rec.kill('SIGTERM');
  await new Promise((r) => rec.on('exit', r));
  const got = Buffer.concat(chunks);
  const seconds = got.length / 2 / RATE;
  // Speech energy: RMS over the recording vs. the fixture's own RMS.
  const rms = (b) => { let s = 0; const n = Math.floor(b.length / 2); for (let i = 0; i < n; i++) { const v = b.readInt16LE(i * 2) / 32768; s += v * v; } return Math.sqrt(s / Math.max(1, n)); };
  const rGot = rms(got), rRef = rms(pcm);
  console.log(`    recorded ${seconds.toFixed(2)} s, rms ${rGot.toFixed(4)} (fixture ${rRef.toFixed(4)})${recErr ? `, rec said: ${recErr.trim().slice(0, 200)}` : ''}`);
  if (seconds < pcm.length / 2 / RATE) throw new Error('recording shorter than the clip: rec stalled (pipe-source style hang?)');
  if (rGot < rRef * 0.3) throw new Error('recording is (near) silent: the sink monitor is not the mic');
  console.log('PASS rec heard the clip through the agent sink');
  ok = true;
} catch (e) {
  console.error(`FAIL ${e.message}`);
} finally {
  rig.dropSink(id);
  rig.stopDaemon();
  try { execFileSync('tmux', ['-L', 'ccc', 'kill-session', '-t', 'ccc-pulse'], { stdio: 'ignore' }); } catch { /* gone */ }
}
process.exit(ok ? 0 : 1);
