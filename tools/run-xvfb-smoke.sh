#!/usr/bin/env bash
# Run under xvfb-run so the window manager shares the test display.
set -eu
openbox >"${RUNNER_TEMP:-${TMPDIR:-/tmp}}/rune-openbox-$$.log" 2>&1 &
wm=$!
trap 'kill "$wm" 2>/dev/null || true' EXIT
npm run "$1"
