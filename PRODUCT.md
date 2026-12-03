# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

(An installable PWA used mainly on a phone; the desktop layout is a second view. Mobile web, not native.)

## Users
- **Who:** one owner per install. Today that is the developer who runs it, on one Linux box with many Claude Code agents. The repo is public, and anyone can deploy their own copy, but each install still has a single owner.
- **Device:** phone first. Desktop is a secondary view.
- **When:** anytime and anywhere. That covers a dark room at night, bright daylight outdoors, in meetings and at a desk. Sessions are short and frequent.
- **The job is triage:**
  - see which agents need them;
  - allow or deny a permission, or answer a question;
  - reply by typing or by voice note;
  - check that work is moving.
- **Deeper looks are occasional:** changes, files, artifacts, the live terminal and box health.

## Product Purpose
CCC runs many real, interactive Claude Code sessions on the owner's own box and lets the owner drive them from a phone.

**Success** means the owner never has to SSH into tmux on a phone to:
- learn that an agent is waiting;
- approve something;
- keep work going.

Nothing is auto-approved behind their back.

## Positioning
Every agent is the real `claude` CLI in a terminal, not a wrapper or `claude -p`, and the phone UI mirrors it:
- Claude's own menus become buttons.
- Approvals arrive through Claude Code's hooks.
- The live terminal is always one tap away.

It is self-hosted on a private network with no third-party relay, and there is no manager agent.

## Operating Context
- **Agents are durable, named teammates.** Each is a name, a folder, a Claude session id and a permission mode. Closing one leaves it asleep; sending it a message wakes it with `--resume`.
- **Attention states:**
  - needs you (a permission or a question);
  - new result (unread);
  - working;
  - asleep.
- **Approvals carry risk tags** (can't undo, leaves this machine, installs…). "Always allow" is never offered for risky commands.
- **Voice notes** are transcribed on the box and can be edited before sending. Speech is often Hinglish.
- **Push notifications** fire for: needs you, finished a long turn, crashed. They stay quiet while the owner is looking at that agent.
- **Reachable two ways:** through Tailscale Funnel, or over a direct TLS data channel. Links can be slow (900 ms or more on Funnel), so the UI must stay usable on high latency.

## Capabilities and Constraints
- **Per-agent views:**
  - Chat, built from Claude's transcript. Tool calls appear as cards. Approval and question cards are in the chat.
  - Changes, Files, Artifacts and a live Terminal (xterm with a key bar).
- **Composer:** multiline input, attachments with resumable uploads, voice notes, queued messages, drafts that survive the app being killed, and slash commands.
- **App-wide views:** Inbox (home), Agents (roster grouped by state or folder, with pins and an asleep fold), Monitor (CPU, memory, GPU, disks, service health, agent processes), Files and Settings.
- **Replies render as MDX**, with the owner's colour tags: Ok, Warn, Bad, Asleep, Live, Decide.
- **Stack:** React 19, Vite 8 and TypeScript 7. The server is Node 24, served by the daemon from `web/dist`.
- **Hard constraints:**
  - The app runs on the same box as the agents and must never disturb them.
  - No real data appears in public screenshots.
- **Undecided:** the visual world. The current look is evidence, not a commitment.

## Brand Commitments
- **Name:** Claude Command Center, CCC for short.
- **No binding visual brand.** The owner set no commitment to Claude's coral or warmth, and no commitment against it.
- **Voice:** plain and direct, sentence case, no emoji. Colour is used sparingly, only for states and verdicts.

## Evidence on Hand
- **Demo data:** `web/src/demo.ts` (agents docs, notebook, ludo-web, infra, api-tests, kernels; a release-2.5 chat; gpu-box host stats), opened with `/?demo`.
- **No testimonials, users or metrics exist.** None may be invented.

## Product Principles
1. **Attention first.** Every screen answers "what is waiting on me", ranked by the cost of waiting.
2. **Nothing hides the real session.** Any menu Claude shows becomes buttons, and the terminal is always reachable.
3. **One thumb.** Frequent actions (approve, answer, reply, wake) are reachable fast, with targets of 44 px or more.
4. **Quiet by default.** Colour, motion and notifications are spent only on state changes that matter.
5. **Honest state.** Never claim done, sent or allowed until the box confirms it. Never auto-approve.

## Accessibility & Inclusion
- Readable in bright sunlight and in a dark room. The owner does **not** want a light mode (confirmed 3 Dec 2026): one dark theme whose contrast holds up outdoors. WCAG AA is the floor.
- Touch targets of 44 px or more.
- Must work with the soft keyboard open (the layout resizes).
- Reduced motion is respected.
