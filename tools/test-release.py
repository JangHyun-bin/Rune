"""Exercise packaging and promotion with local files and an ephemeral signing key."""
from base64 import b64encode
import hashlib
import json
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory

TOOLS = Path(__file__).resolve().parent
REPO = "owner/Rune"
VERSION = "1.1.0"
TARGETS = ("aarch64-apple-darwin", "x86_64-apple-darwin", "x86_64-pc-windows-msvc", "x86_64-unknown-linux-gnu")


def exercise():
    os.environ["GITHUB_SHA"] = "a" * 40
    subprocess.run(["minisign", "-G", "-W", "-p", "test.pub", "-s", "test.key"], check=True, stdout=subprocess.DEVNULL)
    Path("package.json").write_text(json.dumps({"version": VERSION}))
    Path("src-tauri").mkdir()
    Path("src-tauri/tauri.conf.json").write_text(json.dumps({"plugins": {"updater": {
        "pubkey": b64encode(Path("test.pub").read_bytes()).decode(),
        "endpoints": [f"https://github.com/{REPO}/releases/latest/download/latest.json"],
    }}}))
    Path("tools").mkdir()
    shutil.copyfile(TOOLS / "verify-release.py", "tools/verify-release.py")
    records, draft = Path("records"), Path("draft")
    records.mkdir()
    draft.mkdir()
    staging = runpy.run_path(str(TOOLS / "stage-release.py"))
    for target in TARGETS:
        for source, name in staging["products"](target, VERSION):
            source.parent.mkdir(parents=True, exist_ok=True)
            if name.endswith(".sig"):
                subprocess.run(["minisign", "-S", "-s", "test.key", "-m", source.with_suffix(""), "-x", source],
                               check=True, stdout=subprocess.DEVNULL)
                source.write_bytes(b64encode(source.read_bytes()))
            else:
                source.write_bytes(name.encode())
        stage = Path(target)
        staging["stage"](target, stage, records / (target + ".json"))
        for file in stage.iterdir():
            file.rename(draft / file.name)
    check = [sys.executable, "tools/verify-release.py", draft, REPO, "v" + VERSION]
    subprocess.run(check + ["--records", records, "--records-only"], check=True)
    subprocess.run(check + ["--records", records, "--write-index", TOOLS.parent / "RELEASE_NOTES.md"], check=True)
    (draft / "SHA256SUMS.txt").write_text("".join(
        hashlib.sha256(file.read_bytes()).hexdigest() + "  " + file.name + "\n" for file in sorted(draft.iterdir())))
    subprocess.run(check + ["--records", records, "--checksums"], check=True)

    def rejected(why, *extra):
        result = subprocess.run(check + list(extra), text=True, capture_output=True)
        if result.returncode == 0 or why not in result.stderr:
            raise AssertionError(f"Expected verification failure for {why!r}, got {result.stderr[-600:]}")

    os.environ["GITHUB_SHA"] = "b" * 40
    rejected("Stale build record", "--records", records)
    os.environ["GITHUB_SHA"] = "a" * 40
    index = draft / "latest.json"
    saved = index.read_bytes()
    data = json.loads(saved)
    data["platforms"]["windows-x86_64"]["url"] = data["platforms"]["windows-x86_64-msi"]["url"]
    index.write_text(json.dumps(data))
    rejected("Wrong payload URL")
    index.write_bytes(saved)
    for name in ["Rune_1.1.0_x64.dmg", "Rune_1.1.0_aarch64.dmg", "Rune_1.1.0_amd64.AppImage"]:
        file = draft / name
        original = file.read_bytes()
        file.write_bytes(original[:-1])
        rejected("Draft differs from tested build", "--records", records)
        if name.endswith(".AppImage"):
            rejected("CalledProcessError")
        file.write_bytes(original)
    (draft / "SHA256SUMS.txt").write_text("stale")
    rejected("Incomplete or incorrect SHA-256 manifest", "--checksums")
    (draft / "unexpected").touch()
    rejected("Missing or unexpected assets")
    next(records.iterdir()).unlink()
    rejected("Missing or unexpected build targets", "--records", records)
    print("Verified rejection of stale builds, wrong routes, tampering, invalid checksums and missing targets")


if __name__ == "__main__":
    with TemporaryDirectory() as work:
        original = Path.cwd()
        try:
            os.chdir(work)
            exercise()
        finally:
            os.chdir(original)
