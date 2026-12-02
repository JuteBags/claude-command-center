# Claude Command Center (CCC)

> Run many **real, interactive Claude Code sessions** on a remote Linux box and drive them from your phone:
> a board of agents, live chat and terminal views, one-tap approvals, voice notes, push notifications.
> Self-hosted. No wrapper around Claude Code, no `claude -p`, no third-party relay.

Status: **prototype (2026-12-02)**. Server slice works on a laptop (Windows, direct PTY); the web UI follows the UX in [UX.md](UX.md).
Repo plan: a separate public GitHub repo. Every host, user, key and URL is configured locally, never committed.

---

## 1. Why

- **The official Remote Control may be switched off by the org.** Anthropic's `claude remote-control` does most of this,
  but an org policy can disable it ("Remote Control is disabled by your organization's policy"), and it has no
  multi-agent board, push notifications, voice notes or host awareness.
- **The phone apps can't reach your files.** The Claude mobile app alone has no access to the code on your machines.
- **Plain SSH + tmux on a phone works, but is painful.** There is no overview of agents, approvals mean typing into a
  tiny terminal, and nothing tells you when an agent needs you.

**Goal:** one private web app (installable on the phone) that manages N long-lived Claude Code sessions on one box,
reachable only over a private network.

## 2. Goals / non-goals

**Goals**
1. **Real sessions:** each agent is the normal interactive `claude` CLI, so every slash command (`/resume`, `/rename`,
   `/compact`, `/model`, …), every permission prompt and every plugin works unchanged.
2. **Agent lifecycle from the phone:** new (from a template), stop, resume, rename, fork, interrupt (Esc), kill.
3. **Two views per agent:** a clean **chat** view (from the transcript) and a **live terminal** view (debug fallback).
4. **Approvals:** the exact command or diff, with Allow once / Always / Deny + reason, as a push notification.
5. **Voice notes:** record on the phone, transcribed on the box, editable before sending; Hinglish-friendly.
6. **Box awareness:** GPU/VRAM, disk (root + scratch), service health, all configurable per host.
7. **Public and reusable:** anyone can deploy it to their own box with their own SSH key and settings.

**Non-goals (v1)**
- **No multi-user / team accounts:** one owner per install.
- **No cloud relay or hosted service.** You bring the box and the private network.
- **No reimplementing Claude Code's UI or protocol.** We only type into it and read what it writes.
- **No Windows/macOS host support in v1** (the phone side is any browser).

## 3. Prior art and the lesson from each

| Project | How it works | Lesson |
|---|---|---|
| **ccbot / ccgram** | Telegram ↔ tmux, one forum topic = one tmux window = one session | The "one thread per agent" layout and real tmux sessions are proven. |
| **claude-tg** | tmux send-keys in, **transcript JSONL out**, one topic per session | Input by keystrokes and output from the transcript is the stable pair. |
| **Omnara** | Web/mobile mission control; push only when input is needed | **They dropped their Claude Code CLI wrapper because Claude Code updates kept breaking it.** Never wrap or scrape the screen. |
| **Happy Coder** | `happy` replaces `claude`; encrypted relay; push + voice | People value push and voice most. Avoid replacing the `claude` binary. |
| **CloudCLI UI (claudecodeui)** | Self-hosted web UI, works as a phone web app | A web app is enough on a phone; no native app needed. Exposed without auth = dangerous. |
| **claude-squad / ccmanager / vibe-kanban** | Desktop managers: worktree per task, busy/waiting/idle status, kanban | Per-agent status and one worktree per agent are must-haves. |
| **Codex mobile (OpenAI)** | Threads, approvals, model switch; relay keeps machines private | The UX bar to beat. |
| **OpenClaw (ex Clawdbot/Moltbot)** | Gateway for Telegram/WhatsApp agents | **What not to do:** 900+ gateways exposed without auth, admin via a leaked token, plaintext credentials, prompt injection via email. |
| **Anthropic Remote Control** | Persistent server, up to 32 concurrent sessions, Claude app as UI | Best when allowed; CCC is for when it is not, plus board, voice, push and host panels. |

