# CCC: interaction design (web UI)

Owner of this file: the UI/UX session. It builds on [UX.md](UX.md), which covers what the product does.
This file covers where each thing sits, how deep you go to reach it, and how it looks and feels.

## The one question

**Who is waiting on me, and what do they want?** Every screen answers this first.

## Colour and identity

- **Ground: warm charcoal, never black.** The main canvas is `#262523`, the list column `#1f1e1c`, cards
  `#2f2e2b`. Elevation is one tone step; there are no borders on cards.
- **One accent:** clay `#d97757`. It marks the primary action, focus, and the active tab.
- **One colour per state.** These colours mean these states and nothing else:

  | Colour | Hex | Meaning |
  |---|---|---|
  | Amber | `#f2b445` | waiting on you: a pulsing ring, card edges, the badge |
  | Blue | `#6ea8ff` | working: a rotating arc |
  | Green | `#6fcf8e` | a new result, and additions in diffs |
  | Red | `#f78a8a` | risky actions, failures, deletions |

- **Every agent has a face:** its own pictogram on its own coloured tile, from a set of 24 pictograms and
  12 hues. Faces are handed out in creation order, so no two agents share a pictogram, and a face survives
  a rename. The status ring sits around the tile.
- **Where to change it:** all tokens are on `:root` in `web/src/styles.css`.

## Verbosity: minimal by default

Lots of empty space, and only the bare facts. You choose how much detail in Box → Display. The choice is
stored per device.

| | Inbox / lists / board | Approvals | Agent header |
|---|---|---|---|
| **Minimal** (default) | One row per agent with a count pill: "2 permissions", "1 question", "New", "working" | Full card only inside the agent | "Waiting on you · 1 permission" |
| **Normal** | One-line cards: the command or file, plus Allow / Deny | One line; tap for detail | Status line and meta |
| **Detailed** | Full cards: commands, diffs, 4-line replies with a reply box | Full | Status line and meta |

The safety rule holds in every mode: you can only allow something whose full text is on screen.

## Depth budget

The rule: **the frequent jobs live at depth 0, reading lives at depth 1, configuration lives in sheets.**
Nothing is deeper than that.

| Depth | Where | What you do there |
|---|---|---|
| **0: Inbox** (phone home) / **Board** (desktop home) | The first screen | What waits on you, as counts (Minimal) or answerable cards (Normal / Detailed). The board shows every agent as a tile. |
| **1: Agent** | One tap from any row, card or tile | Chat · Changes · Files · Terminal tabs, the composer, and what waits on you docked above the composer. After you answer, "Next: <agent> · 1 permission" takes you to the next one. |
| **Sheet** | Slides over depth 0 or 1, never replaces it | New agent, the agent's ⋯ menu (pin, mute, rename, label, fork, change mode, copy resume command, sleep, kill, hide), folder picker, ⌘K palette. Closed by swipe-down, Esc or a tap outside; you land where you were. |

There is no depth 2. Details open **in place** (vertical drill-down):

- **Turns:** each message you send starts a turn.
  - While it runs, one progress strip shows: what it's doing (hidden in Minimal), the step count and the
    elapsed time. Its latest note stays readable under the strip.
  - When the reply lands, all the work folds into one closed line, "Worked for 2m · 9 steps · +12 −3",
    and the reply shows as formatted Markdown.
  - Turns split on Claude's own `turn_duration` marker.
- **Tool steps:** inside a turn, consecutive tool calls fold into one line. Tap a step to see its command,
  diff or output.
- **Blocks:** a deny-rule hit or a hook block shows as a red inline notice, always visible. It is also sent as
  a toast and a push.
- **Markdown answers:** agents are told to answer in Markdown and to embed images as
  `![caption](/abs/path)`. Images load through the daemon and open full size on tap. Remote images are never
  auto-loaded. Links to files open in the Files tab.
- **Files:** browse the agent's folder (crumbs, folders first), read any file with line numbers, preview
  Markdown, and view images.
  - Edit text files: Ctrl+S saves. A save is refused (409) if the file changed on disk; you can then reload
    or overwrite.
  - CRLF endings are kept. Binary files are detected from their content and can't be edited.
  - Unsaved edits survive a tab switch.
