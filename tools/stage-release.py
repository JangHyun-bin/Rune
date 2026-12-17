"""Copy only signed-release products into an empty directory and record their exact bytes."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil


def products(target, version):
    bundle = Path("src-tauri/target")
    if target.endswith("-apple-darwin"):
        bundle /= target
    bundle /= "release/bundle"
    if target in ("aarch64-apple-darwin", "x86_64-apple-darwin"):
        arch = "aarch64" if target.startswith("aarch64-") else "x64"
        dmg = f"Rune_{version}_{arch}.dmg"
        yield bundle / "dmg" / dmg, dmg
        pairs = [(bundle / "macos/Rune.app.tar.gz", f"Rune_{arch}.app.tar.gz")]
    elif target == "x86_64-pc-windows-msvc":
        pairs = [(bundle / kind / name, name) for kind, name in [
            ("nsis", f"Rune_{version}_x64-setup.exe"), ("msi", f"Rune_{version}_x64_en-US.msi")]]
    elif target == "x86_64-unknown-linux-gnu":
        pairs = [(bundle / kind / name, name) for kind, name in [
            ("deb", f"Rune_{version}_amd64.deb"), ("rpm", f"Rune-{version}-1.x86_64.rpm"),
            ("appimage", f"Rune_{version}_amd64.AppImage")]]
    else:
        raise ValueError(f"Unsupported release target {target}")
    for source, name in pairs:
        yield source, name
        yield Path(str(source) + ".sig"), name + ".sig"


def stage(target, directory, record):
    version = json.loads(Path("package.json").read_text(encoding="utf-8"))["version"]
    directory.mkdir(parents=True)
    hashes = {}
    for source, name in products(target, version):
        if not source.is_file() or source.is_symlink() or source.stat().st_size == 0:
            raise ValueError(f"Missing or invalid build product {source}")
        digest = hashlib.sha256(source.read_bytes()).hexdigest()
        dest = directory / name
        shutil.copyfile(source, dest)
        if hashlib.sha256(dest.read_bytes()).hexdigest() != digest:
            raise ValueError(f"Staged file differs from tested package {name}")
        hashes[name] = digest
        print(digest, name)
    record.write_text(json.dumps({
        "target": target, "version": version, "commit": os.environ["GITHUB_SHA"], "sha256": hashes,
    }, sort_keys=True) + "\n", encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("target")
    parser.add_argument("directory", type=Path)
    parser.add_argument("record", type=Path)
    args = parser.parse_args()
    stage(args.target, args.directory, args.record)
