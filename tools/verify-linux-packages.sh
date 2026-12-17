#!/usr/bin/env bash
set -euo pipefail
[[ "$GITHUB_ACTIONS" == "true" && -n "$RUNNER_TEMP" ]] || exit 1

bundle_dir="src-tauri/target/release/bundle"
deb="$(find "$bundle_dir/deb" -maxdepth 1 -name '*.deb' -print -quit)"
rpm_file="$(find "$bundle_dir/rpm" -maxdepth 1 -name '*.rpm' -print -quit)"
appimage="$(find "$bundle_dir/appimage" -maxdepth 1 -name '*.AppImage' -print -quit)"
test -n "$deb"
test -n "$rpm_file"
test -n "$appimage"

version="$(node -p 'require("./package.json").version')"
dpkg-deb --info "$deb" >/dev/null
test "$(dpkg-deb -f "$deb" Version)" = "$version"
rpm -qpl "$rpm_file" | grep -E '/bin/rune$'
rpm -qp --queryformat '%{NAME} %{VERSION} %{ARCH}\n' "$rpm_file"

check_launch() {
  local status=0 log="$RUNNER_TEMP/rune-$1.log"
  shift
  xvfb-run -a timeout 12s "$@" >"$log" 2>&1 || status=$?
  if [[ "$status" != 124 ]]; then
    cat "$log"
    exit 1
  fi
  echo "Verified launch of $*"
}

chmod +x "$appimage"
check_launch appimage env APPIMAGE_EXTRACT_AND_RUN=1 "$appimage"
sudo dpkg -i "$deb"
check_launch deb rune
