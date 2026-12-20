# AI-Stro

🇺🇸 English | [🇰🇷 한국어](README_KO.md)

[![License Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-blue)](LICENSE)
![Windows 10/11](https://img.shields.io/badge/Windows-10%20%2F%2011-0078D4)
[![Security policy](https://img.shields.io/badge/Security-Policy-475569)](SECURITY.md)

AI-Stro is a local-first desktop studio for coordinating multiple AI agents from one project workspace on Windows. A Head plans and reviews work while Body agents execute tasks in parallel. The workspace supports Claude, Codex, Gemini, Copilot, DeepSeek, and Grok.

## Features

- **Interactive 2D office and live work tree** show who is working on each task. An isolated previewer opens web pages, PDF files, 3D assets, and Markdown.
- **Discord remote approval and Walkie-Talkie** let you approve requests with a six-digit TOTP and chat while away from your desk.
- **Deep Research Mode** follows a five-step primary-source protocol and presents citations in a summary card.
- **Two-tier large-file backup** supports a local drive folder and an optional Google Drive API connection.
- **MCP Toolbox and Developer Mode** provide pinned MCP presets, environment-variable sanitization, and guardrails for development actions.
- **English and Korean** are available in the desktop UI and installer.

## Versioning policy

Internal development uses `Beta 1.x.y`. Public desktop releases follow an independent sequence starting at `v1.0.0`, then `v1.1.0` and later versions.  
The earlier CLI collaboration kits from the `v2`–`v4` era are archived under `0.x`.

## One-minute quickstart

1. On the [**Releases**](https://github.com/hanzo-hufs/AI-Stro-Studio/releases) page, download the Windows installer or portable executable and `SHA256SUMS.txt` from the same release. In PowerShell, replace the example filename with the downloaded filename and compare the result with its line in `SHA256SUMS.txt`. Stop if they differ. Windows SmartScreen may warn because the initial public builds are unsigned. Confirm the release source and matching hash before opening the file.
   
   ```powershell
   Get-FileHash -LiteralPath '.\AI-Stro-downloaded.exe' -Algorithm SHA256
   ```

2. To run from source, open PowerShell with Node.js 22 and npm available:

   ```powershell
   git clone https://github.com/hanzo-hufs/AI-Stro-Studio.git
   cd AI-Stro-Studio\app
   npm ci
   npm run build
   npm start
   ```

3. Report bugs in [Issues](https://github.com/hanzo-hufs/AI-Stro-Studio/issues), ask questions in [Discussions](https://github.com/hanzo-hufs/AI-Stro-Studio/discussions), and read the [security policy](SECURITY.md) for private vulnerability reporting and the [threat model](docs/SECURITY_THREAT_MODEL.md) for privacy and data flows.

## License

AI-Stro is distributed under the [Apache License 2.0](LICENSE). See the [third-party notices](THIRD_PARTY_NOTICES.txt) for bundled and upstream software.