## 4. Architecture

```
 Phone / laptop browser (installable web app)
        │  HTTPS, private network only (Tailscale / WireGuard / SSH tunnel)
        ▼
 ┌──────────────────────── the box (Linux) ────────────────────────────┐
 │  cccd  (daemon, binds 127.0.0.1 or the private-network IP only)     │
 │   ├─ Agent registry (SQLite): name, cwd, worktree, session id,      │
 │   │   status, model, tokens/cost, created/last-active               │
 │   ├─ Session backend (pluggable):  Rex  |  tmux                     │
 │   │     1 window = 1 real `claude` process, lives forever           │
 │   ├─ Input:  paste-buffer + Enter (multi-line safe); Esc; slash cmds │
 │   ├─ Output: tails ~/.claude/projects/<cwd-slug>/<session>.jsonl    │
 │   ├─ Events: Claude Code hooks → POST to cccd's unix socket         │
 │   ├─ Approvals: PermissionRequest hook waits for the phone's answer │
 │   ├─ Terminal stream: pty attach → WebSocket → xterm.js             │
 │   ├─ Voice: STT worker (faster-whisper; CPU or GPU)                 │
 │   └─ Push: Web Push (VAPID); optional content-free Telegram ping     │
 │  ccc   (CLI: same API as the web app)                                │
 └──────────────────────────────────────────────────────────────────────┘
```

### 4.1 Session backend (pluggable)
- **Interface:**
  - `create(name, cwd, cmd)`, `send_text(name, text)`, `send_key(name, key)`, `attach_pty(name)`;
  - `list()`, `kill(name)`, `exists(name)`.
- **Rex** (Superlogical, built on libghostty, "CLI and protocol designed for coding agents") is the preferred backend.
  It is in **beta**, and its licence and pricing are not final, so it must stay swappable.
- **tmux** is the fallback and the reference implementation. It's available everywhere and its behaviour is
  well understood.
- **Multi-line input:** text goes in via the backend's paste mechanism (`tmux load-buffer` + `paste-buffer`, or Rex's
  equivalent), then Enter, so it isn't sent line by line.

### 4.2 Output: read the transcript, never the screen
- **Where it is:** Claude Code writes every message and tool call to
  `~/.claude/projects/<cwd with / → ->/<session-id>.jsonl`. This is the same file `/resume` reads.
- **How it's used:** cccd tails it (inotify) and turns it into chat events, tool-call cards (collapsed) and
  token/cost per turn.
- **Session id:** the `SessionStart` hook reports the session id + transcript path, so cccd never guesses which file
  belongs to which agent.
- **Version safety:** the parser is tolerant: unknown record types are shown raw, never crash.

### 4.3 Events via hooks
A small hook script (`ccc-hook`) is installed into the user's Claude settings for these events:
`SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PermissionRequest`, `Notification`, `Stop`, `SessionEnd`.
It forwards the JSON payload to cccd's unix socket, then:
- **Status** = derived from events: working (prompt/tool running), **needs you** (permission/notification), idle (stop).
- **`PermissionRequest` blocks:**
  1. cccd pushes the request to the phone;
  2. it waits up to a configurable timeout for Allow / Always / Deny (+ reason) and returns the decision to Claude Code;
  3. on timeout it returns "no decision", so the normal terminal prompt appears and nothing is auto-approved.
- **Fail-safe:** if cccd is down, the hook exits immediately and Claude Code behaves as if CCC didn't exist.

