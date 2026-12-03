// The chats kept on this device (#27): one IndexedDB record per agent, {items, epoch, seq, more}. Opening an agent shows
// its record at once, then only what is new comes over the network (since=<seq>). Written a moment after a chat
// changes and when the page is hidden; cleared on sign-out. Everything here fails soft: no IndexedDB (a private
// window, a blocked or hung database) just means the chat comes from the network as before.
import type { ChatItem } from './types.ts';

export interface ChatRecord { id: string; items: ChatItem[]; epoch: string; seq: number; more: boolean; at: number }

const DB = 'ccc', VERSION = 1, CHATS = 'chats';
let dbp: Promise<IDBDatabase | null> | null = null;
/** Bumped by clear(): a write queued before a sign-out never lands after it. */
let generation = 0;

function open(): Promise<IDBDatabase | null> {
  return (dbp ??= new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = indexedDB.open(DB, VERSION);
      // Later stores (drafts and attachments #28, the sign-in cache #30) are added in a new version here.
      req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains(CHATS)) req.result.createObjectStore(CHATS, { keyPath: 'id' }); };
      req.onsuccess = () => { const db = req.result; db.onversionchange = () => { db.close(); dbp = null; }; resolve(db); };
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch { resolve(null); }
  }));
}

const within = <T,>(p: Promise<T>, ms: number, fallback: T) => Promise.race([p, new Promise<T>((r) => setTimeout(() => r(fallback), ms))]);

/** This agent's kept chat, or null (none, or the database is slow or missing: never wait long for it). */
export function readChat(id: string, ms = 600): Promise<ChatRecord | null> {
  return within(open().then((db) => new Promise<ChatRecord | null>((resolve) => {
    if (!db) return resolve(null);
    try {
      const req = db.transaction(CHATS, 'readonly').objectStore(CHATS).get(id);
      req.onsuccess = () => { const r = req.result; resolve(r && Array.isArray(r.items) && typeof r.epoch === 'string' && typeof r.seq === 'number' ? r : null); };
      req.onerror = () => resolve(null);
    } catch { resolve(null); }
  })), ms, null);
}

export function writeChat(rec: ChatRecord): Promise<void> {
  const gen = generation;
  return open().then((db) => new Promise<void>((resolve) => {
    if (!db || gen !== generation) return resolve();
    try {
      const tx = db.transaction(CHATS, 'readwrite');
      tx.objectStore(CHATS).put(rec);
      tx.oncomplete = tx.onerror = tx.onabort = () => resolve();
    } catch { resolve(); }
  }));
}

/** Sign-out or "login required": forget every kept chat (the stores are emptied; deleting the database would wait on other tabs). */
export function clearChats(): Promise<void> {
  generation++;
  return open().then((db) => new Promise<void>((resolve) => {
    if (!db) return resolve();
    try {
      const tx = db.transaction(CHATS, 'readwrite');
      tx.objectStore(CHATS).clear();
      tx.oncomplete = tx.onerror = tx.onabort = () => resolve();
    } catch { resolve(); }
  }));
}
