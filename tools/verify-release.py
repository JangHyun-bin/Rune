"""Verify updater routes, exact payloads and Tauri signatures before promotion."""
import argparse
from base64 import b64decode
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile


def require(condition, message):
    if not condition:
        raise ValueError(message)


def updater_routes(version):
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
    return payloads, routes


def check_build_records(records, version, directory=None):
    wanted = {
        "aarch64-apple-darwin", "x86_64-apple-darwin", "x86_64-unknown-linux-gnu", "x86_64-pc-windows-msvc",
    }
    targets = set()
    hashes = {}
    for path in records.glob("*.json"):
        record = json.loads(path.read_text(encoding="utf-8"))
        require(record["version"] == version and record["commit"] == os.environ["GITHUB_SHA"], "Stale build record")
        require(record["target"] not in targets, "Duplicate build target")
        targets.add(record["target"])
        for name, digest in record["sha256"].items():
            require(name not in hashes and re.fullmatch("[0-9a-f]{64}", digest), "Invalid build record")
            hashes[name] = digest
    require(targets == wanted, "Missing or unexpected build targets")
    payloads, _ = updater_routes(version)
    expected = {f"Rune_{version}_aarch64.dmg", f"Rune_{version}_x64.dmg"}
    for name in payloads.values():
        expected.update((name, name + ".sig"))
    require(set(hashes) == expected, "Incomplete installer or signature records")
    if directory:
        for name, digest in hashes.items():
            require(hashlib.sha256((directory / name).read_bytes()).hexdigest() == digest,
                    f"Draft differs from tested build for {name}")
    print(f"Validated {len(hashes)} build records from {len(targets)} targets")


def write_index(directory, repo, version, notes):
    # Assemble once, after every platform has uploaded its signed artifacts.
    _, routes = updater_routes(version)
    index = {
        "version": version,
        "notes": notes.read_text(encoding="utf-8").strip(),
        "pub_date": datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z"),
        "platforms": {
            target: {
                "signature": (directory / (name + ".sig")).read_text(encoding="utf-8").strip(),
                "url": f"https://github.com/{repo}/releases/download/v{version}/{name}",
            } for target, name in routes.items()
        },
    }
    (directory / "latest.json").write_text(json.dumps(index, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def verify(directory, repo, tag, checksums):
    require(re.fullmatch(r"v\d+\.\d+\.\d+(?:-rc\.\d+)?", tag), "Unexpected release tag")
    version = tag[1:]
    source = Path(__file__).resolve().parents[1]
    config = json.loads((source / "src-tauri/tauri.conf.json").read_text(encoding="utf-8"))
    base = f"https://github.com/{repo}/releases"
    require(config["plugins"]["updater"]["endpoints"] == [f"{base}/latest/download/latest.json"], "Unexpected update channel")
    index = json.loads((directory / "latest.json").read_text(encoding="utf-8"))
    require(index["version"] == version, "Mismatched updater version")
    for phrase in ("Unknown publisher", "알 수 없는 게시자"):
        require(phrase in index["notes"], f"Missing Windows release warning {phrase}")

    payloads, routes = updater_routes(version)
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
    parser.add_argument("--records", type=Path)
    parser.add_argument("--records-only", action="store_true")
    parser.add_argument("--write-index", type=Path, metavar="NOTES")
    args = parser.parse_args()
    require(re.fullmatch(r"v[0-9]+\.[0-9]+\.[0-9]+(?:-rc\.[0-9]+)?", args.tag), "Unexpected release tag")
    if args.records:
        check_build_records(args.records, args.tag[1:], None if args.records_only else args.directory)
    if args.records_only:
        require(args.records and not args.write_index, "Build records required")
    else:
        if args.write_index:
            require(args.records and not args.checksums, "Build records required for index generation")
            write_index(args.directory, args.repo, args.tag[1:], args.write_index)
        verify(args.directory, args.repo, args.tag, args.checksums)
