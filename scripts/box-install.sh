#!/usr/bin/env bash
# Install / update Claude Command Center on a Linux box (Ubuntu/Debian, x86_64 or arm64).
# Idempotent: run it again any time, after `git pull`, or on a fresh box. It records what it changed in
# $CCC_HOME/install-state so scripts/box-uninstall.sh can undo exactly that and nothing else.
#
#   git clone https://github.com/JuteBags/claude-command-center ~/claude-command-center
#   cd ~/claude-command-center && scripts/box-install.sh
#
# Human steps it stops for (each printed with what to do): Tailscale login, enabling Funnel/HTTPS in the
# Tailscale admin page, linger (asks), and the sign-in QR (`ccc totp`). Claude Code itself must already be
# installed and logged in with a claude.ai account (voice needs it): `ccc doctor` checks.
#
# Flags:
#   --dry-run        print what would be done, change nothing
#   --ci             no Tailscale, no Funnel, no linger, no sign-in, no service (GitHub Actions)
#   --no-public      skip Tailscale + Funnel (private use over an SSH tunnel only)
#   --linger=yes|no  answer the linger question up front
#   --hostname=NAME  Tailscale machine name (default ccc-box; passkeys are tied to it)
#   --no-gh          don't install the GitHub CLI (gh); it is installed by default, login is always yours
#   --scratch=DIR    put agents' temp files and caches (TMPDIR, ~/.cache, npm/pip/uv) on a second disk mounted at
#                    DIR (e.g. /mnt/temp), under DIR/$USER. Checked at every agent start: if DIR is not mounted,
#                    agents use /tmp as usual. --scratch=no turns it off. Without the flag, a mounted disk under
#                    /mnt is offered (asked on a terminal only); an earlier choice is kept.
#   --data-channel[=staging]  also set up the direct data channel (#29): pages stream over a direct TLS socket
#                    to this box (<ip-with-dashes>.sslip.io, a Let's Encrypt certificate) instead of through Funnel.
#                    Needs nginx already running on ports 80 and 443; adds one site for that name only (sudo, checked:
#                    scripts/data-channel/setup.sh). =staging uses Let's Encrypt's staging CA (for tests: phones
#                    won't trust it). Off again: scripts/box-uninstall.sh removes it.
#   --data-port=N    CCC's local data listener for it (default 7702)
#   --data-host=NAME serve the channel under this exact name instead of the sslip.io one (an IPv6-only box, say)
#   --previews[=N]   with --data-channel: preview links (#30), dev sites agents run opened on the phone, each on its
#                    own name p1..pN.<channel name> (default 4; one certificate covers them all). Adds one server block
#                    for those names to CCC's nginx site (same checks). --previews=no turns it off. A later run
#                    without the flag keeps what was chosen.
#
# Production-box safety: installs only the packages listed below with --no-install-recommends, never runs
# apt upgrade, never touches other services (nginx, docker, vLLM…; with --data-channel only: one added nginx site
# and a reload, checked by scripts/data-channel/setup.sh), never changes DNS or routes
# (tailscale up --accept-dns=false --accept-routes=false).
set -euo pipefail

DRY=0 CI=0 PUBLIC=1 LINGER=ask TS_HOST=ccc-box GH=1 DATA=0 DATA_PORT=7702 DATA_HOST="" SCRATCH="" PREVIEWS=""
for a in "$@"; do
  case "$a" in
    --dry-run) DRY=1 ;;
    --ci) CI=1; PUBLIC=0; LINGER=no ;;
    --no-public) PUBLIC=0 ;;
    --no-gh) GH=0 ;;
    --data-channel) DATA=production ;;
    --data-channel=staging) DATA=staging ;;
    --data-port=*) DATA_PORT="${a#--data-port=}" ;;
    --data-host=*) DATA_HOST="${a#--data-host=}" ;;
    --linger=yes) LINGER=yes ;;
    --linger=no) LINGER=no ;;
    --hostname=*) TS_HOST="${a#--hostname=}" ;;
    --scratch=*) SCRATCH="${a#--scratch=}" ;;
    --previews) PREVIEWS=4 ;;
    --previews=no) PREVIEWS=0 ;;
    --previews=*) PREVIEWS="${a#--previews=}" ;;
    -h|--help) sed -n '2,30p' "$0"; exit 0 ;;
    *) echo "unknown flag $a" >&2; exit 2 ;;
  esac
