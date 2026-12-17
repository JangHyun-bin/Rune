# Rune 1.1.0

**Save open manuscripts before updating from v1.0.3.** Its updater can exit before recent edits reach disk. Choose the installer for your operating system from Assets.

- Rune checks the file on disk before saving. If another editor changed it, you can reload the saved version or keep your draft. Unreadable recovery files and settings are copied before replacement.
- Move tabs between panes without losing the selection or undo history. Large manuscripts respond faster to edits and cursor movement.
- Switching Git branches refreshes the workspace index and the project chapter order. Rune stops publication if a checkout conflicts with unsaved project settings.
- Publication uses the inspected manuscript and citations. Word exports honor page size and margins. Install Pandoc separately for DOCX and EPUB. HTML and PDF work without Pandoc.

macOS users should open the DMG for Apple Silicon or Intel and replace Rune in Applications. Windows installers are not Authenticode-signed. A SmartScreen “Unknown publisher” warning may appear. We test silent installation and launch separately. On Linux, use the package for your distribution or the x86-64 AppImage.

## 한국어

**v1.0.3에서 올릴 때는 먼저 원고를 저장해 주세요.** 기존 updater가 마지막 편집 내용을 저장하기 전에 종료될 수 있습니다. 아래 Assets에서 OS에 맞는 설치본을 선택해 주세요.

- 저장 직전에 원본을 대조하고, 외부에서 원고가 바뀌면 초안을 유지합니다. 읽을 수 없는 복구본과 설정은 원본을 별도로 보관합니다.
- 편집 창 사이로 tab을 옮겨도 선택 영역과 실행 취소 이력이 유지됩니다. 긴 원고를 편집하거나 커서를 옮길 때 걸리는 시간도 줄였습니다.
- Git branch를 바꾸면 workspace index와 출판할 장 순서를 다시 읽습니다. 미저장 출판 설정과 충돌하면 출력을 교체하기 전에 멈춥니다.
- 검사한 원고와 참고문헌으로 출판하고 Word에 용지 크기와 여백을 반영합니다. DOCX와 EPUB는 Pandoc 별도 설치가 필요합니다. HTML과 PDF는 Pandoc 없이 사용할 수 있습니다.

macOS에서는 Apple Silicon 또는 Intel용 DMG를 열고 응용 프로그램의 Rune을 교체하세요. Windows 설치본은 Authenticode 미서명 상태여서 SmartScreen의 "알 수 없는 게시자" 경고가 나타날 수 있습니다. 자동 설치와 실행은 별도 검증합니다. Linux에서는 배포판에 맞는 설치본이나 x86-64 AppImage를 선택하세요.