### 4.4 No manager agent
Management is plain UI and CLI, never an agent. An agent is a name + folder + Claude session id + permission mode:
- **Create** runs `claude --session-id <uuid> --name <name> --permission-mode <mode>`.
- **Close** sends `/exit` (Claude's own exit menu, e.g. "background work is running", is mirrored as buttons) or kills.
- **Wake** (opening it, or sending it a message) runs `claude --resume <uuid>` with its saved mode.

### 4.5 Voice
- **Main path:** the phone records audio (MediaRecorder) → cccd → STT worker → **editable transcript** on the phone → send.
- **The STT engine is pluggable:**
  - faster-whisper on CPU or GPU (large-v3 / turbo);
  - optional vocabulary prompt per project, so names like "vLLM" come out spelled right;
  - API engines allowed only if the owner configures them.
- **Experiment (not in v1):** feed the audio into Claude Code's own `/voice` through a virtual microphone (ALSA
  loopback / PulseAudio null source) plus tap-mode key presses. Unproven on headless VMs, and the outcome is the same
  as our transcript.

## 5. UI

Mockup: the "Agent Command Center" design canvas (phone board + agent detail).

- **Board:**
  - a host strip (VRAM, disks, service health);
  - filter chips with counts;
  - columns **Needs you → Working → Idle → Done**;
  - approval cards carry Allow / Deny inline;
  - a message box with a mic button;
  - tabs: Board · Agents · Terminal · Host.
- **Agent detail:**
  - name, folder, branch, model, tokens;
  - quick actions: `/compact`, `/model`, `/rename`, Esc;
  - Chat | Live terminal switch;
  - voice notes shown with their transcript;
  - tool calls collapsed (`Edit file +12 −3`, `pytest 48 passed`);
  - an approval sheet.
- **New agent sheet:**
  - template, folder or repo + branch, worktree on/off;
  - model and permission mode;
  - optional first prompt.
- **Notifications:** only for needs-you, done and error. No streaming spam.

## 6. Security model (learned from OpenClaw)

1. **No public port.** cccd binds `127.0.0.1` (behind a reverse proxy on the private network) or the Tailscale IP only.
   The installer refuses `0.0.0.0` unless forced.
2. **Auth even on the private network:** passkey (WebAuthn) for the owner, plus optional Tailscale identity headers.
   Sessions are short-lived; there's a CSRF token on every action.
3. **Agents run as a normal user, never root.** CCC never stores the user's Claude credentials; Claude Code keeps
   its own login.
4. **No plaintext secrets in the repo or config.**
   - Secrets (VAPID keys, Telegram token) live in a `0600` file outside the repo, or in the system keyring.
   - `config.example.toml` is the only config file that's committed.
5. **Guardrails stay in Claude Code:**
   - CCC installs no allow-all rules;
   - a recommended `settings.json` (deny / ask / allow examples) is shipped as a template;
   - in Bash rules, `*` is a wildcard anywhere and absolute paths need `//`.
6. **Audit log:** every prompt, approval, interrupt, kill and config change, with time and actor, kept append-only.
7. **Content-free Telegram:** optional pings carry only "agent X needs you" + a link, never prompt or code content.
8. **Prompt injection:** transcripts and tool output are rendered as text (no HTML), and links are not auto-opened.

## 7. Configuration (public-repo friendly)

Nothing host-specific is ever committed.

```
config.example.toml        # committed: every key documented, no real values
~/.config/ccc/config.toml  # the owner's real config on the BOX (gitignored path, 0600)
~/.config/ccc/deploy.toml  # on the LAPTOP: where to deploy (gitignored path, 0600)
```

`deploy.toml` (laptop side, used by `ccc deploy`):
```toml
[[host]]
name     = "gpu-box"
address  = "203.0.113.10"        # your box's IP or hostname
user     = "ubuntu"
ssh_key  = "~/.ssh/my_box_key"   # path only, the key never leaves your laptop
```

`config.toml` (box side):
```toml
[server]
bind = "127.0.0.1:7700"           # or the Tailscale IP
[backend]
kind = "tmux"                     # "rex" when available
[paths]
work_root    = "/home/ubuntu/work"
scratch_root = "/mnt/temp"        # optional
[host_panels]                     # all optional
gpu = true
disks = ["/", "/mnt/temp"]
health_urls = ["http://127.0.0.1:8000/health"]
[voice]
engine = "faster-whisper"
model  = "large-v3-turbo"
device = "auto"                   # cpu | cuda | auto
```

