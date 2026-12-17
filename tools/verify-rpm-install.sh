#!/usr/bin/env bash
set -euo pipefail
[[ "${GITHUB_ACTIONS:-}" == true && -n "${RUNNER_TEMP:-}" ]] || exit 1

version=$(node -p 'require("./package.json").version')
rpm="$PWD/src-tauri/target/release/bundle/rpm/Rune-$version-1.x86_64.rpm"
test -f "$rpm"
# Pass only the built package into the disposable Fedora system.
docker run --rm -i --mount "type=bind,src=$rpm,dst=/tmp/Rune.rpm,readonly" \
  -e "RUNE_VERSION=$version" registry.fedoraproject.org/fedora:43 bash -seu <<'FEDORA'
dnf -qy install /tmp/Rune.rpm xorg-x11-server-Xvfb dbus-daemon shadow-utils
test "$(rpm -qf /usr/bin/rune --qf '%{VERSION} %{ARCH}')" = "$RUNE_VERSION x86_64"
rpm -Vf /usr/bin/rune
useradd --create-home writer
Xvfb :93 -nolisten tcp -screen 0 1280x800x24 &
sleep 1
status=0
runuser -u writer -- env HOME=/home/writer DISPLAY=:93 LIBGL_ALWAYS_SOFTWARE=1 \
  WEBKIT_DISABLE_DMABUF_RENDERER=1 WEBKIT_DISABLE_COMPOSITING_MODE=1 \
  dbus-run-session -- timeout 12s /usr/bin/rune || status=$?
test "$status" = 124
echo "Verified Fedora DNF installation and launch of Rune $RUNE_VERSION"
FEDORA
