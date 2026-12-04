# Setting up a box

Everything a CCC box needs is in this repo. If something had to be done by hand, it belongs in
`scripts/box-install.sh`, a `ccc doctor` check, or this page: fix the repo first, never just the box.

## One command

From your laptop: put the box in `~/.config/ccc/deploy.toml` (`address = "…"`, `user = "ubuntu"`,
`ssh_key = "…"`), then `ccc deploy` prints the SSH command (`ccc deploy --run` runs it). It works the same
in PowerShell, cmd and bash, and does the same as this, on the box, as your normal user, with Claude Code
already installed and logged in:

```sh
git clone https://github.com/JuteBags/claude-command-center ~/claude-command-center
cd ~/claude-command-center && scripts/box-install.sh
```

It stops for four human steps, each with a link or a question:

1. **Tailscale login**: open the printed link and sign in with your personal account.
2. **Funnel/HTTPS**: the first time for a tailnet, open the printed link to allow Funnel.
3. **Linger** (asks): lets the service keep running after you log out of SSH.
4. **Sign-in codes**: scan the QR with Google Authenticator, type a code, and keep the recovery codes.
   Codes last 30 s and are accepted for about 90 s (±1 step). `ccc totp --period 60` makes 60 s codes,
   but only for apps that honour it (Aegis, 2FAS); Google Authenticator always makes 30 s codes.

Then open `https://ccc-box.<tailnet>.ts.net` on the phone, sign in with a code, and tap **Add fingerprint**.

Clone into your home folder, not a scratch disk. CCC itself runs from its own copy in
`~/.local/share/ccc/app`, so a wiped clone doesn't break it, but you update with
`git pull && scripts/box-install.sh` from the clone.

If you drive the box over non-interactive SSH, run `ccc totp` in a real terminal (`ssh -t box ccc totp`) to
scan the QR. Then run the install again: it goes straight to Funnel.

Re-run the script any time (after `git pull`, or to repair things). `ccc doctor` shows what is missing
and how to fix it. `scripts/box-uninstall.sh` undoes what install recorded (see `--help`).

## GitHub (gh)

Install puts in the GitHub CLI from GitHub's own signed apt repo (skip with `--no-gh`). Logging in is
always yours, and install prints how at the end if `gh auth status` says you're not logged in:

- **Full login:** `gh auth login --hostname github.com --git-protocol https --web && gh auth setup-git`.
  It shows a code to enter at https://github.com/login/device.
- **Scoped (safer):** create a fine-grained token for just the repos the agents need at
  https://github.com/settings/personal-access-tokens. Then run `gh auth login --with-token`, paste the token,
  then `gh auth setup-git`.
- Set your git identity if it isn't set: `git config --global user.name "…"` and `user.email …`.

Whatever you log in with can be used by **every agent on the box** (Bypass ones included) and by anyone who
can use CCC. Prefer the fine-grained token. `ccc doctor` shows whether gh is installed and logged in.

## Moving to a new box (boxes last about a month)

1. On the old box, run `scripts/box-uninstall.sh --tailscale`. Or delete the old `ccc-box` at
   https://login.tailscale.com/admin/machines. The new box must get the same name, `ccc-box`, because
   passkeys are tied to it. If the name is taken, install warns that it became `ccc-box-1`.
2. On the new box: log in to Claude Code, then run the one command above.
3. Sign-in codes are per box, so scan the new QR (`ccc totp`). Passkeys from before keep working
   (same name), but the new box doesn't know them yet: sign in with a code, then add the fingerprint again.

## Scratch disk for agents' temp files and caches (`--scratch`)

On a box with a second disk (e.g. 50 GB at `/mnt/temp`), keep the root disk free:
`scripts/box-install.sh --scratch=/mnt/temp`. (Without the flag, install offers a disk it finds mounted under
`/mnt`, on a terminal only.) Every agent CCC starts then gets `TMPDIR` (Claude's own scratchpad follows it),
`XDG_CACHE_HOME`, `npm_config_cache`, `PIP_CACHE_DIR` and `UV_CACHE_DIR` under `/mnt/temp/$USER/` (0700).

- It is checked at each agent start: if the disk isn't mounted (a `nofail` mount, or wiped), agents use
  `/tmp` and `~/.cache` as usual, and the audit log notes it. Nothing is put in the service unit.
- It applies to agents started after the change; running ones keep their old environment until reopened.
- `ccc doctor` shows the folder and free space. `--scratch=no` or uninstall turns it off. The folder on the
  disk is left for you to delete.

## Preview links: an agent's dev site on your phone (`--previews`)

An agent starts a dev site on the box (Vite, Next, Panel… on `localhost:<port>`); you open it on the phone.
It needs the direct data channel: `scripts/box-install.sh --data-channel --previews` (4 slots; `--previews=N`
for up to 20; `--previews=no` turns them off). This changes the production nginx (one more server block in
CCC's own `zz-ccc-data` site, same checks and rollback as the channel) and renews CCC's certificate once to
list the slot names, so ask the box owner first.

- Each preview gets its own origin, `https://p<n>.<box>.sslip.io`. The app works unmodified (absolute paths,
  cookies, hot reload over WebSocket), and it never shares an origin with CCC.
- Only behind CCC's sign-in. The app opens a single-use link (valid 60 s), which sets a cookie for that
  preview only, tied to your app session. Signing out or closing the preview ends it. Anyone else gets a
  bare 401. Open it as its own tab, not inside a frame.
- Which ports: one an agent's own processes listen on (CCC suggests them), or one you add. Never CCC's own
  ports, ports under 1024, or the box's services (`previewDenyPorts` in config.json: 3000, 8000, 9090 by
  default). The listener is checked again at each connection.
- A preview closes when its agent closes, when nothing has listened on its port for two checks in a row,
  or after 12 hours unused (`previewIdleHours`). Opening, entering and closing are in the audit log.
- CLI: `ccc preview` (list and suggestions), `ccc preview <agent> <port> [name]`, `ccc preview close <id|port>`,
  `ccc preview link <id|port>` (a one-time link).

## Moving a laptop Claude session to the box (`ccc adopt`)

A session keeps its whole history: `claude --resume <id>` reads it from its transcript, which must be in the
folder Claude looks in for the agent's working folder. (Resuming a session recorded on Windows is being
tried on the box; until that is confirmed, test with your smallest session first.)

