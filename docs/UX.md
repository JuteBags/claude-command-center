# CCC — UX proposal (draft for review)

Status: draft 2026-12-02. To be reviewed before the web UI is built. The server plumbing (sessions, hooks,
approvals, transcript) is independent of this and is being built in parallel.

## What we learned from others (and what we take / leave)

| Product | What it does well | Take | Leave |
|---|---|---|---|
| **Grok Bot** (xAI, always-on agents) | Agents are durable named teammates you text; roster with avatars, pins, sections, hide-not-delete; three attention states (needs you / unread result / working); approval cards *inside* the chat (Allow once / Always allow → shows the saved rule / Deny, "can't be undone" warnings, Expired state); "watch the computer / take control" panel; per-agent notification switch, quiet while you look at that agent, phone pinged only if you don't act | Teammate mental model, attention states, approval-card anatomy, live panel, notification routing | Primary/manager bot, bots messaging each other, memory, marketplace |
| **Grok Build dashboard** (xAI, coding TUI) | Needs-input sorted first; peek = latest reply + inline reply without opening; 1–9 answer a permission; dispatch box always starts a new agent; group by state ↔ folder; pins; idle folds into "N more"; "working" includes background tasks/monitors | Peek + inline reply, numeric answers, state↔folder grouping, folding, background-aware status | Terminal-only UI |
| **OpenAI Dots** | An **activity area**: doing now / scheduled / finished, a task feed instead of a chat log; pre-approve low-risk, always-ask for destructive | Activity feed per agent + "since you left" | Proactive research, cloud computer |
| **Meta Muse** | Approvals come as a **system prompt, not a chat message** (Sentinel); visible parallel sub-agents | Approvals are a distinct surface (also mirrored in chat history) ; sub-agents nested under parent | Consumer personal-agent features |

## Principles (ours)

1. **Attention first, not columns first.** The home screen answers "what is waiting on me, ranked by the cost of
   waiting". A Kanban board is a secondary overview.
2. **Every agent is a real `claude` session you can always drop into.** Nothing we draw can block you: any menu
   Claude shows in the terminal is mirrored as buttons, and the live terminal is one tap away.
3. **Agents are durable teammates, not tasks.** `boxy` keeps its name and its Claude session id forever.
   Closing it ends the process ("asleep"), opening it runs `claude --resume <id>` ("wake"). No manager agent.
4. **One thumb on a phone.** Every frequent action (approve, answer, reply, wake) is reachable without opening the
   agent, with ≥44 px targets.
5. **Quiet by default.** Push only for: needs you, finished a long turn, crashed. Never while you're looking at
   that agent. Approvals can be answered from the notification.

## Information architecture

```
Inbox (home)        Agents (roster)        Board            Box
 ├ Needs you         ├ Pinned               columns by        host strip: CPU/RAM/disks/GPU,
 │  approvals        ├ by folder sections   status or by      health URLs, agent processes
 │  questions        │   avatar, name,      folder;
 ├ New results       │   label, status ring  drag = pin/
 │  (unread)         └ Asleep (closed)      reorder only
 └ Working now
    live activity line per agent
                    ┌──────────────────────── Agent ───────────────────────────┐
                    │ header: avatar, name, label, folder · branch, mode chip, │
                    │ model, context %, status;  ‹ 2/5 › cycle;  bell; ⋯ menu  │
                    │ tabs: Chat | Activity | Terminal                         │
                    │ Chat: messages, collapsed tool cards (Edit +12 −3,        │
                    │       pytest 48 passed), approval & question cards        │
                    │ Activity: now / recent tool calls / files touched /       │
                    │       sub-agents / background tasks (from footer)         │
                    │ Terminal: xterm, key bar (Esc, ⇧Tab, ↑↓, ⏎, ^C)          │
                    │ composer: multiline, mic (dictation), slash chips         │
                    └───────────────────────────────────────────────────────────┘
Desktop: three panes — roster | conversation | live panel (terminal + activity).
Phone:   bottom tabs Inbox · Agents · Board · Box; agent = full screen; live panel = sheet.
```

## Key components

- **Agent avatar:** generated from the id (shape + colour), with a status ring: amber = needs you (pulsing),
  blue spinner = working, green dot = new result unread, grey = idle, hollow = asleep.
- **Inbox card (approval):** agent avatar+name, *what* (tool + command / file + mini diff), **risk tag**
  computed by us (`read-only`, `changes files`, `can't undo` for rm/force/reset/drop, `leaves this machine` for
  push/curl POST/ssh/deploy, `installs` for apt/pip/npm -g), buttons **Allow · Always ‹rule› · Deny**, long-press /
  expand for "Deny with reason" and "Deny and stop". Numeric keys 1–3 on desktop.
- **Inbox card (question):** Claude's own menu mirrored: title, options as buttons (checkbox options toggle,
  then Submit), Esc. Covers trust-folder, exit-with-background-tasks, AskUserQuestion, plan approval, MCP prompts.
- **Inbox card (result):** last reply (3 lines), "since you left" chips (files changed, commands run, tests),
  inline **reply** box; tap opens chat and marks read.
- **Working row:** avatar, name, live activity ("Bash pytest -q", "Waiting: Edit app.py"), elapsed, sub-agents
  count, Esc button.
- **New agent sheet (dispatch):** one box "What should it do?" + name (auto-suggested from the task, editable) +
  folder (recent folders, picker) + **mode** (Ask · Accept edits · Plan · Auto · Bypass, with one-line
  consequences; Bypass needs a second tap) + model + optional worktree. Enter = create and stay; ⌘Enter = create
  and open. Templates save these.
- **Close sheet:** "Close" (sends `/exit`; if Claude asks about background tasks, that question appears as a
  card), "Kill now", "Close all asleep". Asleep agents stay in the roster; "Hide" archives them.
- **Agent ⋯ menu:** Rename (also `/rename`), Label, Pin, Notifications on/off, Fork (new agent from this
  conversation), Change mode (wake with another mode), Copy resume command, Hide.
- **Command palette (⌘K):** jump to agent, run slash command on the current agent, new agent, search messages.

## Notifications

- Per-agent bell. Kinds: **needs you** (approval/question, urgent, actionable: Allow / Deny buttons on the
  notification), **done** (turn longer than 15 s), **crashed**.
- Suppressed for the agent you're currently viewing (any device). Same agent replaces its previous notification
  (tag), so the lock screen never stacks 10 pings.

## Better than the references, concretely

1. Risk-graded approvals computed from the command, not just "Allow?".
2. Generic mirroring of *any* Claude menu, so the phone is never stuck behind a terminal-only prompt.
3. "Since you left" digest per agent, derived from the transcript (files edited, commands, test results).
4. Wake/sleep model: dozens of named agents cost nothing while asleep; resuming keeps the full conversation.
5. Box-aware: host strip with GPU/VRAM, disks, health URLs next to the agents using them.
6. Self-hosted, private network only, audit log of every approval, prompt and kill.
