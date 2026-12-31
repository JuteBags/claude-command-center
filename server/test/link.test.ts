import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Store } from '../db.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Links, CODE_TRIES, CODE_MS } from '../link.ts';

class Sock extends EventEmitter { readyState = 1; out: any[] = []; closed = 0; send(s: string) { this.out.push(JSON.parse(s)); } close(c: number) { this.closed = c; this.readyState = 3; this.emit('close'); } terminate() { this.close(1006); } say(o: unknown) { this.emit('message', Buffer.from(JSON.stringify(o)), false); } last(t: string) { return this.out.findLast((m) => m.t === t); } }
function make() {
  let now = 1e12;
  const told: [string, string][] = [], notes: [string, string][] = [];
  const store = new Store(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ccc-link-')), 't.db')); // the real one: its settings merge objects
  const agents = [{ id: 'v', name: 'Vm-Manager', running: true }, { id: 'u', name: 'UI-UX', running: false }, { id: 'w', name: 'WhatsApp', running: true }];
  const l = new Links(store, { agents: () => agents, tell: (i, t) => told.push([i, t]), note: (i, t) => notes.push([i, t]), audit() {}, alert() {}, now: () => now });
  const conn = (o: unknown) => { const s = new Sock(); l.attach(s as any, '1.1.1.1'); s.say(o); return s; };
  const pair = () => { const w = conn({ t: 'pair', code: l.newCode().code.toLowerCase(), name: 'My Laptop' }).last('welcome'); return { id: w.id, token: w.token, name: w.name }; };
  const info = { mode: 'default', relay: false, projects: [{ name: 'shop', folder: 'C:\\shop', brief: 'b', sessions: [] }] };
  const up = (p: { id: string; token: string }) => conn({ t: 'auth', role: 'daemon', ...p, info });
  return { l, conn, pair, up, told, notes, agents, store, tick: (ms: number) => { now += ms; } };
}

test('pairing: works once, expires, burns after wrong tries; only a hash is stored', () => {
  const x = make();
  assert.match(x.conn({ t: 'pair', code: 'AAAA-AAAA' }).last('refused').error, /no code/);
  const c = x.l.newCode().code;
  const w = x.conn({ t: 'pair', code: c, name: 'My Laptop' }).last('welcome');
  assert.equal(w.name, 'My-Laptop'); assert.ok(w.token.length > 40);
  assert.ok(!JSON.stringify(x.store.db.prepare('SELECT * FROM settings').all()).includes(w.token)); assert.ok(!JSON.stringify(x.l.view()).includes('hash'));
  assert.ok(x.conn({ t: 'pair', code: c }).last('refused'));
  const d = x.l.newCode().code; x.tick(CODE_MS + 1); assert.ok(x.conn({ t: 'pair', code: d }).last('refused'));
  const e = x.l.newCode().code; for (let i = 0; i < CODE_TRIES; i++) x.conn({ t: 'pair', code: 'ZZZZZZZZ' });
  assert.ok(x.conn({ t: 'pair', code: e }).last('refused'));
});
test('nothing works before sign-in; a wrong or removed token is refused', () => {
  const x = make(); const p = x.pair();
  for (const m of [{ t: 'agents' }, { t: 'ask', to: 'Vm-Manager', text: 'hi' }, { t: 'auth', id: p.id, token: 'nope' }]) assert.equal(x.conn(m).closed, 4001);
  const s = x.up(p); assert.ok(s.last('welcome')); x.l.remove(p.id); assert.equal(s.closed, 4003); assert.equal(x.up(p).closed, 4001);
});
test('box → laptop: allowed agents only, shared projects only, answer comes back wrapped', () => {
  const x = make(); const p = x.pair(); const s = x.up(p);
  assert.throws(() => x.l.sendOut('WhatsApp', 'My-Laptop/shop', 'hi', null), /not allowed/);
  assert.throws(() => x.l.sendOut('Vm-Manager', 'My-Laptop/secret', 'hi', null), /not shared/);
  assert.throws(() => x.l.sendOut('Vm-Manager', 'My-Laptop/shop', 'hi', '--x'), /full id/);
  assert.throws(() => x.l.sendOut('Vm-Manager', 'My-Laptop/ccc-link', 'hi', null), /did not allow/);
  const m = x.l.sendOut('Vm-Manager', 'my-laptop/shop', 'hi', null);
  assert.deepEqual(s.last('send'), { t: 'send', id: m.id, agent: 'shop', session: null, from: 'Vm-Manager', text: 'hi' });
  s.say({ t: 'got', id: m.id }); assert.equal(x.l.message(m.id)!.state, 'working');
  s.say({ t: 'reply', id: m.id, text: 'yo', denied: 'Bash: rm' }); s.say({ t: 'reply', id: m.id, text: 'again' });
  assert.equal(x.told.length, 1); assert.match(x.told[0][1], /yo[\s\S]*refused: Bash: rm[\s\S]*not the owner's/); assert.ok(s.last('saved'));
});
test('a laptop that is off gets its messages on return; a second connection replaces the first', () => {
  const x = make(); const p = x.pair(); const m = x.l.sendOut('Vm-Manager', 'My-Laptop/ccc-link', 'later', null) as any;
  assert.equal(m.online, false); const s = x.up(p); assert.equal(s.last('send').id, m.id);
  const s2 = x.up(p); assert.equal(s.closed, 4002); assert.equal(s2.last('send').id, m.id); assert.equal(x.l.view().computers[0].online, true);
});
test('laptop → box: open agents only, never wakes one, the answer goes to the asker', () => {
  const x = make(); const p = x.pair(); const s = x.conn({ t: 'auth', role: 'cli', ...p });
  s.say({ t: 'agents' }); assert.deepEqual(s.last('agents').agents, [{ name: 'Vm-Manager', awake: true }, { name: 'UI-UX', awake: false }]);
  s.say({ t: 'ask', to: 'WhatsApp', text: 'hi' }); assert.match(s.last('error').error, /no agent/);
  s.say({ t: 'ask', to: 'UI-UX', text: 'hi' }); assert.match(s.last('error').error, /asleep/); assert.equal(x.told.length, 0);
  s.say({ t: 'ask', to: 'vm-manager', text: '@BLR hi', from: 'shop' }); const id = s.last('asked').id;
  assert.throws(() => x.l.answer('WhatsApp', id, 'x'), /another agent/); x.l.answer('Vm-Manager', id, 'hello');
  assert.deepEqual(s.last('answer'), { t: 'answer', id, text: 'hello' }); assert.throws(() => x.l.answer('Vm-Manager', id, 'x'), /already/);
});
test('an answer for an agent that fell asleep is kept as a note; loops hit the hourly limit', () => {
  const x = make(); const p = x.pair(); const s = x.up(p); const m = x.l.sendOut('Vm-Manager', 'My-Laptop/shop', 'q', null);
  x.agents[0].running = false; s.say({ t: 'reply', id: m.id, text: 'a' }); assert.equal(x.told.length, 0); assert.equal(x.notes.length, 1);
  assert.throws(() => { for (let i = 0; i < 100; i++) x.l.sendOut('Vm-Manager', 'My-Laptop/shop', 'q', null); }, /in an hour/);
});
test('a frame that breaks something ends that connection, not the server', () => {
  const x = make(); const p = x.pair(); const s = x.up(p); const err = console.error; console.error = () => {};
  x.store.db.exec('DROP TABLE link_msgs');
  try { s.say({ t: 'reply', id: 'x' }); assert.equal(s.closed, 1011); } finally { console.error = err; }
  for (const m of [null, 1, [], { t: 'pair', code: {} }, { t: 'auth', id: {}, token: [] }, { t: 'auth', role: 'daemon', ...p, info: { projects: [null, 5, { name: 1 }] } }]) assert.doesNotThrow(() => x.conn(m));
});
test('the owner can change who may use it, down to nobody', () => {
  const x = make(); x.l.setAllowed(['WhatsApp', 'nobody']); assert.deepEqual(x.l.allowed(), ['WhatsApp']); x.l.setAllowed([]); assert.deepEqual(x.l.allowed(), []);
});
test('what an agent told the computers, for its chat: its messages and answers, nobody else\'s, newer ones only on asking again', () => {
  const x = make(); const p = x.pair(); const s = x.up(p), cli = x.conn({ t: 'auth', role: 'cli', ...p }); const seen: string[] = []; x.l.on('message', (id) => seen.push(id));
  x.l.setAllowed(['Vm-Manager', 'WhatsApp']);
  const m = x.l.sendOut('Vm-Manager', 'My-Laptop/shop', 'hi', null); assert.deepEqual(seen, [m.id]);
  s.say({ t: 'reply', id: m.id, text: 'yo' }); x.l.sendOut('WhatsApp', 'My-Laptop/shop', 'other', null);
  cli.say({ t: 'ask', to: 'Vm-Manager', text: 'which?', from: 'Claude in shop' }); const q = cli.last('asked').id;
  assert.equal(x.l.sentBy('Vm-Manager').length, 1); x.tick(5000); x.l.answer('Vm-Manager', q, 'that one');
  assert.deepEqual(x.l.sentBy('Vm-Manager'), [{ id: q, at: 1e12 + 5000, computer: 'My-Laptop', to: 'Claude in shop', text: 'that one' }, { id: m.id, at: 1e12, computer: 'My-Laptop', to: 'shop', text: 'hi' }]);
  assert.deepEqual(x.l.sentBy('Vm-Manager', 1e12 + 1).map((r) => r.id), [q]);
});
