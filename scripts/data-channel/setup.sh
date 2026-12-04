#!/usr/bin/env bash
# Claude Command Center: the root side of the direct data channel (#29): an nginx site for the channel's name only,
# and the hook that copies CCC's certificate into nginx. box-install.sh --data-channel runs `install` through sudo;
# you can also run each step by hand.
#
#   setup.sh render DIR [options]   write the files that `install` would install into DIR, and change nothing else
#   sudo setup.sh install [options] install them (checked: see below)
#   sudo setup.sh uninstall         remove exactly what `install` put there, then nginx -t and reload
#   setup.sh status                 what is installed
#
# Options (box-install.sh passes them):
#   --user=NAME        the user CCC runs as (default: $SUDO_USER, else $USER)
#   --home=DIR         that user's CCC_HOME (default: ~NAME/.config/ccc); the certificate is DIR/tls/data.crt
#   --data-port=N      CCC's data listener on 127.0.0.1 (default 7702)
#   --https-port=N     the port nginx serves the channel on (default 443)
#   --host=NAME        serve only this exact name (config.json "dataHost") instead of <a-b-c-d>.sslip.io names
#   --previews=N       also serve preview links (#30): p1..pN.<name>, each its own origin, proxied to the data listener
#                      (CCC signs every browser in itself). 0 (default) = none.
#
# What `install` will and won't do:
#   - it adds one site file (named zz-ccc-data, so it loads last and never becomes a port's implicit default), the hook
#     /usr/local/lib/ccc/ccc-data-tls, three systemd units, and /etc/ccc/data-tls (a placeholder certificate at first);
#   - it never edits another site, nginx.conf, or anything else, never installs or restarts nginx: reload only;
#   - the site listens only where nginx already does: no IPv6 listen unless another site has one on that port;
#   - it refuses a box where another site listens on one IPv4 address for port 80 or the https port (ours would never
#     be reached there): render the files and adapt them by hand;
#   - nginx -t must pass, and connecting to 127.0.0.1:<https-port> without a name must give the same certificate as
#     before (the box's default site is unchanged). If either fails, the site is taken out again, nginx reloaded, and
#     nothing else is installed. Only then come the hook and its units.
set -euo pipefail
shopt -u patsub_replacement 2>/dev/null || true   # ${s//x/y}: y is literal

HERE="$(cd "$(dirname "$0")" && pwd)"
CMD="${1:-}"; [ $# -gt 0 ] && shift
OUT=""; if [ "$CMD" = render ]; then OUT="${1:-}"; [ -n "$OUT" ] && shift || { echo "usage: setup.sh render DIR [options]" >&2; exit 2; }; fi
CUSER="${SUDO_USER:-${USER:-$(id -un)}}" CHOME="" DATA_PORT=7702 HTTPS_PORT=443 HOST="" PREVIEWS=0
for a in "$@"; do
  case "$a" in
    --user=*) CUSER="${a#*=}" ;; --home=*) CHOME="${a#*=}" ;; --data-port=*) DATA_PORT="${a#*=}" ;;
    --https-port=*) HTTPS_PORT="${a#*=}" ;; --host=*) HOST="${a#*=}" ;; --previews=*) PREVIEWS="${a#*=}" ;;
    -h|--help) sed -n '2,27p' "$0"; exit 0 ;;
    *) echo "unknown option $a" >&2; exit 2 ;;
  esac
done
log()  { echo "ccc data channel: $*"; }
die()  { echo "ccc data channel: $*" >&2; exit 1; }

# Root's paths (fixed: the hook and units name them).
DST=/etc/ccc/data-tls
HOOK=/usr/local/lib/ccc/ccc-data-tls
UNITS=/etc/systemd/system
MANIFEST=/etc/ccc/data-channel.installed

# ---- inputs, checked: they end up in root-run files (render and install only) ----
if [ "$CMD" = render ] || [ "$CMD" = install ]; then
[[ "$CUSER" =~ ^[a-z_][a-z0-9_-]{0,31}$ ]] || die "bad user name: $CUSER"
[ "$CUSER" != root ] || die "CCC must not run as root (--user)"
if [ -z "$CHOME" ]; then
  uhome="$(getent passwd "$CUSER" | cut -d: -f6)"; [ -n "$uhome" ] || die "no such user: $CUSER"
  CHOME="$uhome/.config/ccc"