1. Stop the session on the laptop first (two copies writing one session would fork it).
2. Copy `<id>.jsonl` from the laptop's `~/.claude/projects/<laptop slug>/` to the box's
   `~/.claude/projects/<slug of the box folder>/`. The slug is the folder path with every character
   other than letters and digits turned into `-`: `/home/ubuntu/work/Intelehealth` →
   `-home-ubuntu-work-Intelehealth`. Copy the `<id>/` folder next to it too, if there is one (its subagent
   and tool-output files).
3. `ccc adopt <name> --cwd /home/ubuntu/work/Intelehealth --session <id> [--mode M]`. The agent is added
   asleep. Opening it in the app (or `ccc open <name>`) resumes it. If the transcript isn't where Claude
   will look, adopt says where it is expected. Several agents can share one folder.

CCC never loads a big transcript whole: it shows the latest part of the chat (the last 12 MB).

## Fresh box acceptance checklist

- [ ] `ccc doctor` is all ✓.
- [ ] `https://ccc-box.<tailnet>.ts.net` loads on the phone over mobile data (not Wi-Fi).
- [ ] Sign in with a code, then add a fingerprint, sign out, and sign in with the fingerprint.
- [ ] 5 wrong codes from the phone → "too many wrong codes from here"; another network still works.
- [ ] New agent (Ask mode) → a permission card on the phone → Allow → the reply shows.
- [ ] Push notification arrives with the screen off, and Allow works from the notification.
- [ ] A voice note of 3+ words is heard and sent; a 2-word one is sent too; a silent one says "Didn't catch that".
- [ ] `systemctl --user restart ccc` → the agents are still there (tmux), and the phone reconnects.
- [ ] Log out of SSH, wait 5 minutes → still reachable (linger).
- [ ] Reboot → the service is back; agents are asleep and wake with `--resume`.
- [ ] Nothing else on the box changed: other services healthy, DNS and routes as before.

## What install does, and why (inventory)

Each line maps something learned on the first box to where it now lives.

