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
- 🪟 **도킹 가능한 뷰(v1.0.1 프리뷰)** — 남은 Linux 데스크톱 릴리스 게이트가 통과할 때까지 네이티브 tear-off와 정확 위치 re-dock은 `VITE_NATIVE_DOCKING=1` 뒤에 유지; 메뉴 동작은 보조 수단으로 제공
- ⌘ **커맨드 팔레트** (Ctrl/Cmd-K) **· 전문 검색 · 외부 변경 감시**
- 📤 **내보내기** — 그림을 함께 저장하는 HTML, 인쇄를 통한 PDF, 설치된 [Pandoc](https://pandoc.org/)을 이용한 DOCX/EPUB
- 🌐 **4개 언어** — English · 한국어 · 日本語 · 简体中文
- 🌗 **라이트 & 다크** — 차분한 미니멀 테마
- ⚡ **빠르고 가벼움** — Rust 코어, 네이티브 웹뷰

## 저장과 tab 이동, 출판

현재 source는 v1.1.0 후보. 아래 다운로드 link는 공개된 v1.0.3 설치본을 가리킴.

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
| **macOS** · Apple Silicon | [`Rune_1.0.3_aarch64.dmg`](https://github.com/JangHyun-bin/Rune/releases/download/v1.0.3/Rune_1.0.3_aarch64.dmg) |
| **macOS** · Intel | [`Rune_1.0.3_x64.dmg`](https://github.com/JangHyun-bin/Rune/releases/download/v1.0.3/Rune_1.0.3_x64.dmg) |
| **Windows** | [`.msi`](https://github.com/JangHyun-bin/Rune/releases/download/v1.0.3/Rune_1.0.3_x64_en-US.msi) · [`.exe`](https://github.com/JangHyun-bin/Rune/releases/download/v1.0.3/Rune_1.0.3_x64-setup.exe) |
| **Linux** | [`.deb`](https://github.com/JangHyun-bin/Rune/releases/download/v1.0.3/Rune_1.0.3_amd64.deb) · [`.rpm`](https://github.com/JangHyun-bin/Rune/releases/download/v1.0.3/Rune-1.0.3-1.x86_64.rpm) · [`.AppImage`](https://github.com/JangHyun-bin/Rune/releases/download/v1.0.3/Rune_1.0.3_amd64.AppImage) |

> **macOS:** CI에서 Apple Silicon·Intel DMG를 서명·공증·스테이플링하고 설치 검증까지 수행합니다.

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

실제 app의 저장·복구와 출판 검증, 대용량 원고 benchmark, OS별 설치본 확인 절차는 [v1.1.0 QA](docs/qa/v1.1.0.md) 참고. `package-check`는 release credential 없이 설치와 실행만 확인.

`npm run test:e2e:workbench`는 실제 OS pointer로 Workbench View를 분리하고 지정된 위치에 돌려놓은 뒤, 미저장 원고와 배치가 두 번의 재시작 후에도 유지되는지 확인. Windows·macOS는 hosted runner에서 전체 동작 검증. Linux는 Xvfb/Openbox와 `tauri-driver`가 입력 영역과 창을 따로 옮겨 실제 desktop에서 창 사이 이동을 추가로 확인해야 함. 편집기 tab 이동은 별도 검증.

`v*` tag를 push하면 [release workflow](.github/workflows/release.yml)가 Windows·macOS·Linux 설치본을 생성하고 배포.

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
