<div align="center">

<img src="docs/hero.png" width="140" alt="Rune" />

# Rune

**The focused markdown writer for desktop.**

[![License: MIT](https://img.shields.io/badge/License-MIT-114ADB.svg)](LICENSE)
[![Release](https://img.shields.io/github/v/release/JangHyun-bin/Rune?sort=semver&color=114ADB)](https://github.com/JangHyun-bin/Rune/releases/latest)
![Platforms](https://img.shields.io/badge/platforms-Windows%20%C2%B7%20macOS%20%C2%B7%20Linux-6B717A)
![Built with Tauri + Rust](https://img.shields.io/badge/built%20with-Tauri%20%2B%20Rust-2C3138)

[**⬇ Download**](https://github.com/JangHyun-bin/Rune/releases/latest) · [Why Rune?](#why-rune) · [Build from source](#development)

English · [한국어](README.ko.md)

</div>

---

<p align="center">
  <img src="docs/rune-demo.gif" width="80%" alt="Rune — formatting as you type" />
</p>

<!-- Screenshots: capture light & dark via `npm run tauri dev`, save to docs/screenshots/{light,dark}.png, then uncomment.
<p align="center">
  <img src="docs/screenshots/light.png" width="48%" alt="Rune — light" />
  <img src="docs/screenshots/dark.png" width="48%" alt="Rune — dark" />
</p>
-->

## What is Rune?

Rune is a cross-platform markdown writer that formats **as you type** — code, Mermaid diagrams, math, and tables turn live while the page stays calm. It's built in Rust ([Tauri 2](https://tauri.app)) for native speed and a small footprint, with **first-class Korean / CJK** typography.

## Features

- ✍️ **Inline live preview** — formatting applies as you type; only the cursor's line shows raw markdown
- 🎨 **Code highlighting · Mermaid · KaTeX math · GFM tables** — rich blocks render in place
- 🖼️ **Images** — paste or drop; saved beside your doc in `assets/` and shown inline
- 🗂️ **Workspace** — open a folder, browse the file tree, debounced autosave
- 🧩 **Multi-tab** — Chrome-like tabs; each keeps its own content, cursor, and undo history
- 🪟 **Dockable views** — use the menu to move a view to its own window and dock it again. Native pointer dragging between windows is a preview enabled at build time with `VITE_NATIVE_DOCKING=1`.
- ⌘ **Command palette** (Ctrl/Cmd-K) **· full-text search · external-change watch**
- 📤 **Export** — HTML with local images, PDF via Print, plus DOCX/EPUB with an installed [Pandoc](https://pandoc.org/)
- 🌐 **Four languages** — English · 한국어 · 日本語 · 简体中文
- 🌗 **Light & dark** — a calm, minimal theme
- ⚡ **Fast & small** — Rust core, native webview

## Saving, moving tabs and publishing

**Save all open manuscripts before upgrading from v1.0.3.** The older updater can quit before recent edits reach disk. See the [v1.1.0 release notes](RELEASE_NOTES.md) and [rollback instructions](docs/qa/v1.1.0.md#rollback).

- **Saving** compares the file with the version the tab last read or saved. If another editor or pane changed it, choose **Load disk version** to use the disk copy or **Save my version** to replace the version Rune detected. Save As keeps your draft in a different file.
- **Recovery** keeps unreadable or unsupported snapshots in a separate file and reports its location. A draft that conflicts with the file on disk reopens as an untitled document. Save it separately to keep both versions.
- **Moving tabs** preserves edits, selection and undo history. Drag a file tab to another pane to move it, or to an edge to split. Moving the only tab to its own edge leaves a blank tab in the original pane. Hold Ctrl or Cmd at release to copy. Escape cancels the drag.
- **Project** checks the current drafts in every pane, including inactive tabs. Preview and Publish each check the project and use the same text and bibliography that passed that check. Conflicting drafts block publication. Check again after resolving them.
- **Citations** use the built-in author and year format by default. For CSL, choose an independent style file and BibTeX sources inside the workspace. Setting only a citation locale selects bundled APA. Rune formats the project offline with Hayagriva. Use bracketed citations such as `[@han2025, p. 42]` or `[@lee2024; @han2025]`. A year-only citation such as `[-@han2025]` cannot include a page locator in CSL mode.
- **HTML** uses a valid front matter `lang` when available and falls back to the UI language. Keep the adjacent `<name>.assets/` directory with the HTML when sharing local images. Remote images still require a network connection. A single document can copy images from its workspace, or from its own directory and subdirectories when opened separately. Ordinary document links still point to their original files.

## Download

Get the latest installer for your OS from the [**Releases**](https://github.com/JangHyun-bin/Rune/releases/latest) page:

| OS | Download |
|----|----------|
| **macOS** · Apple Silicon | [`Rune_1.1.0_aarch64.dmg`](https://github.com/JangHyun-bin/Rune/releases/download/v1.1.0/Rune_1.1.0_aarch64.dmg) |
| **macOS** · Intel | [`Rune_1.1.0_x64.dmg`](https://github.com/JangHyun-bin/Rune/releases/download/v1.1.0/Rune_1.1.0_x64.dmg) |
| **Windows** | [`.msi`](https://github.com/JangHyun-bin/Rune/releases/download/v1.1.0/Rune_1.1.0_x64_en-US.msi) · [`.exe`](https://github.com/JangHyun-bin/Rune/releases/download/v1.1.0/Rune_1.1.0_x64-setup.exe) |
| **Linux** | [`.deb`](https://github.com/JangHyun-bin/Rune/releases/download/v1.1.0/Rune_1.1.0_amd64.deb) · [`.rpm`](https://github.com/JangHyun-bin/Rune/releases/download/v1.1.0/Rune-1.1.0-1.x86_64.rpm) · [`.AppImage`](https://github.com/JangHyun-bin/Rune/releases/download/v1.1.0/Rune_1.1.0_amd64.AppImage) |

- **macOS** — CI signs, notarizes, staples, and verifies the app inside each DMG. Copy Rune to Applications from the image for your processor.
- **Windows** — installers lack an Authenticode signature and may trigger a SmartScreen “Unknown publisher” warning. Automatic updates use a separate signature.
- **Publishing** — HTML and PDF work out of the box. Install Pandoc for Word and EPUB. Check installer hashes against [SHA256SUMS.txt](https://github.com/JangHyun-bin/Rune/releases/download/v1.1.0/SHA256SUMS.txt).

## Why Rune?

A calm, precise canvas for thinking and writing. Four principles guide it:

- **Focused** — one thing, done well; nothing between you and the words.
- **Quiet** — the interface recedes so the text leads.
- **Precise** — atomic saves and accurate rendering you can trust.
- **Structured** — structure creates freedom.

## Built with

[Tauri 2](https://tauri.app) (Rust core) · [CodeMirror 6](https://codemirror.net) · TypeScript · [Vite](https://vite.dev). Design system: [`docs/design.md`](docs/design.md).

## Development

Use Node.js 24 and stable Rust with the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/).

```bash
npm ci
npm run tauri dev
npm test
cargo test --locked --manifest-path src-tauri/Cargo.toml
npm run tauri -- build --no-bundle -- --locked
```

The [v1.1.0 QA guide](docs/qa/v1.1.0.md) covers recovery, publication, editing performance, installers, and updates. Routine desktop tests run on GitHub-hosted machines. The package check uses a temporary signing key to test installation and updates without publishing packages.

[CI](.github/workflows/ci.yml) on Windows and macOS and [desktop QA](.github/workflows/desktop-qa.yml) on Linux use the native OS pointer to tear off Outline, dock it after Search in the Panel, and check that the layout and unsaved draft survive two restarts. Linux uses an isolated Xorg desktop with Xfce. Editor tab moves have separate tests.

Run the [release workflow](.github/workflows/release.yml) manually on main for a signed rehearsal with notarization and install checks. A `v*` tag also stages a draft on GitHub, verifies packages, signatures, updater URLs, checksums and the source commit, then publishes it.

## Roadmap

- Performance & bundle code-splitting
- IME / CJK input refinements
- Plugin system (exploring)
- More export targets

## Contributing

Issues and PRs are welcome. Clone, run `npm install`, then `npm run tauri dev` to get started (see [Development](#development)). Translation help is especially appreciated — UI strings live in [`src/i18n/i18n.ts`](src/i18n/i18n.ts).

## Internationalization

The UI ships in **English · 한국어 · 日本語 · 简体中文**, switchable in Settings (⚙) and auto-detected from your OS.

## License

[MIT](LICENSE) © 2026 Hyunbin Jang
