"""Verify updater routes, exact payloads and Tauri signatures before promotion."""
import argparse
from base64 import b64decode
import hashlib
import json
from pathlib import Path
import re
import subprocess
import tempfile


def require(condition, message):
    if not condition:
        raise ValueError(message)


def verify(directory, repo, tag, checksums):
    require(re.fullmatch(r"v\d+\.\d+\.\d+(?:-rc\.\d+)?", tag), "Unexpected release tag")
    version = tag[1:]
    source = Path(__file__).resolve().parents[1]
    config = json.loads((source / "src-tauri/tauri.conf.json").read_text())
    base = f"https://github.com/{repo}/releases"
    require(config["plugins"]["updater"]["endpoints"] == [f"{base}/latest/download/latest.json"], "Unexpected update channel")
    index = json.loads((directory / "latest.json").read_text())
    require(index["version"] == version, "Mismatched updater version")
    for phrase in ("Unknown publisher", "알 수 없는 게시자"):
        require(phrase in index["notes"], f"Missing Windows release warning {phrase}")

    payloads = {
        "darwin-aarch64-app": "Rune_aarch64.app.tar.gz",
        "darwin-x86_64-app": "Rune_x64.app.tar.gz",
        "windows-x86_64-nsis": f"Rune_{version}_x64-setup.exe",
        "windows-x86_64-msi": f"Rune_{version}_x64_en-US.msi",
        "linux-x86_64-appimage": f"Rune_{version}_amd64.AppImage",
        "linux-x86_64-deb": f"Rune_{version}_amd64.deb",
        "linux-x86_64-rpm": f"Rune-{version}-1.x86_64.rpm",
    }
    routes = dict(payloads)
    for preferred in ("darwin-aarch64-app", "darwin-x86_64-app", "windows-x86_64-nsis", "linux-x86_64-appimage"):
        routes[preferred.rsplit("-", 1)[0]] = payloads[preferred]
    require(set(index["platforms"]) == set(routes), "Missing or unexpected updater platforms")
    expected = {"latest.json", f"Rune_{version}_aarch64.dmg", f"Rune_{version}_x64.dmg"}
    for name in payloads.values():
        expected.update((name, name + ".sig"))
    actual = {f.name for f in directory.iterdir()} - {"SHA256SUMS.txt"}
    require(actual == expected, f"Missing or unexpected assets: {sorted(actual ^ expected)}")
    for name in expected:
        file = directory / name
        require(file.is_file() and not file.is_symlink() and file.stat().st_size > 0, f"Missing or empty {name}")
    for platform, name in routes.items():
        entry = index["platforms"][platform]
        require(entry["url"] == f"{base}/download/{tag}/{name}", f"Wrong payload URL for {platform}")
        require(entry["signature"] == (directory / (name + ".sig")).read_text().strip(), f"Wrong signature for {platform}")

    with tempfile.TemporaryDirectory() as work:
        key = Path(work) / "rune.pub"
        sig = Path(work) / "rune.minisig"
        key.write_bytes(b64decode(config["plugins"]["updater"]["pubkey"].strip(), validate=True))
        for name in payloads.values():
            sig.write_bytes(b64decode((directory / (name + ".sig")).read_text().strip(), validate=True))
            subprocess.run(["minisign", "-V", "-q", "-p", key, "-x", sig, "-m", directory / name], check=True)
    if checksums:
        recorded = (directory / "SHA256SUMS.txt").read_text().splitlines()
        lines = [hashlib.sha256((directory / name).read_bytes()).hexdigest() + "  " + name for name in expected]
        require(sorted(recorded) == sorted(lines), "Incomplete or incorrect SHA-256 manifest")
    print(f"Verified {tag}: {len(expected)} assets, {len(routes)} updater routes and {len(payloads)} signatures")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("directory", type=Path)
    parser.add_argument("repo")
    parser.add_argument("tag")
    parser.add_argument("--checksums", action="store_true")
    args = parser.parse_args()
    verify(args.directory, args.repo, args.tag, args.checksums)
