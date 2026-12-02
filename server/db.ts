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
}

export class Store {
  db: DatabaseSync;
  constructor(file = path.join(CCC_HOME, 'ccc.db')) {
    // Private files: create the database 0600 before SQLite does (its -wal/-shm copy the main file's mode).
    if (!fs.existsSync(file)) fs.writeFileSync(file, '', { mode: 0o600 });
    for (const f of [file, `${file}-wal`, `${file}-shm`]) { try { fs.chmodSync(f, 0o600); } catch { /* not there yet */ } }
    this.db = new DatabaseSync(file);
    this.db.exec(`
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
      CREATE TABLE IF NOT EXISTS passkeys (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, public_key TEXT NOT NULL, counter INTEGER NOT NULL DEFAULT 0,
        transports TEXT, backed_up INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, last_used INTEGER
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
  }

  // ---- passkeys (WebAuthn credentials for the public login) ----
  passkeys(): PasskeyRow[] {
    return this.db.prepare('SELECT * FROM passkeys ORDER BY created_at').all() as unknown as PasskeyRow[];
  }
  passkey(id: string): PasskeyRow | undefined {
    return this.db.prepare('SELECT * FROM passkeys WHERE id = ?').get(id) as unknown as PasskeyRow | undefined;
  }
  addPasskey(p: Omit<PasskeyRow, 'last_used'>) {
    this.db.prepare('INSERT INTO passkeys (id, name, public_key, counter, transports, backed_up, created_at) VALUES (?,?,?,?,?,?,?)')
      .run(p.id, p.name, p.public_key, p.counter, p.transports, p.backed_up, p.created_at);
  }
  usedPasskey(id: string, counter: number) {
    this.db.prepare('UPDATE passkeys SET counter = ?, last_used = ? WHERE id = ?').run(counter, Date.now(), id);
  }
  dropPasskey(id: string) { this.db.prepare('DELETE FROM passkeys WHERE id = ?').run(id); }

  // ---- public-login sessions (only the SHA-256 of the cookie is stored) ----
  addSession(idHash: string, expiresAt: number, ua: string | null, how: 'code' | 'passkey') {
    const now = Date.now();
    this.db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now);
    this.db.prepare('INSERT INTO sessions (id_hash, created_at, expires_at, last_seen, ua, how) VALUES (?,?,?,?,?,?)').run(idHash, now, expiresAt, now, ua, how);
  }
  /** How a valid session was opened ('code' | 'passkey'), or null. Valid = not expired, used within `idleMs`. */
  checkSession(idHash: string, idleMs: number): 'code' | 'passkey' | null {
    const now = Date.now();
    const r = this.db.prepare('SELECT expires_at, last_seen, how FROM sessions WHERE id_hash = ?').get(idHash) as { expires_at: number; last_seen: number; how: 'code' | 'passkey' } | undefined;
    if (!r || r.expires_at < now || now - r.last_seen > idleMs) return null;
    if (now - r.last_seen > 60_000) this.db.prepare('UPDATE sessions SET last_seen = ? WHERE id_hash = ?').run(now, idHash);
    return r.how;
  }
  dropSession(idHash: string) { this.db.prepare('DELETE FROM sessions WHERE id_hash = ?').run(idHash); }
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
  recentAudit(limit = 100) {
    return this.db.prepare('SELECT * FROM audit ORDER BY id DESC LIMIT ?').all(limit);
  }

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
