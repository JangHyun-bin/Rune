#!/usr/bin/env bash
set -euo pipefail
[[ "$GITHUB_ACTIONS" == "true" && -n "$RUNNER_TEMP" ]] || exit 1

version="$(node -p 'require("./package.json").version')"
bundle_dir="src-tauri/target/release/bundle"
deb="$bundle_dir/deb/Rune_${version}_amd64.deb"
rpm_file="$bundle_dir/rpm/Rune-${version}-1.x86_64.rpm"
appimage="$bundle_dir/appimage/Rune_${version}_amd64.AppImage"
dpkg-deb --info "$deb" >/dev/null
test "$(dpkg-deb -f "$deb" Version)" = "$version"
rpm -qpl "$rpm_file" | grep -E '/bin/rune$'
test "$(rpm -qp --queryformat '%{VERSION} %{ARCH}' "$rpm_file")" = "$version x86_64"

check_launch() {
  local status=0 log="$RUNNER_TEMP/rune-$1.log"
  shift
  xvfb-run -a timeout 12s "$@" >"$log" 2>&1 || status=$?
  if [[ "$status" != 124 ]]; then
    echo "Expected $* to stay open for 12 seconds, got exit code $status" >&2
    cat "$log"
    exit 1
  fi
  echo "Verified launch of $*"
}

chmod +x "$appimage"
check_launch appimage env APPIMAGE_EXTRACT_AND_RUN=1 "$appimage"
rpm_root="$(mktemp -d "$RUNNER_TEMP/rune-rpm.XXXXXXXX")"
bsdtar -xf "$rpm_file" -C "$rpm_root"
test -x "$rpm_root/usr/bin/rune"
check_launch rpm "$rpm_root/usr/bin/rune"
sudo dpkg -i "$deb"
check_launch deb rune
