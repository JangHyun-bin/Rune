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
- 🪟 **Dockable Views (v1.0.1 preview)** — native tear-off and exact-target re-docking are behind `VITE_NATIVE_DOCKING=1` until the remaining Linux desktop release gate passes; menu actions remain available as fallbacks
- ⌘ **Command palette** (Ctrl/Cmd-K) **· full-text search · external-change watch**
- 📤 **Export** — HTML with local images, PDF via Print, plus DOCX/EPUB with an installed [Pandoc](https://pandoc.org/)
- 🌐 **Four languages** — English · 한국어 · 日本語 · 简体中文
- 🌗 **Light & dark** — a calm, minimal theme
- ⚡ **Fast & small** — Rust core, native webview

## Saving, moving tabs and publishing

The current source is a candidate for v1.1.0. The download links below point to the published v1.0.3 installers.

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
| **macOS** · Apple Silicon | [`Rune_1.0.3_aarch64.dmg`](https://github.com/JangHyun-bin/Rune/releases/download/v1.0.3/Rune_1.0.3_aarch64.dmg) |
| **macOS** · Intel | [`Rune_1.0.3_x64.dmg`](https://github.com/JangHyun-bin/Rune/releases/download/v1.0.3/Rune_1.0.3_x64.dmg) |
| **Windows** | [`.msi`](https://github.com/JangHyun-bin/Rune/releases/download/v1.0.3/Rune_1.0.3_x64_en-US.msi) · [`.exe`](https://github.com/JangHyun-bin/Rune/releases/download/v1.0.3/Rune_1.0.3_x64-setup.exe) |
| **Linux** | [`.deb`](https://github.com/JangHyun-bin/Rune/releases/download/v1.0.3/Rune_1.0.3_amd64.deb) · [`.rpm`](https://github.com/JangHyun-bin/Rune/releases/download/v1.0.3/Rune-1.0.3-1.x86_64.rpm) · [`.AppImage`](https://github.com/JangHyun-bin/Rune/releases/download/v1.0.3/Rune_1.0.3_amd64.AppImage) |

> **macOS:** CI signs, notarizes, staples, and verifies both Apple Silicon and Intel DMGs.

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

The [v1.1.0 QA guide](docs/qa/v1.1.0.md) covers native editor and publication tests, large-document benchmarks, and installer verification. The package check runs without release credentials and never publishes installers.

Native View docking is release-gated separately from browser-scripted tests. `npm run test:e2e:workbench` performs real operating-system pointer input, verifies the requested persisted destination, preserves a dirty editor, and checks the result after two application restarts. Hosted Windows and macOS pass this gate; hosted Linux verifies the native pointer boundary, while complete cross-window evidence still requires a normal Linux desktop because Xvfb/Openbox and `tauri-driver` reparent the input surface separately. Docking moves Workbench Views only; editor tabs and document bodies are not transferred through the docking protocol.

Pushing a `v*` tag triggers GitHub Actions to build Windows/macOS/Linux installers and publish a release ([`.github/workflows/release.yml`](.github/workflows/release.yml)).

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