- **Changes:** every file the conversation touched, with +/− counts. Tap a file to see its diffs.
- **Approvals:** *Deny* denies at once. *Reason* opens a reason field inside the card, with *Deny* and
  *Deny and stop*.
  - MCP tools (e.g. Claude in Chrome's `javascript_tool`) show their input in full: code fields as code,
    the rest as name / value lines.
- **Menus:**
  - Claude's own action row ("Enable selected") is used; no extra Submit.
  - The cancel button says what Esc does ("Reject all").
  - *Terminal* is always there for free-text answers.
- **Results:** the last reply is clamped to 4 lines. Tap to expand; the reply box is already there.

**Horizontal moves** are only between peers:

- the sections: Inbox · Agents · Box;
- Chat · Changes · Files · Terminal inside an agent;
- ‹ › (or `[` `]`) to step to the previous or next agent, waiting ones first. This is on desktop only. On
  a phone, Back returns to the list at the same place.

## Placement

**Phone (< 900 px).** One region at a time.

- The top bar holds the section title, the live / reconnecting dot, and **+ New**.
- The bottom tabs carry a count only on Inbox: how many things wait on you.
- In an agent, approvals and menus dock *above the composer*, never inside the scrolling log, so the
  thumb finds them in the same place every time.
- The terminal keeps the box's size and scrolls sideways. A phone never shrinks the shared session.
  A key bar gives Esc, Tab, ⇧Tab, arrows, ⏎, ^C, ^O and ^R.

**Desktop (≥ 900 px).** The list (380 px) sits beside the open agent, or beside the board when nothing is
open.

- Switching Inbox / Agents / Box changes only the list; the open agent stays.
- From 1360 px, Terminal opens as a third pane beside the chat.

## Keys (desktop)

| Key | Action |
|---|---|
| `⌘K` / `Ctrl K` | Palette: jump to an agent, run an action, new agent |
| `N` | New agent |
| `1` `2` | Allow / Always, **only on an approval whose full card is on screen and has no risk tag** |
| `3` | Deny that approval |
| `[` `]` | Previous / next agent |
| `T` | Toggle the terminal |
| `Esc` | Close the sheet; on a phone, go back |

In the composer, Enter sends and Shift+Enter adds a new line.
- `/` opens the real command list for that agent: built-ins plus the user's and the project's commands and
  skills.
- The list filters as you type; ↑ ↓ move, Enter or Tab pick, Esc closes. On a phone,
Enter adds a new line and the send button sends. Drafts are kept per agent.

## Feel

- **Optimistic.** An answered approval leaves at once. If the server refuses, the card comes back with a
  toast giving the reason.
- **Little motion, all of it meaningful.**
  - The working ring is a rotating arc; the waiting ring pulses.
  - Approval and menu cards rise 6 px when they arrive, because they are new work for you.
  - Presses scale to .97; sheets slide in over 240 ms.
  - Nothing else animates in. `prefers-reduced-motion` keeps the content and drops the travel.
- **Never stuck.** Every menu Claude draws is mirrored as buttons, and the live terminal is one tap away.
- **Bypass:** it skips your "ask first" rules, but Claude may still ask for some tools (e.g. MCP); those
  reach you as cards or menus. Deny rules always apply and show as notices. This was verified on a real
  agent: an edit and a command raised no cards, and `rm` was blocked by a deny rule and shown as a notice.
- **Phone-safe.** Targets are at least 44 px; the layout uses `100dvh` and safe-area insets; the app is
  installable (manifest with PNG icons and a "New agent" shortcut, service worker for push).

## Demo

Open the app with `?demo` to run it on sample data with no daemon: every button works against a local
simulation. Use it for design review and screenshots. Deep links: `#/inbox`, `#/agents`, `#/box`, `#/new`,
`#/agent/<id>[/changes|/files|/terminal]`.

## Name, mark and identity

- **CCC** everywhere: top bar, sign-in, tab title, installed app name. The long form, "Claude Command Center",
  appears once, under the sign-in title.
- **The mark:** three nested C's opening right, in clay, amber and off-white (`web/public/logo.svg`). It
  reuses the agents' status rings, so the brand and the interface speak one language.
  - The mark in the top bar is live: its rings turn while agents work, and the inner ring glows amber while
    something waits on you.
  - The favicon gains an amber dot, the tab title reads "(n) CCC", and an installed app shows an OS badge
    (`setAppBadge`).
- **Icons:** `icon.svg` / `icon-192.png` / `icon-512.png` (any), `icon-maskable-512.png` (safe zone),
  `badge-96.png` (monochrome, for notifications), `favicon.svg` / `favicon-dot.svg` / `favicon-32.png`.
- **Agent faces:** 14 distinct silhouettes × 12 hues. The server assigns them least-used first and stores
  them at creation (`agent.look`).

## Phone

- **Layout:**
  - The phone layout is a centred column of at most 560 px, so a narrowed laptop window never stretches it.
  - The bottom bar is opaque: Inbox · Agents · Files · Settings.
  - Each page has a big title; the top bar always says CCC.
  - Toasts appear at the top of the screen, away from the thumb.
- **Composer:**
  - One row: attach, text, then mic or send.
  - While you type, a docked request shrinks to its title, so the conversation stays visible.
- **Reconnects** are silent. Only a real outage (8 s or more) shows the word "offline" in the top bar; there
  are no banners.
- **Preview:** `/phone.html` shows the app in a phone frame on the laptop (add `?demo` for sample data).

## New agent: one question per page

1. **What should it do?** A large text box; it may be left empty.
2. **Where should it work?** Recent folders as large rows, then Browse folders, then Type a path. Picking a
   row moves straight to the next page. A missing folder can be created.
3. **How should it work?** Mode cards with a one-line consequence each. Bypass needs a confirmation. Name and
   model sit behind one "Edit" line.

Progress dots show the step, Back goes one step, and the sheet is full-screen on phones.

## Talking to agents

- **Approvals:** Deny | Allow form one row; "Always allow …" and "Deny with a reason" are quiet links
  underneath.
- **Claude's questions (AskUserQuestion):**
  - They appear as a native form: radio or checkbox options with descriptions, plus "Or write your own
    answer".
  - One "Send answers" button answers the form directly; nothing is typed into the terminal.
  - Counts read "1 permission · 1 question".
- **Key pad:** every mirrored menu has "Not matching the terminal? Use keys" (arrows, Space, Tab, Enter, Esc,
  Terminal), so an unreadable prompt never strands you.
- **Voice:**
  - Tap the mic and talk at once; audio streams over the WebSocket.
  - The bar shows "Getting ready…", then the time and a level meter; the words land in the composer after Stop.
  - Up to 30 minutes (Settings). Audio that arrives late is caught up by cutting long pauses short.
  - If the connection drops mid-note, what was said is kept and Retry brings it back.
  - Without a live connection it falls back to record-then-upload.
- **Images:** attach from the camera or gallery, or paste. Uploads start at once and show as thumbnails; the
  message carries `[image: path]`, which renders as a picture in the chat.
- **@mentions:** `@` suggests other agents (face and status). `@name` in messages is a chip linking to that
  agent.

## Files and Artifacts

- **Files tab** (bottom bar): the whole work folder.
  - The agent's own Files tab shows its folder.
  - Each row's ⋯ offers Open, Rename and Move to trash (recoverable, so there's no scary confirmation); the
    header's + offers New file, New folder and Refresh.
  - An empty folder offers New file and New folder.
  - A folder remembered from an earlier visit that is now gone falls back to the top.
- **Artifacts tab** (per agent): everything worth looking at, gathered from the conversation.
  - Local `.html` renders in a sandboxed frame; Markdown, SVG and images render inline.
  - claude.ai artifacts open in a new tab, since claude.ai can't be embedded.
  - Clicking such a link in a reply opens it here.
