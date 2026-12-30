# AI-Stro

[🇺🇸 English](README.md) | 🇰🇷 한국어

[![라이선스 Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-blue)](LICENSE)
![Windows 10/11](https://img.shields.io/badge/Windows-10%20%2F%2011-0078D4)
[![보안 정책](https://img.shields.io/badge/Security-Policy-475569)](SECURITY.md)

AI-Stro는 Windows의 프로젝트 작업 공간에서 여러 AI 에이전트를 조율하는 로컬 우선 데스크톱 스튜디오입니다. Head가 계획을 세우고 결과를 검토하는 동안 Body 에이전트가 작업을 병렬로 수행합니다. Claude, Codex, Gemini, Copilot, DeepSeek, Grok을 지원합니다.

## 주요 기능

- **인터랙티브 2D 오피스와 실시간 작업 트리**에서 누가 어떤 작업을 맡았는지 확인할 수 있습니다. 격리된 미리보기에서 웹페이지, PDF, 3D 에셋, Markdown을 열 수 있습니다.
- **Android 모바일·태블릿 원격 앱**은 LAN, USB, Cloudflare 터널로 데스크톱 호스트에 연결합니다. 승인·선택 카드 요청, 목표 도달, 작업 보고, 오류, Head 알림, 업데이트의 6가지 카테고리 푸시 알림을 받고, 자리 밖에서도 6자리 TOTP로 요청을 승인할 수 있습니다.
- **PC↔PC 원격 제어**는 데스크톱 간 연결을 유지하고 자동으로 재연결합니다.
- **오프라인 한국어 음성 아이디어 노트**는 모바일·태블릿에 내장된 TinyASR WASM 모델로 네트워크 없이 음성을 녹음·전사합니다.
- **딥 리서치 모드**는 1차 출처를 확인하는 5단계 절차를 따르고, 인용한 출처를 요약 카드에 표시합니다.
- **2단계 대용량 파일 백업**은 로컬 드라이브 폴더와 선택 사항인 Google Drive API 연결을 지원합니다.
- **MCP 도구함과 개발자 모드**는 고정 MCP 프리셋, 환경 변수 정제, 개발 동작에 대한 안전장치를 제공합니다.
- **한국어와 영어**를 데스크톱 UI와 설치 프로그램에서 사용할 수 있습니다.

## 버전 정책

AI-Stro는 `v1.0.0`부터 [유의적 버전(Semantic Versioning)](https://semver.org/lang/ko/) (`vMAJOR.MINOR.PATCH`) 체계를 따릅니다.

## 1분 빠른 시작

1. [**Releases**](https://github.com/hanzo-hufs/AI-Stro-Studio/releases)에서 Windows 설치판 또는 포터블 실행 파일과 같은 릴리즈의 `SHA256SUMS.txt`를 받습니다. PowerShell에서 예시 파일명을 다운로드한 파일명으로 바꾼 뒤, 해시를 `SHA256SUMS.txt`의 해당 항목과 비교합니다. 해시가 다르면 실행을 중단합니다. 초기 공개판은 서명되지 않아 Windows SmartScreen 경고가 나타날 수 있습니다. 파일을 열기 전에 배포 출처와 해시 일치 여부를 확인합니다.

   ```powershell
   Get-FileHash -LiteralPath '.\AI-Stro-downloaded.exe' -Algorithm SHA256
   ```

2. 소스에서 실행하려면 Node.js 22 및 npm이 설치된 환경에서 PowerShell을 엽니다.

   ```powershell
   git clone https://github.com/hanzo-hufs/AI-Stro-Studio.git
   cd AI-Stro-Studio\app
   npm ci
   npm run build
   npm start
   ```

3. 버그 제보는 [Issues](https://github.com/hanzo-hufs/AI-Stro-Studio/issues), 질문과 제안은 [Discussions](https://github.com/hanzo-hufs/AI-Stro-Studio/discussions)를 이용해 주세요. 비공개 취약점 제보 절차는 [보안 정책](SECURITY.md)에서, 개인정보 보호와 데이터 흐름은 [위협 모델](docs/SECURITY_THREAT_MODEL.md)에서 확인할 수 있습니다.

## 라이선스

AI-Stro에는 [Apache License 2.0](LICENSE)이 적용됩니다. 동봉 소프트웨어와 업스트림 프로젝트에 관한 정보는 [서드파티 고지](THIRD_PARTY_NOTICES.txt)에서 확인할 수 있습니다.