done

REPO="$(cd "$(dirname "$0")/.." && pwd)"
CCC_HOME="${CCC_HOME:-$HOME/.config/ccc}"
STATE="$CCC_HOME/install-state"
NODE_VERSION="${CCC_NODE_VERSION:-24.15.0}"
NODE_ROOT="$HOME/.local/share/ccc/node"
PRIVATE_PORT=7700
PUBLIC_PORT=7701
APT_PKGS=(tmux sox pulseaudio pulseaudio-utils libsox-fmt-pulse curl ca-certificates git)
# Some mirrors hang (seen on NeevCloud): fail fast instead of waiting forever.
APT_OPTS=(-o Acquire::http::Timeout=30 -o Acquire::https::Timeout=30 -o Acquire::Retries=2 -o DPkg::Lock::Timeout=120)

# Restart the service at most once per run (each restart re-attaches every agent).
RESTART_PENDING=0
restart_once() { [ "$RESTART_PENDING" = 1 ] || return 0; RESTART_PENDING=0; run systemctl --user restart ccc.service; [ "$DRY" = 1 ] || note "ccc.service restarted"; }

say()  { printf '\n\033[1m==> %s\033[0m\n' "$*"; }
note() { printf '    %s\n' "$*"; }
warn() { printf '\033[33m    ! %s\033[0m\n' "$*"; }
run()  { if [ "$DRY" = 1 ]; then printf '    [dry-run] %s\n' "$*"; else "$@"; fi; }
# Without a terminal (an update started from the app) sudo must never sit waiting for a password: -n fails fast.
sudo_() { if [ "$(id -u)" = 0 ]; then run "$@"; elif [ -t 0 ]; then run sudo "$@"; else run sudo -n "$@"; fi; }
SUDO_FLAG=""; [ -t 0 ] || SUDO_FLAG="-n"
record() { [ "$DRY" = 1 ] && return 0; mkdir -p "$CCC_HOME"; touch "$STATE"; chmod 600 "$STATE"; grep -qxF "$1" "$STATE" || echo "$1" >> "$STATE"; }
recorded() { [ -f "$STATE" ] && grep -qxF "$1" "$STATE"; }
ask_yes() { # ask_yes "question" -> 0 for yes
  [ -t 0 ] || return 1
  local r; read -r -p "    $1 [y/N] " r; [[ "$r" =~ ^[Yy] ]]
}

[ "$(id -u)" = 0 ] && { echo "Run this as your normal user (it uses sudo where needed), not as root." >&2; exit 1; }
[ -f /etc/os-release ] && . /etc/os-release
case "${ID:-}${ID_LIKE:-}" in *debian*|*ubuntu*) ;; *) echo "Only Ubuntu/Debian are supported (found ${PRETTY_NAME:-unknown})." >&2; exit 1 ;; esac
CODENAME="${VERSION_CODENAME:-$(lsb_release -cs 2>/dev/null || true)}"
[ "$DRY" = 1 ] && say "DRY RUN: nothing will be changed"
run mkdir -p "$CCC_HOME" && run chmod 700 "$CCC_HOME"

