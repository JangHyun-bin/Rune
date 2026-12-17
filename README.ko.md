<div align="center">

<img src="docs/hero.png" width="140" alt="Rune" />

# Rune

**집중을 위한 데스크톱 마크다운 라이터.**

[![License: MIT](https://img.shields.io/badge/License-MIT-114ADB.svg)](LICENSE)
[![Release](https://img.shields.io/github/v/release/JangHyun-bin/Rune?sort=semver&color=114ADB)](https://github.com/JangHyun-bin/Rune/releases/latest)
![Platforms](https://img.shields.io/badge/platforms-Windows%20%C2%B7%20macOS%20%C2%B7%20Linux-6B717A)
![Built with Tauri + Rust](https://img.shields.io/badge/built%20with-Tauri%20%2B%20Rust-2C3138)

[**⬇ 다운로드**](https://github.com/JangHyun-bin/Rune/releases/latest) · [왜 Rune?](#왜-rune) · [소스 빌드](#개발)

[English](README.md) · 한국어

</div>

---

<p align="center">
  <img src="docs/rune-demo.gif" width="80%" alt="Rune — 입력하는 즉시 서식 적용" />
</p>

<!-- 스크린샷: `npm run tauri dev`로 라이트/다크를 캡처해 docs/screenshots/{light,dark}.png 에 넣고 주석을 해제하세요.
<p align="center">
  <img src="docs/screenshots/light.png" width="48%" alt="Rune — 라이트" />
  <img src="docs/screenshots/dark.png" width="48%" alt="Rune — 다크" />
</p>
-->

## Rune이란?

Rune은 **입력하는 즉시** 서식이 적용되는 크로스플랫폼 마크다운 라이터입니다 — 코드·Mermaid·수식·표가 그 자리에서 살아나고, 화면은 차분하게 유지됩니다. Rust([Tauri 2](https://tauri.app)) 코어로 네이티브 속도와 작은 용량을 갖췄고, **한국어/CJK 타이포그래피를 1급으로** 다룹니다.

## 기능

- ✍️ **인라인 라이브 프리뷰** — 입력 즉시 서식 적용, 커서가 있는 줄만 원본 노출
- 🎨 **코드 하이라이팅 · Mermaid · KaTeX 수식 · GFM 표** — 리치 블록을 그 자리에서 렌더
- 🖼️ **이미지** — 붙여넣기/드롭 → 문서 옆 `assets/`에 저장 → 인라인 표시
- 🗂️ **워크스페이스** — 폴더 열기 + 파일 트리 + 디바운스 자동저장
- 🧩 **멀티탭** — 크롬 같은 탭; 탭별 내용·커서·undo 기록 보존
- 🪟 **Workbench View 분리** — 메뉴에서 별도 창으로 열고 다시 배치 가능. OS pointer로 창 사이를 이동하는 기능은 `VITE_NATIVE_DOCKING=1`로 build할 때만 활성화.
- ⌘ **커맨드 팔레트** (Ctrl/Cmd-K) **· 전문 검색 · 외부 변경 감시**
- 📤 **내보내기** — 그림을 함께 저장하는 HTML, 인쇄를 통한 PDF, 설치된 [Pandoc](https://pandoc.org/)을 이용한 DOCX/EPUB
- 🌐 **4개 언어** — English · 한국어 · 日本語 · 简体中文
- 🌗 **라이트 & 다크** — 차분한 미니멀 테마
- ⚡ **빠르고 가벼움** — Rust 코어, 네이티브 웹뷰

## 저장과 tab 이동, 출판

**v1.0.3에서 올리기 전에 모든 원고 저장 필요.** 이전 updater가 마지막 편집 내용을 쓰기 전에 종료될 수 있음. [v1.1.0 변경 내용](RELEASE_NOTES.md)과 [이전 버전으로 돌아가는 방법](docs/qa/v1.1.0.md#rollback) 참고.

- **저장** 시 각 tab이 마지막으로 읽거나 저장한 원문과 disk의 본문을 대조. 다른 편집기나 pane이 먼저 저장했다면 다시 읽기 또는 내 편집본 저장을 선택. 양쪽을 보존하려면 다른 이름으로 저장.
- **복구** 시 해석할 수 없는 snapshot은 별도 file로 보존하고 위치를 표시. disk의 원문과 충돌하는 초안은 제목 없는 문서로 복구. 두 원고를 모두 남기려면 다른 이름으로 저장.
- **tab 이동** 시 본문·선택 영역·undo 기록 유지. 다른 pane에 놓으면 이동하고 가장자리에 놓으면 분할. 유일한 tab을 같은 pane의 가장자리에 놓으면 원래 자리에는 빈 문서를 남김. 놓을 때 Ctrl 또는 Cmd를 누르면 복제, Escape를 누르면 취소.
- **Project** 검사에는 모든 pane의 비활성 tab과 미저장 원고까지 포함. 미리보기와 출판은 각각 검사한 시점의 본문과 참고문헌을 사용. 같은 원고의 초안이 서로 다르면 충돌 해결 후 재검사 필요.
- **인용**은 기본으로 저자와 연도를 표시. 독립 CSL style과 BibTeX 문헌을 workspace 안에서 지정하면 Hayagriva로 전체 원고의 인용과 참고문헌을 일괄 처리. 인용 locale만 지정하면 내장 APA 적용. `[@han2025, p. 42]` 또는 `[@lee2024; @han2025]` 형식을 지원하며, CSL 적용 시 연도만 표시하는 `[-@han2025]`와 페이지 지정은 함께 사용할 수 없음.
- **HTML** 언어는 front matter의 유효한 `lang`을 우선하고, 없으면 UI 언어를 사용. 그림이 있으면 HTML 옆의 `<name>.assets/` folder도 함께 전달해야 함. 외부 URL의 그림은 연결이 필요함. 단일 문서는 workspace 안의 그림을 복사하며, 별도로 연 문서는 원고가 있는 folder와 하위 folder의 그림을 복사. 일반 문서 link는 원본 위치를 계속 가리킴.

## 다운로드

[**Releases**](https://github.com/JangHyun-bin/Rune/releases/latest) 페이지에서 OS에 맞는 최신 설치본을 받으세요:

| OS | 다운로드 |
|----|----------|
| **macOS** · Apple Silicon | [`Rune_1.1.0_aarch64.dmg`](https://github.com/JangHyun-bin/Rune/releases/download/v1.1.0/Rune_1.1.0_aarch64.dmg) |
| **macOS** · Intel | [`Rune_1.1.0_x64.dmg`](https://github.com/JangHyun-bin/Rune/releases/download/v1.1.0/Rune_1.1.0_x64.dmg) |
| **Windows** | [`.msi`](https://github.com/JangHyun-bin/Rune/releases/download/v1.1.0/Rune_1.1.0_x64_en-US.msi) · [`.exe`](https://github.com/JangHyun-bin/Rune/releases/download/v1.1.0/Rune_1.1.0_x64-setup.exe) |
| **Linux** | [`.deb`](https://github.com/JangHyun-bin/Rune/releases/download/v1.1.0/Rune_1.1.0_amd64.deb) · [`.rpm`](https://github.com/JangHyun-bin/Rune/releases/download/v1.1.0/Rune-1.1.0-1.x86_64.rpm) · [`.AppImage`](https://github.com/JangHyun-bin/Rune/releases/download/v1.1.0/Rune_1.1.0_amd64.AppImage) |

- **macOS**는 Apple Silicon과 Intel용 DMG 안의 app에 Developer ID 서명과 notarization을 적용하고 ticket 부착 및 Gatekeeper 실행 허용 여부를 확인. 설치 시 해당 DMG에서 Rune을 응용 프로그램으로 복사.
- **Windows** 설치본은 Authenticode 미서명. SmartScreen에서 “알 수 없는 게시자” 경고가 나타날 수 있음. 자동 update에는 별도 서명 사용.
- **출판** 시 HTML·PDF는 기본 지원. Word·EPUB는 Pandoc 별도 설치 필요. [SHA256SUMS.txt](https://github.com/JangHyun-bin/Rune/releases/download/v1.1.0/SHA256SUMS.txt)로 설치본 확인 가능.

## 왜 Rune?

사고와 글쓰기를 위한 차분하고 정밀한 캔버스. 네 가지 원칙을 따릅니다:

- **Focused** — 한 가지를 제대로; 글과 나 사이에 군더더기 없음.
- **Quiet** — 인터페이스는 물러나고 글이 주인공.
- **Precise** — 믿을 수 있는 원자적 저장과 정확한 렌더링.
- **Structured** — 구조가 자유를 만든다.

## 기술 스택

[Tauri 2](https://tauri.app) (Rust 코어) · [CodeMirror 6](https://codemirror.net) · TypeScript · [Vite](https://vite.dev). 디자인 시스템: [`docs/design.md`](docs/design.md).

## 개발

Node.js 24, Rust stable과 [Tauri 개발 환경](https://v2.tauri.app/start/prerequisites/) 필요.

```bash
npm ci
npm run tauri dev
npm test
cargo test --locked --manifest-path src-tauri/Cargo.toml
npm run tauri -- build --no-bundle -- --locked
```

[v1.1.0 QA](docs/qa/v1.1.0.md)에서 저장·복구, 출판, 대용량 편집, 설치·update 검증 범위 확인 가능. 일상 QA는 원격 GitHub Actions에서 실행. `package-check`는 임시 key로 update를 시험하고 설치본을 공개하지 않음.

Windows·macOS는 [CI](.github/workflows/ci.yml), Linux는 Xorg와 Xfce를 사용하는 [desktop QA](.github/workflows/desktop-qa.yml)에서 OS pointer로 창 분리와 복귀 검증. Outline이 Panel의 Search 뒤에 놓이고 미저장 원고가 두 번의 재시작 뒤에도 유지되는지 확인. 편집기 tab 이동은 별도 검증.

[release workflow](.github/workflows/release.yml)를 main에서 수동 실행하면 서명·notarization과 설치를 검증. `v*` tag를 push하면 추가로 GitHub draft에서 설치본·서명·updater 경로·SHA-256과 source commit을 대조한 뒤 공개.

## 로드맵

- 성능 · 번들 코드 스플리팅
- IME / CJK 입력 보정
- 플러그인 시스템 (검토 중)
- 내보내기 형식 확장

## 기여

이슈·PR 환영합니다. 클론 후 `npm install` → `npm run tauri dev`로 시작하세요 ([개발](#개발) 참고). 번역 기여는 특히 환영해요 — UI 문자열은 [`src/i18n/i18n.ts`](src/i18n/i18n.ts)에 있습니다.

## 다국어

UI는 **English · 한국어 · 日本語 · 简体中文**로 제공되며, 설정(⚙)에서 전환하거나 OS 언어로 자동 감지됩니다.

## 라이선스

[MIT](LICENSE) © 2026 Hyunbin Jang
