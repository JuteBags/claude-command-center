// SQLite registry (node:sqlite, no native build): agents, audit log, push subscriptions.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { CCC_HOME, type PermissionMode } from './config.ts';

export interface AgentRow {
  id: string;
  name: string;
  cwd: string;
  session_id: string;
  mode: PermissionMode;
  model: string | null;
  created_at: number;
  last_active: number;
  /** 1 while the owner wants it running (used to reattach tmux sessions after a restart). */
  want_open: number;
  archived: number;
  last_text: string | null;
  /** Owner last looked at this agent (for unread). */
  seen_at: number;
  pinned: number;
  /** Push notifications on for this agent. */
  notify: number;
  /** Free label shown under the name ("fixing login", "infra"). */
  label: string | null;
  /** When Claude last finished a reply (for unread). */
  last_reply_at: number;
  /** Fixed look: icon index (0-23) and hue index (0-11); -1 until assigned. */
  icon: number;
  hue: number;
}

export interface PasskeyRow {
  /** Credential id, base64url. */
  id: string;
  name: string;
  /** COSE public key, base64url. */
  public_key: string;
  counter: number;
  /** JSON array of transports, or null. */
  transports: string | null;
  backed_up: number;
  created_at: number;
  last_used: number | null;
  /** Rough device type from the browser that made it ("Android phone", "Windows laptop"…). */
  device: string | null;
  last_ip: string | null;
}

export interface ArtifactRow { url: string; agent_id: string; file_path: string; files: string; title: string | null; updated_at: number }

export interface SessionRow {
  id_hash: string;
  created_at: number;
  expires_at: number;
  last_seen: number;
  ua: string | null;
  how: 'code' | 'passkey';
  passkey_id: string | null;
  ip: string | null;
  /** Last time this session proved itself (sign-in or re-check): sensitive actions need it recent. */
  reauth_at: number;
}

export interface NoteRow { id: string; agent_id: string; text: string; created_at: number; asleep: number; delivered_at: number | null }