fi
[[ "$CHOME" =~ ^/[A-Za-z0-9._/-]+$ && "$CHOME" != *..* ]] || die "bad CCC home: $CHOME"
for p in "$DATA_PORT" "$HTTPS_PORT"; do [[ "$p" =~ ^[0-9]{1,5}$ ]] && [ "$p" -ge 1 ] && [ "$p" -le 65535 ] || die "bad port: $p"; done
if [ -n "$HOST" ]; then
  [[ "$HOST" =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$ ]] || die "bad host name: $HOST (lowercase DNS name)"
  SERVER_NAME="$HOST"; SERVER_NAME_DOC="$HOST"; NAME_RE="${HOST//./\\.}"
else
  SERVER_NAME='~^[0-9]+-[0-9]+-[0-9]+-[0-9]+\.sslip\.io$'; SERVER_NAME_DOC='<ip-with-dashes>.sslip.io names'
  NAME_RE='[0-9]+-[0-9]+-[0-9]+-[0-9]+\.sslip\.io'
fi
[[ "$PREVIEWS" =~ ^[0-9]{1,2}$ ]] && [ "$PREVIEWS" -le 20 ] || die "bad --previews: $PREVIEWS (0-20)"
if [ "$PREVIEWS" -gt 0 ]; then
  # The names p<n>.<channel name>: matched by pattern (CCC decides which slots exist); the hook accepts them too.
  PREVIEW_NAME="~^p[0-9]+\\.${NAME_RE}\$"; NAME_RE="(p[0-9]+\\.)?${NAME_RE}"
fi
CCC_TLS="$CHOME/tls"
fi

# ---- where sites go, and which listen lines this nginx already has ----
NGX_T=""
# nginx -T without our own site's section (so a re-install sees the box as it is without it).
nginx_dump() {
  [ -n "$NGX_T" ] || NGX_T="$(nginx -T 2>/dev/null | awk '/^# configuration file /{skip = ($0 ~ /zz-ccc-data/)} !skip' || true)"
  printf '%s' "$NGX_T"
}
layout() { # prints: SITE_FILE LINK (LINK may be -)
  if [ -d /etc/nginx/sites-enabled ] && nginx_dump | grep -Eq '^\s*include\s+/etc/nginx/sites-enabled/'; then
    echo "/etc/nginx/sites-available/zz-ccc-data /etc/nginx/sites-enabled/zz-ccc-data"
  elif [ -d /etc/nginx/conf.d ] && nginx_dump | grep -Eq '^\s*include\s+/etc/nginx/conf\.d/\*\.conf'; then
    echo "/etc/nginx/conf.d/zz-ccc-data.conf -"
  else return 1; fi
}
has_v6() { nginx_dump | grep -Eq "(^|[;{])\s*listen\s+\[::\]:$1([; ]|$)"; }
# A site listening on one IPv4 address (listen 203.0.113.5:443) takes every connection to that address: a site on *:443
# would never be reached there. Such a box needs the site written by hand.
addr_listen() { nginx_dump | grep -Eo "(^|[;{])\s*listen\s+[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+:($1)([; ]|$)" | head -1 || true; }