# ---------------------------------------------------------------- 1. packages
say "1/8 System packages: ${APT_PKGS[*]}"
missing=()
for p in "${APT_PKGS[@]}"; do dpkg-query -W -f='${Status}' "$p" 2>/dev/null | grep -q 'install ok installed' || missing+=("$p"); done
if [ ${#missing[@]} -eq 0 ]; then note "all present"
else
  note "installing: ${missing[*]}"
  sudo_ apt-get "${APT_OPTS[@]}" update -q || warn "apt-get update had errors (a slow mirror?); trying the install anyway"
  sudo_ env DEBIAN_FRONTEND=noninteractive apt-get "${APT_OPTS[@]}" install -y -q --no-install-recommends "${missing[@]}"
  for p in "${missing[@]}"; do record "apt:$p"; done
fi

# GitHub CLI from GitHub's own signed repo (the distro's is old). Login is always yours: see the end.
if [ "$GH" = 1 ]; then
  if command -v gh >/dev/null; then note "gh: $(gh --version | head -1)"
  else
    note "installing gh from cli.github.com (signed apt repo)"
    sudo_ install -d -m 0755 /etc/apt/keyrings
    run bash -c "curl -fsSL --max-time 60 https://cli.github.com/packages/githubcli-archive-keyring.gpg | sudo ${SUDO_FLAG:-} tee /etc/apt/keyrings/githubcli-archive-keyring.gpg >/dev/null"
    sudo_ chmod go+r /etc/apt/keyrings/githubcli-archive-keyring.gpg
    run bash -c "echo 'deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main' | sudo ${SUDO_FLAG:-} tee /etc/apt/sources.list.d/github-cli.list >/dev/null"
    record "file:/etc/apt/sources.list.d/github-cli.list"; record "file:/etc/apt/keyrings/githubcli-archive-keyring.gpg"
    # Refresh only this list, so a slow distro mirror can't block it.
    sudo_ apt-get "${APT_OPTS[@]}" update -q -o Dir::Etc::sourcelist=sources.list.d/github-cli.list -o Dir::Etc::sourceparts=- -o APT::Get::List-Cleanup=0
    sudo_ env DEBIAN_FRONTEND=noninteractive apt-get "${APT_OPTS[@]}" install -y -q --no-install-recommends gh
    record "apt:gh"
  fi
fi

# ---------------------------------------------------------------- 2. node
say "2/8 Node.js (user-level, no apt)"
node_ok() { "$1" -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=18)?0:1)' 2>/dev/null; }
NODE=""
if command -v node >/dev/null && node_ok node; then NODE="$(command -v node)"; note "using $(node -v) at $NODE"
elif [ -x "$NODE_ROOT/bin/node" ] && node_ok "$NODE_ROOT/bin/node"; then NODE="$NODE_ROOT/bin/node"; note "using $($NODE -v) at $NODE"
else
  case "$(uname -m)" in x86_64) ARCH=x64 ;; aarch64|arm64) ARCH=arm64 ;; *) echo "unsupported CPU $(uname -m)" >&2; exit 1 ;; esac
  TAR="node-v$NODE_VERSION-linux-$ARCH.tar.xz"
  note "downloading $TAR from nodejs.org (checked against SHASUMS256)"
  if [ "$DRY" = 0 ]; then
    tmp="$(mktemp -d)"
    curl -fsSL --max-time 300 "https://nodejs.org/dist/v$NODE_VERSION/$TAR" -o "$tmp/$TAR"
    curl -fsSL --max-time 60 "https://nodejs.org/dist/v$NODE_VERSION/SHASUMS256.txt" -o "$tmp/SHASUMS256.txt"
    (cd "$tmp" && grep " $TAR\$" SHASUMS256.txt | sha256sum -c -) || { echo "Node checksum mismatch" >&2; exit 1; }
    mkdir -p "$(dirname "$NODE_ROOT")"
    rm -rf "$NODE_ROOT.new" && mkdir -p "$NODE_ROOT.new"
    tar -xJf "$tmp/$TAR" -C "$NODE_ROOT.new" --strip-components=1
    rm -rf "$NODE_ROOT" && mv "$NODE_ROOT.new" "$NODE_ROOT"
    rm -rf "$tmp"
  fi
  NODE="$NODE_ROOT/bin/node"
  record "node:$NODE_ROOT"
