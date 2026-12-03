#!/bin/sh
# Claude's external editor (Ctrl-G) for CCC agents. Claude writes its input box to a file and runs this with
# the file as the last argument; what the file holds afterwards becomes the box.
# While CCC takes a voice note's words out of the box ($CCC_GRAB.want exists), copy the file and leave it as
# it is: CCC gets the exact text, however long, wrapping and all. Otherwise open the owner's own editor.
for f; do :; done
# The request holds an expiry time (epoch seconds), so an old one can't swallow the owner's own Ctrl-G.
if [ -n "$CCC_GRAB" ] && [ -e "$CCC_GRAB.want" ] && [ "$(date +%s)" -le "$(cat "$CCC_GRAB.want" 2>/dev/null || echo 0)" ]; then
  rm -f "$CCC_GRAB.want"
  cp "$f" "$CCC_GRAB.part" && mv "$CCC_GRAB.part" "$CCC_GRAB"
  exit 0
fi
[ -n "$CCC_GRAB" ] && rm -f "$CCC_GRAB.want"
ed="${CCC_OWN_VISUAL:-$CCC_OWN_EDITOR}"
if [ -z "$ed" ]; then
  # Claude's own fallback order.
  for e in code vi nano; do
    if command -v "$e" >/dev/null 2>&1; then ed="$e"; [ "$e" = code ] && ed="code -w"; break; fi
  done
fi
[ -n "$ed" ] || exit 1
exec $ed "$@"
