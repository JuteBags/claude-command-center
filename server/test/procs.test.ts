import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import { Store } from '../db.ts';
import { Procs, procStat, withNotesText, nameFor, type ProcStat } from '../procs.ts';
import { Previews, type Listener } from '../previews.ts';

const tmpStore = () => new Store(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ccc-procs-')), 'ccc.db'));
const me = process.getuid?.() ?? 1000;

function harness(o: { running?: boolean } = {}) {
  const store = tmpStore();
  const st = new Map<number, ProcStat>();
  let ls: Listener[] = [];
  let tree = new Set<number>();
  const agent = { id: 'a1', name: 'ag-hx', running: o.running ?? true };
  const kills: [number, string][] = [];
  const procs = new Procs(store, {
    agents: () => [agent],
    trees: async () => ({ trees: agent.running ? new Map([['a1', tree]]) : new Map(), panes: new Set([100]) }),
    ownPorts: () => [7700],
    audit: () => {},
    listeners: () => ls,
    stat: (pid) => st.get(pid) ?? null,
    kill: (pid, sig) => { kills.push([pid, sig]); },
    isClaude: (pid) => pid === 101,
    sleep: async () => {},
  });
  return {
    store, procs, agent, kills, st,
    set: (x: { ls?: Listener[]; tree?: number[] }) => { if (x.ls) ls = x.ls; if (x.tree) tree = new Set(x.tree); },
  };
}
const S = (startTicks: number, command = 'node /w/node_modules/vite/bin/vite.js --port 5173'): ProcStat => ({ startTicks, uid: me, rssKb: 40_000, command, cwd: '/w' });

test('registry: a listener in an awake agent\'s tree is recorded with its pid and start time; Claude and CCC\'s ports are not', async () => {
  const h = harness();
  h.st.set(500, S(1234)); h.st.set(101, S(1, 'claude'));
  h.set({ tree: [100, 101, 500], ls: [{ port: 5173, addr: '127.0.0.1', pid: 500 }, { port: 7700, addr: '127.0.0.1', pid: 500 }, { port: 45000, addr: '127.0.0.1', pid: 101 }] });
  await h.procs.sweep();
  const all = h.procs.all();
  assert.equal(all.length, 1);
  assert.deepEqual(all[0].ports, [5173]);
  assert.equal(all[0].startTicks, 1234);
  assert.equal(all[0].name, 'vite :5173');
  assert.equal(all[0].agentId, 'a1');
  // Persisted: a new registry over the same DB has it.
  assert.equal(new Procs(h.store, { agents: () => [], trees: async () => ({ trees: new Map(), panes: new Set() }), ownPorts: () => [], audit: () => {} }).all().length, 1);
});

test('registry: the agent sleeps, the process keeps running and stays "running"; a reused pid means it exited, with a note', async () => {
  const h = harness();
  h.st.set(500, S(1234));
  h.set({ tree: [500], ls: [{ port: 5173, addr: '127.0.0.1', pid: 500 }] });
  await h.procs.sweep();
  h.agent.running = false; h.set({ tree: [] });
  await h.procs.sweep();
  assert.equal(h.procs.all()[0].status, 'running', 'asleep agent, process still there');
  h.st.set(500, S(9999, 'something else')); // same pid, another process
  await h.procs.sweep();
  const r = h.procs.all()[0];
  assert.equal(r.status, 'exited');
  const notes = h.store.notes('a1', true);
  assert.equal(notes.length, 1);
  assert.match(notes[0].text, /vite :5173 .*pid 500.*exited at/);
  assert.equal(notes[0].asleep, 1);
});

test('registry: Monitor keeps only each agent\'s last 6 stopped records; running ones are never dropped', async () => {
  const h = harness();
  // A dev server that restarts its child 10 times: each restart is a new pid on the same port.
  for (let i = 0; i < 10; i++) {
    const pid = 600 + i;
    h.st.set(pid, S(2000 + i, 'python panel_app2.py --port 8790'));
    if (i > 0) h.st.delete(pid - 1);
    h.set({ tree: [pid], ls: [{ port: 8790, addr: '127.0.0.1', pid }] });
    await h.procs.sweep();
  }
  await h.procs.sweep();
  const all = h.procs.all();
  assert.equal(all.filter((r) => r.status === 'running').length, 1, 'the live one stays');
  const stopped = all.filter((r) => r.status !== 'running');
  assert.equal(stopped.length, 6, 'only the last 6 stopped are kept');
  assert.deepEqual(stopped.map((r) => r.pid).sort(), [603, 604, 605, 606, 607, 608], 'the newest ones');
  // Persisted the same way.
  assert.equal(new Procs(h.store, { agents: () => [], trees: async () => ({ trees: new Map(), panes: new Set() }), ownPorts: () => [], audit: () => {} }).all().length, 7);
});

test('kill: refuses a reused pid, another agent, Claude; owner kill sends SIGTERM to the exact pid and queues a note', async () => {
  const h = harness();
  h.st.set(500, S(1234));
  h.set({ tree: [500], ls: [{ port: 5173, addr: '127.0.0.1', pid: 500 }] });
  await h.procs.sweep();
  const id = h.procs.all()[0].id;
  await assert.rejects(h.procs.kill(id, 'some-other-agent', 'the CLI'), /only the owner or the agent that started it/);
  h.st.set(500, S(4321));
  await assert.rejects(h.procs.kill(id, 'owner', 'Monitor'), /already exited/);
  assert.equal(h.kills.length, 0, 'nothing signalled for a reused pid');

  const h2 = harness();
  h2.st.set(600, S(77));
  h2.set({ tree: [600], ls: [{ port: 8790, addr: '127.0.0.1', pid: 600 }] });
  await h2.procs.sweep();
  const r = h2.procs.all()[0];
  // The fake kill makes it go away on SIGTERM.
  const p = h2.procs.kill(String(8790), 'ag-hx', 'the CLI');
  h2.st.delete(600);
  const out = await p;
  assert.equal(out.signal, 'SIGTERM');
  assert.deepEqual(h2.kills, [[600, 'SIGTERM']]);
  assert.equal(h2.procs.get(r.id)!.status, 'killed');
  const notes = h2.store.notes('a1', true);
  assert.equal(notes.length, 1);
  assert.match(notes[0].text, /was stopped by ag-hx from the CLI at/);
  // A kill is not also an "exited on its own".
  await h2.procs.sweep();
  assert.equal(h2.store.notes('a1', true).length, 1);
});

test('kill, for real: a child that ignores SIGTERM gets SIGKILL; by exact pid', async () => {
  const child = spawn(process.execPath, ['-e', "process.on('SIGTERM',()=>{}); setInterval(()=>{},1000); console.log('up')"], { stdio: ['ignore', 'pipe', 'ignore'] });
  await new Promise((r) => child.stdout!.once('data', r));
  const pid = child.pid!;
  const store = tmpStore();
  const procs = new Procs(store, {
    agents: () => [{ id: 'a1', name: 'ag', running: true }],
    trees: async () => ({ trees: new Map([['a1', new Set([pid])]]), panes: new Set() }),
    ownPorts: () => [], audit: () => {},
    listeners: () => [{ port: 45999, addr: '127.0.0.1', pid }],
    sleep: (ms) => new Promise((z) => setTimeout(z, ms / 10)),
  });
  await procs.sweep();
  const r = procs.all()[0];
  assert.equal(r.pid, pid);
  assert.equal(r.startTicks, procStat(pid)!.startTicks);
  const exited = new Promise<string | null>((z) => child.on('exit', (_c, sig) => z(sig)));
  const out = await procs.kill(r.id, 'owner', 'Monitor');
  assert.equal(out.signal, 'SIGKILL');
  assert.equal(await exited, 'SIGKILL');
});

test('notes: go in front of the next message under one header; a slash command is left alone', () => {
  const n = (text: string, asleep: number) => ({ id: text, agent_id: 'a1', text, created_at: 1, asleep, delivered_at: null });
  assert.deepEqual(withNotesText('/compact', [n('x', 1)]), { text: '/compact', used: [] });
  const a = withNotesText('hi', [n('HX panel was stopped', 1), n('vite exited', 0)]);
  assert.equal(a.text, 'While you were asleep:\n- HX panel was stopped\n- vite exited\n\nhi');
  assert.equal(a.used.length, 2);
  assert.match(withNotesText('hi', [n('y', 0)]).text, /^Since your last message:/);
  assert.equal(withNotesText('hi', []).text, 'hi');
});

test('notes: stay queued in the DB until marked delivered', () => {
  const store = tmpStore();
  store.addNote({ id: 'n1', agent_id: 'a1', text: 't', created_at: 1, asleep: 1, delivered_at: null });
  assert.equal(store.notes('a1', true).length, 1);
  store.markNotesDelivered(['n1'], 5);
  assert.equal(store.notes('a1', true).length, 0);
  assert.equal(store.notes('a1')[0].delivered_at, 5);
});

test('nameFor: short names for common dev servers', () => {
  assert.equal(nameFor('python3 panel_app2.py --port 8790', [8790]), 'python panel_app2.py :8790');
  assert.equal(nameFor('python3 -m http.server 8000', [8000]), 'python -m http.server :8000');
  assert.equal(nameFor('/usr/bin/node /x/node_modules/next/dist/bin/next dev', [3000]), 'next :3000');
});

// ---------- previews follow the process, not the agent ----------

test('preview: stays open and is served while its agent sleeps; pinned never idle-closes; closes when the process is gone', async () => {
  const dev = http.createServer((_q, s) => s.end('ok'));
  await new Promise<void>((r) => dev.listen(0, '127.0.0.1', r));
  const port = (dev.address() as AddressInfo).port;
  const h = harness();
  h.st.set(700, S(55, 'python panel.py'));
  let ls: Listener[] = [{ port, addr: '127.0.0.1', pid: 700 }];
  h.set({ tree: [700], ls });
  let now = Date.now();
  const cfg = { port: 7700, publicPort: 7701, dataPort: 7702, dataPublicPort: 443, previewSlots: 2, previewDenyPorts: [], previewIdleHours: 1 } as any;
  const store = tmpStore();
  const pv = new Previews(cfg, store, {
    agents: () => [h.agent], trees: async () => new Map([['a1', new Set(h.agent.running ? [700] : [])]]),
    audit: () => {}, sessionAlive: () => true, listeners: () => ls, procs: h.procs,
  }, () => ({ host: 'x.sslip.io', ready: true, why: '' }));
  const p = await pv.create({ agent: 'a1', port, pinned: true });
  assert.ok(p.procId, 'linked to the recorded process');
  assert.equal(p.pinned, true);
  // The agent sleeps; 2 h pass (idle limit 1 h): a pinned preview stays.
  h.agent.running = false; h.set({ tree: [] });
  const realNow = Date.now; Date.now = () => now + 2 * 3600_000;
  try { await pv.sweep(); } finally { Date.now = realNow; }
  assert.equal(pv.view().previews.length, 1, 'not closed: agent asleep, pinned');
  // Still served: target() accepts the recorded pid though it is in no live tree.
  const target = await (pv as any).target(pv.view().previews[0]);
  assert.ok('addr' in target, JSON.stringify(target));
  // Another process re-binds the port: refused.
  ls = [{ port, addr: '127.0.0.1', pid: 999 }];
  const t2 = await (pv as any).target(pv.view().previews[0]);
  assert.match(t2.error, /no longer served by the process it was opened for/);
  // The process is gone: the next registry sweep marks it exited, the preview closes.
  h.st.delete(700); ls = [];
  await h.procs.sweep();
  await pv.sweep();
  assert.equal(pv.view().previews.length, 0);
  dev.close();
});

test('preview: an unpinned one still idle-closes; suggestions come from the registry while the agent sleeps', async () => {
  const h = harness();
  h.st.set(800, S(66));
  const ls: Listener[] = [{ port: 5174, addr: '127.0.0.1', pid: 800 }];
  h.set({ tree: [800], ls });
  await h.procs.sweep();
  h.agent.running = false; h.set({ tree: [] });
  const cfg = { port: 7700, previewSlots: 2, previewDenyPorts: [], previewIdleHours: 1 } as any;
  const pv = new Previews(cfg, tmpStore(), {
    agents: () => [h.agent], trees: async () => new Map(), audit: () => {}, sessionAlive: () => true, listeners: () => ls, procs: h.procs,
  }, () => ({ host: 'x.sslip.io', ready: true, why: '' }));
  await pv.sweep();
  assert.deepEqual(pv.view().suggested.map((s) => [s.agentId, s.port]), [['a1', 5174]]);
  const p = await pv.create({ agent: 'a1', port: 5174 });
  const realNow = Date.now; Date.now = () => p.lastUsed + 2 * 3600_000;
  try { await pv.sweep(); } finally { Date.now = realNow; }
  assert.equal(pv.view().previews.length, 0, 'unpinned: idle-closed');
});
