#!/usr/bin/env bash
set -euo pipefail

target="$1"
mode="$2"
case "$target" in
  aarch64-apple-darwin) arch=arm64; suffix=aarch64 ;;
  x86_64-apple-darwin) arch=x86_64; suffix=x64 ;;
  *) exit 1 ;;
esac
case "$mode" in
  --notarized) ;;
  --adhoc) [[ "$GITHUB_REF_TYPE" != tag ]] ;;
  *) exit 1 ;;
esac

version="$(node -p 'require("./package.json").version')"
dmg="src-tauri/target/$target/release/bundle/dmg/Rune_${version}_$suffix.dmg"
hdiutil verify "$dmg"
mount_point="$(mktemp -d "$RUNNER_TEMP/rune-mount.XXXXXXXX")"
hdiutil attach "$dmg" -nobrowse -readonly -mountpoint "$mount_point"
trap 'hdiutil detach "$mount_point" || true' EXIT

installed_app="$RUNNER_TEMP/Rune.app"
ditto "$mount_point/Rune.app" "$installed_app"
hdiutil detach "$mount_point"
trap - EXIT

binary="$installed_app/Contents/MacOS/rune"
lipo "$binary" -verify_arch "$arch"
actual="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$installed_app/Contents/Info.plist")"
if [[ "$actual" != "$version" ]]; then
  echo "Expected Rune $version in the DMG, found $actual" >&2
  exit 1
fi
codesign --verify --deep --strict --verbose=2 "$installed_app"
if [[ "$mode" == --notarized ]]; then
  xcrun stapler validate "$installed_app"
  xattr -w com.apple.quarantine "0081;$(date +%s);GitHubActions;" "$installed_app"
  spctl --assess --type execute --verbose=4 "$installed_app"
fi

"$binary" >"$RUNNER_TEMP/rune-macos.log" 2>&1 &
app_pid=$!
sleep 8
if ! kill -0 "$app_pid" 2>/dev/null; then
  cat "$RUNNER_TEMP/rune-macos.log"
  exit 1
fi
kill "$app_pid"
wait "$app_pid" || true
echo "Verified Rune $version on macOS $arch ($mode)"
