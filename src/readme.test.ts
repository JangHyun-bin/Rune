import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";

const at = (p: string) => new URL("../" + p, import.meta.url);
const readme = readFileSync(at("README.md"), "utf8");
const koreanReadme = readFileSync(at("README.ko.md"), "utf8");
const releaseWorkflow = readFileSync(at(".github/workflows/release.yml"), "utf8");
const releaseNotes = readFileSync(at("RELEASE_NOTES.md"), "utf8");
const projectVersion: string = JSON.parse(readFileSync(at("package.json"), "utf8")).version;

describe("README", () => {
  it("keeps the core product sections", () => {
    for (const h of ["## What is Rune?", "## Features", "## Download", "## Why Rune?", "## Development", "## License"]) {
      expect(readme).toContain(h);
    }
  });
  it("links all current stable release downloads in both READMEs", () => {
    const stableMatch = readme.match(/Rune_([^\s)_]+)_aarch64\.dmg/);
    expect(stableMatch).not.toBeNull();
    const version = projectVersion.includes("-") ? stableMatch![1] : projectVersion;
    if (projectVersion.includes("-")) expect(version).not.toContain("-");
    const releaseUrl = `https://github.com/JangHyun-bin/Rune/releases/download/v${version}/`;
    const assets = [
      `Rune_${version}_aarch64.dmg`,
      `Rune_${version}_x64.dmg`,
      `Rune_${version}_x64_en-US.msi`,
      `Rune_${version}_x64-setup.exe`,
      `Rune_${version}_amd64.deb`,
      `Rune-${version}-1.x86_64.rpm`,
      `Rune_${version}_amd64.AppImage`,
    ];
    for (const document of [readme, koreanReadme]) {
      for (const asset of assets) {
        expect(document).toContain(asset);
        expect(document).toContain(`${releaseUrl}${asset}`);
      }
    }
    expect(readme).toContain("signs, notarizes, staples, and verifies");
  });
  it("uses the same Korean and English release instructions for the installer and updater", () => {
    expect(releaseWorkflow).toContain("--notes-file RELEASE_NOTES.md");
    expect(releaseWorkflow).toContain("--write-index RELEASE_NOTES.md");
    expect(releaseNotes).toContain("Save open manuscripts before updating from v1.0.3.");
    expect(releaseNotes).toContain("Unknown publisher");
    expect(releaseNotes).toContain("v1.0.3에서 올릴 때는 먼저 원고를 저장해 주세요.");
    expect(releaseNotes).toContain("OS에 맞는 설치본을 선택해 주세요.");
    expect(releaseNotes).toContain("Windows 설치본은 Authenticode 미서명");
    expect(releaseNotes).toContain('"알 수 없는 게시자" 경고가 나타날 수 있습니다.');
    expect(releaseNotes).toContain("자동 설치와 실행은 별도 검증합니다.");
  });
  it("references the Korean mirror and the hero image", () => {
    expect(readme).toContain("README.ko.md");
    expect(readme).toContain("docs/hero.png");
  });
  it("ships LICENSE and the Korean mirror files", () => {
    expect(existsSync(at("LICENSE"))).toBe(true);
    expect(existsSync(at("README.ko.md"))).toBe(true);
  });
});
