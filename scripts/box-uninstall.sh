#!/usr/bin/env bash
# Undo scripts/box-install.sh: only what install recorded in $CCC_HOME/install-state.
#
#   scripts/box-uninstall.sh            stop CCC, turn Funnel off, remove the service, ccc command, Node,
#                                       and linger (if install turned it on). Keeps your data and packages.
#   --packages     also apt-remove the packages install added (sox, pulseaudio…, gh; tailscale needs --tailscale too)
#   --tailscale    also log this machine out of Tailscale (and with --packages, remove it)
#   --purge        also delete $CCC_HOME: secrets, sign-in codes, passkeys, agent list, audit log
#   --dry-run      print what would be done
#
# Agents run in a tmux server (`tmux -L ccc`). Stopping it ends every agent's Claude session; their
# conversations stay in ~/.claude/projects and can be resumed later.
set -euo pipefail
DRY=0 PKGS=0 TS=0 PURGE=0
for a in "$@"; do
  case "$a" in
    --dry-run) DRY=1 ;; --packages) PKGS=1 ;; --tailscale) TS=1 ;; --purge) PURGE=1 ;;
    -h|--help) sed -n '2,13p' "$0"; exit 0 ;;
    *) echo "unknown flag $a" >&2; exit 2 ;;
  esac
done
CCC_HOME="${CCC_HOME:-$HOME/.config/ccc}"
STATE="$CCC_HOME/install-state"
say()  { printf '\n\033[1m==> %s\033[0m\n' "$*"; }
note() { printf '    %s\n' "$*"; }
run()  { if [ "$DRY" = 1 ]; then printf '    [dry-run] %s\n' "$*"; else "$@"; fi; }
has()  { [ -f "$STATE" ] && grep -qxF "$1" "$STATE"; }
items() { [ -f "$STATE" ] && grep "^$1:" "$STATE" | cut -d: -f2- || true; }
[ -f "$STATE" ] || note "no install-state at $STATE: removing only what is clearly CCC's"

say "Funnel"
# Only CCC's entry (HTTPS 443 → our port). Never `funnel reset`: that would wipe other serve/funnel config too.
for port in $(items funnel); do run sudo tailscale funnel --https=443 off || note "could not turn off :443 funnel; check \`tailscale funnel status\`"; note "funnel for :$port off"; done

if has "datachannel:installed" || [ -f /etc/ccc/data-channel.installed ]; then
  say "Direct data channel"
  # Its own uninstall: only the files it installed, then nginx -t and reload (never a restart).
  run sudo "$(cd "$(dirname "$0")" && pwd)/data-channel/setup.sh" uninstall || note "could not remove it; run: sudo scripts/data-channel/setup.sh uninstall"
fi

say "Service"
if systemctl --user list-unit-files ccc.service >/dev/null 2>&1; then
  run systemctl --user disable --now ccc.service || true
fi
UNIT="$HOME/.config/systemd/user/ccc.service"
[ -f "$UNIT" ] && grep -q 'claude-command-center' "$UNIT" && run rm -f "$UNIT" && run systemctl --user daemon-reload

say "Agents and voice"
if tmux -L ccc ls >/dev/null 2>&1; then
  note "agents still running: $(tmux -L ccc ls -F '#S' | tr '\n' ' ')"
  if [ -t 0 ]; then read -r -p "    Stop them all (their conversations stay resumable)? [y/N] " r; else r=n; fi
  [[ "${r:-n}" =~ ^[Yy] ]] && run tmux -L ccc kill-server
fi
PID_FILE="$CCC_HOME/pulse/pulse.pid"
if [ -f "$PID_FILE" ]; then
  pid="$(cat "$PID_FILE")"
  # By pidfile, and only if it really is pulseaudio (never pkill -f).
  if [ -n "$pid" ] && [ "$(ps -o comm= -p "$pid" 2>/dev/null)" = pulseaudio ]; then run kill "$pid"; note "stopped CCC's PulseAudio ($pid)"; fi
  run rm -f "$PID_FILE"
fi

say "Files"
for f in $(items file); do
  # /etc and /usr entries are apt repo files (Tailscale's, GitHub CLI's): removed only with --packages,
  # and Tailscale's only with --tailscale too.
  case "$f" in
    *tailscale*) if [ "$PKGS" = 1 ] && [ "$TS" = 1 ]; then run sudo rm -f "$f"; fi ;;
    /etc/*|/usr/*) if [ "$PKGS" = 1 ]; then run sudo rm -f "$f"; fi ;;
    *) if [ -e "$f" ]; then run rm -f "$f"; fi ;;
  esac
done
for d in $(items node) $(items dir); do if [ -d "$d" ]; then run rm -rf "$d"; note "removed $d"; fi; done

say "Linger"
for u in $(items linger); do run sudo loginctl disable-linger "$u"; note "linger off for $u (install had turned it on)"; done

if [ "$TS" = 1 ] && command -v tailscale >/dev/null; then say "Tailscale logout"; run sudo tailscale logout || true; fi

if [ "$PKGS" = 1 ]; then
  pk="$(items apt | tr '\n' ' ')"
  if [ "$TS" = 0 ]; then pk="$(echo "$pk" | sed 's/\btailscale\b//')"; fi
  if [ -n "${pk// }" ]; then say "Packages: $pk"; run sudo apt-get remove -y $pk; fi
else
  note "packages kept: $(items apt | tr '\n' ' ') (use --packages to remove them)"
fi

# Scratch disk: the setting goes (agents use /tmp again); the folder on that disk is left for you to delete.
SCR="$(sed -n 's/^ *"scratchRoot": *"\(.*\)",\{0,1\}$/\1/p' "$CCC_HOME/config.json" 2>/dev/null | head -1)"
if [ -n "$SCR" ]; then
  say "Scratch disk"
  run sed -i 's/^\( *"scratchRoot": *\)"[^"]*"/\1null/' "$CCC_HOME/config.json"
  note "agents' temp + caches are no longer sent to $SCR. Its folder stays: rm -rf $SCR/$USER to free it."
fi

if [ "$PURGE" = 1 ]; then say "Data"; run rm -rf "$CCC_HOME"; note "removed $CCC_HOME"
else [ "$DRY" = 1 ] || { [ -f "$STATE" ] && mv "$STATE" "$STATE.uninstalled"; }; note "kept $CCC_HOME (secrets, sign-in, agents, audit). --purge deletes it."
fi
say "Done."