fi
NODE_BIN="$(dirname "$NODE")"
export PATH="$NODE_BIN:$HOME/.local/bin:$PATH"

# ---------------------------------------------------------------- 3. app
say "3/8 CCC itself ($REPO)"
# CCC runs from its own copy in ~/.local/share/ccc/app, not from this clone: the clone can live anywhere
# (even a scratch disk that gets wiped) and an update is "git pull && scripts/box-install.sh".
APP="$HOME/.local/share/ccc/app"
case "$REPO" in /tmp/*|/var/tmp/*|/mnt/temp*|/dev/shm/*) warn "this clone is on a temporary path ($REPO); CCC runs from $APP, so that's fine, but keep the clone in ~ for updates" ;; esac
if [ "$DRY" = 0 ]; then
  rm -rf "$APP.new" && mkdir -p "$APP.new"
  if git -C "$REPO" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    git -C "$REPO" diff --quiet HEAD 2>/dev/null || warn "the clone has uncommitted changes; installing the committed version ($(git -C "$REPO" rev-parse --short HEAD))"
    git -C "$REPO" archive HEAD | tar -x -C "$APP.new"
    git -C "$REPO" rev-parse HEAD > "$APP.new/.ccc-version"
  else
    tar -C "$REPO" --exclude=node_modules --exclude=web/dist --exclude=.git -cf - . | tar -x -C "$APP.new"
  fi
  # Carry old built files over: a page opened before this update still lazy-loads its chunks. The live build's own
  # files always go (they turn stale only now; build.json lists them), plus anything replaced within the last week.
  # The build re-stamps the live build's files and prunes a week later (see web/vite.config.ts).
  if [ -d "$APP/web/dist/assets" ]; then
    mkdir -p "$APP.new/web/dist/assets"
    if [ -f "$APP/web/dist/build.json" ]; then
      cp -p "$APP/web/dist/build.json" "$APP.new/web/dist/"
      find "$APP/web/dist/assets" -maxdepth 1 -type f -mtime -7 -exec cp -p {} "$APP.new/web/dist/assets/" \; 2>/dev/null || true
      "$NODE" -e 'for (const f of JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).files || []) console.log(f)' \
        "$APP/web/dist/build.json" 2>/dev/null | while IFS= read -r f; do
        case "$f" in ''|*/*) continue ;; esac
        if [ -f "$APP/web/dist/assets/$f" ]; then cp -p "$APP/web/dist/assets/$f" "$APP.new/web/dist/assets/" || true; fi
      done || true
    else
      # An install from before build.json emptied dist on every build, so everything there is the live build.
      cp -p "$APP/web/dist/assets/"* "$APP.new/web/dist/assets/" 2>/dev/null || true
    fi
  fi
  (cd "$APP.new" && npm ci --no-audit --no-fund --loglevel=error && npm run build --silent)
  rm -rf "$APP.old"; [ -d "$APP" ] && mv "$APP" "$APP.old"
  mv "$APP.new" "$APP" && rm -rf "$APP.old"
else note "[dry-run] copy $REPO (committed files) to $APP, npm ci, build"; fi
record "dir:$APP"
# Where the clone is, for `ccc update` (replaced on every run).
[ "$DRY" = 1 ] || { touch "$STATE"; grep -v "^repo:" "$STATE" > "$STATE.tmp" || true; echo "repo:$REPO" >> "$STATE.tmp"; mv "$STATE.tmp" "$STATE"; chmod 600 "$STATE"; }
run mkdir -p "$HOME/.local/bin"
if [ "$DRY" = 0 ]; then
  cat > "$HOME/.local/bin/ccc" <<EOF
#!/bin/sh
# Installed by claude-command-center/scripts/box-install.sh
exec "$NODE" "$APP/bin/ccc.mjs" "\$@"
EOF
  chmod +x "$HOME/.local/bin/ccc"