render_to() { # render_to DIR V6_80 V6_HTTPS
  local d="$1" s
  mkdir -p "$d"
  s="$(cat "$HERE/nginx-site.conf.in")"
  if [ "$PREVIEWS" -gt 0 ]; then
    s="${s//@PREVIEW_NAME_80@/ $PREVIEW_NAME}"; s="$s"$'\n'"$(cat "$HERE/nginx-preview.conf.in")"; s="${s//@PREVIEW_NAME@/$PREVIEW_NAME}"
  else s="${s//@PREVIEW_NAME_80@/}"; fi
  s="${s//@SERVER_NAME@/$SERVER_NAME}"; s="${s//@SERVER_NAME_DOC@/$SERVER_NAME_DOC}"
  s="${s//@DATA_PORT@/$DATA_PORT}"; s="${s//@HTTPS_PORT@/$HTTPS_PORT}"
  [ "$2" = 1 ] || s="$(printf '%s\n' "$s" | grep -v '^    listen \[::\]:80;')"
  [ "$3" = 1 ] || s="$(printf '%s\n' "$s" | grep -v "^    listen \[::\]:$HTTPS_PORT ssl;")"
  printf '%s\n' "$s" > "$d/zz-ccc-data"
  s="$(cat "$HERE/ccc-data-tls.sh.in")"
  s="${s//@CCC_TLS@/$CCC_TLS}"; s="${s//@CCC_USER@/$CUSER}"; s="${s//@NAME_RE@/$NAME_RE}"
  printf '%s\n' "$s" > "$d/ccc-data-tls"
  s="$(cat "$HERE/ccc-data-tls.path.in")"; printf '%s\n' "${s//@CCC_TLS@/$CCC_TLS}" > "$d/ccc-data-tls.path"
  cp "$HERE/ccc-data-tls.service.in" "$d/ccc-data-tls.service"
  cp "$HERE/ccc-data-tls.timer" "$d/ccc-data-tls.timer"
  ! grep -n '@[A-Z_]*@' "$d"/* || die "a placeholder was left unrendered"
}

# The certificate nginx gives a client that names no site: the box's default for that port.
default_cert() { timeout 8 openssl s_client -connect "127.0.0.1:$HTTPS_PORT" </dev/null 2>/dev/null | openssl x509 -noout -fingerprint -sha256 2>/dev/null || echo none; }

case "$CMD" in
render)
  if command -v nginx >/dev/null; then v80=$(has_v6 80 && echo 1 || echo 0); vtls=$(has_v6 "$HTTPS_PORT" && echo 1 || echo 0)
  else v80=1; vtls=1; log "nginx is not on this machine: rendered with IPv6 listens; install decides on the real box"; fi
  render_to "$OUT" "$v80" "$vtls"
  log "rendered into $OUT (user $CUSER, certificate $CCC_TLS/data.crt, data port $DATA_PORT, https port $HTTPS_PORT, name ${HOST:-$SERVER_NAME})"
  ;;

install)
  [ "$(id -u)" = 0 ] || die "run install as root (sudo)"
  command -v nginx >/dev/null || die "nginx is not installed. This setup only adds a site to an nginx that is already there."
  command -v systemctl >/dev/null || die "needs systemd"
  command -v openssl >/dev/null || die "needs openssl"
  systemctl is-active --quiet nginx || die "nginx is not running. Start it yourself first; this setup only reloads it."
  nginx -t -q 2>/dev/null || die "nginx -t fails BEFORE any change: fix that first (nothing was changed)"
  read -r SITE LINK < <(layout) || die "nginx includes neither /etc/nginx/sites-enabled/ nor /etc/nginx/conf.d/*.conf: install the site by hand (setup.sh render)"
  for f in "$SITE" "$HOOK" "$UNITS/ccc-data-tls.path" "$UNITS/ccc-data-tls.service" "$UNITS/ccc-data-tls.timer"; do
    if [ -e "$f" ] && ! grep -q 'Claude Command Center' "$f"; then die "$f exists and is not CCC's: nothing was changed"; fi
  done
  [ "$LINK" = - ] || { [ ! -e "$LINK" ] || [ "$(readlink "$LINK")" = "$SITE" ] || die "$LINK exists and is not CCC's link: nothing was changed"; }
  a="$(addr_listen "80|$HTTPS_PORT")"; [ -z "$a" ] || die "another site listens on a single address (${a#*listen}): a *:port site would not be reached there. Use setup.sh render and adapt the listen lines by hand."
  V80=$(has_v6 80 && echo 1 || echo 0); VTLS=$(has_v6 "$HTTPS_PORT" && echo 1 || echo 0)
  before="$(default_cert)"
  work="$(mktemp -d)"; trap 'rm -rf "$work"' EXIT
  render_to "$work" "$V80" "$VTLS"
  NEW_DST=0; [ -d "$DST" ] || NEW_DST=1

  # 1. The site, with the old one (a re-install) kept to put back.
  if [ -f "$SITE" ]; then cp -p "$SITE" "$work/site.prev"; fi
  undo() {
    log "$1: taking the site out again"
    if [ -f "$work/site.prev" ]; then cp -p "$work/site.prev" "$SITE"; else rm -f "$SITE"; [ "$LINK" = - ] || rm -f "$LINK"; fi
    if [ "$NEW_DST" = 1 ]; then rm -rf "$DST"; rmdir /etc/ccc 2>/dev/null || true; fi
    if nginx -t -q 2>/dev/null; then systemctl reload nginx; log "nginx reloaded without it; nothing else was installed"; else log "nginx -t still fails: look at nginx -t"; fi
    exit 1
  }
  install -d -m 755 -o root -g root /etc/ccc
  install -d -m 700 -o root -g root "$DST"
  if [ ! -f "$DST/data.crt" ]; then
    # nginx needs some certificate for the site to load; CCC's real one replaces it through the hook.
    openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 3650 -subj /CN=ccc-data-placeholder.invalid \
      -keyout "$DST/data.key" -out "$DST/data.crt" >/dev/null 2>&1
    chmod 600 "$DST/data.key" "$DST/data.crt"
    log "placeholder certificate in $DST until CCC has its own"
  fi
  install -m 644 -o root -g root "$work/zz-ccc-data" "$SITE"
  [ "$LINK" = - ] || ln -sfn "$SITE" "$LINK"
  out="$(nginx -t 2>&1)" || { echo "$out" >&2; undo "nginx -t failed with the site"; }
  systemctl reload nginx || undo "nginx reload failed"
  sleep 1
  after="$(default_cert)"
  if [ "$before" = none ]; then log "nothing answered TLS on 127.0.0.1:$HTTPS_PORT before: this site is the only one there"
  elif [ "$before" != "$after" ]; then undo "the box's default certificate on :$HTTPS_PORT changed ($before → $after)"; fi

  # 2. Only now the hook and its units.
  install -d -m 755 -o root -g root "$(dirname "$HOOK")"
  install -m 755 -o root -g root "$work/ccc-data-tls" "$HOOK"
  for u in path service timer; do install -m 644 -o root -g root "$work/ccc-data-tls.$u" "$UNITS/ccc-data-tls.$u"; done
  printf '%s\n' "site $SITE" "link $LINK" "hook $HOOK" "unit ccc-data-tls.path" "unit ccc-data-tls.service" "unit ccc-data-tls.timer" "dir $DST" \
    "user $CUSER" "home $CHOME" "data-port $DATA_PORT" "https-port $HTTPS_PORT" "host ${HOST:--}" "previews $PREVIEWS" > "$MANIFEST"
  systemctl daemon-reload
  systemctl enable --now ccc-data-tls.path ccc-data-tls.timer >/dev/null 2>&1
  systemctl start ccc-data-tls.service || log "the hook's first run failed: journalctl -t ccc-data-tls"
  log "installed: $SITE$([ "$LINK" = - ] || echo " (enabled)"), $HOOK, ccc-data-tls.{path,service,timer}"
  log "IPv6 listens: port 80 $([ "$V80" = 1 ] && echo yes || echo 'no (no other site has one)'), port $HTTPS_PORT $([ "$VTLS" = 1 ] && echo yes || echo 'no (no other site has one)')"
  ;;

uninstall)
  [ "$(id -u)" = 0 ] || die "run uninstall as root (sudo)"
  [ -f "$MANIFEST" ] || { log "not installed (no $MANIFEST)"; exit 0; }
  SITE="$(sed -n 's/^site //p' "$MANIFEST")"; LINK="$(sed -n 's/^link //p' "$MANIFEST")"
  systemctl disable --now ccc-data-tls.path ccc-data-tls.timer >/dev/null 2>&1 || true
  for u in path service timer; do rm -f "$UNITS/ccc-data-tls.$u"; done
  systemctl daemon-reload; systemctl reset-failed ccc-data-tls.service 2>/dev/null || true
  rm -f "$HOOK"; rmdir "$(dirname "$HOOK")" 2>/dev/null || true
  if [ -n "$SITE" ] && [ -f "$SITE" ] && grep -q 'Claude Command Center' "$SITE"; then
    cp -p "$SITE" "/tmp/zz-ccc-data.removed.$$"
    rm -f "$SITE"; [ "$LINK" = - ] || [ -z "$LINK" ] || rm -f "$LINK"
    if nginx -t -q 2>/dev/null; then
      if systemctl is-active --quiet nginx; then systemctl reload nginx; fi
      rm -f "/tmp/zz-ccc-data.removed.$$"
    else
      mv "/tmp/zz-ccc-data.removed.$$" "$SITE"; [ "$LINK" = - ] || [ -z "$LINK" ] || ln -sfn "$SITE" "$LINK"
      die "nginx -t fails without the site (another problem?): the site was put back, nginx not reloaded"
    fi
  fi
  rm -rf "$DST"; rm -f "$MANIFEST"; rmdir /etc/ccc 2>/dev/null || true
  log "removed the site, the hook, its units and $DST; nginx reloaded"
  ;;

status)
  if [ -f "$MANIFEST" ]; then log "installed:"; sed 's/^/    /' "$MANIFEST"
    for u in path timer; do log "ccc-data-tls.$u: $(systemctl is-enabled ccc-data-tls.$u 2>/dev/null || echo missing), $(systemctl is-active ccc-data-tls.$u 2>/dev/null || true)"; done
    log "last hook run: $(systemctl is-failed --quiet ccc-data-tls.service && echo FAILED || echo ok) (journalctl -t ccc-data-tls)"
  else log "not installed"; fi
  ;;

*) sed -n '2,27p' "$0"; exit 2 ;;
esac
