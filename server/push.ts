// Web Push (VAPID). Notifications carry the agent name and a short line; approvals carry Allow/Deny actions
// so they can be answered from the lock screen.
import * as webpush from 'web-push';
import type { Store } from './db.ts';
import type { Secrets } from './config.ts';

export interface PushPayload {
  title: string;
  body: string;
  /** Same tag replaces the previous notification for that agent instead of stacking. */
  tag: string;
  url: string;
  approvalId?: string;
  /** A risky approval: the notification may deny it, never allow it. */
  denyId?: string;
  /** For a mirrored Claude menu: answer straight from the notification (first two options). */
  agentId?: string;
  dialogKey?: string;
  choices?: { index: number; label: string }[];
  /** For Claude's question form with one short question: answer from the notification. */
  answers?: { question: string; label: string }[];
  urgent?: boolean;
  /** Which switch in the notification settings covers this one. */
  kind?: NotifyKind;
}

/**
 * Notification kinds the owner can switch off (Settings → Notifications), plus per-agent mute.
 * - needs:    an agent needs you (permission, question, menu): the important one
 * - done:     an agent finished and is idle
 * - problems: errors, blocked or denied actions, an agent exiting
 */
export type NotifyKind = 'needs' | 'done' | 'problems';
export interface NotifyPrefs { needs: boolean; done: boolean; problems: boolean }
export const DEFAULT_NOTIFY: NotifyPrefs = { needs: true, done: true, problems: true };

export class Pusher {
  private store: Store;
  constructor(store: Store, secrets: Secrets) {
    this.store = store;
    webpush.setVapidDetails('https://github.com/JuteBags/claude-command-center', secrets.vapidPublicKey, secrets.vapidPrivateKey);
  }

  subscribe(sub: { endpoint: string }) { this.store.addPushSub(sub.endpoint, JSON.stringify(sub)); }
  unsubscribe(endpoint: string) { this.store.removePushSub(endpoint); }
  count() { return this.store.pushSubs().length; }

  async send(p: PushPayload) {
    const subs = this.store.pushSubs();
    await Promise.all(subs.map(async (s) => {
      try {
        await webpush.sendNotification(JSON.parse(s.json), JSON.stringify(p), { TTL: 3600, urgency: p.urgent ? 'high' : 'normal', topic: p.tag.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32) });
      } catch (e: any) {
        if (e?.statusCode === 404 || e?.statusCode === 410) this.store.removePushSub(s.endpoint);
        else console.warn('[push] send failed', e?.statusCode ?? e?.message);
      }
    }));
  }
}

/** Markdown reduced to plain words for notification text (mirrors plain() in web/src/components/Md.tsx). */
export function plainText(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
    .replace(/[`*_]{1,3}([^`*_]+)[`*_]{1,3}/g, '$1')
    .replace(/^\s*\|.*\|\s*$/gm, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