fi
record "file:$HOME/.local/bin/ccc"
note "command: ~/.local/bin/ccc"

# config: tmux backend + public listener port (the Funnel name is filled in at step 6)
cfg_set() { # cfg_set key json-value
  run "$NODE" -e '
    const fs=require("fs"),p=process.argv[1];let c={};try{c=JSON.parse(fs.readFileSync(p,"utf8"))}catch{}
    c[process.argv[2]]=JSON.parse(process.argv[3]);fs.writeFileSync(p,JSON.stringify(c,null,2)+"\n",{mode:0o600});' \
    "$CCC_HOME/config.json" "$1" "$2"
}
cfg_set backend '"tmux"'
cfg_set port "$PRIVATE_PORT"
[ "$PUBLIC" = 1 ] && cfg_set publicPort "$PUBLIC_PORT"

# scratch disk: agents' temp + caches off the root disk (decided again by cccd at each agent start)
cfg_get() { "$NODE" -e 'try{const v=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"))[process.argv[2]];if(v!=null)console.log(v)}catch{}' "$CCC_HOME/config.json" "$1" 2>/dev/null || true; }
other_disk() { [ -d "$1" ] && [ "$(stat -c %d "$1" 2>/dev/null)" != "$(stat -c %d / 2>/dev/null)" ]; }
if [ "$SCRATCH" = no ]; then cfg_set scratchRoot null; note "scratch disk: off (temp + caches on the root disk)"
elif [ -n "$SCRATCH" ]; then
  other_disk "$SCRATCH" || warn "$SCRATCH is not a separately mounted disk right now: agents use /tmp until it is"
  cfg_set scratchRoot "\"$SCRATCH\""; note "scratch disk: $SCRATCH/$USER (temp + caches; agents started from now on)"
elif [ -n "$(cfg_get scratchRoot)" ]; then note "scratch disk: $(cfg_get scratchRoot) (kept)"
else
  CAND=""
  for m in $(awk '$2 ~ "^/mnt/" {print $2}' /proc/mounts 2>/dev/null); do other_disk "$m" && [ -w "$m" ] && { CAND="$m"; break; }; done
  if [ -n "$CAND" ]; then
    FREE=$(df -BG --output=avail "$CAND" 2>/dev/null | tail -1 | tr -dc 0-9)
    if ask_yes "Put agents' temp files and caches on $CAND (${FREE:-?} GB free) instead of the root disk?"; then
      cfg_set scratchRoot "\"$CAND\""; note "scratch disk: $CAND/$USER"
    else note "scratch disk: not used (later: scripts/box-install.sh --scratch=$CAND)"; fi
  fi
fi

# ---------------------------------------------------------------- 4. claude
say "4/8 Claude Code"
if command -v claude >/dev/null; then note "$(claude --version 2>/dev/null | head -1) at $(command -v claude)"
else warn "claude is not installed. Install it and log in with your claude.ai account, then run this again:"
     note "curl -fsSL https://claude.ai/install.sh | bash && claude"
     [ "$CI" = 1 ] || exit 1
fi

# ---------------------------------------------------------------- 5. linger + service
if [ "$CI" = 1 ]; then say "5/8 service: skipped (--ci)"
else
  say "5/8 Background service (systemd --user)"
  if loginctl show-user "$USER" -p Linger 2>/dev/null | grep -q 'Linger=yes'; then note "linger already on"
  else
    note "Without 'linger', your user services stop when your last SSH session ends."
    if [ "$LINGER" = yes ] || { [ "$LINGER" = ask ] && [ "$DRY" = 0 ] && ask_yes "Turn on linger for $USER (sudo loginctl enable-linger $USER)?"; }; then
      sudo_ loginctl enable-linger "$USER"; record "linger:$USER"
    else warn "linger stays off: CCC stops when you log out of the box. Run it in tmux instead, or re-run with --linger=yes."
    fi
  fi
  UNIT="$HOME/.config/systemd/user/ccc.service"
  run mkdir -p "$(dirname "$UNIT")"
  if [ "$DRY" = 0 ]; then
    cat > "$UNIT" <<EOF