export class Store {
  db: DatabaseSync;
  constructor(file = path.join(CCC_HOME, 'ccc.db')) {
    // Private files: create the database 0600 before SQLite does (its -wal/-shm copy the main file's mode).
    if (!fs.existsSync(file)) fs.writeFileSync(file, '', { mode: 0o600 });
    for (const f of [file, `${file}-wal`, `${file}-shm`]) { try { fs.chmodSync(f, 0o600); } catch { /* not there yet */ } }
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS agents (
        id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, cwd TEXT NOT NULL, session_id TEXT NOT NULL,
        mode TEXT NOT NULL, model TEXT, created_at INTEGER NOT NULL, last_active INTEGER NOT NULL,
        want_open INTEGER NOT NULL DEFAULT 0, archived INTEGER NOT NULL DEFAULT 0, last_text TEXT
      );
      CREATE TABLE IF NOT EXISTS audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, actor TEXT NOT NULL,
        action TEXT NOT NULL, agent_id TEXT, detail TEXT
      );
      CREATE TABLE IF NOT EXISTS push_subs (endpoint TEXT PRIMARY KEY, json TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS upload_keys (key TEXT PRIMARY KEY, agent_id TEXT NOT NULL, json TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS sent_keys (key TEXT PRIMARY KEY, agent_id TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS artifacts (
        url TEXT PRIMARY KEY, agent_id TEXT NOT NULL, file_path TEXT NOT NULL, files TEXT NOT NULL DEFAULT '{}',
        title TEXT, updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS passkeys (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, public_key TEXT NOT NULL, counter INTEGER NOT NULL DEFAULT 0,
        transports TEXT, backed_up INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, last_used INTEGER
      );
      CREATE TABLE IF NOT EXISTS procs (id TEXT PRIMARY KEY, json TEXT NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS notes (
        id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, text TEXT NOT NULL, created_at INTEGER NOT NULL,
        asleep INTEGER NOT NULL DEFAULT 0, delivered_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS sessions (
        id_hash TEXT PRIMARY KEY, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
        last_seen INTEGER NOT NULL, ua TEXT, how TEXT NOT NULL DEFAULT 'code'
      );
    `);
    // Columns added after v0.1.0.
    const cols = (this.db.prepare('PRAGMA table_info(agents)').all() as { name: string }[]).map((c) => c.name);
    const add = (name: string, def: string) => { if (!cols.includes(name)) this.db.exec(`ALTER TABLE agents ADD COLUMN ${name} ${def}`); };
    add('seen_at', 'INTEGER NOT NULL DEFAULT 0');
    add('pinned', 'INTEGER NOT NULL DEFAULT 0');
    add('notify', 'INTEGER NOT NULL DEFAULT 1');
    add('label', 'TEXT');
    add('last_reply_at', 'INTEGER NOT NULL DEFAULT 0');
    add('icon', 'INTEGER NOT NULL DEFAULT -1');
    add('hue', 'INTEGER NOT NULL DEFAULT -1');
    const scols = (this.db.prepare('PRAGMA table_info(sessions)').all() as { name: string }[]).map((c) => c.name);
    if (!scols.includes('how')) this.db.exec("ALTER TABLE sessions ADD COLUMN how TEXT NOT NULL DEFAULT 'code'");
    for (const [c, d] of [['passkey_id', 'TEXT'], ['ip', 'TEXT'], ['reauth_at', 'INTEGER NOT NULL DEFAULT 0']]) if (!scols.includes(c)) this.db.exec(`ALTER TABLE sessions ADD COLUMN ${c} ${d}`);
    const pcols = (this.db.prepare('PRAGMA table_info(passkeys)').all() as { name: string }[]).map((c) => c.name);
    for (const c of ['device', 'last_ip']) if (!pcols.includes(c)) this.db.exec(`ALTER TABLE passkeys ADD COLUMN ${c} TEXT`);
  }

  // ---- passkeys (WebAuthn credentials for the public login) ----
  passkeys(): PasskeyRow[] {
    return this.db.prepare('SELECT * FROM passkeys ORDER BY created_at').all() as unknown as PasskeyRow[];
  }
  passkey(id: string): PasskeyRow | undefined {
    return this.db.prepare('SELECT * FROM passkeys WHERE id = ?').get(id) as unknown as PasskeyRow | undefined;
  }
  addPasskey(p: Omit<PasskeyRow, 'last_used' | 'last_ip'>) {
    this.db.prepare('INSERT INTO passkeys (id, name, public_key, counter, transports, backed_up, created_at, device) VALUES (?,?,?,?,?,?,?,?)')
      .run(p.id, p.name, p.public_key, p.counter, p.transports, p.backed_up, p.created_at, p.device);
  }
  usedPasskey(id: string, counter: number, ip: string) {
    this.db.prepare('UPDATE passkeys SET counter = ?, last_used = ?, last_ip = ? WHERE id = ?').run(counter, Date.now(), ip, id);
  }
  renamePasskey(id: string, name: string) { this.db.prepare('UPDATE passkeys SET name = ? WHERE id = ?').run(name, id); }
  /** Delete a passkey and end every session that was opened with it. Returns how many sessions ended. */
  dropPasskey(id: string): number {
    this.db.prepare('DELETE FROM passkeys WHERE id = ?').run(id);
    return Number(this.db.prepare('DELETE FROM sessions WHERE passkey_id = ?').run(id).changes);
  }

  // ---- public-login sessions (only the SHA-256 of the cookie is stored) ----
  addSession(idHash: string, expiresAt: number, ua: string | null, how: 'code' | 'passkey', passkeyId: string | null, ip: string) {
    const now = Date.now();
    this.db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now);
    this.db.prepare('INSERT INTO sessions (id_hash, created_at, expires_at, last_seen, ua, how, passkey_id, ip, reauth_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(idHash, now, expiresAt, now, ua, how, passkeyId, ip, now);
  }
  /** A valid session (not expired, used within `idleMs`), or null. Touches last_seen. */
  checkSession(idHash: string, idleMs: number): SessionRow | null {
    const now = Date.now();
    const r = this.db.prepare('SELECT * FROM sessions WHERE id_hash = ?').get(idHash) as unknown as SessionRow | undefined;
    if (!r || r.expires_at < now || now - r.last_seen > idleMs) return null;
    if (now - r.last_seen > 60_000) this.db.prepare('UPDATE sessions SET last_seen = ? WHERE id_hash = ?').run(now, idHash);
    return r;
  }
  /** Mark that this session just proved itself again (passkey or code): unlocks sensitive actions for a while. */
  reauthSession(idHash: string) { this.db.prepare('UPDATE sessions SET reauth_at = ? WHERE id_hash = ?').run(Date.now(), idHash); }
  sessions(): SessionRow[] {
    this.db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
    return this.db.prepare('SELECT * FROM sessions ORDER BY last_seen DESC').all() as unknown as SessionRow[];
  }
  dropSession(idHash: string) { this.db.prepare('DELETE FROM sessions WHERE id_hash = ?').run(idHash); }
  /** End sessions whose hash starts with `prefix` (the id shown in lists). */
  dropSessionByPrefix(prefix: string): number {
    if (!/^[0-9a-f]{8,64}$/.test(prefix)) return 0;
    return Number(this.db.prepare("DELETE FROM sessions WHERE id_hash LIKE ? || '%'").run(prefix).changes);
  }
  dropOtherSessions(keepHash: string): number { return Number(this.db.prepare('DELETE FROM sessions WHERE id_hash != ?').run(keepHash).changes); }
  dropAllSessions() { this.db.prepare('DELETE FROM sessions').run(); }

  agents(includeArchived = false): AgentRow[] {
    const sql = includeArchived ? 'SELECT * FROM agents ORDER BY created_at' : 'SELECT * FROM agents WHERE archived = 0 ORDER BY created_at';
    return this.db.prepare(sql).all() as unknown as AgentRow[];
  }
  agent(id: string): AgentRow | undefined {
    return this.db.prepare('SELECT * FROM agents WHERE id = ?').get(id) as unknown as AgentRow | undefined;
  }
  agentByName(name: string): AgentRow | undefined {
    return this.db.prepare('SELECT * FROM agents WHERE name = ? COLLATE NOCASE').get(name) as unknown as AgentRow | undefined;
  }
  insertAgent(a: AgentRow) {
    this.db.prepare(`INSERT INTO agents (id,name,cwd,session_id,mode,model,created_at,last_active,want_open,archived,last_text,seen_at,pinned,notify,label,last_reply_at,icon,hue)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(a.id, a.name, a.cwd, a.session_id, a.mode, a.model, a.created_at, a.last_active, a.want_open, a.archived, a.last_text, a.seen_at, a.pinned, a.notify, a.label, a.last_reply_at, a.icon, a.hue);
  }
  updateAgent(id: string, patch: Partial<AgentRow>) {
    const keys = Object.keys(patch);
    if (!keys.length) return;
    const sql = `UPDATE agents SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`;
    this.db.prepare(sql).run(...(keys.map((k) => (patch as Record<string, unknown>)[k]) as never[]), id);
  }

  audit(actor: string, action: string, agentId: string | null, detail?: unknown) {
    this.db.prepare('INSERT INTO audit (ts,actor,action,agent_id,detail) VALUES (?,?,?,?,?)')
      .run(Date.now(), actor, action, agentId, detail === undefined ? null : JSON.stringify(detail));
  }
  // ---- idempotency: an attachment's key and a message's key, each acted on once (kept a week) ----
  /** What an upload with this key became, if it was done (for this agent). */
  uploadByKey(key: string, agentId: string): unknown | null {
    const r = this.db.prepare('SELECT json FROM upload_keys WHERE key = ? AND agent_id = ?').get(key, agentId) as { json: string } | undefined;
    return r ? JSON.parse(r.json) : null;
  }
  /** Record an upload's key, once: false if another try got there first (that one stands). */
  claimUploadKey(key: string, agentId: string, result: unknown): boolean {
    const now = Date.now();
    this.db.prepare('DELETE FROM upload_keys WHERE at < ?').run(now - 7 * 86400_000);
    return Number(this.db.prepare('INSERT OR IGNORE INTO upload_keys (key, agent_id, json, at) VALUES (?,?,?,?)').run(key, agentId, JSON.stringify(result), now).changes) === 1;
  }
  forgetUploadKey(key: string) { this.db.prepare('DELETE FROM upload_keys WHERE key = ?').run(key); }
  sentKey(key: string): boolean { return !!this.db.prepare('SELECT 1 FROM sent_keys WHERE key = ?').get(key); }
  claimSentKey(key: string, agentId: string) {
    const now = Date.now();
    this.db.prepare('DELETE FROM sent_keys WHERE at < ?').run(now - 7 * 86400_000);
    this.db.prepare('INSERT OR IGNORE INTO sent_keys (key, agent_id, at) VALUES (?,?,?)').run(key, agentId, now);
  }
  recentAudit(limit = 100) {
    return this.db.prepare('SELECT * FROM audit ORDER BY id DESC LIMIT ?').all(limit);
  }

  // ---- claude.ai artifacts agents published, with the local page they came from (for in-app preview) ----
  saveArtifact(a: ArtifactRow) {
    this.db.prepare('INSERT INTO artifacts (url, agent_id, file_path, files, title, updated_at) VALUES (?,?,?,?,?,?) ON CONFLICT(url) DO UPDATE SET agent_id=excluded.agent_id, file_path=excluded.file_path, files=excluded.files, title=excluded.title, updated_at=excluded.updated_at')
      .run(a.url, a.agent_id, a.file_path, a.files, a.title, a.updated_at);
  }
  artifacts(agentId?: string): ArtifactRow[] {
    return (agentId ? this.db.prepare('SELECT * FROM artifacts WHERE agent_id = ? ORDER BY updated_at DESC').all(agentId) : this.db.prepare('SELECT * FROM artifacts ORDER BY updated_at DESC LIMIT 200').all()) as unknown as ArtifactRow[];
  }
  artifact(url: string): ArtifactRow | undefined {
    return this.db.prepare('SELECT * FROM artifacts WHERE url = ?').get(url.replace(/[?#].*$/, '')) as unknown as ArtifactRow | undefined;
  }

  // ---- process registry (procs.ts): one JSON row per recorded process ----
  procRows(): unknown[] { return (this.db.prepare('SELECT json FROM procs ORDER BY updated_at DESC').all() as { json: string }[]).map((r) => JSON.parse(r.json)); }
  saveProc(id: string, value: unknown) {
    this.db.prepare('INSERT INTO procs (id, json, updated_at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at').run(id, JSON.stringify(value), Date.now());
  }
  deleteProc(id: string) { this.db.prepare('DELETE FROM procs WHERE id = ?').run(id); }

  // ---- notes for an agent, delivered with its next message, never waking it (procs.ts) ----
  addNote(n: NoteRow) { this.db.prepare('INSERT INTO notes (id, agent_id, text, created_at, asleep, delivered_at) VALUES (?, ?, ?, ?, ?, NULL)').run(n.id, n.agent_id, n.text, n.created_at, n.asleep); }
  notes(agentId: string | null, pendingOnly = false): NoteRow[] {
    const where = [agentId ? 'agent_id = ?' : '1=1', pendingOnly ? 'delivered_at IS NULL' : '1=1'].join(' AND ');
    const args = agentId ? [agentId] : [];
    return this.db.prepare(`SELECT * FROM notes WHERE ${where} ORDER BY created_at ASC LIMIT 500`).all(...args) as unknown as NoteRow[];
  }
  markNotesDelivered(ids: string[], at = Date.now()) { const st = this.db.prepare('UPDATE notes SET delivered_at = ? WHERE id = ?'); for (const id of ids) st.run(at, id); }
  pruneNotes(before: number) { this.db.prepare('DELETE FROM notes WHERE delivered_at IS NOT NULL AND delivered_at < ?').run(before); }

  /** Small owner settings shared by every device (notification kinds…). */
  setting<T>(key: string, fallback: T): T {
    const r = this.db.prepare('SELECT json FROM settings WHERE key = ?').get(key) as { json: string } | undefined;
    if (!r) return fallback;
    try { return { ...fallback, ...JSON.parse(r.json) }; } catch { return fallback; }
  }
  setSetting(key: string, value: unknown) {
    this.db.prepare('INSERT INTO settings (key, json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET json = excluded.json').run(key, JSON.stringify(value));
  }

  pushSubs(): { endpoint: string; json: string }[] {
    return this.db.prepare('SELECT endpoint, json FROM push_subs').all() as unknown as { endpoint: string; json: string }[];
  }
  addPushSub(endpoint: string, json: string) {
    this.db.prepare('INSERT OR REPLACE INTO push_subs (endpoint,json,created_at) VALUES (?,?,?)').run(endpoint, json, Date.now());
  }
  removePushSub(endpoint: string) {
    this.db.prepare('DELETE FROM push_subs WHERE endpoint = ?').run(endpoint);
  }
}
