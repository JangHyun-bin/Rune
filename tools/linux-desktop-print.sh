#!/usr/bin/env bash
set -euo pipefail
[[ "${GITHUB_ACTIONS:-}" == true && "${DISPLAY:-}" == :91 && -d "${RUNE_PRINT_DIR:-}" ]] || exit 1
window=$(timeout 20s xdotool search --sync --onlyvisible --name '^Print$' | head -1) || {
  echo "GTK print window did not appear"
  xwininfo -root -tree | head -60
  exit 1
}
xdotool windowactivate --sync "$window"
sleep 1
trap 'xdotool key Escape 2>/dev/null || true' ERR
timeout 12s /usr/bin/python3 tools/linux-desktop-printer.py
for _ in {1..80}; do
  for file in "$RUNE_PRINT_DIR"/*.pdf "$HOME"/output.pdf "$HOME"/Documents/output.pdf; do
    if [[ -s "$file" ]] && pdfinfo "$file" >/dev/null 2>&1; then
      cp "$file" "$RUNNER_TEMP/Rune-native-$RUNE_PRINT_PAPER.pdf"
      pdfinfo "$file" | grep -E 'Creator|Producer|Pages|Page size'
      pdfimages -list "$file"
      pdftotext -layout "$file" - | head -100
      python3 tools/verify-publication.py "$file"
      rm "$file"
      exit 0
    fi
  done
  sleep .25
done
echo "Missing printed PDF"
find "$HOME" "$PWD" -name '*.pdf' -mmin -3 -print | head -20
xdotool key Escape
xwininfo -root -tree | head -60
exit 1