# Installed by claude-command-center/scripts/box-install.sh
[Unit]
Description=Claude Command Center
After=network-online.target

[Service]
ExecStart=$NODE $APP/bin/ccc.mjs serve
Environment=PATH=$NODE_BIN:$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin
Environment=CCC_HOME=$CCC_HOME
# Only the daemon: the agents' tmux server and PulseAudio keep running across restarts and upgrades.
KillMode=process
Restart=on-failure
RestartSec=3

[Install]
WantedBy=default.target
EOF
  fi
  record "file:$UNIT"
  run systemctl --user daemon-reload
  run systemctl --user enable ccc.service
  RESTART_PENDING=1   # one restart, after the config is final (step 8 or the end)
  note "ccc.service enabled; it restarts once at the end"
fi

# ---------------------------------------------------------------- 6. tailscale
if [ "$PUBLIC" = 0 ]; then say "6/8 Tailscale: skipped"; else
  say "6/8 Tailscale (public HTTPS without opening a port)"
  if ! command -v tailscale >/dev/null; then
    note "installing from pkgs.tailscale.com (signed apt repo)"
    sudo_ install -d -m 0755 /usr/share/keyrings
    run bash -c "curl -fsSL --max-time 60 https://pkgs.tailscale.com/stable/ubuntu/$CODENAME.noarmor.gpg | sudo ${SUDO_FLAG:-} tee /usr/share/keyrings/tailscale-archive-keyring.gpg >/dev/null"
    run bash -c "curl -fsSL --max-time 60 https://pkgs.tailscale.com/stable/ubuntu/$CODENAME.tailscale-keyring.list | sudo ${SUDO_FLAG:-} tee /etc/apt/sources.list.d/tailscale.list >/dev/null"
    record "file:/etc/apt/sources.list.d/tailscale.list"; record "file:/usr/share/keyrings/tailscale-archive-keyring.gpg"
    # Refresh only the Tailscale list, so a slow distro mirror can't block this.
    sudo_ apt-get "${APT_OPTS[@]}" update -q -o Dir::Etc::sourcelist=sources.list.d/tailscale.list -o Dir::Etc::sourceparts=- -o APT::Get::List-Cleanup=0
    sudo_ env DEBIAN_FRONTEND=noninteractive apt-get "${APT_OPTS[@]}" install -y -q --no-install-recommends tailscale
    record "apt:tailscale"
  fi
  # This machine's ts.net name. No Node needed (a dry run may have none yet): --peers=false leaves only Self.
  ts_dns() { tailscale status --json --peers=false 2>/dev/null | grep -o '"DNSName": *"[^"]*"' | head -1 | cut -d'"' -f4 | sed 's/[.]$//'; }
  DNS="$(ts_dns || true)"
  if [ -z "$DNS" ] && [ "$DRY" = 0 ]; then
    note "Log this box in to YOUR Tailscale account: open the link it prints (one click)."
    note "(Use a personal account: CCC follows you from box to box.)"
    sudo tailscale up --hostname="$TS_HOST" --accept-dns=false --accept-routes=false --ssh=false
    record "tailscale-up"
    DNS="$(ts_dns || true)"
  fi
  note "machine: ${DNS:-unknown}"
  case "$DNS" in
    "$TS_HOST".*) ;;
    "") warn "not logged in to Tailscale yet" ;;
    *) warn "this machine is '$DNS', not '$TS_HOST.*': another machine already has that name."
       warn "Passkeys are tied to the name. Remove the old one at https://login.tailscale.com/admin/machines,"
       warn "then run: sudo tailscale set --hostname=$TS_HOST   and this script again." ;;
  esac
  [ -n "$DNS" ] && cfg_set publicHosts "[\"$DNS\"]"
