#!/usr/bin/env bash
set -euo pipefail
[[ "${GITHUB_ACTIONS:-}" == true && "${DISPLAY:-}" == :91 && -n "${RUNNER_TEMP:-}" ]] || exit 1
state=$(mktemp -d "$RUNNER_TEMP/rune-$1.XXXXXX")
export RUNE_WDIO_SETTINGS_PATH="$state/settings.json" RUNE_WDIO_HOT_EXIT_PATH="$state/hot-exit.json"
export XDG_SESSION_TYPE=x11 XDG_CURRENT_DESKTOP=XFCE GDK_BACKEND=x11
xfwm4 --compositor=off >"$state/xfwm.log" 2>&1 &
wm=$!
trap 'kill "$wm" 2>/dev/null || true; wait "$wm" 2>/dev/null || true' EXIT
for _ in {1..40}; do
  if xprop -root _NET_SUPPORTING_WM_CHECK | grep -q 'window id'; then break; fi
  sleep .2
done
kill -0 "$wm" || { cat "$state/xfwm.log"; exit 1; }
case "$1" in
  storage|checkout|stress) node e2e/run-desktop.mjs "$1" ;;
  ime)
    export GTK_IM_MODULE=ibus XMODIFIERS=@im=ibus
    gsettings set org.freedesktop.ibus.engine.hangul initial-input-mode 'hangul'
    gsettings set org.freedesktop.ibus.engine.hangul disable-latin-mode true
    ibus-daemon -drx
    for _ in {1..30}; do ibus list-engine 2>/dev/null | grep -i hangul && break; sleep .3; done
    ibus engine hangul
    node e2e/run-desktop.mjs ime ;;
  docking) RUNE_EMBEDDED_DESKTOP=1 node e2e/run-desktop.mjs docking ;;
  print)
    export RUNE_EMBEDDED_DESKTOP=1 RUNE_GTK_PRINT=1 XDG_CONFIG_HOME="$state/config" RUNE_PRINT_DIR="$state/printed"
    mkdir -p "$XDG_CONFIG_HOME/gtk-3.0" "$RUNE_PRINT_DIR"
    printf '[Settings]\ngtk-print-backends=file\n' > "$XDG_CONFIG_HOME/gtk-3.0/settings.ini"
    printf 'XDG_DOCUMENTS_DIR="%s"\n' "$RUNE_PRINT_DIR" > "$XDG_CONFIG_HOME/user-dirs.dirs"
    gsettings set org.gnome.desktop.interface toolkit-accessibility true
    for paper in A4 Letter; do
      RUNE_PRINT_PAPER="$paper" NO_AT_BRIDGE=0 npm run test:e2e:publication
    done ;;
  *) exit 64 ;;
esac