| # | Item | Where |
|---|---|---|
| A1 | apt `--no-install-recommends`: tmux sox pulseaudio pulseaudio-utils libsox-fmt-pulse (+curl, git, ca-certificates). No espeak-ng. | install step 1; doctor "voice: …", "tmux" |
| A11 | GitHub CLI from cli.github.com's signed repo (only that list refreshed), default on, `--no-gh` to skip; login never automated, printed at the end with the risk note | install step 1; doctor "gh installed / logged in"; uninstall `--packages` |
| A2 | Tailscale from its signed apt repo (keyring in /usr/share/keyrings, list from pkgs.tailscale.com) | install step 6 |
| A3 | `tailscale up --hostname=ccc-box --accept-dns=false --accept-routes=false --ssh=false`; login URL for the human; never `--force-reauth` | install step 6 |
| A4 | Funnel off → `tailscale funnel` prints an enable link: show it, wait, retry | install step 8 |
| A5 | Public DNS for the ts.net name takes 1–2 min the first time: poll | install step 8 |
| A6 | Name taken → `ccc-box-1` breaks passkeys: detect and say how to fix | install step 6; doctor "machine name is ccc-box"; this page |
| A7 | Node ≥ 22.18: nodejs.org tarball checked against SHASUMS256, user-level in ~/.local/share/ccc/node; `npm ci` (node-pty is prebuilt) | install step 2–3; doctor "Node.js" |
| A8 | Linger is off by default: ask, record, and uninstall reverts it only if install set it | install step 5; uninstall "Linger"; doctor "linger on" |
| A10 | The clone may sit on a wipeable disk: CCC runs from a copy in ~/.local/share/ccc/app (committed files, `git archive`) | install step 3; uninstall removes it |
| A9 | The systemd unit PATH includes the Node bin and ~/.local/bin (claude); `KillMode=process` so a restart keeps agents and PulseAudio | install step 5; doctor "KillMode=process" |
| B10 | CCC's own PulseAudio in the agents' tmux server, its own socket under `$CCC_HOME/pulse` (0700), stopped by pidfile | `server/voice.ts` (VoiceRig); uninstall "Agents and voice" |
| B11 | Mic = null-sink `.monitor`, not module-pipe-source (that one stalls `rec` when idle) | `server/voice.ts`; `scripts/voice-pipe-test.mjs` (CI) |
| B12 | Per agent `PULSE_SERVER` + `PULSE_SOURCE=ccc_<id>.monitor`; Claude records with `rec … -r 16000 -b 16 -c 1` | `server/voice.ts` env(), tmux backend passes `PULSE_*`; voice-pipe-test uses the same `rec` command |
| B13 | Tap voice per process: `--settings {"voiceEnabled":true,"voice":{"enabled":true,"mode":"tap"}}`; never `/voice tap` (it writes the global settings) | `server/agents.ts` hookSettings() |
| B14 | C-u, Space (REC), play + 0.3 s pause, Space; wait for "Transcribing…" to clear; Enter for < 3 words; no tone pre-roll | `server/agents.ts` dictate() |
| B15 | Screen states: "● REC", "Transcribing…", "dictation stopped: lost the microphone", the "Auto will now compact" menu | `server/screen.ts` recording/transcribing/micLost; fixtures + tests |
| C16 | Claude Code login (claude.ai account; /voice needs it) is manual | this page; doctor "claude is logged in" |
| C17 | Tailscale login and Funnel enable: one click each | install steps 6 and 8 print the links |
| C18 | Sign-in: TOTP QR + key shown once, confirmed with a code, recovery codes; passkeys added from a code session | `ccc totp` (install step 7); web sign-in screen |
| C19 | Claude's trust prompt for a new folder | answered by CCC on agent creation (auto-trust) |
| D20 | Never `pkill -f`: pidfiles or exact names only | uninstall stops PulseAudio by pidfile + `ps -o comm=` check |
| D21 | Non-interactive SSH lacks ~/.local/bin on PATH | cccd resolves claude in ~/.local/bin itself; the unit sets PATH |
| D22 | Some mirrors hang: apt timeouts (`Acquire::http::Timeout`); the mirror choice itself is box-specific | install APT_OPTS; Tailscale's list is refreshed on its own |
| D23 | Funnel overwrites X-Forwarded-For/-Proto; X-Real-IP is client-controlled | `server/http.ts` clientIp() (XFF only); `scripts/public-test.mjs` |
| D24 | Production safety: no apt upgrade, no other services touched, idempotent, `--dry-run` with no side effects (no mkdir, no prompts, no Node needed), state file | install/uninstall headers; CI runs the dry run and install twice |
| D25 | Uninstall turns off only CCC's Funnel entry (`funnel --https=443 off`), never `funnel reset` | uninstall "Funnel" |
| F26 | Optional direct data channel (`--data-channel`, off by default): one extra nginx site `zz-ccc-data` (only the box's `<ip>.sslip.io` name or `dataHost`, no default_server, loads last; ACME challenge on :80 and `/ws` on 443, else 404), a root cert hook (`ccc-data-tls.path/.service/.timer`) copying CCC's cert to /etc/ccc/data-tls; nginx -t + reload only, rolled back if the default site's certificate changes | `scripts/data-channel/setup.sh`; doctor "direct channel: …"; uninstall runs `setup.sh uninstall` (or run that alone) |
| F27 | Optional scratch disk (`--scratch=/mnt/temp`): agents' TMPDIR and caches under `<disk>/$USER`, decided at each agent start, /tmp fallback | `server/scratch.ts`; doctor "scratch disk"; uninstall resets it |
| F28 | Optional preview links (`--previews`, needs `--data-channel`): a second server block in `zz-ccc-data` for `p<n>.<channel name>` only (WebSocket upgrade via its own `map $ccc_preview_connection`, 100 MB bodies, enter path not logged); the port-80 block also answers those names for ACME; one certificate lists all names; `previewSlots` set only after nginx routes them | `scripts/data-channel/nginx-preview.conf.in`, `setup.sh --previews`; `server/previews.ts`; doctor "preview links: …"; uninstall removes the whole site |
| E | Already done on a box (packages, Tailscale login) is detected, not redone | install checks dpkg / `tailscale status` first |

## Security model, in short

- **Private listener** `127.0.0.1:7700`: the owner token (CLI, `ccc url` link), Claude's hooks. Reach it
  from a laptop with `ssh -L 7700:127.0.0.1:7700 <box>`. This is the break-glass path.
- **Public listener** `127.0.0.1:7701`, published by Tailscale Funnel: only signed-in sessions.
  - Sign in with a passkey, or a 6-digit code, or a recovery code.
  - Five wrong codes in a row block that IP for an hour. Twenty wrong codes a day (all IPs together)
    pause code sign-in until `ccc unlock`; passkeys still work.
  - Sessions last 12 h after a code and 7 days after a passkey (24 h idle). `ccc sessions --revoke`
    signs everyone out.
- It never turns on until sign-in is set up.