fi

# ---------------------------------------------------------------- 7. sign-in
if [ "$CI" = 1 ]; then say "7/8 sign-in: skipped (--ci)"
elif [ "$PUBLIC" = 0 ]; then say "7/8 sign-in: not needed (private only; use \`ccc url\` over an SSH tunnel)"
elif [ -f "$CCC_HOME/auth.json" ]; then say "7/8 Sign-in codes: already set up"
else
  say "7/8 Sign-in codes (Google Authenticator) for the public address"
  if [ -t 0 ] && [ "$DRY" = 0 ]; then "$NODE" "$APP/bin/ccc.mjs" totp
  else warn "run \`ccc totp\` in a terminal to set up sign-in, then this script again"; fi
fi

# ---------------------------------------------------------------- 8. funnel
if [ "$PUBLIC" = 0 ]; then say "8/8 Funnel: skipped"
elif [ ! -f "$CCC_HOME/auth.json" ]; then say "8/8 Funnel: NOT turned on until sign-in is set up (ccc totp)$([ "$DRY" = 1 ] && echo '; a real run would stop here')"
elif [ -z "${DNS:-}" ]; then say "8/8 Funnel: waiting for the Tailscale login"
else
  say "8/8 Funnel: https://$DNS → 127.0.0.1:$PUBLIC_PORT"
  restart_once   # picks up publicHosts + sign-in → starts the public listener
  # Already on (an update re-run, possibly from the app with no terminal): nothing to do, no sudo needed.
  if recorded "funnel:$PUBLIC_PORT" && tailscale funnel status 2>/dev/null | grep -q "127.0.0.1:$PUBLIC_PORT"; then FUNNEL_ON=1; note "already on"; else FUNNEL_ON=0; fi
  SUDO_N=""; [ -t 0 ] || SUDO_N="-n"   # no terminal: never wait on a sudo password prompt
  for i in 1 2 3 4 5 6 7 8 9 10; do
    [ "$FUNNEL_ON" = 1 ] && break
    [ "$DRY" = 1 ] && { note "[dry-run] sudo tailscale funnel --bg $PUBLIC_PORT"; break; }
    out="$(sudo $SUDO_N tailscale funnel --bg "$PUBLIC_PORT" 2>&1 || true)"
    if echo "$out" | grep -q 'https://login.tailscale.com'; then
      warn "Funnel/HTTPS is off for this tailnet. Open this link and enable it, then press Enter:"
      echo "$out" | grep -o 'https://login.tailscale.com[^ ]*' | head -1 | sed 's/^/      /'
      [ -t 0 ] && read -r _ || sleep 30
      continue
    fi
    record "funnel:$PUBLIC_PORT"; break
  done
  note "waiting for public DNS of $DNS (can take a minute or two the first time)…"
  if [ "$DRY" = 0 ]; then
    for i in $(seq 1 36); do
      code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "https://$DNS/api/auth/status" || true)"
      [ "$code" = 200 ] && { note "reachable: https://$DNS"; break; }
      sleep 5
    done
    [ "${code:-}" = 200 ] || warn "not reachable yet; try https://$DNS in a few minutes (ccc doctor checks it)"
  fi
fi

if [ "$GH" = 1 ] && [ "$CI" = 0 ] && [ "$DRY" = 0 ] && command -v gh >/dev/null && ! gh auth status >/dev/null 2>&1; then
  say "GitHub login (yours to do; never automated)"
  note "Whatever you log in with here can be used by EVERY agent on this box (Bypass ones too) and by anyone who"
  note "can use CCC. Prefer a fine-grained token limited to the repos the agents need."
  note "  full:   gh auth login --hostname github.com --git-protocol https --web && gh auth setup-git"
  note "          (shows a code; enter it at https://github.com/login/device)"
  note "  scoped: create a fine-grained token at https://github.com/settings/personal-access-tokens, then"
  note "          gh auth login --with-token   (paste it, Enter, Ctrl-D) && gh auth setup-git"
