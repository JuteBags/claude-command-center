# Claude Command Center (CCC)

Run many **real, interactive Claude Code sessions** on your own box and drive them from your phone:
an attention-first list of agents, chat, live terminal, one-tap approvals, Claude's own menus as buttons,
push notifications you can answer from the lock screen.

Self-hosted. No wrapper around Claude Code, no `claude -p`, no third-party relay.

> Status: **prototype**. The server works end to end on a laptop (tested on Windows with a direct PTY).
> The web UI is being built from the design in [docs/UX.md](docs/UX.md). Expect breaking changes.

## How it works

- **An agent is a name + folder + Claude session id + permission mode.**
  - **Create** runs `claude --session-id <uuid> --name <name> --permission-mode <mode>`.
  - **Close** sends `/exit`. If Claude asks something on the way out, such as "background work is running", the question shows as buttons.
  - **Wake**: send it a message (or open it) and it runs `claude --resume <uuid>`. The conversation continues.
- **Input** is keystrokes (bracketed paste + Enter) into the real TUI, through tmux on a server or a direct PTY on a laptop.
- **Output** comes from Claude Code's own transcript (`~/.claude/projects/…/<session>.jsonl`), not from the screen.
- **Status and approvals** come from Claude Code [HTTP hooks](https://code.claude.com/docs/en/hooks). They're passed with `--settings` only to the sessions CCC starts; your `~/.claude/settings.json` is never touched.
  - `PermissionRequest` waits for your Allow / Always / Deny from the phone.
  - The same prompt stays answerable in the terminal; whichever answers first wins.
  - On timeout, nothing is auto-approved.
- **Menus with no hook** are mirrored from a headless terminal as buttons: trust folder, exit with background tasks, MCP server picker. The parser is tested against fixtures, and anything it doesn't recognise falls back to the live terminal.
- **No manager agent.** All management is plain UI and CLI.

## Quick start (laptop)

```bash
npm install
npm run build          # web UI (in progress)
npm start              # = ccc serve; prints a one-time login URL on 127.0.0.1:7700
```

Command line (talks to the running daemon):

```bash
node bin/ccc.mjs new boxy --cwd ~/work/demo --mode manual --prompt "say hi"
node bin/ccc.mjs list
node bin/ccc.mjs approvals            # pending permission requests
node bin/ccc.mjs allow <id>           # or: deny <id> "reason"
node bin/ccc.mjs chat boxy
node bin/ccc.mjs close boxy           # sleeps; `send` wakes it with --resume
```

Requirements: Node ≥ 22.18 (runs the TypeScript server directly), Claude Code ≥ 2.1.300 logged in, and tmux on Linux/macOS servers.

## Security

- **Binds `127.0.0.1` by default.** Reach it through an SSH tunnel (`ssh -L 7700:127.0.0.1:7700 box`) or a private network such as Tailscale. Don't expose it to the internet.
- **Every API call needs the owner token** (an HttpOnly SameSite=Strict cookie, or a Bearer token for the CLI).
  - The Host header must be known, which blocks DNS rebinding.
  - WebSocket and POST origins must match.
  - POSTs need a custom header.
- **Hooks authenticate with a separate token**, passed to Claude through an env var.
- **Secrets live outside the repo** in `~/.config/ccc/` (`0600`).
- **Audit log:** every prompt, approval, key, close and kill is recorded in SQLite.
- **Approvals carry risk tags** (`can't undo`, `leaves this machine`, `installs`, …). They only warn, and the full command is always shown. "Always allow" is never offered for risky commands.

## Configuration

`~/.config/ccc/config.json` (or `$CCC_HOME/config.json`) is created on first run:

| Key | Default | Meaning |
|---|---|---|
| `bind`, `port` | `127.0.0.1`, `7700` | listen address |
| `backend` | `tmux` if installed, else `pty` | `pty` sessions end when the daemon stops |
| `workRoot` | home | default folder for new agents |
| `defaultMode` / `allowedModes` | `manual` / all | permission modes offered on this host |
| `approvalTimeoutSec` | `600` | after this, the terminal prompt is left to answer |
| `allowedHosts` | `[]` | extra Host names (e.g. a Tailscale name) |
| `disks`, `gpu`, `health` | `/`, `auto`, `[]` | host strip |

## Layout

```
server/   daemon (Node, TypeScript run directly): agents, hooks, transcript, screen menus, push, HTTP+WS
web/      phone-first web app (Vite + React)            [in progress]
bin/ccc.mjs  CLI entry
docs/     DESIGN.md (architecture), UX.md (screens)
```

## Roadmap

- [x] Spawn / send / approve / close / wake via `--resume` (CLI)
- [x] Mirrored Claude menus (trust, MCP, exit with background tasks)
- [ ] Web UI: Home (needs you first), agent chat + changes + terminal, new agent, board
- [ ] Web Push with Allow/Deny and menu choices on the notification
- [ ] Voice notes into Claude's own dictation (virtual microphone on the box)
- [ ] `ccc deploy` over SSH (systemd user service) and an optional Docker image (host tmux, full host access)
- [ ] Rex backend behind the same interface as tmux

## License

MIT