**Deploy flow:**
1. `ccc deploy gpu-box` copies the release over SSH with **your own key**.
2. It installs into `~/.local/share/ccc` and writes a systemd **user** unit.
3. It installs `ccc-hook` into `~/.claude/settings.json`, after a backup and a diff shown to you.
4. It prints the private URL.

`ccc uninstall` reverses every step, hooks included.

## 8. Stack (decision needed: recommendation first)

| Option | Upside | Downside |
|---|---|---|
| **TypeScript everywhere (recommended):** Node 22 daemon (Fastify + ws + node-pty), Vite + React web app, xterm.js | One language end to end; xterm.js, Web Push and node-pty are native JS; matches Claude Code's own ecosystem | STT worker is Python anyway (a separate process) |
| Python daemon (FastAPI) + React web app | Same language as faster-whisper; simple | Two languages; pty/WebSocket terminal handling is less mature |
| Go daemon + React web app | Single static binary, easy deploy | Slower to build; fewer ready-made pieces |

**Storage:** SQLite (agents, audit, push subscriptions). **License:** MIT.

## 9. Milestones and acceptance checks

**v0: skeleton (1 day)**
- [ ] `cccd` starts as a systemd user service, bound to `127.0.0.1`; `curl /health` returns 200.
- [ ] `ccc new demo --cwd ~/work/demo` creates a tmux window running `claude`; `ccc list` shows it; `ccc kill demo` removes it.
- [ ] `ccc send demo "say hi"` makes the reply appear in the transcript, and cccd prints it as a chat event.

**v1: usable from the phone (3–4 days)**
- [ ] The web app is reachable over Tailscale only; from the public IP the port is closed or times out.
- [ ] Passkey login required; without it every API call returns 401.
- [ ] Board shows ≥3 agents with correct status changes (working → needs you → idle) driven by hooks.
- [ ] A permission prompt reaches the phone as a push notification within 5 s. Allow runs the command, Deny blocks it
      with the reason shown to Claude, and a timeout falls back to the terminal prompt.
- [ ] Chat view matches the transcript for a 20-turn session (no missing or duplicated messages).
- [ ] `ccc-hook` with cccd stopped adds < 50 ms per hook and changes no behaviour.

**v2: comfort (2–3 days)**
- [ ] Live terminal (xterm.js) attached to any agent; typing works; detach leaves the agent running.
- [ ] Voice note: 15 s of Hinglish transcribed in < 5 s on GPU, edited, sent.
- [ ] Templates + one git worktree per agent; host panels; token/cost per agent.
- [ ] Rex backend behind the same interface; the tmux and Rex test suites both pass.

**Public release**
- [ ] `config.example.toml` + README quick start; `ccc deploy` to a fresh Ubuntu VM in < 10 min.
- [ ] Secret scan (gitleaks) clean; no real IPs, names or keys in history.

## 10. Risks

| Risk | Mitigation |
|---|---|
| Claude Code changes its transcript format or hook payloads | Tolerant parser; version-pinned fixtures in tests; read-only fallback (live terminal always works) |
| Rex beta changes or its licence doesn't fit | tmux backend is the reference; Rex optional |
| Keystroke injection races (typing while Claude is mid-turn) | Send only when status is idle or needs-you; otherwise queue; Esc is explicit |
| Exposure mistakes (someone binds 0.0.0.0) | Installer refuses; startup warning; docs show Tailscale only |
| Org policy: Remote Control disabled on purpose | CCC is self-hosted and uses the user's own login on their own box; owners should check their org's policy |

## 11. Open questions

1. Stack: confirm TypeScript (§8).
2. Private network: Tailscale (simplest) vs plain WireGuard vs SSH tunnel only?
3. Telegram content-free pings in v1, or Web Push only?
4. ~~Manager agent~~: decided 2026-12-02, no manager agent.
5. Repo name: `claude-command-center` (CLI `ccc`)?