fi
if [ "$GH" = 1 ] && [ "$CI" = 0 ] && [ "$DRY" = 0 ] && { ! git config --global user.name >/dev/null 2>&1 || ! git config --global user.email >/dev/null 2>&1; }; then
  say "Git identity (commits made on this box use it)"
  git config --global user.name >/dev/null 2>&1 || note "git config --global user.name \"Your Name\""
  git config --global user.email >/dev/null 2>&1 || note "git config --global user.email you@example.com   (not set: commits would fail or use ubuntu@host)"
fi

# ---------------------------------------------------------------- direct data channel (optional, #29)
if [ -n "$PREVIEWS" ] && [ "$DATA" = 0 ]; then warn "--previews needs --data-channel (run both together): previews unchanged"; fi
if [ "$DATA" != 0 ]; then
  say "Direct data channel ($DATA certificates)"
  cfg_set dataPort "$DATA_PORT"
  cfg_set acmeDirectory "\"$DATA\""
  if [ -n "$DATA_HOST" ]; then cfg_set dataHost "\"$DATA_HOST\""; fi
  [ "$CI" = 1 ] || RESTART_PENDING=1
  # Preview slots: as asked, else as chosen before. They go in config.json only once nginx routes their names
  # (CCC then asks for a certificate listing them, and the hook only installs one whose names the site serves).
  [ -n "$PREVIEWS" ] || PREVIEWS="$(cfg_get previewSlots)"; PREVIEWS="${PREVIEWS:-0}"
  [[ "$PREVIEWS" =~ ^[0-9]{1,2}$ ]] && [ "$PREVIEWS" -le 20 ] || { warn "bad --previews=$PREVIEWS (0-20): previews off"; PREVIEWS=0; }
  [ "$PREVIEWS" = 0 ] && cfg_set previewSlots 0
  SETUP=("$REPO/scripts/data-channel/setup.sh" install "--user=$USER" "--home=$CCC_HOME" "--data-port=$DATA_PORT" ${DATA_HOST:+"--host=$DATA_HOST"} "--previews=$PREVIEWS")
  if [ "$DRY" = 1 ]; then
    tmp="$(mktemp -d)"; "$REPO/scripts/data-channel/setup.sh" render "$tmp" "${SETUP[@]:2}" >/dev/null
    note "[dry-run] would install (sudo) these files, rendered in $tmp:"; ls "$tmp" | sed 's/^/      /'
  elif sudo_ "${SETUP[@]}"; then record "datachannel:installed"; note "pages switch to it once the certificate is served (ccc doctor shows each step)"
    if [ "$PREVIEWS" != 0 ]; then cfg_set previewSlots "$PREVIEWS"; note "preview links: $PREVIEWS slots (p1..p$PREVIEWS); the certificate is renewed once to list them"; fi
  else
    warn "the root part did not run (no sudo without a terminal, or a check refused: see above). Pages keep using Funnel."
    warn "run it yourself: sudo ${SETUP[*]}"
  fi
fi

restart_once
say "Checks"
[ "$DRY" = 1 ] || "$NODE" "$APP/bin/ccc.mjs" doctor $([ "$CI" = 1 ] && echo --ci) || true
if [ "$PUBLIC" = 1 ] && [ -n "${DNS:-}" ]; then
  say "Done. Open https://$DNS on your phone, sign in with a code, then tap \"Add fingerprint\"."
else
  say "Done. From your laptop: ssh -L $PRIVATE_PORT:127.0.0.1:$PRIVATE_PORT <box>, then run \`ccc url\` on the box and open the link."
fi
note "verify any time: ~/.local/bin/ccc doctor   (update: git -C $REPO pull && $REPO/scripts/box-install.sh)"
