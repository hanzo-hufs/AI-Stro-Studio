/**
 * C-02 메인 ↔ 렌더러 IPC 계약 (AI-Stro v1.11.0)
 * 버전: 3.26.0 · 사용자지정 권한 · Head 직접 푸시 · 설치 중단 (invoke 143 · send 7 · event 37 = 187)
 * - TASK-715 (`DEC-677`·`DEC-678`): `setup:cancel-install`(로컬 전용)과 이벤트 `push:head-notify`·`chat:approval-expired`(원격 허용)를 추가한다(기존 184채널 100% 호환).
 * - 선택 필드 추가: `ProjectSummary`·`project:set-permission-mode`의 `customPermissionProfile`·`allowHighCostAutoDispatch`, `setup-session:action` 응답의 `skippedRootFiles`, `setup:install-cli` 응답의 `reason`·`prerequisite`·`manualUrl`.
 * - TASK-719: `ProjectRuleFileName`에 `'AGENTS.md' | 'COPILOT.md'`를 가산한다(채널 수 불변).
 * - TASK-723: `PeerAgentAllowLevel`에 `'full-auto'`를 가산한다(채널 수 불변).
 *
 * 3.25.0 · 피어 PC 제어 · Windows 원격 업데이터 (invoke 142 · send 7 · event 35 = 184)
 * - TASK-689-R1: `peer-agent:*` invoke 5개 · `remote-client:install-windows-update` · 이벤트 `peer-agent:changed`를 추가한다(전부 원격 차단, 기존 177채널 100% 호환).
 *
 * 3.24.0 주요 변경:
 * - DEC-650: 설정 도우미 로컬 전용 invoke 4개와 이벤트 1개를 추가한다.
 *
 * 3.22.0 주요 변경 (가산만, 기존 166채널 100% 호환):
 * - 추가: `chat:queued-mutate` · `chat:queued-command` 요청의 선택 `attachments?: readonly ChatPathAttachment[]`.
 *
 * 3.21.0 주요 변경 (가산만, 기존 166채널 100% 호환):
 * - 추가: `DesignLexiconPackId` (9팩 유니온) 및 `GlobalAppSettings.experimentalDesignLexicon?: boolean`(기본 false) · `GlobalAppSettings.experimentalDesignLexiconPacks?: readonly DesignLexiconPackId[]`(기본 3팩).
 * - 채널 수 불변(invoke 127 · send 7 · event 32 = 166). 원격 안전 화이트리스트 허용.
 *
 * 3.19.0 주요 변경 (`DEC-610` · `Q-403` · `Beta 2.1.1` 가산만, 기존 160채널 100% 호환):
 * - 추가: Invoke 1채널(`remote-host:usb-pair`, `LOCAL_ONLY` — USB 연결 기기에 `adb reverse` + `aistro://pair` 딥링크로 QR·OTP 없이 바로 페어링).
 * - 총 161채널(invoke 124 · send 7 · event 30). 신규 기기 기본 `trustTier`는 `trusted`, 페어링 QR은 초경량 `v:2`.
 *
 * 3.15.0 · TASK-525 Android 에뮬레이터 및 기기 IPC 가산 (invoke 115 · send 7 · event 28 = 150)
 * 근거: C-07 v1.9.0 §8, DEC-28 ③, DEC-29 ②④, DEC-30 ②, DEC-32~DEC-37, DEC-39~DEC-56, DEC-95, DEC-107, DEC-133·DEC-139, DEC-148, DEC-164, DEC-127·DEC-128·DEC-184, DEC-193·DEC-194·DEC-196, DEC-230, DEC-232·DEC-233, DEC-238·DEC-240, DEC-260, DEC-261, DEC-264, DEC-275, DEC-312, DEC-319, DEC-324, DEC-335, DEC-341, DEC-405, DEC-407, DEC-409, DEC-418, DEC-423, DEC-424, DEC-427, DEC-430, DEC-440, DEC-442, DEC-443, DEC-451, DEC-456, DEC-457, DEC-459, DEC-463, DEC-465, DEC-466, DEC-471, DEC-473, DEC-478, DEC-481, DEC-483, DEC-495, DEC-502, DEC-505, DEC-519, DEC-523, DEC-536, DEC-537, DEC-541, DEC-558
 * 인코딩: UTF-8(무 BOM) · LF
 *
 * 3.13.0 주요 변경 (`DEC-562`·`DEC-563` · `Beta 2.0.0` Phase 5 가산만, 기존 132채널 100% 호환):
 * - 추가: `DeviceTrustTier`(`readonly`/`standard`/`trusted`) · `RemoteHostDeviceSummary.trustTier` · `AndroidBuildPhase` · `AndroidToolchainStatus` · `AndroidBuildProgressPayload`.
 * - 추가: Invoke 5채널(`remote-host:device-trust-set` · `android-builder:status` · `android-builder:install-toolchain` · `android-builder:remove-toolchain` · `android-builder:build-apk`, 전부 `LOCAL_ONLY`) + Event 1채널(`android-builder:progress`).
 * - 총 138채널(invoke 104 · send 7 · event 27).
 * - 보안 규칙 2 확장: `remote-host:device-trust-set`·`android-builder:*`는 메인 PC 사용자 클릭에서만 실행하며 원격 기기는 스스로 신뢰 등급을 승격하거나 빌드 도구를 설치·삭제할 수 없다.
 *
 * 3.11.0 주요 변경 (`DEC-558` · `Beta 2.0.0` Phase 1-B 가산만, 기존 118채널 100% 호환):
 * - 추가: `LocalAiProviderKind` · `LocalAiSettings` (`GlobalAppSettings.localAi?`, 기본 OFF · 평문 API 키 미저장) · `LocalAiModelDto` · `LocalAiProbeResultDto` · `LocalAiProbeRequest` · `LocalAiProbeResponse`.
 * - 추가: Invoke 1채널(`local-ai:probe`, 읽기 전용 · Ollama/LM Studio/커스텀 루프백·사설 IP 서버 탐지).
 * - 총 119채널(invoke 87 · send 7 · event 25).
 *
 * 3.10.0 주요 변경 (`DEC-541` · `Q-357: 1안` · `v1.11.0` 가산만, 기존 112채널 100% 호환):
 * - 추가: `DriveBackupMode` · `DriveBackupSettings` (`GlobalAppSettings.driveBackup?`, 기본 OFF · 비밀 파일 자동 제외) · `DriveBackupCandidate` · `DriveBackupFileEntry` · `DriveBackupRecord` · `RemoteApprovalSettings.chatBridgeAwayOnly?` (`DEC-542` 자리비움 중에만 디스코드 대화 허용).
 * - 추가: Invoke 6채널(`drive-backup:scan` · `drive-backup:run` · `drive-backup:list` · `drive-backup:restore` · `drive-backup:set-google-token` · `drive-backup:clear-google-token`, 사용자 클릭 전용 · Google OAuth 토큰은 `safeStorage` 암호화 파일 전용 · 평문 설정/로그 미저장).
 * - 총 118채널(invoke 86 · send 7 · event 25).
 * - 보안 규칙 2 확장: `drive-backup:run` · `drive-backup:restore` · `drive-backup:set-google-token` · `drive-backup:clear-google-token`은 사용자의 설정/백업 버튼 클릭에서만 실행하며 메인 내부 체이닝·모델 출력에서 호출할 수 없다.
 *
 * 3.9.0 주요 변경 (`DEC-536`·`DEC-537` · `v1.11.0` 가산만, 기존 109채널 100% 호환):
 * - 추가: `RemoteApprovalSettings.chatBridgeEnabled?` · `chatChannelId?` (디스코드 실시간 Head 양방향 대화 · 본인 ID 고정 · 치명 4종 OTP 유지).
 * - 추가: `DeveloperModeSettings` (`GlobalAppSettings.developerMode?`, 기본 OFF · 안전 코어 불변) 및 Invoke 3채널(`dev-mode:diagnostics` · `dev-mode:reset-defaults` · `dev-mode:apply-exception`, 사용자 클릭 전용).
 * - 추가: `AppUpdateStatePayload.differentialUsed?` · `savedBytes?` (`.blockmap` 차분 자동 패치 결과 표시).
 * - 총 112채널(invoke 80 · send 7 · event 25).
 * - 보안 규칙 2 확장: `dev-mode:reset-defaults` · `dev-mode:apply-exception`은 사용자의 설정/승인 버튼 클릭에서만 실행하며 메인 내부 체이닝·모델 출력에서 호출할 수 없다.
 *
 * 3.8.0 주요 변경 (`DEC-519`·`DEC-523` · `v1.10.0` 가산만, 기존 108채널 100% 호환):
 * - 추가: 외부 MCP 서버 5초 핸드셰이크 연결 점검 Invoke 1채널(`mcp-toolbox:test-connection`, 사용자 클릭 전용 · E-STOP 차단 · 비밀 0바이트) 및 `McpConnectionTestResult`.
 * - 추가: `McpToolboxServerView` 선택 메타 필드(`free?` · `useCases?` · `providedTools?` · `envSetupHint?`) 및 `McpToolboxViewPayload.roleStatuses?`(`McpRoleRuntimeStatus` · 부서별 실제 연결/건너뜀 사유 실시간 표시).
 * - 총 109채널(invoke 77 · send 7 · event 25).
 * - 보안 규칙 2 확장: `mcp-toolbox:test-connection`은 사용자의 설정창 버튼 클릭에서만 실행하며 메인 내부 체이닝·모델 출력에서 호출할 수 없다.
 *
 * 3.7.0 주요 변경 (`DEC-502`·`DEC-505` · `Q-326: 1안`, 가산만, 기존 107채널 100% 호환):
 * - 추가: 동적 AI 모델 카탈로그 조회 Invoke 1채널(`model:catalog`, 읽기 전용 · `forceRefresh?` 선택 옵션) 및 `DynamicModelTier`·`ClassifiedDynamicModel`·`DynamicModelCatalogPayload`.
 * - 추가: `RoleProposalPayload.mcpServerIds?`(조직 개편 승인 시 자동 활성화·연결할 MCP 서버 ID 선택 목록).
 * - 총 108채널(invoke 76 · send 7 · event 25).
 *
 * 3.6.0 주요 변경 (`DEC-495` · `Q-320: 1안`, 가산만, 기존 106채널 100% 호환):
 * - 추가: 프로젝트 단위 권한 모드 일괄 적용 Invoke 1채널(`project:set-permission-mode`, 사용자 클릭 전용) — 프로젝트 영속 저장(`ProjectSummary.permissionMode`) + 해당 프로젝트의 실행 중인 모든 세션(Head + 전 Body)에 즉시 일괄 적용.
 * - 총 107채널(invoke 75 · send 7 · event 25).
 * - 보안 규칙 2 확장: `project:set-permission-mode`는 사용자의 프로젝트 헤더 권한 변경 클릭에서만 실행하며 메인 내부 체이닝·모델 출력에서 호출할 수 없다.
 *
 * 3.5.0 주요 변경 (`DEC-312`·`DEC-319`·`DEC-335`·`DEC-409`·`DEC-478`·`DEC-481`·`DEC-483`, 가산만, 기존 102채널 100% 호환):
 * - 추가: 같은 세션 수동 문맥 압축 Invoke 1채널(`chat:compact` · `DEC-319` · `DEC-481`) 및 세션 동적 `/` 슬래시 명령어 조회 Invoke 1채널(`chat:commands` · `DEC-481`).
 * - 추가: Computer Use 5-AI 확장(`ComputerUseSettings`에 `grok?`/`agy?`/`copilot?` 가산 · `DEC-312` 2단계), 작업당 1회 허가 승인/회수 Invoke 1채널(`computer-use:grant`, 사용자 클릭 전용 · `DEC-409`③), 상단 제어 배너·1-AI 락 상태 푸시 Event 1채널(`computer-use:state` · `DEC-335`·`DEC-409`).
 * - 확장: C-07 1.9.0 `ChatPermissionMode` `'full-access'`(전체 권한·위험, 전역 기본값 금지 · 자리비움 중 `proactive` 자동 강등 · `DEC-478`).
 * - 총 106채널(invoke 74 · send 7 · event 25).
 * - 보안 규칙 2 확장: `computer-use:grant`는 사용자의 클릭에서만 실행하며 메인 내부 체이닝·모델 출력에서 호출할 수 없다.
 *
 * 3.4.0 주요 변경 (`DEC-466`·`DEC-471`·`DEC-473`, 가산만, 기존 100채널 100% 호환):
 * - 추가: 채팅 셸/PowerShell 코드 블록 원클릭 안전 실행 Invoke 2채널(`shell:run-code-block` · `shell:abort-code-block`, 사용자 클릭 전용 · 하드 치명 6종 2차 확인 · E-STOP 중단).
 * - 추가: 임시 `Set-UP` 2단계 `1~5단계` 속도↔토큰 효율 슬라이더 선택 필드(`SetupSessionEfficiencyStage`, `SetupSessionOrgPayload.efficiencyStage?`/`recommendedEfficiencyStage?`/`recommendedEfficiencyReason?`, 액션 `'set-efficiency-stage'`). 기존 `'set-org-mode'` 100% 하위 호환.
 * - 총 102채널(invoke 71 · send 7 · event 24).
 * - 보안 규칙 2 확장: `shell:run-code-block`·`shell:abort-code-block`은 사용자의 코드 블록 버튼 클릭에서만 실행하며 메인 내부 체이닝·모델 출력에서 호출할 수 없다.
 *
 * 3.3.0 주요 변경 (`DEC-457`·`DEC-459`·`DEC-465`·`Q-289:1`·`Q-290:2`·`Q-291:1`, 가산만, 기존 92채널 100% 호환):
 * - 추가: `GlobalAppSettings.claudeCodeMode?: boolean` — Claude Code 실험 `Code Mode` 토글(생략 = `false` 기본 OFF).
 * - 추가: 프리뷰어 오피스 파서 Invoke 1채널(`preview:parse-office` — `.xlsx`/`.docx` Node `zlib` 메인 전용 파싱).
 * - 추가: 부서별 외부 MCP 도구함 Invoke 5채널(`mcp-toolbox:state` · `mcp-toolbox:set-enabled` · `mcp-toolbox:add-custom` · `mcp-toolbox:remove-custom` · `mcp-toolbox:set-role-bindings`, 비밀 0바이트·`envPresent` boolean만).
 * - 추가: 허브 중계 메시징 Invoke 1채널(`chat:send-mention` — 사용자 `@부서명` 직접 라우팅 전용, AI 출력 멘션 자동 라우팅 금지) + Event 1채널(`chat:blocker-ping-changed`).
 * - 총 100채널(invoke 69 · send 7 · event 24).
 * - 보안 규칙 2 확장: `mcp-toolbox:set-enabled`·`mcp-toolbox:add-custom`·`mcp-toolbox:remove-custom`·`mcp-toolbox:set-role-bindings` 및 `chat:send-mention`은 사용자 클릭/입력에서만 실행하며 메인 내부 체이닝·모델 출력에서 호출할 수 없다.
 *
 * 3.2.0 주요 변경 (`DEC-456` · `DEC-463` · `Q-290:2`, 가산만, 기존 92채널 100% 호환):
 * - 추가: `GlobalAppSettings.safetyClassifierEnabled?: boolean` — 2단계 6-AI 경량 AI 안전 분류기 ON/OFF 토글(생략 = `true` 기본 ON). 총 92채널 유지.
 *
 * 3.1.0 주요 변경 (`DEC-451` · `v1.5.0` 가산만, 기존 83채널 100% 호환):
 * - 추가: 작업 트리 `논의·안건` 탭 데이터 `WorkTreeResponse.discussions?`(`ProjectDiscussionsPayload`, `Q-281:1`).
 * - 추가: 프로젝트 3단계 마법사 · `Set-UP` 자동 분기 선택 필드(`ProjectSummary.setupPending?`, `ProjectCreateRequest.setupModel?`, `project:inspect-dir` 응답 `needsSetup?`).
 * - 추가: GitHub Releases 앱 자동 업데이터 Invoke 4채널(`app:update-state` · `app:update-check` · `app:update-download` · `app:update-install`) + Event 1채널(`app:update-changed`) · `AppUpdateStatePayload`(`Q-284:1` · `DEC-442`).
 * - 추가: 임시 `Set-UP` 4단계 오케스트레이터 Invoke 3채널(`setup-session:recommend` · `setup-session:state` · `setup-session:action`) + Event 1채널(`setup-session:changed`) · `SetupSessionStatePayload`(`DEC-423` · `DEC-440` · `DEC-443`).
 * - 총 92채널(invoke 62 · send 7 · event 23).
 * - 보안 규칙 2 확장: `app:update-download`·`app:update-install` 및 `setup-session:action`의 확정/적용 동작은 사용자 클릭에서만 실행하며 메인 내부 체이닝·모델 출력에서 호출할 수 없다.
 *
 * 3.0.0 주요 변경 (`DEC-418` · `Q-271:2` 슬롯 통합 2단계, 비호환 제거):
 * - 제거: 옛 Head 전용 권한대행 4채널(`head:failover-state` · `head:failover-trigger` · `head:failover-return` · `head:failover-changed`) 및 `HeadFailoverStatePayload`.
 *   Head·Body 권한대행은 모두 통합 `role:failover-*` 4채널과 `RoleFailoverStatePayload`를 사용한다. 총 83채널(invoke 55 · send 7 · event 21).
 * - 유지: 전역 설정 타입 `HeadFailoverMode` · `HeadFailoverStatus` · `HeadFailoverSettings` (`GlobalAppSettings.headFailover`).
 *
 * 2.23.0 주요 변경 (`DEC-341` · `TASK-230`, 가산만):
 * - 추가: `AwayModeSource`의 `'lid-close'`, `AwayModeSettings.autoOnLidClose?`(생략 = true). IPC 채널 총 87개 유지.
 *
 * 2.22.0 주요 변경 (`DEC-324` · `Q-229` · `TASK-221`, 가산만):
 * - 확장: `OfficeSeasonMode`에 `'liberation' | 'hangul' | 'seollal'`(광복절·한글날·설날) 가산. 기존 값의 의미·형태는 불변.
 * - 추가: `GlobalAppSettings.officeHideBotNames?: boolean`(캐릭터 이름표 숨김)·`officeHideRoomNames?: boolean`(호실 이름표 숨김) — 생략 = `false`(표시). 새 채널 없음(총 87채널 유지).
 *
 * 2.21.0 주요 변경 (`DEC-275` · `Q-164:1`, 가산만):
 * - 추가: `WorkTreeTimelineStatus`·`WorkTreeTimelineEntry` 및 `WorkTreeResponse.timeline?`(생략 = 빈 타임라인). 새 채널 없음(총 87채널 유지) — 기존 `hub:work-tree` 응답에 선택 필드만 더한다.
 *
 * 2.20.0 주요 변경 (마일스톤 B Phase 3 · `DEC-264` · `Q-147:2`, 가산만):
 * - 추가: `ComputerUseSettings`(`{ claude?: boolean; codex?: boolean }`) 및 `GlobalAppSettings.computerUse?` (생략 = 양쪽 모두 `false` 꺼짐, 채널 수 87개 유지).
 *
 * 2.19.0 주요 변경 (마일스톤 B Phase 2 · `DEC-261` · `Q-27:2`, 가산만):
 * - 추가: `ApiTokenMode`(`'off' | 'on-exhausted' | 'always'`)·`ApiTokenCliId`(`'claude' | 'codex' | 'grok'`)·`GlobalAppSettings.apiTokenModes?` 및 `SetupDiagnoseResult.apiKeysDetected?`(환경변수 감지 여부 boolean만 — 키 값 절대 미전송).
 * - 추가: 안전 종료 프로토콜(`Q-27:2` · `DEC-95`) Invoke 2채널(`app:shutdown-start` · `app:shutdown-cancel`) 및 Event 1채널(`app:shutdown-progress`) · `ShutdownProgressPayload` — 총 87채널(invoke 58 · send 7 · event 22).
 * - 보안 규칙 2 확장: `app:shutdown-start`·`app:shutdown-cancel`은 사용자 클릭/창 닫기에서만 실행하며 메인 내부 체이닝에서 호출할 수 없다.
 *
 * 2.18.0 주요 변경 (마일스톤 B · `§5-27` · `DEC-107` · `DEC-260`, 가산만):
 * - 추가: `ActivityEventRecord.cachedInputTokens?`(캐시 읽기 입력 토큰 분리 기록 — `§5-27` 공급자 간 집계 일관성).
 * - 추가: `ProjectRoleSpec.scope?`·`group?`(담당 범위·팀 그룹), `RoleProposalPayload` 개편 필드(`kind?`·`beforeRoles?`·`afterRoles?`·`metrics?`·`effects?`·`tradeoffs?`·`irreversibleNote?`·`feedback?`), `project:role-proposal-decide` 요청의 `irreversibleAck?`·`feedback?`.
 * - 추가: 조직 개편 사용자 클릭 전용 Invoke 1채널(`project:restructure-apply`) 및 상태 푸시 Event 1채널(`project:restructure-state`) — 총 84채널(invoke 56 · send 7 · event 21).
 * - 보안 규칙 2 확장: `project:restructure-apply`도 사용자 클릭에서만 실행하며 메인 내부 체이닝·자동 배정에서 호출할 수 없다.
 *
 * 2.17.0 주요 변경 (DEC-148·DEC-232·DEC-233, 가산만):
 * - 추가: Electron 내장 Chromium `WebContentsView` 통합 프리뷰어 제어 Invoke 3채널(`preview:show-view`, `preview:set-bounds`, `preview:close-view`) 및 `PreviewViewBounds`/`PreviewViewTarget`.
 * - 추가: 작업 트리(트리그래프) 조회 Invoke 1채널(`hub:work-tree`) 및 `WorkTreeNodePayload`/`WorkTreeTopicPayload`/`WorkTreeResponse` (총 82채널: invoke 55 · send 7 · event 20).
 *
 * 2.16.0 주요 변경 (DEC-238·DEC-240·Q-125:1·§5-36, 가산만):
 * - 추가: `AwayModeSource`·`AwayModeSettings`·`GlobalAppSettings.awayMode?` 및 이벤트 채널 `'away:changed'`(`IPC.awayChanged`, 총 78채널) — 자리비움 ON/OFF·타이머·화면보호기 자동 감지 상태 동기화.
 * - 추가: `HeadFailoverSettings.bodyPriority?`(Body 6-AI 권한대행 우선순위 분리, `Q-125:1`).
 * - 확장: `ProjectRuleFileName`에 `'DEEPSEEK.md' | 'GROK.md'` 가산(`project:rules-read` `files`는 하위 호환 `Partial` 레코드).
 *
 * 2.15.0 주요 변경 (TASK-156 · DEC-236, 가산만): 6번째 AI Grok Build(Body 전용). `CliId`(C-01 1.6.0)·`AiId`(C-03 1.6.0)가 `'grok'`까지 넓어졌다.
 * - 추가: `GrokQuotaPayload`(`cli: 'grok'`), `quota:probe` 응답·`quota:state` 이벤트의 선택 필드 `grok?`(구독형 4종 `snapshots` 키·`QUOTA_STATE.json` 4종 형식은 그대로), `PersonalPlansConfig.grok?`(`GrokPersonalPlan`),
 *   `SetupDiagnoseResult.grok?`(`installed`·`version`), `QueueItem.ai`·`HeadReviewQueuedPayload.ai`에 `'grok'`.
 * - 의도적으로 바꾸지 않음: `ProjectRuleFileName`(규칙 편집기 4종). Grok 지침 `GROK.md`는 프로젝트 생성 때 파일로만 만든다. `SetupToolId`도 그대로(Grok은 전용 `grok?` 진단 항목).
 * 2.14.0 주요 변경 (TASK-153, 가산만): `remote-approval:status` 이벤트와 `RemoteApprovalSettings.unifiedConfirm?` 가산.
 * 2.13.0 주요 변경 (DEC-230, 가산만): `QueueItem.title?`(지시서 제목 한 줄 요약) 선택 필드 가산.
 * 2.12.0 주요 변경 (TASK-146, 가산만): 원격 승인 2차 인증 방식과 OTP 등록 Invoke 4개.
 * 2.11.0 주요 변경 (TASK-139 · DEC-201, 가산만): `CliId`(C-01 1.4.0)·`AiId`(C-03 1.4.0)가 `'deepseek'`까지 넓어졌다.
 * - 변경: `quota:probe` 응답·`quota:state`의 `snapshots`는 구독형 4종(`SubscriptionCliId`) 키 그대로다 — 딥시크는 종량제(막대 없음)라 기존 `deepseek?` 필드로만 싣는다. 4종 키 집합과 모양은 2.10.0과 같다.
 * - 추가: `SetupDiagnoseResult.deepseek?`(`claudeInstalled`·`keyDetected` boolean만). `SetupToolId`는 바꾸지 않는다(딥시크는 설치 도구가 아니라 키 감지 항목).
 * - 의도적으로 바꾸지 않음: `ProjectRuleFileName`(규칙 편집기 4종). 딥시크 지침 `DEEPSEEK.md`는 프로젝트 생성 때 파일로만 만든다.
 * - `byCli` 맵·`ActivityEventRecord.cli`는 `CliId`가 넓어진 대로 딥시크 키를 포함한다. `QueueItem.ai`·`HeadReviewQueuedPayload.ai`는 `'deepseek'`를 더 받는다.
 *
 * 2.10.0 주요 변경 (TASK-138 · DEC-193·DEC-194·DEC-196, 가산만): 5번째 AI 딥시크
 * - 추가: `DeepSeekQuotaPayload`(`cli: 'deepseek'`), `quota:probe` 응답·`quota:state` 이벤트의 선택 필드 `deepseek?`, `PersonalPlansConfig.deepseek?`(`DeepSeekPersonalPlan`).
 * - 의도적으로 바꾸지 않음: `snapshots: Record<CliId, CliQuotaPayload>`와 `CliId`(C-01 `AnyCliId` 참고) — 기존 화면·저장 코드가 수정 없이 컴파일되도록 4종을 그대로 둔다. (2.11.0에서 `snapshots` 키를 `SubscriptionCliId`로 명시.)
 *
 * 2.9.0 주요 변경 (TASK-135 · DEC-127 · DEC-128 · DEC-184, 가산만)
 * - 추가: invoke 채널 `chat:pick-attachments`(파일/폴더 선택 대화상자)·`chat:inspect-attachments`(끌어다 놓은 경로 일괄 검사). 정의는 C-07 1.7.0 `IPC_V2_CHAT`·`IpcV2ChatInvokeMap`에 있고 이 파일의 `IPC`·`IpcInvokeMap`이 그대로 이어받는다.
 * - 의미: 파일·폴더는 복사하지 않고 원본 경로만 검사(`lstat`/`stat`)해 메타를 돌려준다. 기존 `chat:stage-image`·이미지 첨부는 그대로다.
 *
 * 2.8.0 주요 변경 (TASK-134 · DEC-164, 가산만)
 * - 추가: `RemoteApprovalSettings.channelId?`(원격 승인 카드를 올리는 디스코드 서버 텍스트 채널 ID, 숫자 17~20자리). 생략하면 연결해도 보내지 않아 기존 동작은 그대로다.
 *
 * 2.7.0 주요 변경 (TASK-118 · DEC-133 · DEC-139, 가산만 — 2.6.0은 TASK-096 예약분이라 건너뜀)
 * - 추가: main → renderer 이벤트 `remote-approval:challenge`(원격 승인 확인 코드 표시용, 총 70채널). 코드는 이 이벤트로만 렌더러에 가고 감사·로그·파일에는 남기지 않는다.
 * - 추가: `GlobalAppSettings.remoteApproval?`(`enabled` 기본 꺼짐 · `allowedUserIds` · `autoRejectMinutes`). 생략하면 꺼짐이라 기존 동작은 그대로다.
 * - 개정: 보안 규칙 2에 임시 장치 원격 승인 예외(서비스가 만든 일회용 토큰이 있는 허용 1회·거절만) 추가.
 *
 * 2.5.0 주요 변경 (DEC-52 ~ DEC-56)
 * - 추가: 전 부서(Head+Body) 동일 세션 인플레이스 핫스왑 권한대행 4채널
 *   (`role:failover-state`, `role:failover-trigger`, `role:failover-return`, `role:failover-changed`)
 * - 추가: Body 보고서 완료 → 활성 Head 대기열 자동 적재 이벤트 `head:review-queued` (총 69채널)
 * - 확장: `GlobalAppSettings.autoDispatch?: boolean` (비크리티컬 자동 배정 + 권장 모델 자동 수정)
 *   및 `GlobalAppSettings.quotaPollIntervalSec?: number` (3분 주기 0토큰 상시 잔여 한도 갱신)
 *
 * 2.4.0 주요 변경 (DEC-50 · DEC-51)
 * - 추가: Head 권한대행(Acting Head) + 원래 Head 복구 시 자동 원대복귀 4채널
 *   (`head:failover-state`, `head:failover-trigger`, `head:failover-return`, `head:failover-changed`, 총 64채널)
 * - 확장: `GlobalAppSettings.defaultPermissionMode?: ChatPermissionMode` (전부 묻기 `ask` / 편집 자동 허용 `accept-edits` / 능동적 처리 `proactive` / 행동 X·계획만 `plan`)
 * - 확장: `ProjectSummary.permissionMode?: ChatPermissionMode` (프로젝트별 권한 모드 영속 유지 — 다시 바꾸지 않으면 지속 유지)
 * - 확장: `GlobalAppSettings.headFailover?: HeadFailoverSettings` (반자동 취임·자동 원대복귀·후보 순위·최근 인계 턴 수)
 *
 * 2.3.0 주요 변경 (DEC-48)
 * - 추가: GitHub 잔디·활동 타임라인 대시보드(`activity:summary`, `activity:recorded`) 및
 *   멀티 프로젝트 백그라운드 동시 실행 현황(`project:bg-status`, `project:bg-status-changed`) 4채널 (총 57채널)
 * - 확장: `GlobalAppSettings.planOverrides?: Partial<PersonalPlansConfig>` (설정 탭 1 요금제 수동 보정 허용)
 * - 확장: `readyForFreeStart` 무료 시작 조건에 `copilot` 포함 (GitHub Student Pro / Free CLI 지원)
 *
 * 2.2.0 주요 변경 (DEC-47)
 * - 확장: 4번째 공식 AI `copilot` (GitHub Copilot CLI ACP, 무료 학생 Pro 포함) 지원 —
 *   `SetupToolId`, `setup:login-cli`, `QueueItem.ai`, `CopilotPersonalPlan`, `PersonalPlansConfig.copilot?`,
 *   `QuotaWindowPayload.windowLabel` `'monthly'` 추가 (채널 수 53개 유지)
 *
 * 2.1.0 주요 변경 (DEC-45)
 * - 추가: 프로젝트 생성 이후 동적 부서(Body) 추가·수정·삭제(`project:roles-update`) 및
 *   Head 부서 신설 제안 감시·사용자 컨펌(`project:role-proposals`, `project:role-proposal-decide`) 3채널
 * - 확장: `GlobalAppSettings.officeSeasonMode?: OfficeSeasonMode` (4계절 + 할로윈·크리스마스·새해 자동/수동 배경)
 *
 * 2.0.0 주요 변경
 * - 제거: `readable:event` (L1/L2 가독성 뷰 폐지 → `chat:event`로 대체)
 * - 추가: `IPC_V2_CHAT` 11채널(`chat:*`), `DEC-41` 프로젝트 규칙·2중 삭제·지시서+모델 1클릭 컨펌 배정 5채널,
 *   `DEC-43`·`DEC-44` 3사 요금제·실시간 한도 자동감지 2채널 및 5탭 전역 설정창 2채널
 *
 * 보안 규칙
 * 1. 렌더러는 contextIsolation: true, nodeIntegration: false, sandbox: true. preload는 아래 채널만 노출한다.
 * 2. `chat:approval-decide`·`gate:decide`·`model:switch-decide`·`setup:install-cli`·`task:dispatch-confirm`·
 *    `project:delete`·`project:role-proposal-decide`·`project:restructure-apply`·`app:shutdown-start`·`app:shutdown-cancel`는 사용자의 클릭에서만 온다. 메인 프로세스 내부(체이닝·킥오프)에는
 *    승인/삭제/부서 신설 수락/조직 개편 실행/종료 제어/초고비용 승격을 대신 만드는 경로를 두지 않는다.
 *    예외(2.7.0, DEC-133·DEC-139): 사용자가 켠 임시 장치 원격 승인은 허용 목록의 계정이 보낸 `허용 1회`·`거절`만 받으며,
 *    메인 프로세스의 원격 승인 서비스가 만든 일회용 토큰이 있어야 한다. 치명 카드는 앱 화면에만 보이는 일회용 확인 코드까지 입력해야 하고,
 *    모델 출력·입력은 이 경로를 열 수 없다. 이 예외는 `chat:approval-decide`(클릭)와 별개이고 그 경로의 출처 검사는 그대로다.
 * 3. `chat:send`의 입력은 항상 origin 'user'로 기록한다. `session:input`의 source는 'user' 또는 'terminal-reply'만 허용한다.
 * 4. 대화 원문(`ChatTranscriptItem`, `NormalizedChatEvent`)은 `chat/` 폴더에만 저장하고 감사 로그(`audit.jsonl`)에는 본문 0바이트다.
 * 5. `preview:read`는 메인 프로세스가 허용 경로(작업 폴더 · 보고서 신고 경로 · 해당 세션의 `agy` brain 폴더) 안의 파일만 읽는다.
 * 6. 렌더러에는 계정 정보(이메일·계정 ID·조직명)를 보내지 않는다. `quota:probe` 결과에도 PII는 0건이다.
 */

import type { AnyCliId, CliId, ModelSelection, SessionRole, SubscriptionCliId } from './cli-adapter';
import type { HubEvent, SessionState } from './hub-events';
import type { PreviewKind, PreviewSource } from './preview-viewer';
import {
  IPC_V2_CHAT,
  type ChatPathAttachment,
  type ChatPermissionMode,
  type CustomPermissionProfile,
  type IpcV2ChatEventMap,
  type IpcV2ChatInvokeMap,
  type IpcV2ChatSendMap,
  type ProtocolSlashCommand,
} from './protocol-engine';

export const IPC_CONTRACT_VERSION = '3.26.0' as const;

export const IPC = {
  // 보조 터미널 세션 (PTY 안전망 전용 — 대화 시작은 chat:open)
  sessionCreate: 'session:create',
  sessionInput: 'session:input',
  sessionResize: 'session:resize',
  sessionKill: 'session:kill',
  sessionOutput: 'session:output',
  sessionAck: 'session:ack',
  sessionState: 'session:state',
  // 3사 공식 프로토콜 네이티브 채팅 11채널 (C-07 §8)
  ...IPC_V2_CHAT,
  // 모델 자동 전환 · 동적 카탈로그
  modelSwitchRequest: 'model:switch-request',
  modelSwitchState: 'model:switch-state',
  modelSwitchDecide: 'model:switch-decide',
  modelCatalog: 'model:catalog',
  // 대기열 · DEC-41 지시서+모델 통합 컨펌 자동 배정
  queueList: 'queue:list',
  queueChanged: 'queue:changed',
  taskDispatchConfirm: 'task:dispatch-confirm',
  // 워처 · 게이트 · 체이닝
  hubEvent: 'hub:event',
  gateOpened: 'gate:opened',
  gateDecide: 'gate:decide',
  chainPolicyGet: 'chain:policy-get',
  chainPolicyUpdate: 'chain:policy-update',
  emergencyStop: 'chain:estop',
  emergencyStopState: 'chain:estop-state',
  // 산출물 프리뷰 (C-06 1.2.0 + DEC-232·DEC-233 Electron WebContentsView 통합 프리뷰어 + Q-289:1 오피스 파서)
  previewList: 'preview:list',
  previewRead: 'preview:read',
  previewParseOffice: 'preview:parse-office',
  previewOpenExternal: 'preview:open-external',
  previewShowView: 'preview:show-view',
  previewSetBounds: 'preview:set-bounds',
  previewCloseView: 'preview:close-view',
  // 작업 트리(트리그래프 · DEC-148)
  hubWorkTree: 'hub:work-tree',
  // 첫 실행 자동 설치 진단 (DEC-32)
  setupDiagnose: 'setup:diagnose',
  setupInstallCli: 'setup:install-cli',
  setupLoginCli: 'setup:login-cli',
  setupApiKeySet: 'setup:api-key-set',
  setupApiKeyClear: 'setup:api-key-clear',
  setupHelperSend: 'setup:helper-send',
  setupHelperAbort: 'setup:helper-abort',
  setupHelperChunk: 'setup:helper-chunk',
  setupProgress: 'setup:progress',
  // 5단계 프로젝트 생성 마법사 & DEC-41 프로젝트 우클릭 관리 팝업
  projectList: 'project:list',
  projectPickDir: 'project:pick-dir',
  projectInspectDir: 'project:inspect-dir',
  projectCreate: 'project:create',
  projectOpen: 'project:open',
  projectRulesRead: 'project:rules-read',
  projectRulesWrite: 'project:rules-write',
  projectPlansUpdate: 'project:plans-update',
  projectRolesUpdate: 'project:roles-update',
  projectRoleProposals: 'project:role-proposals',
  projectRoleProposalDecide: 'project:role-proposal-decide',
  projectRestructureApply: 'project:restructure-apply',
  projectRestructureState: 'project:restructure-state',
  projectSetPermissionMode: 'project:set-permission-mode',
  projectDelete: 'project:delete',
  projectExportPickDest: 'project:export-pick-dest',
  projectExport: 'project:export',
  projectImportPickFile: 'project:import-pick-file',
  projectImportInspect: 'project:import-inspect',
  projectImport: 'project:import',
  projectTransferProgress: 'project:transfer-progress',
  // DEC-43 · DEC-44 3사 요금제·실시간 한도 자동감지 및 5탭 앱 전역 설정창
  quotaProbe: 'quota:probe',
  quotaState: 'quota:state',
  settingsGlobalRead: 'settings:global-read',
  settingsGlobalUpdate: 'settings:global-update',
  remoteApprovalTotpStatus: 'remote-approval:totp-status',
  remoteApprovalTotpBegin: 'remote-approval:totp-begin',
  remoteApprovalTotpConfirm: 'remote-approval:totp-confirm',
  remoteApprovalTotpReset: 'remote-approval:totp-reset',
  // DEC-48 활동 잔디 대시보드(B-1) 및 멀티 프로젝트 백그라운드 동시 실행(B-2)
  activitySummary: 'activity:summary',
  activityRecorded: 'activity:recorded',
  projectBgStatus: 'project:bg-status',
  projectBgStatusChanged: 'project:bg-status-changed',
  // DEC-52 · DEC-53 · DEC-56 · DEC-418 전 부서(Head+Body) 통합 동일 세션 인플레이스 핫스왑 권한대행 & 보고서 완료 → Head 대기열 자동 적재
  roleFailoverState: 'role:failover-state',
  roleFailoverTrigger: 'role:failover-trigger',
  roleFailoverReturn: 'role:failover-return',
  roleFailoverChanged: 'role:failover-changed',
  headReviewQueued: 'head:review-queued',
  // DEC-133 · DEC-139 임시 장치 원격 승인: 확인 코드 표시용 main → renderer 이벤트(코드는 이 채널로만 나간다)
  remoteApprovalChallenge: 'remote-approval:challenge',
  remoteApprovalStatus: 'remote-approval:status',
  // DEC-238 · DEC-240 자리비움 모드(수동 ON/OFF · 타이머 · Windows 화면보호기/잠금 자동 감지) 상태 동기화 이벤트
  awayChanged: 'away:changed',
  // Q-27:2 · DEC-95 안전 종료 프로토콜(인수인계서 생성 · Body 임시 중단 · 세션 종료 · 취소/강제 종료)
  appShutdownStart: 'app:shutdown-start',
  appShutdownCancel: 'app:shutdown-cancel',
  appShutdownProgress: 'app:shutdown-progress',
  // 3.1.0 (Q-284:1 · DEC-442): GitHub Releases 앱 자동 업데이터(감지 · 다운로드 · 안전 종료 연동 설치)
  appUpdateState: 'app:update-state',
  appUpdateCheck: 'app:update-check',
  appUpdateDownload: 'app:update-download',
  appUpdateInstall: 'app:update-install',
  appUpdateChanged: 'app:update-changed',
  // 3.1.0 (DEC-423 · DEC-440 · DEC-443): 임시 Set-UP 4단계 오케스트레이터
  setupSessionRecommend: 'setup-session:recommend',
  setupSessionState: 'setup-session:state',
  setupSessionAction: 'setup-session:action',
  setupSessionChanged: 'setup-session:changed',
  // 3.3.0 (DEC-405 · DEC-424 · DEC-457): 부서별 외부 MCP 도구함(전원 기본 OFF · 키 0바이트)
  mcpToolboxState: 'mcp-toolbox:state',
  mcpToolboxSetEnabled: 'mcp-toolbox:set-enabled',
  mcpToolboxAddCustom: 'mcp-toolbox:add-custom',
  mcpToolboxRemoveCustom: 'mcp-toolbox:remove-custom',
  mcpToolboxSetRoleBindings: 'mcp-toolbox:set-role-bindings',
  // 3.8.0 (DEC-519 · DEC-523): 외부 MCP 서버 5초 핸드셰이크 연결 테스트(사용자 클릭 전용)
  mcpToolboxTestConnection: 'mcp-toolbox:test-connection',
  // 3.3.0 (DEC-459 · DEC-465 · Q-291:1): 허브 중계 메시징(@부서명 사용자 직접 라우팅 + Blocker Ping 푸시)
  chatSendMention: 'chat:send-mention',
  chatBlockerPingChanged: 'chat:blocker-ping-changed',
  // 3.4.0 (DEC-466): 채팅 셸/PowerShell 코드 블록 원클릭 안전 실행·중단(사용자 클릭 전용)
  shellRunCodeBlock: 'shell:run-code-block',
  shellAbortCodeBlock: 'shell:abort-code-block',
  // 3.5.0 (DEC-319 · DEC-335 · DEC-409 · DEC-481): 수동 문맥 압축 · 동적 `/` 명령어 · Computer Use 1회 허가/제어 배너 상태
  chatCompact: 'chat:compact',
  chatCommands: 'chat:commands',
  chatQueuedSync: 'chat:queued-sync',
  chatQueuedList: 'chat:queued-list',
  chatQueuedMutate: 'chat:queued-mutate',
  chatQueuedUpdated: 'chat:queued-updated',
  chatQueuedCommand: 'chat:queued-command',
  computerUseGrant: 'computer-use:grant',
  computerUseState: 'computer-use:state',
  computerUseSkydiveConfirm: 'computer-use:skydive-confirm',
  computerUseOverlay: 'computer-use:overlay',
  // 3.9.0 (DEC-536 · DEC-537): 개발자 모드(안전 코어 불변 · 실시간 진단 · 원클릭 안전 복구 · 사용자 1클릭 예외 적용)
  devModeDiagnostics: 'dev-mode:diagnostics',
  devModeResetDefaults: 'dev-mode:reset-defaults',
  devModeApplyException: 'dev-mode:apply-exception',
  // 3.10.0 (DEC-541 · Q-357: 1안): 2단 하이브리드 대용량 파일 드라이브 백업 솔루션(PC 드라이브 폴더 + Google Drive API v3)
  driveBackupScan: 'drive-backup:scan',
  driveBackupRun: 'drive-backup:run',
  driveBackupList: 'drive-backup:list',
  driveBackupRestore: 'drive-backup:restore',
  driveBackupSetGoogleToken: 'drive-backup:set-google-token',
  driveBackupClearGoogleToken: 'drive-backup:clear-google-token',
  // 3.11.0 (DEC-558): 로컬 AI(Ollama · LM Studio · OpenAI 호환 서버) 자동 감지(읽기 전용)
  remoteHostStatus: 'remote-host:status',
  remoteHostInstallCloudflared: 'remote-host:install-cloudflared',
  remoteHostAutoSetupQuickGist: 'remote-host:auto-setup-quick-gist',
  remoteHostConfigUpdate: 'remote-host:config-update',
  remoteHostPairBegin: 'remote-host:pair-begin',
  remoteHostDevicesList: 'remote-host:devices-list',
  remoteHostDeviceRevoke: 'remote-host:device-revoke',
  pluginsList: 'plugins:list',
  pluginsScanPc: 'plugins:scan-pc',
  pluginsImportPc: 'plugins:import-pc',
  pluginsInstall: 'plugins:install',
  pluginsToggle: 'plugins:toggle',
  pluginsMoveScope: 'plugins:move-scope',
  pluginsRemove: 'plugins:remove',
  remoteHostChanged: 'remote-host:changed',
  remoteClientSessionLoad: 'remote-client:session-load',
  remoteClientSessionSave: 'remote-client:session-save',
  remoteClientSessionClear: 'remote-client:session-clear',
  remoteHostCommanderLease: 'remote-host:commander-lease',
  remoteHostEmulatorMirror: 'remote-host:emulator-mirror',
  remoteHostEmulatorFrame: 'remote-host:emulator-frame',
  localAiProbe: 'local-ai:probe',
  // 3.13.0 (DEC-562 · DEC-563): 원격 기기 신뢰 등급 + 인앱 선택적 Android 빌드 도구 엔진
  remoteHostDeviceTrustSet: 'remote-host:device-trust-set',
  androidBuilderStatus: 'android-builder:status',
  androidBuilderInstallToolchain: 'android-builder:install-toolchain',
  androidBuilderRemoveToolchain: 'android-builder:remove-toolchain',
  androidBuilderBuildApk: 'android-builder:build-apk',
  androidEmulatorStatus: 'android-emulator:status',
  androidEmulatorInstall: 'android-emulator:install',
  androidEmulatorStart: 'android-emulator:start',
  androidEmulatorStop: 'android-emulator:stop',
  androidEmulatorInstallApk: 'android-emulator:install-apk',
  androidEmulatorScrcpyStatus: 'android-emulator:scrcpy-status',
  androidEmulatorScrcpyInstall: 'android-emulator:scrcpy-install',
  androidEmulatorScrcpyStart: 'android-emulator:scrcpy-start',
  androidEmulatorScrcpyStop: 'android-emulator:scrcpy-stop',
  androidEmulatorScrcpyInput: 'android-emulator:scrcpy-input',
  androidEmulatorApkInspect: 'android-emulator:apk-inspect',
  androidEmulatorScrcpyFrame: 'android-emulator:scrcpy-frame',
  androidBuilderProgress: 'android-builder:progress',
  // 3.19.0 (DEC-610): 물리 USB 바로 연결
  remoteHostUsbPair: 'remote-host:usb-pair',
  // 3.25.0 (TASK-689-R1): 호스트 ↔ 클라이언트 PC 피어 제어 + 보조 PC Windows 설치판 업데이트
  peerAgentList: 'peer-agent:list',
  peerAgentDispatch: 'peer-agent:dispatch',
  peerAgentLocalStatus: 'peer-agent:local-status',
  peerAgentLocalConfig: 'peer-agent:local-config',
  peerAgentLocalExec: 'peer-agent:local-exec',
  peerAgentChanged: 'peer-agent:changed',
  remoteClientInstallWindowsUpdate: 'remote-client:install-windows-update',
  // 3.26.0 (TASK-715): 설치 중단 + Head 직접 푸시 + 승인 만료 안내
  setupCancelInstall: 'setup:cancel-install',
  pushHeadNotify: 'push:head-notify',
  chatApprovalExpired: 'chat:approval-expired',
} as const;

export type IpcChannel = (typeof IPC)[keyof typeof IPC];

export type GateId = `G-${string}`;
export type GateChoice = 'send' | 'hold' | 'manual';

export interface GateOpenedPayload {
  readonly gateId: string;
  readonly ruleId: GateId;
  readonly taskId: string | null;
  readonly sessionId: string | null;
  /** 판단 근거(보고서 줄·패턴 일치 등). 대화 원문 전체를 넣지 않는다. */
  readonly evidence: readonly string[];
  /** dry-run이면 실제로 보내지 않고 "보냈을 문구"만 보여 준다. */
  readonly proposedInput: string | null;
  readonly dryRun: boolean;
}

export type ModelSwitchStatus = 'requested' | 'awaiting-approval' | 'restarting' | 'resumed' | 'failed' | 'rejected';

export interface ModelSwitchStatePayload {
  readonly switchId: string;
  readonly sessionId: string;
  readonly from: ModelSelection;
  readonly to: ModelSelection;
  readonly status: ModelSwitchStatus;
  /** 초고비용 승격이면 true → G-19 수동 승인 필요. */
  readonly highCostUpgrade: boolean;
  readonly detail: string | null;
}

/** 3.7.0 (DEC-505 · Q-326:1): CLI 실시간 자동 감지·캐시 폴백 동적 모델 등급 및 카탈로그 스냅샷. */
export type DynamicModelTier = 'light' | 'standard' | 'high' | 'flagship';

export interface ClassifiedDynamicModel {
  readonly displayName?: string;
  readonly id: string;
  readonly tier: DynamicModelTier;
  readonly highCost: boolean;
}

export interface DynamicModelCatalogPayload {
  readonly updatedAt: string | null;
  readonly providers: Readonly<Partial<Record<CliId, readonly ClassifiedDynamicModel[]>>>;
}

export interface QueueItem {
  readonly ai: 'claude' | 'codex' | 'gemini' | 'copilot' | 'deepseek' | 'grok';
  readonly taskId: string;
  readonly status: string;
  readonly recommendedModel: string | null;
  readonly position: number;
  /** 2.13.0 (DEC-230): 지시서 제목 한 줄 요약(없으면 생략). */
  readonly title?: string;
}

export interface PreviewEntry {
  readonly source: PreviewSource;
  readonly sourceTaskId: string | null;
  readonly detectedAt: string;
}

// --- DEC-32 첫 실행 진단 & 5단계 마법사 계약 ---

export type SetupToolId = 'git' | 'node' | 'claude' | 'codex' | 'agy' | 'copilot';

export interface SetupToolStatus {
  readonly id: SetupToolId;
  readonly installed: boolean;
  readonly version: string | null;
  readonly path: string | null;
  /** CLI 도구만 해당. 무료 계정 진입 가능 여부(agy·codex·copilot=true, claude=false). */
  readonly supportsFreePlan: boolean;
  readonly loggedIn: boolean | null;
  readonly bundled: boolean;
  readonly detail: string | null;
}

export type SetupApiKeyProvider = 'claude' | 'codex' | 'grok' | 'deepseek' | 'gemini';

export interface SetupApiKeyResult {
  readonly ok: boolean;
  readonly provider: SetupApiKeyProvider;
  readonly detected: boolean;
  readonly message: string;
}

export interface SetupHelperHistoryTurn {
  readonly role: 'user' | 'assistant';
  readonly text: string;
}

type SetupHelperActionLabel = { readonly label: string; readonly description?: string };

export type SetupHelperAction = SetupHelperActionLabel & (
  | { readonly kind: 'install-cli'; readonly tool: SetupToolId }
  | { readonly kind: 'login-cli'; readonly tool: 'claude' | 'codex' | 'agy' | 'copilot' }
  | { readonly kind: 'api-key'; readonly provider: SetupApiKeyProvider }
  | { readonly kind: 'open-settings-tab'; readonly tab: string }
  | { readonly kind: 'open-project-wizard'; readonly mode?: 'create' | 'import' }
);

export interface SetupHelperRequest {
  readonly requestId?: string;
  readonly message: string;
  readonly cli?: AnyCliId | 'auto' | 'builtin';
  readonly history?: readonly SetupHelperHistoryTurn[];
}

export interface SetupHelperResult {
  readonly ok: boolean;
  readonly requestId: string;
  readonly mode: 'builtin' | 'ai';
  readonly usedCli: AnyCliId | null;
  readonly reply: string;
  readonly actions: readonly SetupHelperAction[];
  readonly fallbackReason?: string | null;
  readonly error?: string | null;
}

export interface SetupHelperChunk {
  readonly requestId: string;
  readonly delta: string;
  readonly done: boolean;
}

export interface SetupDiagnoseResult {
  readonly tools: readonly SetupToolStatus[];
  /** 무료 계정 기준 최소 실행 가능(git + agy·codex·copilot 중 1개 이상 설치). */
  readonly readyForFreeStart: boolean;
  readonly checkedAt: string;
  /**
   * 2.11.0 (TASK-139): 5번째 AI 딥시크 준비 상태. `keyDetected`는 Windows 사용자 환경 변수 `DEEPSEEK_API_KEY`가 있는지 **여부만**이다(키 값·길이·앞 글자는 싣지 않는다).
   * `claudeInstalled`는 딥시크를 구동하는 Claude Code 실행 파일 유무. 구버전 응답에는 없다.
   */
  readonly deepseek?: { readonly claudeInstalled: boolean; readonly keyDetected: boolean };
  /** 2.15.0 (TASK-156): 6번째 AI Grok Build 준비 상태. 로그인 정보는 앱이 읽지 않으므로 설치 여부·버전만 싣는다. 구버전 응답에는 없다. */
  readonly grok?: { readonly installed: boolean; readonly version: string | null };
  /** 2.19.0 (DEC-261): Claude·Codex·Grok의 Windows 환경변수 API 키 감지 여부(boolean만 — 키 원문·길이·앞글자 절대 금지). */
  readonly apiKeysDetected?: Readonly<Partial<Record<ApiTokenCliId | 'gemini', boolean>>>;
}

export interface SetupProgressPayload {
  readonly tool: SetupToolId;
  readonly phase: 'starting' | 'downloading' | 'installing' | 'verifying' | 'done' | 'failed';
  readonly percent: number | null;
  readonly message: string;
}

export type ClaudePersonalPlan = 'ultra' | 'max' | 'pro' | 'disabled';
export type CodexPersonalPlan = 'pro_500' | 'pro_200' | 'pro_100' | 'plus' | 'go' | 'free' | 'disabled';
export type GeminiPersonalPlan = 'ultra_20x' | 'ultra_5x' | 'pro' | 'plus' | 'free' | 'disabled';
export type CopilotPersonalPlan = 'pro_plus' | 'pro_student' | 'pro' | 'free' | 'disabled';

export interface PersonalPlansConfig {
  readonly claude: ClaudePersonalPlan;
  readonly codex: CodexPersonalPlan;
  readonly gemini: GeminiPersonalPlan;
  /** DEC-47: 4번째 공식 AI(GitHub Copilot CLI). 기존 3-AI 저장 파일 호환을 위해 미지정 시 'disabled'로 취급. */
  readonly copilot?: CopilotPersonalPlan;
  /** 2.10.0 (TASK-138): 5번째 AI 딥시크. 요금제 없이 종량이라 사용 여부만 둔다. 미지정 시 'disabled'로 취급(기존 4-AI 저장 파일 호환). */
  readonly deepseek?: DeepSeekPersonalPlan;
  /** 2.15.0 (TASK-156): 6번째 AI Grok Build(Body 전용). 미지정 시 'disabled'로 취급(기존 4-AI·5-AI 저장 파일 호환). */
  readonly grok?: GrokPersonalPlan;
}

/** TASK-138: 딥시크는 구독 등급이 없다. 'pay-as-you-go' = 잔액·키 상태로 한도를 본다. */
export type DeepSeekPersonalPlan = 'pay-as-you-go' | 'disabled';

/** TASK-156: Grok Build 요금제. 'pro' = 구독, 'pay-as-you-go' = 종량. 앱은 어느 쪽이든 공식 CLI 로그인에만 의존한다. */
export type GrokPersonalPlan = 'pay-as-you-go' | 'pro' | 'disabled';

export type OrgPresetId = 'A' | 'B' | 'C' | 'D';

export interface ProjectRoleSpec {
  readonly rank: 'Head' | 'Body';
  readonly dept: string;
  readonly cli: CliId;
  readonly model: string;
  readonly effort: string;
  /** 2.18.0 (DEC-107 · A1): 부서 담당 범위 설명(선택). */
  readonly scope?: string;
  /** 2.18.0 (DEC-107 · A1): 팀 그룹 이름(선택). */
  readonly group?: string;
}

export interface ProjectCreateRequest {
  readonly mode: 'new' | 'open';
  readonly name: string;
  readonly dirPath: string;
  readonly initGit: boolean;
  readonly kitVersion: string;
  readonly plans: PersonalPlansConfig;
  readonly topic: string;
  readonly orgPreset: OrgPresetId;
  readonly roles: readonly ProjectRoleSpec[];
  /** 3.1.0 (DEC-423 · Q-272): 3단계 마법사에서 사용자가 고른 Set-UP 담당 모델(선택). */
  readonly setupModel?: { readonly cli: CliId; readonly model: string; readonly effort: string };
}

export interface ProjectSummary {
  readonly id: string;
  readonly name: string;
  readonly initials: string;
  readonly dirPath: string;
  readonly kitVersion: string;
  readonly orgPreset: OrgPresetId;
  readonly plans: PersonalPlansConfig;
  /** true면 전역 요금제 대신 프로젝트 개별 요금제로 덮어씀(DEC-44 1. A안). */
  readonly customPlansOverride?: boolean;
  readonly roles: readonly ProjectRoleSpec[];
  readonly hasHub: boolean;
  readonly hasGit: boolean;
  readonly lastOpenedAt: string;
  /** DEC-51: 이 프로젝트에서 사용자가 마지막으로 선택한 권한 모드(미지정 시 전역 defaultPermissionMode 적용). */
  readonly permissionMode?: ChatPermissionMode;
  /** 3.26.0 (DEC-677): 사용자지정 권한 항목. `permissionMode`가 'custom'일 때만 판정에 쓴다. */
  readonly customPermissionProfile?: CustomPermissionProfile | null;
  /** 3.26.0 (DEC-677): 고비용 모델 지시서 자동 전달. 생략하면 'full-access'만 허용한다. */
  readonly allowHighCostAutoDispatch?: boolean;
  /** 저장된 대화 ID가 있어 재개 가능한 역할 키 목록(예: ['role-0']). */
  readonly savedSessionKeys?: readonly string[];
  /** 3.1.0 (DEC-423 · Q-273:1): `_ai_hub/00_plan/ROSTER.md` 미생성 상태로 임시 Set-UP 세션 진행이 필요하면 true. */
  readonly setupPending?: boolean;
}

export type SessionResumeMode = 'auto' | 'fresh';

export type ProjectRecord = ProjectSummary & {
  readonly roleKeys?: readonly string[];
  readonly kickoffEligible?: boolean;
};

export interface ProjectTransferManifest {
  readonly format: 'aistro-project-bundle';
  readonly schemaVersion: 1;
  readonly appVersion: string;
  readonly exportedAt: string;
  readonly sourceProjectId: string;
  readonly projectName: string;
  readonly sourceDirPath: string;
  readonly hasGit: boolean;
  readonly roleCount: number;
  readonly rolesSummary: readonly ProjectRoleSpec[];
  readonly chatMessageCount: number;
  readonly attachmentCount: number;
  readonly stateSha256: string;
}

export interface ProjectTransferProgress {
  readonly op: 'export' | 'import';
  readonly phase: 'preparing' | 'archiving' | 'verifying' | 'extracting' | 'restoring' | 'done' | 'error';
  readonly percent: number;
  readonly detail: string;
}

interface ProjectTransferFileSelection {
  readonly canceled: boolean;
  readonly filePath: string | null;
}

// --- DEC-41 프로젝트 규칙 · 2중 삭제 계약 ---

export type ProjectRuleFileName = 'START.md' | 'GEMINI.md' | 'CLAUDE.md' | 'GPT.md' | 'DEEPSEEK.md' | 'GROK.md' | 'AGENTS.md' | 'COPILOT.md';
export type ProjectDeleteMode = 'unlist' | 'trash';

// --- DEC-45 프로젝트 생성 후 동적 부서 추가 · Head 신설 제안 계약 ---

export type RoleProposalStatus = 'pending' | 'accepted' | 'rejected';

/** 2.18.0 (DEC-107 · A1~B1): 부서 제안 종류. 생략하면 기존 단건 신설('create')로 본다. */
export type RestructureProposalKind = 'create' | 'split' | 'add-same' | 'merge' | 'reassign';

/** 2.18.0 (DEC-107 · B1): 조직 개편 근거 지표 카드 1칸. */
export interface RestructureMetricItem {
  readonly label: string;
  readonly value: string;
  readonly tone?: 'neutral' | 'warn' | 'good';
}

export interface RoleProposalPayload {
  readonly proposalId: string;
  readonly proposedBy: 'head' | 'user';
  readonly reason: string;
  readonly role: ProjectRoleSpec;
  readonly status: RoleProposalStatus;
  readonly createdAt: string;
  /** 2.18.0 (DEC-107 · A1~B1): 제안 종류(생략 = 'create'). */
  readonly kind?: RestructureProposalKind;
  readonly title?: string;
  readonly beforeRoles?: readonly ProjectRoleSpec[];
  readonly afterRoles?: readonly ProjectRoleSpec[];
  readonly metrics?: readonly RestructureMetricItem[];
  readonly effects?: readonly string[];
  readonly tradeoffs?: readonly string[];
  readonly irreversibleNote?: string;
  readonly feedback?: string;
  /** 3.6.0 (DEC-502): 조직 개편 승인 시 자동 활성화·연결할 MCP 서버 ID 목록(최대 16개). */
  readonly mcpServerIds?: readonly string[];
}

/** 2.18.0 (DEC-107 · A3~B1): 조직 개편 예약·실행·동결 상태 푸시 페이로드. */
export type RestructurePhase = 'idle' | 'scheduled' | 'running' | 'completed' | 'failed';

export interface RestructureStatePayload {
  readonly projectId: string;
  readonly phase: RestructurePhase;
  readonly proposalId: string | null;
  readonly summary: string;
  readonly step?: { readonly current: number; readonly total: number; readonly label: string };
  readonly frozen: boolean;
  readonly updatedAt: string;
  readonly error: string | null;
}

// --- DEC-43 · DEC-44 3사 한도 컨디션 & 5탭 전역 환경설정 계약 ---

export type BotConditionTier = 'fresh' | 'tired' | 'overheated' | 'exhausted';

export interface QuotaWindowPayload {
  readonly windowLabel: '5h' | 'weekly' | 'monthly';
  readonly remainingPct: number;
  readonly usedPct: number;
  readonly resetsAt: string | null;
}

export interface CliQuotaPayload {
  readonly cli: CliId;
  readonly detectedAt: string;
  readonly installed: boolean;
  readonly loggedIn: boolean | null;
  readonly detectedPlan: string | null;
  readonly rawPlanLabel: string | null;
  readonly fiveHour: QuotaWindowPayload | null;
  readonly weekly: QuotaWindowPayload | null;
  readonly condition: BotConditionTier;
  readonly source: 'cli-live' | 'cli-plan-only' | 'unavailable';
  readonly error: string | null;
}

/**
 * 2.10.0 (TASK-138): 딥시크(5번째 AI)의 한도·가용 스냅샷. 모양은 `CliQuotaPayload`와 같고 `cli`만 'deepseek'이다.
 * 기존 `snapshots: Record<CliId, CliQuotaPayload>`(4종)에 키를 더하지 않으려고(렌더러 호환) 응답·이벤트의 별도 선택 필드 `deepseek?`로만 싣는다.
 * 공식 DeepSeek는 잔액($1.00 미만 tired, $0.20 미만 exhausted), Deploy.com은 `/models` 응답으로 상태를 보고한다. 키 값은 어디에도 싣지 않는다.
 */
export interface DeepSeekQuotaPayload extends Omit<CliQuotaPayload, 'cli'> {
  readonly cli: 'deepseek';
}

/**
 * 2.15.0 (TASK-156): Grok Build(6번째 AI)의 한도 스냅샷. 모양은 `CliQuotaPayload`와 같고 `cli`만 'grok'이다.
 * 구독형 4종 `snapshots`에 키를 더하지 않고 응답·이벤트의 별도 선택 필드 `grok?`로만 싣는다(`grok usage --json`, TASK-154 `probeGrokQuota`). 출력 원문·계정 정보는 싣지 않는다.
 */
export interface GrokQuotaPayload extends Omit<CliQuotaPayload, 'cli'> {
  readonly cli: 'grok';
}

export type OfficeTimeMode = 'auto' | 'day' | 'sunset' | 'night';
export type OfficeSeasonMode = 'auto' | 'default' | 'spring' | 'summer' | 'autumn' | 'winter' | 'halloween' | 'christmas' | 'newyear' | 'liberation' | 'hangul' | 'seollal';
export type StartViewMode = 'office' | 'chat';

// --- DEC-48 활동 잔디 대시보드(B-1) · 멀티 프로젝트 백그라운드(B-2) 계약 ---

export type ActivityEventKind = 'turn.completed' | 'report.complete' | 'task.issued' | 'approval.decided';

export interface ActivityEventRecord {
  readonly id: string;
  readonly at: string;
  /** 로컬 날짜(YYYY-MM-DD). GitHub 잔디 히트맵의 셀 키로 쓴다. */
  readonly day: string;
  readonly projectId: string;
  readonly projectName: string;
  readonly cli: CliId;
  readonly dept: string;
  readonly kind: ActivityEventKind;
  readonly title: string;
  readonly taskId: string | null;
  readonly inputTokens: number;
  readonly outputTokens: number;
  /** 2.18.0 (§5-27): 캐시 읽기 입력 토큰(선택, 생략 = 0 또는 미제공). */
  readonly cachedInputTokens?: number;
}

export interface ActivityDayBucket {
  readonly day: string;
  readonly count: number;
  readonly tokens: number;
  readonly byCli: Readonly<Record<CliId, number>>;
}

export interface ActivitySummaryResponse {
  readonly days: readonly ActivityDayBucket[];
  readonly recent: readonly ActivityEventRecord[];
  readonly totalTurns: number;
  readonly totalTokens: number;
  readonly totalReports: number;
  readonly byCli: Readonly<Record<CliId, { readonly count: number; readonly tokens: number }>>;
}

export interface ProjectBackgroundStatus {
  readonly projectId: string;
  readonly busyCount: number;
  readonly approvalCount: number;
  readonly activeClis: readonly CliId[];
  readonly watching: boolean;
}

// --- DEC-50 · DEC-51 Head 권한대행(Acting Head) + 자동 원대복귀 계약 ---

export type HeadFailoverMode = 'confirm' | 'auto' | 'manual';

export type HeadFailoverStatus =
  | 'normal'
  | 'takeover-pending'
  | 'acting'
  | 'return-pending'
  | 'all-exhausted';

export interface HeadFailoverSettings {
  readonly enabled: boolean;
  /** 취임 방식: 'confirm'(1클릭 확인, 기본) | 'auto'(0% 시 즉시 자동 취임) | 'manual'(수동 전용). */
  readonly takeoverMode: HeadFailoverMode;
  /** 원래 Head 한도 복구 시 진행 중 턴 종료(IDLE_PROMPT) 직후 자동 원대복귀 여부(기본 true). */
  readonly autoReturnOnRecovery: boolean;
  /** Head 권한대행 후보 우선순위(기본: ['agy', 'claude', 'codex', 'copilot']). */
  readonly candidatePriority: readonly CliId[];
  /** Q-125:1: Body 권한대행 후보 우선순위(6-AI, 생략 시 candidatePriority + deepseek·grok). */
  readonly bodyPriority?: readonly CliId[];
  /** 인계 브리핑에 포함할 최근 대화 턴 수(기본 10, 범위 1~30). */
  readonly handoverRecentTurns: number;
}

// --- DEC-52 · DEC-53 · DEC-56 · DEC-418 전 부서 동일 세션 인플레이스 핫스왑 권한대행 & Head 보고 대기열 계약 ---

export type RoleFailoverScope = 'Head' | 'Body';

/**
 * 동일 세션(`roleKey`) 인플레이스 드라이버/모델 핫스왑 상태(DEC-56).
 * 사용자는 같은 역할 채팅창(`roleKey`)에서 끊김 없이 대화를 이어가고,
 * 내부적으로만 `actingCli`의 격리 프로세스(`actingProviderSessionKey`)가 갈아끼워졌다가 복구 시 원대복귀한다.
 */
export interface RoleFailoverStatePayload {
  readonly projectId: string;
  readonly scope: RoleFailoverScope;
  /** 사용자가 보고 있는 원래 역할 슬롯 키(예: 'role-0', 'role-2'). UI 채널은 분리하지 않고 이 자리에서 핫스왑된다. */
  readonly roleKey: string;
  readonly status: HeadFailoverStatus;
  readonly originalCli: CliId;
  readonly originalModel: ModelSelection | null;
  readonly actingCli: CliId | null;
  readonly actingModel: ModelSelection | null;
  /** 내부 프로세스/대화 ID 격리 키(예: 'head-acting:claude', 'body-acting:role-2:copilot'). 타 부서 Body 세션과 100% 분리. */
  readonly actingProviderSessionKey: string | null;
  /** true이면 현재 roleKey 세션에 대행 드라이버가 인플레이스로 갈아끼워져 있음. */
  readonly hotSwapped: boolean;
  readonly reason: string | null;
  readonly originalResetsAt: string | null;
  readonly startedAt: string | null;
  readonly updatedAt: string;
}

export interface HeadReviewQueuedPayload {
  readonly projectId: string;
  readonly taskId: string;
  readonly ai: 'claude' | 'codex' | 'gemini' | 'copilot' | 'deepseek' | 'grok';
  readonly reportStatus: 'COMPLETE' | 'MALFORMED';
  /** Head 대기열(예약 칩 또는 즉시 전송)에 적재할 문구(예: 'TASK-042 보고 확인해'). */
  readonly prompt: string;
  readonly queuedAt: string;
}

/** 3.10.0 (DEC-545 · Q-359): 프로젝트별 디스코드 승인/실시간 대화 채널 오버라이드(숫자 17~20자리 · 생략 시 전역 기본 채널 사용). */
export interface RemoteApprovalProjectChannels {
  readonly channelId?: string;
  readonly chatChannelId?: string;
}

/** DEC-133 · DEC-139: 임시 장치 원격 승인 설정. 생략하거나 `enabled`가 false이면 원격 결정을 받지 않는다. */
export interface RemoteApprovalSettings {
  /** 생략하면 통합 컨펌함이 켜진다. */
  readonly unifiedConfirm?: boolean;
  /** 생략하면 PC 확인 코드를 사용한다. OTP는 등록을 완료해야 선택할 수 있다. */
  readonly secondFactor?: 'pc-code' | 'totp';
  readonly enabled: boolean;
  /** 결정을 낼 수 있는 외부 계정 ID(문자열 정확 일치). 비어 있으면 아무도 결정할 수 없다. */
  readonly allowedUserIds: readonly string[];
  /** 응답이 없을 때 자동 거절까지의 분(5~1440으로 제한, 기본 30). */
  readonly autoRejectMinutes: number;
  /** 2.8.0 (TASK-134 · DEC-164): 승인 카드를 올리는 디스코드 서버 텍스트 채널 ID(숫자 17~20자리). 없으면 연결해도 아무것도 보내지 않는다(DM 폴백 없음). */
  readonly channelId?: string;
  /** 3.9.0 (DEC-536 · DEC-537): 디스코드 실시간 Head 양방향 대화 브리지 활성화(생략 = false 기본 OFF). 허용된 본인 ID 메시지만 전달. */
  readonly chatBridgeEnabled?: boolean;
  /** 3.9.0 (DEC-536 · DEC-537): 실시간 대화 전용 디스코드 채널 ID(선택 · 생략 시 `channelId`를 기본 공용). */
  readonly chatChannelId?: string;
  /** 3.10.0 (DEC-542): true이면 자리비움 모드일 때만 디스코드 실시간 대화·일반 모드 알림을 허용(생략 = false 상시 허용). */
  readonly chatBridgeAwayOnly?: boolean;
  /** 3.10.0 (DEC-545 · Q-359): 프로젝트별 디스코드 송신/대화 채널 오버라이드(키: projectId · 미설정 시 전역 `channelId`/`chatChannelId` 폴백). */
  readonly projectChannels?: Readonly<Record<string, RemoteApprovalProjectChannels>>;
}

/** 원격 승인 확인 코드 화면 신호의 상태. `issued`일 때만 `code`가 있고 나머지는 null이다. */
export type RemoteApprovalChallengeState = 'issued' | 'wrong' | 'locked' | 'expired' | 'closed';

export type RemoteApprovalStatusState = 'disabled' | 'connecting' | 'connected' | 'reconnecting' | 'fatal';
export interface RemoteApprovalStatusPayload {
  readonly state: RemoteApprovalStatusState;
  readonly channelId: string | null;
  readonly hasToken: boolean;
  readonly updatedAt: string;
}

/** main → renderer `remote-approval:challenge`. `code`는 표시용 한 번만 실리며 감사·로그·파일에 남기지 않는다. */
export interface RemoteApprovalChallengePayload {
  readonly sessionId: string;
  readonly approvalId: string;
  readonly state: RemoteApprovalChallengeState;
  readonly code: string | null;
  /** 코드 만료 시각(ISO). 발급 상태가 아니면 null. */
  readonly expiresAt: string | null;
  readonly attemptsLeft: number;
}

/** DEC-238 · DEC-240: 자리비움 모드 상태(수동 ON/OFF · 종료 타이머 · Windows 화면보호기/잠금 자동 감지). */
export type AwayModeSource = 'manual' | 'system-lock' | 'lid-close';
export interface AwayModeSettings {
  readonly active: boolean;
  readonly source: AwayModeSource;
  /** 자동 해제 시각(ISO). null이면 '직접 끌 때까지' 유지. */
  readonly expiresAt: string | null;
  /** Windows 화면보호기·잠금 감지 시 자동 자리비움 전환(생략 = true). */
  readonly autoOnScreenLock?: boolean;
  /** 노트북 덮개 닫힘 시 자동 자리비움 전환(생략 = true). */
  readonly autoOnLidClose?: boolean;
  readonly updatedAt: string;
}

/** DEC-232·DEC-233: Electron 내장 WebContentsView 프리뷰어 영역 및 대상. */
export interface PreviewViewBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}
export type PreviewViewTarget =
  | { readonly type: 'file'; readonly path: string }
  | { readonly type: 'localhost'; readonly url: string };

/** DEC-148: 작업 트리(트리그래프) 대주제·작업 노드 페이로드. */
export type WorkTreeNodeStatus = 'running' | 'issued' | 'reported' | 'needs-revision' | 'done' | 'planned' | 'hold' | 'cancelled' | 'superseded';
export interface WorkTreeTopicPayload {
  readonly id: string;
  readonly title: string;
  readonly total: number;
  readonly done: number;
  readonly active: number;
  readonly isHold?: boolean;
  readonly updatedAt: string | null;
}
export interface WorkTreeNodePayload {
  readonly id: string;
  readonly topicId: string;
  readonly topicTitle: string;
  readonly title: string;
  readonly ai: 'claude' | 'codex' | 'gemini' | 'copilot' | 'deepseek' | 'grok' | null;
  readonly status: WorkTreeNodeStatus;
  readonly rawStatus: string;
  readonly dependsOn: readonly string[];
  readonly priority: '긴급' | '높음' | '보통' | '낮음' | null;
  readonly taskPath: string | null;
  readonly reportPath: string | null;
  readonly isDraft: boolean;
  readonly holdReason: string | null;
  readonly updatedAt: string | null;
}
/** 2.21.0 (DEC-275 · Q-164:1): 타임라인 항목 상태 — 결정됨 · 진행 중 · 검수 완료 · 설치판 반영(명시적 증거가 있을 때만). */
export type WorkTreeTimelineStatus = 'decided' | 'in-progress' | 'reviewed' | 'released';
export interface WorkTreeTimelineEntry {
  readonly id: string;
  readonly title: string;
  readonly at: string | null;
  readonly status: WorkTreeTimelineStatus;
  readonly taskId?: string;
  readonly decisionId?: string;
  readonly decisionArchived?: boolean;
  /** 설치판 반영 증거가 명시된 경우에만 채운다(`status: 'released'`). */
  readonly releaseVersion?: string;
}
/** 3.1.0 (Q-281:1 · DEC-430): 작업 트리 `논의·안건` 4번째 탭 페이로드. */
export type DiscussionKindPayload = 'open-question' | 'reserved-discussion' | 'draft-pending';
export interface DiscussionUpcomingPayload {
  readonly id: string;
  readonly title: string;
  readonly targetVersion: string | null;
  readonly kind: DiscussionKindPayload;
  readonly summary: string;
  readonly sourcePath: string;
}
export interface DiscussionDecisionPayload {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly rationale: string;
  readonly version: string;
  readonly archived: boolean;
  readonly relatedTasks: readonly string[];
  readonly relatedQuestions: readonly string[];
}
export interface DiscussionVersionGroupPayload {
  readonly version: string;
  readonly count: number;
  readonly items: readonly DiscussionDecisionPayload[];
}
export interface DiscussionsSummaryPayload {
  readonly upcomingCount: number;
  readonly decidedTotal: number;
  readonly latestVersion: string | null;
}
export interface ProjectDiscussionsPayload {
  readonly summary: DiscussionsSummaryPayload;
  readonly upcoming: readonly DiscussionUpcomingPayload[];
  readonly groups: readonly DiscussionVersionGroupPayload[];
}

export interface WorkTreeResponse {
  readonly ok: boolean;
  readonly topics: readonly WorkTreeTopicPayload[];
  readonly nodes: readonly WorkTreeNodePayload[];
  readonly updatedAt: string;
  readonly error: string | null;
  /** 2.21.0 (DEC-275): 작업·결정·설치판 타임라인(생략 = 빈 상태). */
  readonly timeline?: readonly WorkTreeTimelineEntry[];
  /** 3.1.0 (Q-281:1 · DEC-430): 작업 트리 `논의·안건` 4번째 탭 데이터(생략 = 미수집). */
  readonly discussions?: ProjectDiscussionsPayload;
}

/** 3.1.0 (Q-284:1 · DEC-442): GitHub Releases 앱 자동 업데이터 상태 페이로드. */
export type AppUpdateStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'not-available'
  | 'downloading'
  | 'downloaded'
  | 'unsupported'
  | 'error';
export type AppUpdateReason =
  | 'up-to-date'
  | 'offline'
  | 'no-release'
  | 'private-repo'
  | 'rate-limit'
  | 'http-error'
  | 'bad-response'
  | 'no-installer'
  | 'unsafe-url'
  | 'platform'
  | 'too-large'
  | 'checksum-mismatch'
  | 'checksum-missing'
  | 'download-failed'
  | 'not-ready'
  | 'shutdown-aborted'
  | 'spawn-failed'
  | 'file-missing';
export interface AppUpdateStatePayload {
  readonly status: AppUpdateStatus;
  readonly reason: AppUpdateReason | null;
  readonly message: string;
  readonly currentVersion: string;
  readonly latestVersion: string | null;
  readonly releaseUrl: string | null;
  readonly releaseNotes: string | null;
  readonly progressPct: number;
  readonly transferredBytes: number;
  readonly totalBytes: number;
  readonly checksumProvided: boolean;
  readonly checksumVerified: boolean;
  readonly checkedAt: string | null;
  /** 3.9.0 (DEC-536 · DEC-537): `.blockmap` 차분 다운로드를 사용했는지 여부(생략 = false). */
  readonly differentialUsed?: boolean;
  /** 3.9.0 (DEC-536 · DEC-537): `.blockmap` 블록 재사용으로 절약된 바이트 수(생략 = 0). */
  readonly savedBytes?: number;
}

/** 3.9.0 (DEC-536 · DEC-537): 개발자 모드 설정(기본 OFF · Electron 샌드박스·DEC-33 CSP·비밀키·치명 4종·계약은 절대 불변). */
export interface DeveloperModeCliOverride {
  readonly executablePath?: string;
  readonly extraArgs?: readonly string[];
}
export interface DeveloperModePolicyException {
  readonly id: string;
  readonly projectId: string;
  readonly kind: 'command-prefix' | 'path-prefix';
  readonly pattern: string;
  readonly reason: string;
  readonly createdAt: string;
}
export interface DeveloperModeSettings {
  readonly enabled: boolean;
  readonly policyExceptions?: readonly DeveloperModePolicyException[];
  readonly cliOverrides?: Readonly<Partial<Record<CliId, DeveloperModeCliOverride>>>;
}
export interface DeveloperModeDiagnosticsPayload {
  readonly enabled: boolean;
  readonly immutableCoreLocked: true;
  readonly activePreviewViews: number;
  readonly policyExceptionCount: number;
  readonly cliOverrideCount: number;
  readonly recentErrors: readonly string[];
  readonly recentAudits: readonly string[];
  readonly capturedAt: string;
}

/** 3.1.0 (DEC-423 · DEC-440 · DEC-443): 임시 Set-UP 4단계 오케스트레이터 상태·액션 계약. */
export type SetupSessionStep = 1 | 2 | 3 | 4;
export type SetupSessionPhase =
  | 'interviewing'
  | 'plan-review'
  | 'org-design'
  | 'notice-pending'
  | 'applying'
  | 'completed'
  | 'aborted'
  | 'error';
export type SetupSessionOrgMode = 'recommended' | 'single-ai-split' | 'single-ai-merged' | 'custom';
/** 3.4.0 (DEC-473): Set-UP 2단계 팀 운영 성향 1~5단계(1=최고 속도 · 2=속도 우선 · 3=균형 · 4=효율 우선 · 5=최대 절약). */
export type SetupSessionEfficiencyStage = 1 | 2 | 3 | 4 | 5;
export type SetupSessionApplyStepId =
  | 'hub-structure'
  | 'plan-doc'
  | 'roster-and-rules'
  | 'bind-sessions'
  | 'archive-and-retire';
export type SetupSessionApplyStepStatus = 'pending' | 'running' | 'done' | 'aborted';
export interface SetupSessionApplyStepPayload {
  readonly id: SetupSessionApplyStepId;
  readonly status: SetupSessionApplyStepStatus;
}
export interface SetupSessionInterviewAxesPayload {
  readonly goal: boolean;
  readonly audience: boolean;
  readonly mvpFeatures: boolean;
  readonly stackAndConstraints: boolean;
}
export interface SetupSessionPlanSummaryPayload {
  readonly referenceFiles?: readonly string[];
  readonly topic: string;
  readonly goal: string;
  readonly audience: string;
  readonly mvpFeatures: readonly string[];
  readonly stackAndConstraints: string;
  readonly outOfScope: string;
}
export type SetupInterviewDepthDto = 'quick' | 'deep';
export interface SetupDecisionOptionPayload {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly recommended?: boolean;
}
export interface SetupDecisionNodePayload {
  readonly id: string;
  readonly branch: 'goal' | 'core-flow' | 'user-scenario' | 'data-state' | 'edge-failure' | 'scope-cut' | 'ux-polish';
  readonly question: string;
  readonly options: readonly SetupDecisionOptionPayload[];
  readonly recommendedOptionId: string;
}
export interface SetupSessionInterviewPayload {
  readonly depth?: SetupInterviewDepthDto;
  readonly maxRounds?: number;
  readonly currentNode?: SetupDecisionNodePayload | null;
  readonly resolvedDecisionIds?: readonly string[];
  readonly canFinishEarly?: boolean;
  readonly round: number;
  readonly clarityPct: number;
  readonly axes: SetupSessionInterviewAxesPayload;
  readonly planDraft: SetupSessionPlanSummaryPayload;
  readonly revisionCount: number;
  readonly lastQuestion: string | null;
}
export interface SetupSessionOrgPayload {
  readonly mode: SetupSessionOrgMode;
  readonly tradeoffsNote: string;
  readonly roles: readonly ProjectRoleSpec[];
  readonly noticeAcknowledged: boolean;
  /** 3.4.0 (DEC-473): 현재 선택된 1~5단계(생략 시 기존 mode 기반 해석). */
  readonly efficiencyStage?: SetupSessionEfficiencyStage;
  /** 3.4.0 (DEC-473): 1단계 프로젝트 윤곽 + 보유 요금제 토큰 여유량 기반 Set-UP 자동 추천 단계. */
  readonly recommendedEfficiencyStage?: SetupSessionEfficiencyStage;
  /** 3.4.0 (DEC-473): 자동 추천 단계 산출 근거 한 줄. */
  readonly recommendedEfficiencyReason?: string;
}
export interface SetupSessionStatePayload {
  readonly projectId: string;
  readonly step: SetupSessionStep;
  readonly phase: SetupSessionPhase;
  readonly locked: boolean;
  readonly active: boolean;
  readonly retired: boolean;
  readonly projectName: string;
  readonly plans: PersonalPlansConfig;
  readonly interview: SetupSessionInterviewPayload;
  readonly org: SetupSessionOrgPayload;
  readonly applySteps: readonly SetupSessionApplyStepPayload[];
  readonly handoverPrompt: string;
  readonly lastError: string | null;
}
export interface SetupModelCandidatePayload {
  readonly cli: CliId;
  readonly aiKey: 'claude' | 'codex' | 'gemini' | 'copilot' | 'deepseek' | 'grok';
  readonly label: string;
  readonly model: string;
  readonly effort: string;
  readonly plan: string;
  readonly score: number;
  readonly recommended: boolean;
}
export interface SetupAttachmentInputDto {
  readonly name: string;
  readonly sourcePath?: string;
  readonly bytesBase64?: string;
  readonly mimeType?: string;
}

export type SetupSessionActionRequest =
  | { readonly type: 'start'; readonly topic?: string; readonly attachments?: readonly SetupAttachmentInputDto[] }
  | { readonly type: 'answer'; readonly text: string; readonly attachments?: readonly SetupAttachmentInputDto[] }
  | { readonly type: 'revise-plan'; readonly feedback: string; readonly attachments?: readonly SetupAttachmentInputDto[] }
  | { readonly type: 'set-depth'; readonly depth: SetupInterviewDepthDto }
  | { readonly type: 'finish-early' }
  | { readonly type: 'confirm-plan' }
  | { readonly type: 'set-org-mode'; readonly mode: SetupSessionOrgMode }
  | { readonly type: 'set-efficiency-stage'; readonly stage: SetupSessionEfficiencyStage }
  | { readonly type: 'set-custom-roles'; readonly roles: readonly ProjectRoleSpec[] }
  | { readonly type: 'ack-notice' }
  | { readonly type: 'apply'; readonly transcript?: string }
  | { readonly type: 'abort' };

/** 2.19.0 (DEC-261 · Q-145:1): 구독형 3-AI(Claude·Codex·Grok) API 토큰 사용 안전 모드. */
export type ApiTokenMode = 'off' | 'on-exhausted' | 'always';
export type ApiTokenCliId = 'claude' | 'codex' | 'grok';
export type ApiTokenModesConfig = Readonly<Partial<Record<ApiTokenCliId, ApiTokenMode>>>;

/** 2.20.0 (DEC-264 · Q-147:2) · 3.5.0 (DEC-312 2단계 · DEC-409): 5-AI Windows Computer Use 활성화 여부(생략 = 전부 false 꺼짐). */
export interface ComputerUseSettings {
  readonly skydivePolicy?: ComputerUseSkydivePolicy;
  readonly claude?: boolean;
  readonly codex?: boolean;
  readonly grok?: boolean;
  readonly agy?: boolean;
  readonly copilot?: boolean;
}

/** 3.5.0 (DEC-335 · DEC-409): 현재 화면 제어 1-AI 락 보유자 정보. */
export interface ComputerUseHolder {
  readonly sessionId: string;
  readonly projectId: string;
  readonly roleKey: string;
  readonly dept: string;
  readonly cli: CliId;
  readonly acquiredAt: string;
  readonly lastTool?: string;
}

/** 3.5.0 (DEC-409 ③): 작업 단위 Computer Use 1회 허가 상태(작업 종료·중단·E-STOP 시 자동 회수). */
export interface ComputerUseGrantState {
  readonly sessionId: string;
  readonly projectId: string;
  readonly roleKey: string;
  readonly dept: string;
  readonly cli: CliId;
  readonly taskId: string | null;
  readonly grantedAt: string;
}

/** 3.5.0 (DEC-335 · DEC-409): 상단 `"AI가 화면을 제어 중입니다"` 배너·1-AI 락·1회 허가 실시간 브로드캐스트. */
export interface ComputerUseStatePayload {
  readonly skydive?: ComputerUseSkydiveStatePayload;
  readonly active: boolean;
  readonly holder: ComputerUseHolder | null;
  readonly grant: ComputerUseGrantState | null;
}

export type ComputerUseSkydivePolicy = 'diff-only' | 'auto-hybrid' | 'always-live';

export interface ComputerUseSkydiveStatePayload {
  readonly policy: ComputerUseSkydivePolicy;
  readonly mode: 'active-fast-diff' | 'awaiting-initial-confirm' | 'active-live' | 'stopped';
  readonly liveConfirmed: boolean;
  readonly humanOverridden: boolean;
  readonly pendingReason?: string | null;
}

export interface ComputerUseOverlayEventPayload {
  readonly id: string;
  readonly action: 'click' | 'scroll' | 'type' | 'key';
  readonly x?: number;
  readonly y?: number;
  readonly label: string;
  readonly ttlMs: number;
  readonly at: number;
}

/** 2.19.0 (Q-27:2 · DEC-95): 안전 종료 프로토콜 진행 상태 페이로드. */
export type ShutdownStepId = 'handover' | 'suspend-bodies' | 'stop-sessions' | 'cleanup' | 'quit';
export type ShutdownStepStatus = 'pending' | 'running' | 'done' | 'skipped' | 'failed';
export type ShutdownKind = 'normal' | 'cancelled' | 'forced';
export type ShutdownFlowStatus = 'idle' | 'running' | 'cancelled' | 'forced' | 'finished';
export type BodySuspendResult = 'suspended' | 'idle' | 'failed' | 'timeout';
export type HeadSummaryStatus = 'pending' | 'running' | 'included' | 'skipped';
export type HeadSummarySkipReason = 'no-head' | 'busy' | 'timeout' | 'error' | 'empty';

export interface ShutdownStepState {
  readonly id: ShutdownStepId;
  readonly status: ShutdownStepStatus;
  readonly startedAt: number | null;
  readonly finishedAt: number | null;
  readonly timeoutMs: number;
  readonly detail: string | null;
}

export interface BodySuspendRecord {
  readonly sessionKey: string;
  readonly dept: string;
  readonly ai: string;
  readonly taskId: string | null;
  readonly position: string;
  readonly result: BodySuspendResult;
  readonly error: string | null;
}

export interface ShutdownProgressPayload {
  readonly runId: string;
  readonly kind: ShutdownKind;
  readonly flow: ShutdownFlowStatus;
  readonly startedAt: number | null;
  readonly finishedAt: number | null;
  readonly steps: readonly ShutdownStepState[];
  readonly bodies: readonly BodySuspendRecord[];
  readonly headSummary: { readonly status: HeadSummaryStatus; readonly reason: HeadSummarySkipReason | null };
  readonly handover: { readonly path: string; readonly written: boolean; readonly truncated: boolean; readonly error: string | null };
  readonly forcedMarkerWritten: boolean;
}

/** 3.3.0 (Q-289:1 · DEC-427): 메인 프로세스 오피스(.xlsx/.docx) 파싱 결과. */
export interface PreviewOfficeXlsxSheet {
  readonly name: string;
  readonly rows: readonly (readonly string[])[];
  readonly truncated: boolean;
}

export type PreviewOfficeDocxBlock =
  | { readonly kind: 'heading'; readonly level: 1 | 2 | 3 | 4 | 5 | 6; readonly text: string }
  | { readonly kind: 'paragraph'; readonly text: string }
  | { readonly kind: 'table'; readonly rows: readonly (readonly string[])[] };

export type PreviewOfficeParseResponse =
  | { readonly ok: true; readonly kind: 'xlsx'; readonly sheets: readonly PreviewOfficeXlsxSheet[]; readonly totalSheets: number }
  | { readonly ok: true; readonly kind: 'docx'; readonly blocks: readonly PreviewOfficeDocxBlock[]; readonly truncated: boolean }
  | { readonly ok: false; readonly reason: 'not-allowed' | 'not-found' | 'too-large' | 'unsupported' | 'parse-failed'; readonly error: string };

/** 3.3.0 (DEC-405 · DEC-424 · DEC-457): 부서별 외부 MCP 도구함 렌더러 표시 페이로드(비밀 원문 0바이트). */
export interface McpToolboxServerView {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly preset: boolean;
  readonly enabled: boolean;
  readonly requiredEnv: readonly string[];
  /** OS 환경변수 존재 여부 boolean만(키 값·길이·앞글자 절대 금지). */
  readonly envPresent: Readonly<Record<string, boolean>>;
  readonly hasWriteTools: boolean;
  readonly local: boolean;
  readonly command: string;
  readonly args: readonly string[];
  /** 3.8.0 (DEC-519): 무료 사용 가능 여부 · 활용 시나리오 · 주요 제공 도구 · PowerShell OS 환경변수 설정 1줄 안내(비밀값 금지). */
  readonly free?: boolean;
  readonly useCases?: readonly string[];
  readonly providedTools?: readonly string[];
  readonly envSetupHint?: string;
}

/** 3.8.0 (DEC-519): 프로젝트·부서별 실제 MCP 연결 및 건너뜀 사유 실시간 스냅샷. */
export interface McpRoleSkippedEntry {
  readonly serverId: string;
  readonly reason: 'estop' | 'disabled' | 'unbound' | 'missing-env' | 'missing-launch' | 'unknown';
  readonly envKeys?: readonly string[];
}

export interface McpRoleRuntimeStatus {
  readonly active: readonly string[];
  readonly skipped: readonly McpRoleSkippedEntry[];
}

/** 3.8.0 (DEC-519): 외부 MCP 서버 5초 핸드셰이크(`initialize` + `tools/list`) 연결 점검 결과. */
export interface McpConnectionTestResult {
  readonly ok: boolean;
  readonly serverId: string;
  readonly toolCount: number;
  readonly tools: readonly string[];
  readonly latencyMs: number;
  readonly error: string | null;
}

export interface McpToolboxViewPayload {
  readonly servers: readonly McpToolboxServerView[];
  readonly roleBindings: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>>;
  readonly roleStatuses?: Readonly<Record<string, Readonly<Record<string, McpRoleRuntimeStatus>>>>;
}

/** 3.3.0 (DEC-459 · DEC-465 · Q-291:1): 허브 중계 메시징 3단 판정 및 초경량 막힘 핑 페이로드. */
export type InboundMessageVerdict = 'delivered' | 'held' | 'refused';

export interface BlockerPingItemPayload {
  readonly id: string;
  readonly projectId: string;
  readonly roleKey: string;
  readonly dept: string;
  readonly taskId: string;
  readonly reason: string;
  readonly need: string;
  readonly createdAt: string;
  readonly resolved: boolean;
}

export interface BlockerPingStatePayload {
  readonly projectId: string;
  readonly pings: readonly BlockerPingItemPayload[];
}

/** 3.4.0 (DEC-466): 채팅 셸 코드 블록 원클릭 안전 실행 응답. */
export type ShellCodeBlockRunResponse =
  | { readonly ok: false; readonly runId: string; readonly blocked: true; readonly reason: string; readonly error?: string }
  | { readonly ok: false; readonly runId: string; readonly requiresConfirm: true; readonly hardBlockedReasons: readonly string[] }
  | {
      readonly ok: boolean;
      readonly runId: string;
      readonly exitCode: number | null;
      readonly stdout: string;
      readonly stderr: string;
      readonly truncated: boolean;
      readonly timedOut: boolean;
      readonly aborted: boolean;
    };

/** 3.10.0 (DEC-541 · Q-357: 1안): 2단 하이브리드 대용량 파일 드라이브 백업 타입(PC 드라이브 폴더 기본 + Google Drive API v3 선택). */
export type DriveBackupMode = 'local-folder' | 'google-drive';

export interface DriveBackupSettings {
  readonly enabled: boolean;
  readonly mode: DriveBackupMode;
  /** Google Drive for Desktop(G:\) · OneDrive · NAS 등 로컬 동기화 드라이브 폴더 경로. */
  readonly localFolderPath?: string;
  /** Google Drive API 대상 폴더 ID(선택, 비우면 Drive 루트 하위 AI-Stro-Backups). */
  readonly googleDriveFolderId?: string;
  /** 대용량 파일 자동 탐지 기준 크기(MB, 1~10240, 기본 10). */
  readonly minFileSizeMb: number;
  /** 사용자 추가 제외 패턴(비밀 파일 `.env`/`.pem`/`.key` 등은 항상 강제 제외). */
  readonly excludePatterns?: readonly string[];
}

export interface DriveBackupCandidate {
  readonly relativePath: string;
  readonly sizeBytes: number;
  readonly mtimeIso: string;
}

export interface DriveBackupFileEntry {
  readonly relativePath: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly deduplicated: boolean;
  readonly remoteFileId?: string;
}

export interface DriveBackupRecord {
  readonly backupId: string;
  readonly projectId: string;
  readonly createdAt: string;
  readonly mode: DriveBackupMode;
  readonly targetSummary: string;
  readonly totalBytes: number;
  readonly deduplicatedCount: number;
  readonly files: readonly DriveBackupFileEntry[];
}

/** 3.11.0 (DEC-558): 로컬 AI 공급자 종류. */
export type LocalAiProviderKind = 'ollama' | 'lmstudio' | 'openai-compatible';

/** 3.11.0 (DEC-558): 로컬 AI 전역 설정(평문 API 키는 절대 저장하지 않는다). */
export interface LocalAiSettings {
  readonly enabled: boolean;
  readonly provider: LocalAiProviderKind;
  readonly baseUrl: string;
  readonly model: string;
  readonly headAllowed: boolean;
  readonly bodyHelperEnabled: boolean;
}

/** 3.11.0 (DEC-558): 로컬 AI 서버에서 감지된 모델 메타데이터. */
export interface LocalAiModelDto {
  readonly id: string;
  readonly size?: number;
}

/** 3.11.0 (DEC-558): 로컬 AI 엔드포인트 1건의 자동 감지 결과. */
export interface LocalAiProbeResultDto {
  readonly kind: LocalAiProviderKind;
  readonly baseUrl: string;
  readonly reachable: boolean;
  readonly models: readonly LocalAiModelDto[];
  readonly error?: string;
}

/** 3.11.0 (DEC-558): `local-ai:probe` 요청. */
export interface LocalAiProbeRequest {
  readonly customBaseUrl?: string;
  readonly timeoutMs?: number;
}

/** 3.11.0 (DEC-558): `local-ai:probe` 응답. */
export interface LocalAiProbeResponse {
  readonly endpoints: readonly LocalAiProbeResultDto[];
}

/** 3.21.0: 실험실 디자인·전문 용어 실시간 도우미 9개 분야 팩 ID. */
export type DesignLexiconPackId =
  | 'ui-core'
  | 'report-dataviz'
  | 'game-ui'
  | 'camera-lighting'
  | 'diagrams-flow'
  | 'writing-docs'
  | 'audio-haptics'
  | 'auth-pricing'
  | 'threed-materials';

export interface GlobalAppSettings {
  readonly theme: 'nocturne' | 'paper';
  readonly defaultStartView: StartViewMode;
  readonly officeTimeMode: OfficeTimeMode;
  /** DEC-45: 오피스 특수 시즌 배경(기본 'auto' = 현실 날짜 기준 자동 적용). */
  readonly officeSeasonMode?: OfficeSeasonMode;
  /** 2.22.0 (DEC-324 · Q-229 · TASK-221): 캐릭터 이름표(캐릭터 아래 이름 글귀) 숨김. 생략 = false(표시). */
  readonly officeHideBotNames?: boolean;
  /** 2.22.0 (DEC-324 · Q-229 · TASK-221): 호실 이름표(지휘실·사무실·보건실·묘지·컨펌 보드 글귀) 숨김. 생략 = false(표시). */
  readonly officeHideRoomNames?: boolean;
  readonly officeAnimation: '2fps' | 'static';
  /** DEC-51: 새 프로젝트·미설정 프로젝트의 기본 편집 권한 모드('ask' 전부묻기 | 'accept-edits' 편집 자동 허용 | 'proactive' 능동적 처리 | 'plan' 행동 X·계획만). 기본 'ask'. */
  readonly defaultPermissionMode?: ChatPermissionMode;
  /** 3.2.0 (DEC-456 · DEC-463 · Q-290:2): 2단계 6-AI 경량 AI 안전 분류기 활성화 여부(생략 = true 기본 ON, 하드 치명 6종 우회 불가). */
  readonly safetyClassifierEnabled?: boolean;
  /** 3.3.0 (Q-290:2 · DEC-457): Claude Code 실험 Code Mode(`CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1`) 활성화 토글(생략 = false 기본 OFF). */
  readonly claudeCodeMode?: boolean;
  /** 3.21.0: 실험실 디자인·전문 용어 실시간 도우미 마스터 토글(생략 = false 기본 OFF). */
  readonly experimentalDesignLexicon?: boolean;
  /** 3.21.0: 실험실 디자인·전문 용어 도우미 활성 분야 팩 목록(생략 = 기본 3팩 ['ui-core', 'report-dataviz', 'game-ui']). */
  readonly experimentalDesignLexiconPacks?: readonly DesignLexiconPackId[];
  /** DEC-50 · DEC-51: Head/Body 권한대행 및 자동 원대복귀 정책. */
  readonly headFailover?: HeadFailoverSettings;
  /** DEC-52: 비크리티컬 지시서 자동 배정 + Head 권장 모델 자동 적용 여부(기본 true). */
  readonly autoDispatch?: boolean;
  /** DEC-55: 4-AI 잔여 한도 0토큰 백그라운드 자동 갱신 주기(초, 기본 180, 범위 60~900). */
  readonly quotaPollIntervalSec?: number;
  /** DEC-133 · DEC-139: 임시 장치 원격 승인(생략 = 꺼짐). */
  readonly remoteApproval?: RemoteApprovalSettings;
  /** DEC-238 · DEC-240: 자리비움 모드 설정·현재 상태(생략 = 꺼짐 + 화면보호기 자동 감지 켜짐). */
  readonly awayMode?: AwayModeSettings;
  /** 2.19.0 (DEC-261): Claude·Codex·Grok API 토큰 사용 안전 모드(생략 = 전부 'off' 구독 전용). */
  readonly apiTokenModes?: ApiTokenModesConfig;
  /** 2.20.0 (DEC-264): Claude·Codex Windows Computer Use 활성화 설정(생략 = 양쪽 false 꺼짐). */
  readonly computerUse?: ComputerUseSettings;
  /** 3.9.0 (DEC-536 · DEC-537): 개발자 모드 설정(생략 = 꺼짐 · 안전 코어 절대 불변). */
  readonly developerMode?: DeveloperModeSettings;
  /** 3.10.0 (DEC-541 · Q-357: 1안): 2단 하이브리드 대용량 파일 드라이브 백업 설정(생략 = 꺼짐 · 토큰은 safeStorage 별도 암호화 보관). */
  readonly driveBackup?: DriveBackupSettings;
  /** 3.11.0 (DEC-558): 로컬 AI(Ollama · LM Studio · OpenAI 호환 서버) 설정(생략 = 꺼짐 · 평문 API 키 미저장). */
  readonly localAi?: LocalAiSettings;
  /** 3.10.0 (DEC-544 · Q-358: 1안): 구글 딥마인드 5단계 딥리서치 자료조사 모드(생략 = false 기본 OFF · 꺼짐 상태에서도 채팅 문구 요청 시 1회 적용). */
  readonly deepResearchMode?: boolean;
  /** 3.10.0 (DEC-550): UI 표시 언어('ko' | 'en' · 생략 = 'ko' · 'en' 선택 시 한국 전용 시즌 자동 숨김). */
  readonly language?: 'ko' | 'en';
  /** 3.10.0 (DEC-553): 채팅 작성창 목록 자동 서식 채우기(`1.` → `2.`, `-` → `-` · 생략 = true 기본 ON · 설정에서 비활성화 가능). */
  readonly autoListFormat?: boolean;
  /** TASK-538 (DEC-594): 상단 바 [📱 Android 화면] 버튼 항상 표시(생략/false = Android 신호가 감지될 때만 자동 표시). */
  readonly showAndroidDockButton?: boolean;
  /** DEC-43 기본 경계: 피곤(15~30%), 고열(1~15%), 방전(0%). */
  readonly quotaTiredMaxPct: number;
  readonly quotaOverheatedMaxPct: number;
  /** 초고비용 모델(Astra·Fable·xhigh/max/ultra) 자동 추천 허용 여부(기본 false). */
  readonly allowAutoRecommendHighCost: boolean;
  /** DEC-44: 감지 불가/사용 제외 시 폴백으로 쓰는 개인 요금제 설정. */
  readonly fallbackPlans: PersonalPlansConfig;
  /** DEC-48(A-2): CLI 캐시가 낡았을 때 설정 탭 1에서 사용자가 수동 보정한 요금제(지정된 AI는 자동 감지보다 우선). */
  readonly planOverrides?: Partial<PersonalPlansConfig>;
  readonly notifications: {
    readonly onApproval: boolean;
    readonly onReportComplete: boolean;
    readonly onQuotaAlert: boolean;
  };
  readonly defaultProjectsDir: string;
  readonly terminalFontSize: number;
}

/** 3.13.0 (DEC-563): 원격 기기 신뢰 등급. `readonly` 관제 전용 · `standard` 표준(치명 OTP) · `trusted` 신뢰 기기(OTP 면제). */
export type DeviceTrustTier = 'readonly' | 'standard' | 'trusted';

/** 인앱 Android 빌드 도구 진행 단계(3.13.0 · DEC-562). */
export type AndroidBuildPhase =
  | 'idle'
  | 'downloading-jdk'
  | 'extracting-jdk'
  | 'downloading-sdk'
  | 'installing-sdk-packages'
  | 'installing-capacitor'
  | 'building-web'
  | 'syncing-capacitor'
  | 'building-apk'
  | 'done'
  | 'failed'
  | 'removing';

/** 3.13.0 (DEC-562): 인앱 선택적 Android 빌드 도구 상태. 기본 설치기 용량은 0바이트 늘지 않는다. */
export interface AndroidToolchainStatus {
  readonly jdkInstalled: boolean;
  readonly jdkVersion: string | null;
  readonly jdkPath: string | null;
  readonly sdkInstalled: boolean;
  readonly sdkPath: string | null;
  readonly capacitorReady: boolean;
  readonly readyToBuild: boolean;
  readonly estimatedDownloadMb: number;
  readonly lastApkPath: string | null;
  readonly lastBuiltAt: string | null;
  readonly lastError: string | null;
}

/** 3.13.0 (DEC-562): `android-builder:progress` 이벤트 payload. */
export interface AndroidBuildProgressPayload {
  readonly phase: AndroidBuildPhase;
  readonly percent: number;
  readonly message: string;
}

/** 렌더러 → 메인, 응답이 있는 호출(ipcRenderer.invoke). */
export interface RemoteHostDeviceSummary {
  readonly deviceId: string;
  readonly deviceName: string;
  readonly platform: string;
  readonly pairedAt: number;
  readonly trustTier: DeviceTrustTier;
}

export interface RemoteHostConfigUpdate {
  enabled?: boolean;
  tunnelMode?: 'lan' | 'quick' | 'named';
  namedTunnelDomain?: string;
  namedTunnelToken?: string;
  githubToken?: string;
  gistId?: string;
}

export interface RemoteHostPrerequisitesPayload {
  readonly tailscaleDetected?: boolean;
  readonly tailscaleUrl?: string | null;
  readonly ghCliLoggedIn?: boolean;
  readonly totpEnrolled: boolean;
  readonly encryptionAvailable: boolean;
  readonly cloudflaredInstalled: boolean;
  readonly cloudflaredVersion: string | null;
  readonly hasGithubToken: boolean;
  readonly namedTunnelDomainSet: boolean;
  readonly hasNamedTunnelToken: boolean;
  readonly readyForMode: {
    readonly lan: boolean;
    readonly quick: boolean;
    readonly named: boolean;
  };
  readonly missingByMode: {
    readonly lan: readonly string[];
    readonly quick: readonly string[];
    readonly named: readonly string[];
  };
}

export interface RemoteHostStatusPayload {
  readonly tailscaleUrl?: string | null;
  readonly enabled: boolean;
  readonly running: boolean;
  readonly tunnelMode: 'lan' | 'quick' | 'named';
  readonly lanUrl: string | null;
  readonly namedTunnelDomain: string | null;
  readonly quickTunnelUrl: string | null;
  readonly gistId: string | null;
  readonly gistLastSyncAt: string | null;
  readonly connectedDevices: number;
  readonly devices: readonly RemoteHostDeviceSummary[];
  readonly lastError: string | null;
  readonly hasNamedTunnelToken: boolean;
  readonly hasGithubToken: boolean;
  readonly encryptionAvailable: boolean;
  readonly prerequisites?: RemoteHostPrerequisitesPayload;
}

export type PluginScope = 'global' | 'project';

export interface ManagedPluginDto {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly version: string;
  readonly scope: PluginScope;
  readonly origin: 'downloaded' | 'imported';
  readonly sourceKind: 'github' | 'local' | 'pc-import';
  readonly targetClis: readonly ('all' | 'agy' | 'claude' | 'codex' | 'copilot' | 'grok' | 'deepseek')[];
  readonly enabled: boolean;
  readonly installedAt: string;
  readonly updatedAt: string;
  readonly entryKind: 'plugin' | 'skill' | 'bundle';
  readonly fileCount: number;
  readonly totalBytes: number;
  readonly manifestSha256: string;
}

export interface DiscoveredPcPluginDto {
  readonly candidateId: string;
  readonly name: string;
  readonly description: string;
  readonly sourceCli: 'agy' | 'claude' | 'codex' | 'copilot' | 'agents';
  readonly entryKind: 'plugin' | 'skill' | 'bundle';
  readonly alreadyImported: boolean;
  readonly fileCount: number;
  readonly totalBytes: number;
}

export type AndroidConnectedDeviceKind = 'emulator' | 'usb-device';

export interface AndroidConnectedDeviceDto {
  readonly serial: string;
  readonly state: string;
  readonly kind: AndroidConnectedDeviceKind;
  readonly model?: string;
  readonly product?: string;
  readonly device?: string;
}

export interface AndroidEmulatorStatusDto {
  readonly sdkPath: string | null;
  readonly adbPath: string | null;
  readonly emulatorPath: string | null;
  readonly avdManagerPath: string | null;
  readonly emulatorInstalled: boolean;
  readonly avds: readonly string[];
  readonly devices: readonly AndroidConnectedDeviceDto[];
  readonly usbDebuggingGuide: readonly string[];
}

export interface ScrcpyServerStatusDto {
  readonly installed: boolean;
  readonly version: string;
  readonly serverPath: string | null;
  readonly fileSizeBytes: number;
}

export type ScrcpyMirrorControlInputDto =
  | {
      readonly type: 'touch';
      readonly action: 'down' | 'move' | 'up';
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
    }
  | {
      readonly type: 'scroll';
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly hScroll: number;
      readonly vScroll: number;
    }
  | {
      readonly type: 'keycode';
      readonly action: 'down' | 'up';
      readonly keycode: number;
      readonly metaState?: number;
    }
  | {
      readonly type: 'text';
      readonly text: string;
    }
  | {
      readonly type: 'rotate';
    };

export interface RemoteClientSavedSessionDto {
  readonly hostId: string;
  readonly hostName: string;
  readonly deviceId: string;
  readonly deviceSecret: string;
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly lanUrl?: string;
  readonly tailscaleUrl?: string;
  readonly namedTunnelUrl?: string;
  readonly gistId?: string;
  readonly gistEncKeyBase64?: string;
  readonly trustTier?: DeviceTrustTier;
  readonly savedAt: number;
}

export type RemoteEmulatorInputDto = ScrcpyMirrorControlInputDto;

export interface RemoteEmulatorFrameDto {
  readonly serial: string;
  readonly format: 'h264' | 'jpeg' | 'png';
  readonly isConfig?: boolean;
  readonly isKeyFrame?: boolean;
  readonly width: number;
  readonly height: number;
  readonly dataBase64: string;
  readonly at: number;
}

export interface ScrcpyMirrorFrameEventDto {
  readonly serial: string;
  readonly kind: 'config' | 'keyframe' | 'delta' | 'png-fallback';
  readonly ptsUs: number;
  readonly width: number;
  readonly height: number;
  readonly dataBase64: string;
}

export interface ApkInspectResultDto {
  readonly apkPath: string;
  readonly fileName: string;
  readonly fileSizeBytes: number;
  readonly sha256: string;
  readonly entryCount: number;
  readonly hasManifest: boolean;
  readonly hasDex: boolean;
  readonly hasCapacitorWeb: boolean;
  readonly packageName: string | null;
  readonly versionName: string | null;
  readonly versionCode: string | null;
  readonly appLabel: string | null;
  readonly minSdkVersion: string | null;
  readonly targetSdkVersion: string | null;
  readonly aapt2Used: boolean;
}

export const REMOTE_QUEUED_MAX_TEXT = 100_000;
export const REMOTE_QUEUED_MAX_ITEMS = 100;

export interface RemoteQueuedChatItem {
  readonly id: string;
  readonly text: string;
  readonly createdAt: string;
  readonly attachmentCount?: number;
}

interface RemoteQueuedChatSnapshot {
  readonly projectId: string;
  readonly roleKey: string;
  readonly items: readonly RemoteQueuedChatItem[];
}

interface RemoteQueuedChatCommand {
  readonly projectId: string;
  readonly roleKey: string;
  readonly action: 'add' | 'edit' | 'remove' | 'send-now' | 'force-send';
  readonly itemId?: string;
  readonly text?: string;
  /** 3.22.0: `add` · `force-send`에 붙이는 호스트 저장 첨부(`chat:stage-image` 경로). */
  readonly attachments?: readonly ChatPathAttachment[];
}

/** 3.25.0: 호스트가 클라이언트 PC에 요청할 수 있는 동작. */
export type PeerAgentActionKind =
  | 'peer:status'
  | 'peer:adb-devices'
  | 'peer:list-staging'
  | 'peer:adb-install-apk'
  | 'peer:adb-launch-app'
  | 'peer:transfer-file'
  | 'peer:exec-shell';

/** 3.25.0: 클라이언트 PC가 스스로 정하는 원격 허용 단계(기본 `off`). */
export type PeerAgentAllowLevel = 'off' | 'detect-only' | 'device-patch' | 'full-with-approval' | 'full-auto';

export interface PeerAdbDeviceDto {
  readonly serial: string;
  readonly state: string;
  readonly model?: string;
  readonly device?: string;
  readonly transportId?: string;
}

export interface PeerAgentSummaryDto {
  readonly deviceId: string;
  readonly hostname: string;
  readonly platform: string;
  readonly appVersion: string;
  readonly allowLevel: PeerAgentAllowLevel;
  readonly adbAvailable: boolean;
  readonly adbDevices: readonly PeerAdbDeviceDto[];
  readonly lastSeenAt: number;
}

export interface IpcInvokeMap extends IpcV2ChatInvokeMap {
  'peer-agent:list': { request: Record<string, never>; response: { readonly peers: readonly PeerAgentSummaryDto[] } };
  'peer-agent:dispatch': {
    request: {
      readonly deviceId: string;
      readonly projectId: string;
      readonly action: PeerAgentActionKind;
      readonly payload?: Readonly<Record<string, unknown>>;
      /** `peer:adb-install-apk`에서 지정하면 호스트 최신 APK 티켓을 payload에 넣는다. */
      readonly apkTarget?: 'mobile' | 'tablet';
      readonly approved?: boolean;
      readonly timeoutMs?: number;
    };
    response: {
      readonly ok: boolean;
      readonly decision?: 'allow' | 'require-approval' | 'deny';
      readonly riskTier?: 'R0' | 'R1' | 'R2' | 'R3';
      readonly result?: unknown;
      readonly error?: string;
    };
  };
  'peer-agent:local-status': {
    request: Record<string, never>;
    response: {
      readonly hostname: string;
      readonly platform: string;
      readonly appVersion: string;
      readonly allowLevel: PeerAgentAllowLevel;
      readonly adbAvailable: boolean;
      readonly adbDevices: readonly PeerAdbDeviceDto[];
    };
  };
  'peer-agent:local-config': {
    request: { readonly allowLevel: PeerAgentAllowLevel };
    response: { readonly ok: boolean; readonly allowLevel: PeerAgentAllowLevel; readonly error?: string };
  };
  'peer-agent:local-exec': {
    request: {
      readonly requestId: string;
      readonly action: PeerAgentActionKind;
      readonly payload?: Readonly<Record<string, unknown>>;
      readonly approved?: boolean;
    };
    response: { readonly ok: boolean; readonly data?: unknown; readonly error?: string };
  };
  'remote-client:install-windows-update': {
    request: { readonly url: string; readonly sha256: string; readonly filename: string; readonly version: string };
    response: { readonly ok: boolean; readonly filePath?: string; readonly launched?: boolean; readonly error?: string };
  };
  'chat:queued-sync': {
    request: RemoteQueuedChatSnapshot;
    response: { readonly ok: true; readonly count: number };
  };
  'chat:queued-list': {
    request: { readonly projectId: string; readonly roleKey?: string };
    response: { readonly projectId: string; readonly byRole: Readonly<Record<string, readonly RemoteQueuedChatItem[]>> };
  };
  'chat:queued-mutate': {
    request: RemoteQueuedChatCommand;
    response: { readonly ok: boolean; readonly error?: string };
  };
  'remote-host:status': { request: {}; response: RemoteHostStatusPayload };
  'remote-host:install-cloudflared': {
    request: {};
    response: { readonly ok: boolean; readonly installed: boolean; readonly version: string | null; readonly binaryPath: string | null; readonly reason?: string };
  };
  'remote-client:session-load': { request: Record<string, never>; response: { readonly available: boolean; readonly session: RemoteClientSavedSessionDto | null } };
  'remote-client:session-save': { request: { readonly session: RemoteClientSavedSessionDto }; response: { readonly ok: boolean; readonly reason?: string } };
  'remote-client:session-clear': { request: Record<string, never>; response: { readonly ok: boolean } };
  'remote-host:commander-lease': {
    request: { readonly action: 'get' | 'acquire' | 'release' | 'host-reclaim'; readonly ttlMs?: number };
    response: { readonly ok: boolean; readonly mode: 'shared' | 'exclusive'; readonly holderDeviceId: string | null; readonly holderLabel: string | null; readonly expiresAt: number | null; readonly reason?: string };
  };
  'remote-host:emulator-mirror': {
    request: { readonly action: 'status' | 'start' | 'stop' | 'input'; readonly serial?: string; readonly maxFps?: number; readonly input?: RemoteEmulatorInputDto };
    response: { readonly ok: boolean; readonly running: boolean; readonly serial: string | null; readonly mode: 'scrcpy' | 'screencap' | 'idle'; readonly reason?: string };
  };
  'remote-host:auto-setup-quick-gist': {
    request: { readonly installCloudflared?: boolean };
    response: { readonly ok: boolean; readonly cloudflaredInstalled: boolean; readonly hasGithubToken: boolean; readonly gistId: string | null; readonly tailscaleUrl: string | null; readonly status: RemoteHostStatusPayload; readonly reason?: string };
  };
  'remote-host:config-update': { request: RemoteHostConfigUpdate; response: { ok: boolean; status: RemoteHostStatusPayload; error?: string } };
  'remote-host:pair-begin': { request: {}; response: { ok: boolean; pairSessionId?: string; pairingCode?: string; expiresAt?: string; qrPayloadJson?: string; error?: string } };
  'remote-host:devices-list': { request: {}; response: { devices: readonly RemoteHostDeviceSummary[] } };
  'remote-host:device-revoke': { request: { deviceId: string }; response: { ok: boolean; error?: string } };
  'remote-host:device-trust-set': { request: { deviceId: string; trustTier: DeviceTrustTier }; response: { ok: boolean; error?: string } };
  'remote-host:usb-pair': {
    request: { readonly serial?: string; readonly packageId?: 'studio.aistro.mobile' | 'com.aistro.tablet' };
    response: { readonly ok: boolean; readonly serial?: string; readonly packageId?: string; readonly port?: number; readonly error?: string };
  };
  'android-builder:status': { request: {}; response: AndroidToolchainStatus };
  'android-builder:install-toolchain': { request: {}; response: { ok: boolean; status: AndroidToolchainStatus; error?: string } };
  'android-builder:remove-toolchain': { request: {}; response: { ok: boolean; status: AndroidToolchainStatus; error?: string } };
  'android-builder:build-apk': { request: {}; response: { ok: boolean; apkPath?: string; sha256?: string; sizeBytes?: number; error?: string } };
  'android-emulator:scrcpy-status': { request: Record<string, never>; response: { readonly status: ScrcpyServerStatusDto } };
  'android-emulator:scrcpy-install': { request: Record<string, never>; response: { readonly ok: boolean; readonly status: ScrcpyServerStatusDto; readonly error?: string } };
  'android-emulator:scrcpy-start': { request: { readonly serial: string; readonly maxSize?: number; readonly maxFps?: number; readonly bitRate?: number }; response: { readonly ok: boolean; readonly mode?: 'scrcpy' | 'screencap-fallback'; readonly width?: number; readonly height?: number; readonly error?: string } };
  'android-emulator:scrcpy-stop': { request: { readonly serial?: string }; response: { readonly ok: boolean } };
  'android-emulator:scrcpy-input': { request: { readonly serial: string; readonly input: ScrcpyMirrorControlInputDto }; response: { readonly ok: boolean; readonly error?: string } };
  'android-emulator:apk-inspect': { request: { readonly apkPath: string }; response: { readonly ok: boolean; readonly info?: ApkInspectResultDto; readonly error?: string } };
  'android-emulator:status': { request: Record<string, never>; response: { readonly status: AndroidEmulatorStatusDto } };
  'android-emulator:install': { request: { readonly avdName?: string }; response: { readonly ok: boolean; readonly status: AndroidEmulatorStatusDto; readonly avdName?: string; readonly error?: string } };
  'android-emulator:start': { request: { readonly avdName?: string }; response: { readonly ok: boolean; readonly pid?: number; readonly avdName?: string; readonly error?: string } };
  'android-emulator:stop': { request: { readonly serial: string }; response: { readonly ok: boolean; readonly error?: string } };
  'android-emulator:install-apk': { request: { readonly serial: string; readonly apkPath: string; readonly launchPackage?: string }; response: { readonly ok: boolean; readonly output?: string; readonly launched?: boolean; readonly error?: string } };
  'plugins:list': { request: { scope?: PluginScope; projectId?: string }; response: { plugins: readonly ManagedPluginDto[] } };
  'plugins:scan-pc': { request: {}; response: { candidates: readonly DiscoveredPcPluginDto[] } };
  'plugins:import-pc': { request: { candidateIds: readonly string[]; scope: PluginScope; projectId?: string }; response: { ok: boolean; imported: readonly ManagedPluginDto[]; skipped: number; error?: string } };
  'plugins:install': { request: { source: string; scope: PluginScope; projectId?: string; name?: string }; response: { ok: boolean; plugin?: ManagedPluginDto; error?: string } };
  'plugins:toggle': { request: { pluginId: string; scope: PluginScope; projectId?: string; enabled: boolean }; response: { ok: boolean; plugin?: ManagedPluginDto; error?: string } };
  'plugins:move-scope': { request: { pluginId: string; fromScope: PluginScope; toScope: PluginScope; projectId: string }; response: { ok: boolean; plugin?: ManagedPluginDto; error?: string } };
  'plugins:remove': { request: { pluginId: string; scope: PluginScope; projectId?: string }; response: { ok: boolean; error?: string } };

  'session:create': {
    readonly request: {
      readonly cli: CliId;
      readonly role: SessionRole;
      readonly cwd: string;
      readonly selection: ModelSelection | null;
      readonly allowHighCost?: boolean;
      readonly roleKey?: string;
      readonly resumeMode?: SessionResumeMode;
    };
    readonly response: { readonly sessionId: string; readonly resumed?: boolean };
  };
  'session:kill': { readonly request: { readonly sessionId: string }; readonly response: { readonly killed: boolean } };
  'model:switch-request': {
    readonly request: { readonly sessionId: string; readonly to: ModelSelection };
    readonly response: { readonly switchId: string; readonly highCostUpgrade: boolean };
  };
  'queue:list': { readonly request: Record<string, never>; readonly response: { readonly items: readonly QueueItem[] } };
  /** DEC-41: 지시서 요약 + Body 모델 1클릭 컨펌 → Body 기동/재개 + setModel + sendTurn('chain'). */
  'task:dispatch-confirm': {
    readonly request: {
      readonly projectId: string;
      readonly taskId: string;
      readonly roleKey: string;
      readonly selection: ModelSelection;
      readonly allowHighCost?: boolean;
    };
    readonly response: { readonly ok: boolean; readonly sessionId: string | null; readonly error: string | null };
  };
  'chain:policy-get': { readonly request: Record<string, never>; readonly response: { readonly policyJson: string } };
  'chain:policy-update': {
    readonly request: { readonly dryRun?: boolean; readonly a2OptIn?: boolean };
    readonly response: { readonly ok: boolean; readonly policyJson: string; readonly error: string | null };
  };
  'preview:list': { readonly request: { readonly kinds?: readonly PreviewKind[] }; readonly response: { readonly entries: readonly PreviewEntry[] } };
  'preview:read': {
    readonly request: { readonly path: string };
    readonly response:
      | { readonly ok: true; readonly kind: PreviewKind; readonly mime: string; readonly data: Uint8Array }
      | { readonly ok: false; readonly reason: 'not-allowed' | 'not-found' | 'too-large' | 'unsupported' | 'read-failed' };
  };
  /** 3.3.0 (Q-289:1 · DEC-427): 허용 경로 내 `.xlsx`/`.docx`를 메인 프로세스 Node `zlib` 파서로 구조화해 반환한다. */
  'preview:parse-office': {
    readonly request: { readonly path: string };
    readonly response: PreviewOfficeParseResponse;
  };
  'preview:open-external': { readonly request: { readonly path: string }; readonly response: { readonly opened: boolean } };
  'preview:show-view': {
    readonly request: { readonly target: PreviewViewTarget; readonly bounds: PreviewViewBounds };
    readonly response: { readonly ok: boolean; readonly reason?: string };
  };
  'preview:set-bounds': {
    readonly request: { readonly bounds: PreviewViewBounds };
    readonly response: { readonly ok: boolean };
  };
  'preview:close-view': {
    readonly request: Record<string, never>;
    readonly response: { readonly ok: boolean };
  };
  'hub:work-tree': {
    readonly request: { readonly projectId: string };
    readonly response: WorkTreeResponse;
  };
  'setup:api-key-set': { readonly request: { readonly provider: SetupApiKeyProvider; readonly value: string }; readonly response: SetupApiKeyResult };
  'setup:api-key-clear': { readonly request: { readonly provider: SetupApiKeyProvider }; readonly response: SetupApiKeyResult };
  'setup:helper-send': { readonly request: SetupHelperRequest; readonly response: SetupHelperResult };
  'setup:helper-abort': { readonly request: Record<string, never>; readonly response: { readonly aborted: boolean } };
  'setup:diagnose': { readonly request: Record<string, never>; readonly response: SetupDiagnoseResult };
  'setup:install-cli': {
    readonly request: { readonly tool: SetupToolId };
    readonly response: {
      readonly ok: boolean;
      readonly version: string | null;
      readonly message: string;
      /** 3.26.0: 실패 원인 코드 · 먼저 설치할 도구 · 공식 수동 설치 주소. */
      readonly reason?: string;
      readonly prerequisite?: SetupToolId;
      readonly manualUrl?: string;
    };
  };
  /** 3.26.0 (TASK-715): 진행 중인 설치 중단(로컬 전용). `tool`을 주면 그 도구를 설치 중일 때만 중단한다. */
  'setup:cancel-install': {
    readonly request: { readonly tool?: SetupToolId };
    readonly response: { readonly ok: boolean; readonly cancelled: boolean };
  };
  'setup:login-cli': {
    readonly request: { readonly tool: 'claude' | 'codex' | 'agy' | 'copilot' | 'grok' };
    readonly response: { readonly started: boolean; readonly message: string };
  };
  'project:list': { readonly request: Record<string, never>; readonly response: { readonly projects: readonly ProjectSummary[] } };
  'project:pick-dir': { readonly request: { readonly defaultPath?: string }; readonly response: { readonly canceled: boolean; readonly dirPath: string | null } };
  /** 기존 프로젝트 열기 마법사에서 `_ai_hub/00_plan/ROSTER.md`의 역할 편성을 기본값으로 읽어온다. */
  'project:inspect-dir': {
    readonly request: { readonly dirPath: string };
    readonly response: {
      readonly hasHub: boolean;
      readonly orgPreset: OrgPresetId | null;
      readonly roles: readonly ProjectRoleSpec[] | null;
      /** 3.1.0 (Q-273:1): `_ai_hub/00_plan/ROSTER.md`가 없어 임시 Set-UP 세션이 필요하면 true. */
      readonly needsSetup?: boolean;
    };
  };
  'project:create': {
    readonly request: ProjectCreateRequest;
    readonly response: { readonly ok: boolean; readonly project: ProjectSummary | null; readonly error: string | null };
  };
  'project:open': {
    readonly request: { readonly dirPath: string };
    readonly response: { readonly ok: boolean; readonly project: ProjectSummary | null; readonly error: string | null };
  };
  /** DEC-41: 프로젝트 공통 규칙 및 루트 지침 8종 읽기. */
  'project:rules-read': {
    readonly request: { readonly projectId: string };
    readonly response: {
      readonly ok: boolean;
      readonly commonRules: string;
      readonly files: Readonly<Record<ProjectRuleFileName, string | null>>;
      readonly error: string | null;
    };
  };
  /** DEC-41: 공통 규칙 1칸 → 3사 지침서·START.md 자동 동기화 또는 개별 MD 저장. */
  'project:rules-write': {
    readonly request: {
      readonly projectId: string;
      readonly mode: 'common' | 'single';
      readonly commonRules?: string;
      readonly fileName?: ProjectRuleFileName;
      readonly content?: string;
    };
    readonly response: { readonly ok: boolean; readonly updatedFiles: readonly string[]; readonly error: string | null };
  };
  /** DEC-44 1. A안: 프로젝트 개별 요금제 덮어쓰기(null이면 전역 설정 복귀). */
  'project:plans-update': {
    readonly request: { readonly projectId: string; readonly plans: PersonalPlansConfig | null };
    readonly response: { readonly ok: boolean; readonly project: ProjectSummary | null; readonly error: string | null };
  };
  /** DEC-45: 프로젝트 생성 이후 조직도(Body 부서) 동적 추가·수정·삭제(Head는 정확히 1명 유지). */
  'project:roles-update': {
    readonly request: { readonly projectId: string; readonly roles: readonly ProjectRoleSpec[] };
    readonly response: { readonly ok: boolean; readonly project: ProjectSummary | null; readonly error: string | null };
  };
  /** DEC-45 · DEC-107: Head 부서 신설·개편 제안(ROLE_PROPOSALS.json)에 대한 사용자 수락/거절 결정(사용자 클릭 전용). */
  'project:role-proposal-decide': {
    readonly request: {
      readonly projectId: string;
      readonly proposalId: string;
      readonly decision: 'accept' | 'reject';
      readonly overrideRole?: ProjectRoleSpec;
      readonly irreversibleAck?: boolean;
      readonly feedback?: string;
    };
    readonly response: {
      readonly ok: boolean;
      readonly project: ProjectSummary | null;
      readonly proposals: readonly RoleProposalPayload[];
      readonly error: string | null;
    };
  };
  /** 2.18.0 (DEC-107 · A1~B1): 조직 개편 예약·즉시 실행·취소(사용자 클릭 전용 — 메인 내부 체이닝 호출 금지). */
  'project:restructure-apply': {
    readonly request: {
      readonly projectId: string;
      readonly action: 'schedule' | 'apply-now' | 'cancel';
      readonly proposalId?: string;
      readonly roles?: readonly ProjectRoleSpec[];
      readonly irreversibleAck?: boolean;
      readonly feedback?: string;
    };
    readonly response: {
      readonly ok: boolean;
      readonly state: RestructureStatePayload;
      readonly project: ProjectSummary | null;
      readonly error: string | null;
    };
  };
  /** 3.6.0 (DEC-495 · Q-320:1): 프로젝트 단위 권한 모드 영속 저장 + 해당 프로젝트 실행 중 전 세션(Head+Body) 일괄 적용(사용자 클릭 전용). */
  'project:set-permission-mode': {
    readonly request: {
      readonly projectId: string;
      readonly mode: ChatPermissionMode;
      /** 3.26.0 (DEC-677): 생략하면 저장된 값을 유지하고, null이면 지운다. */
      readonly customPermissionProfile?: CustomPermissionProfile | null;
      readonly allowHighCostAutoDispatch?: boolean;
    };
    readonly response: {
      readonly ok: boolean;
      readonly project: ProjectSummary | null;
      readonly updatedSessionIds: readonly string[];
      readonly failedSessionIds: readonly string[];
      readonly error: string | null;
    };
  };
  /** DEC-41: 2중 삭제(목록 제거 또는 Windows 휴지통 이동). confirmName이 프로젝트명과 정확히 일치해야 실행. */
  'project:export-pick-dest': { readonly request: { readonly projectId: string }; readonly response: ProjectTransferFileSelection };
  'project:import-pick-file': { readonly request: Record<string, never>; readonly response: ProjectTransferFileSelection };
  'project:export': {
    readonly request: { readonly projectId: string; readonly destPath: string; readonly unlistAfterExport: boolean };
    readonly response: { readonly ok: boolean; readonly filePath?: string; readonly sizeBytes?: number; readonly unlisted?: boolean;
      readonly manifest?: ProjectTransferManifest; readonly error?: string };
  };
  'project:import-inspect': {
    readonly request: { readonly archivePath: string };
    readonly response: { readonly ok: boolean; readonly manifest?: ProjectTransferManifest; readonly archiveSizeBytes?: number;
      readonly entryCount?: number; readonly suggestedName?: string; readonly nameConflict?: boolean; readonly error?: string };
  };
  'project:import': {
    readonly request: { readonly archivePath: string; readonly destParentDir: string; readonly folderName?: string; readonly projectName?: string };
    readonly response: { readonly ok: boolean; readonly project?: ProjectRecord; readonly restoredChatFiles?: number;
      readonly restoredAttachments?: number; readonly error?: string };
  };
  'project:delete': {
    readonly request: { readonly projectId: string; readonly mode: ProjectDeleteMode; readonly confirmName: string };
    readonly response: { readonly ok: boolean; readonly error: string | null };
  };
  /** 3.7.0 (DEC-505 · Q-326:1): 실시간 감지·캐시된 공급자별 동적 AI 모델 카탈로그 조회(읽기 전용). */
  'model:catalog': {
    readonly request: { readonly forceRefresh?: boolean };
    readonly response: DynamicModelCatalogPayload;
  };
  /** DEC-44: 3사 CLI 요금제·실시간 잔여 한도 자동 감지(기동 시 1회 + [다시 감지 ↻] 버튼). */
  'quota:probe': {
    readonly request: { readonly forceRefresh?: boolean };
    readonly response: { readonly snapshots: Readonly<Record<SubscriptionCliId, CliQuotaPayload>>; readonly probedAt: string; /** 2.10.0 (TASK-138): 5번째 AI 딥시크의 잔액·가용 스냅샷(없으면 생략). */ readonly deepseek?: DeepSeekQuotaPayload; /** 2.15.0 (TASK-156): 6번째 AI Grok Build의 한도 스냅샷(없으면 생략). */ readonly grok?: GrokQuotaPayload };
  };
  'settings:global-read': {
    readonly request: Record<string, never>;
    readonly response: { readonly settings: GlobalAppSettings };
  };
  'settings:global-update': {
    readonly request: { readonly patch: Partial<GlobalAppSettings> };
    readonly response: { readonly ok: boolean; readonly settings: GlobalAppSettings; readonly error: string | null };
  };
  'remote-approval:totp-status': {
    readonly request: Record<string, never>;
    readonly response: { readonly enrolled: boolean; readonly encryptionAvailable: boolean };
  };
  'remote-approval:totp-begin': {
    readonly request: Record<string, never>;
    readonly response: { readonly ok: boolean; readonly secretBase32: string | null; readonly otpAuthUri: string | null; readonly error: string | null };
  };
  'remote-approval:totp-confirm': {
    readonly request: { readonly code: string };
    readonly response: { readonly ok: boolean; readonly error: string | null };
  };
  'remote-approval:totp-reset': {
    readonly request: Record<string, never>;
    readonly response: { readonly ok: boolean };
  };
  /** DEC-48(B-1): 일별·프로젝트별 활동 잔디(Contribution 히트맵) 및 최근 타임라인 조회. */
  'activity:summary': {
    readonly request: { readonly projectId?: string | null; readonly days?: number };
    readonly response: ActivitySummaryResponse;
  };
  /** DEC-48(B-2): 백그라운드 실행 중인 모든 프로젝트의 가동/승인 대기 현황 조회. */
  'project:bg-status': {
    readonly request: Record<string, never>;
    readonly response: { readonly projects: readonly ProjectBackgroundStatus[] };
  };
  /** DEC-53 · DEC-56 · DEC-418: 프로젝트 내 전체 역할(Head+Body)의 인플레이스 권한대행 상태 조회. */
  'role:failover-state': {
    readonly request: { readonly projectId: string };
    readonly response: { readonly roles: readonly RoleFailoverStatePayload[] };
  };
  /** DEC-53 · DEC-56: 특정 역할(Head/Body)의 동일 세션 인플레이스 권한대행 핫스왑 실행(동급 성능 모델 자동 매칭). */
  'role:failover-trigger': {
    readonly request: {
      readonly projectId: string;
      readonly roleKey: string;
      readonly candidateCli?: CliId;
      readonly selection?: ModelSelection;
      readonly allowHighCost?: boolean;
    };
    readonly response: { readonly ok: boolean; readonly state: RoleFailoverStatePayload | null; readonly error: string | null };
  };
  /** DEC-53 · DEC-56: 특정 역할(Head/Body)을 원래 AI/모델로 인플레이스 원대복귀(BUSY이면 IDLE_PROMPT까지 return-pending 예약). */
  'role:failover-return': {
    readonly request: { readonly projectId: string; readonly roleKey: string; readonly force?: boolean };
    readonly response: { readonly ok: boolean; readonly state: RoleFailoverStatePayload | null; readonly error: string | null };
  };
  /** 2.19.0 (Q-27:2 · DEC-95): 안전 종료 시작 또는 강제 종료(사용자 클릭/창 닫기 전용). */
  'app:shutdown-start': {
    readonly request: { readonly force?: boolean };
    readonly response: { readonly ok: boolean; readonly started: boolean; readonly progress: ShutdownProgressPayload };
  };
  /** 2.19.0 (Q-27:2 · DEC-95): 안전 종료 취소(S3 세션 종료 시작 전까지 가능, 사용자 클릭 전용). */
  'app:shutdown-cancel': {
    readonly request: Record<string, never>;
    readonly response: { readonly ok: boolean; readonly reason?: 'not-running' | 'too-late'; readonly progress: ShutdownProgressPayload };
  };
  /** 3.1.0 (Q-284:1 · DEC-442): 앱 업데이터 현재 상태 조회. */
  'app:update-state': {
    readonly request: Record<string, never>;
    readonly response: { readonly state: AppUpdateStatePayload };
  };
  /** 3.1.0 (Q-284:1 · DEC-442): GitHub Releases 최신 버전 수동 확인. */
  'app:update-check': {
    readonly request: Record<string, never>;
    readonly response: { readonly state: AppUpdateStatePayload };
  };
  /** 3.1.0 (Q-284:1 · DEC-442): 새 버전 설치 파일 다운로드(사용자 클릭 전용). */
  'app:update-download': {
    readonly request: Record<string, never>;
    readonly response: { readonly state: AppUpdateStatePayload };
  };
  /** 3.1.0 (Q-284:1 · DEC-442): 안전 종료 후 검증된 설치 파일 실행(사용자 클릭 전용). */
  'app:update-install': {
    readonly request: Record<string, never>;
    readonly response: { readonly ok: boolean; readonly state: AppUpdateStatePayload };
  };
  /** 3.1.0 (Q-272 · DEC-423): 보유 요금제·진단 기반 Set-UP 최상위 추천 모델 및 후보 조회. */
  'setup-session:recommend': {
    readonly request: { readonly plans?: PersonalPlansConfig };
    readonly response: { readonly primary: SetupModelCandidatePayload | null; readonly candidates: readonly SetupModelCandidatePayload[] };
  };
  /** 3.1.0 (DEC-423 · DEC-443): 프로젝트의 임시 Set-UP 4단계 상태 조회. */
  'setup-session:state': {
    readonly request: { readonly projectId: string };
    readonly response: { readonly state: SetupSessionStatePayload | null };
  };
  /** 3.1.0 (DEC-423 · DEC-443): 임시 Set-UP 4단계 상태 전이·적용·중단 요청(확정/적용은 사용자 클릭 전용). */
  'setup-session:action': {
    readonly request: { readonly projectId: string; readonly action: SetupSessionActionRequest };
    readonly response: {
      readonly ok: boolean;
      readonly reason?: string;
      readonly state: SetupSessionStatePayload | null;
      readonly greeting?: string;
      readonly project?: ProjectSummary | null;
      /** 3.26.0: 사용자 파일이 이미 있어 덮어쓰지 않은 루트 지침 파일 이름. */
      readonly skippedRootFiles?: readonly string[];
    };
  };
  /** 3.3.0 (DEC-424 · DEC-457): 외부 MCP 도구함 현재 상태 및 OS 환경변수 감지 boolean 조회. */
  'mcp-toolbox:state': {
    readonly request: { readonly projectId?: string | null };
    readonly response: { readonly state: McpToolboxViewPayload };
  };
  /** 3.3.0 (DEC-424 · DEC-457): 외부 MCP 서버 전역 ON/OFF 토글(사용자 클릭 전용). */
  'mcp-toolbox:set-enabled': {
    readonly request: { readonly serverId: string; readonly enabled: boolean };
    readonly response: { readonly ok: boolean; readonly state: McpToolboxViewPayload; readonly error: string | null };
  };
  /** 3.3.0 (DEC-424 · DEC-457): 커스텀 stdio MCP 서버 추가(사용자 클릭 전용 · 키 원문 금지). */
  'mcp-toolbox:add-custom': {
    readonly request: {
      readonly id: string;
      readonly command: string;
      readonly args: readonly string[];
      readonly requiredEnv?: readonly string[];
      readonly hasWriteTools?: boolean;
    };
    readonly response: { readonly ok: boolean; readonly state: McpToolboxViewPayload; readonly error: string | null };
  };
  /** 3.3.0 (DEC-424 · DEC-457): 커스텀 stdio MCP 서버 삭제(사용자 클릭 전용). */
  'mcp-toolbox:remove-custom': {
    readonly request: { readonly id: string };
    readonly response: { readonly ok: boolean; readonly state: McpToolboxViewPayload; readonly error: string | null };
  };
  /** 3.3.0 (DEC-424 · DEC-457): 특정 프로젝트·부서(roleKey)에 바인딩할 외부 MCP 서버 목록 설정(사용자 클릭 전용). */
  'mcp-toolbox:set-role-bindings': {
    readonly request: { readonly projectId: string; readonly roleKey: string; readonly serverIds: readonly string[] };
    readonly response: { readonly ok: boolean; readonly state: McpToolboxViewPayload; readonly error: string | null };
  };
  /** 3.8.0 (DEC-519 · DEC-523): 외부 MCP 서버 5초 핸드셰이크 연결 테스트(사용자 클릭 전용 · E-STOP 차단). */
  'mcp-toolbox:test-connection': {
    readonly request: { readonly serverId: string };
    readonly response: McpConnectionTestResult;
  };
  /** 3.3.0 (DEC-459 · Q-291:1): 사용자 `@부서명` 빠른 멘션 직접 전달(사용자 입력 전용 · AI 출력 자동 라우팅 금지). */
  'chat:send-mention': {
    readonly request: { readonly projectId: string; readonly targetRoleKey: string; readonly text: string };
    readonly response: {
      readonly ok: boolean;
      readonly verdict: InboundMessageVerdict;
      readonly queued: boolean;
      readonly targetDept: string | null;
      readonly reason: string | null;
    };
  };
  /** 3.4.0 (DEC-466): 채팅 셸/PowerShell 코드 블록 원클릭 안전 실행(사용자 클릭 전용 · 하드 치명 6종 2차 확인). */
  'shell:run-code-block': {
    readonly request: {
      readonly projectId: string;
      readonly runId: string;
      readonly language: string;
      readonly code: string;
      readonly confirmedHighRisk?: boolean;
    };
    readonly response: ShellCodeBlockRunResponse;
  };
  /** 3.4.0 (DEC-466): 실행 중인 채팅 코드 블록 프로세스 트리 즉시 중단(사용자 클릭 전용). */
  'shell:abort-code-block': {
    readonly request: { readonly runId: string };
    readonly response: { readonly ok: boolean };
  };
  /** 3.5.0 (DEC-319 · DEC-481): 같은 세션 문맥 수동 압축 요청(유휴 상태 전용 · 응답/승인 대기 중 거절). */
  'chat:compact': {
    readonly request: { readonly sessionId: string; readonly instructions?: string };
    readonly response: {
      readonly ok: boolean;
      readonly compacted: boolean;
      readonly preTokens: number | null;
      readonly postTokens: number | null;
      readonly error: string | null;
    };
  };
  /** 3.5.0 (DEC-481): 세션이 현재 실시간 지원하는 `/` 슬래시 명령어 목록 및 수동 압축 지원 여부 조회. */
  'chat:commands': {
    readonly request: { readonly sessionId: string };
    readonly response: {
      readonly commands: readonly ProtocolSlashCommand[];
      readonly compactSupported: boolean;
    };
  };
  /** 3.16.0: Skydive 라이브 확인, 차분 모드 전환, 사용자 개입 후 재개. */
  'computer-use:skydive-confirm': {
    readonly request: {
      readonly decision: 'confirm-live' | 'fallback-diff' | 'resume-after-override';
      readonly source?: 'user-click' | 'remote-totp';
    };
    readonly response: {
      readonly ok: boolean;
      readonly state: ComputerUseStatePayload;
      readonly reason?: string;
    };
  };
  /** 3.5.0 (DEC-409 ③): Computer Use 작업 단위 1회 허가 승인/회수(사용자 클릭 전용). */
  'computer-use:grant': {
    readonly request: { readonly sessionId: string; readonly action: 'grant' | 'revoke'; readonly taskId?: string | null };
    readonly response: {
      readonly ok: boolean;
      readonly state: ComputerUseStatePayload;
      readonly error: string | null;
    };
  };
  /** 3.9.0 (DEC-536 · DEC-537): 개발자 모드 실시간 진단 스냅샷 조회(읽기 전용 · 비밀 마스킹). */
  'dev-mode:diagnostics': {
    readonly request: { readonly projectId?: string | null };
    readonly response: DeveloperModeDiagnosticsPayload;
  };
  /** 3.9.0 (DEC-536 · DEC-537): 개발자 모드 원클릭 안전 기본값 즉시 복구(사용자 클릭 전용). */
  'dev-mode:reset-defaults': {
    readonly request: Record<string, never>;
    readonly response: { readonly ok: boolean; readonly settings: GlobalAppSettings; readonly error: string | null };
  };
  /** 3.9.0 (DEC-536 · DEC-537): 개발자 모드 프로젝트별 안전 예외 규칙 사용자 1클릭 승인 적용(사용자 클릭 전용 · 치명 패턴 거부). */
  'dev-mode:apply-exception': {
    readonly request: {
      readonly projectId: string;
      readonly kind: 'command-prefix' | 'path-prefix';
      readonly pattern: string;
      readonly reason: string;
    };
    readonly response: {
      readonly ok: boolean;
      readonly settings: GlobalAppSettings;
      readonly exception: DeveloperModePolicyException | null;
      readonly error: string | null;
    };
  };
  /** 3.10.0 (DEC-541): 프로젝트 내 대용량 파일 스캔(비밀 파일·심볼릭 링크·.git·node_modules 자동 제외). */
  'drive-backup:scan': {
    readonly request: {
      readonly projectId: string;
      readonly minFileSizeMb?: number;
      readonly includePaths?: readonly string[];
    };
    readonly response: {
      readonly ok: boolean;
      readonly files: readonly DriveBackupCandidate[];
      readonly totalBytes: number;
      readonly skippedSecrets: number;
      readonly error: string | null;
    };
  };
  /** 3.10.0 (DEC-541): 선택된 대용량 파일을 로컬 드라이브 폴더 또는 Google Drive API로 SHA-256 중복 제거 백업(사용자 클릭 전용 · E-STOP 차단). */
  'drive-backup:run': {
    readonly request: {
      readonly projectId: string;
      readonly relativePaths?: readonly string[];
    };
    readonly response: {
      readonly ok: boolean;
      readonly backedUpCount: number;
      readonly deduplicatedCount: number;
      readonly totalBytes: number;
      readonly targetSummary: string;
      readonly record: DriveBackupRecord | null;
      readonly error: string | null;
    };
  };
  /** 3.10.0 (DEC-541): 프로젝트 대용량 백업 이력 및 Google OAuth 암호화 토큰 보유 여부 조회(토큰 값 절대 미노출). */
  'drive-backup:list': {
    readonly request: { readonly projectId: string };
    readonly response: {
      readonly ok: boolean;
      readonly records: readonly DriveBackupRecord[];
      readonly hasGoogleToken: boolean;
      readonly encryptionAvailable: boolean;
      readonly error: string | null;
    };
  };
  /** 3.10.0 (DEC-541): 백업된 대용량 파일 원클릭 SHA-256 무결성 검증 복원(사용자 클릭 전용 · 워크스페이스 경계·비밀 덮어쓰기 차단). */
  'drive-backup:restore': {
    readonly request: {
      readonly projectId: string;
      readonly backupId: string;
      readonly relativePath: string;
    };
    readonly response: {
      readonly ok: boolean;
      readonly restoredPath: string | null;
      readonly verifiedSha256: boolean;
      readonly error: string | null;
    };
  };
  /** 3.10.0 (DEC-541): Google Drive API OAuth 토큰을 Electron safeStorage로 암호화 저장(사용자 클릭 전용 · 평문 미노출). */
  'drive-backup:set-google-token': {
    readonly request: {
      readonly accessToken?: string;
      readonly refreshToken?: string;
      readonly clientId?: string;
      readonly clientSecret?: string;
    };
    readonly response: {
      readonly ok: boolean;
      readonly hasToken: boolean;
      readonly error: string | null;
    };
  };
  /** 3.10.0 (DEC-541): 저장된 Google Drive API OAuth 암호화 토큰 삭제(사용자 클릭 전용). */
  'drive-backup:clear-google-token': {
    readonly request: Record<string, never>;
    readonly response: { readonly ok: boolean };
  };
  /** 3.11.0 (DEC-558): 로컬 AI 서버(Ollama · LM Studio · 커스텀 루프백/사설 IP) 가용 상태·모델 목록 탐지(읽기 전용). */
  'local-ai:probe': {
    readonly request: LocalAiProbeRequest;
    readonly response: LocalAiProbeResponse;
  };
}

/** 렌더러 → 메인, 응답 없는 전송(ipcRenderer.send). */
export interface IpcSendMap extends IpcV2ChatSendMap {
  'session:input': { readonly sessionId: string; readonly data: string; readonly source: 'user' | 'terminal-reply' };
  'session:resize': { readonly sessionId: string; readonly cols: number; readonly rows: number };
  /** 흐름 제어: 렌더러가 처리한 마지막 seq. */
  'session:ack': { readonly sessionId: string; readonly seq: number };
  'model:switch-decide': { readonly switchId: string; readonly approve: boolean };
  'gate:decide': { readonly gateId: string; readonly choice: GateChoice };
  'chain:estop': { readonly active: boolean };
}

export interface HeadPushNotifyPayload {
  readonly id: string;
  readonly category: 'confirm' | 'milestone' | 'taskDone' | 'error' | 'headDirect' | 'updates';
  readonly title: string;
  readonly body: string;
  readonly projectId?: string;
  readonly at: string;
}

export interface ChatApprovalExpiredPayload {
  readonly sessionId: string;
  readonly approvalId: string;
  readonly projectId?: string;
  readonly at: string;
}

/** 메인 → 렌더러 푸시(webContents.send). */
export interface IpcEventMap extends IpcV2ChatEventMap {
  /** 3.26.0 (DEC-678): Head가 `PUSH-NOTIFY` 마커 또는 선택 카드로 보내는 알림. 비밀값은 메인이 가린 뒤 보낸다. */
  'push:head-notify': HeadPushNotifyPayload;
  /** 3.26.0: 응답 전에 만료돼 닫힌 승인 카드. */
  'chat:approval-expired': ChatApprovalExpiredPayload;
  /** 3.25.0: 호스트에 연결된 클라이언트 PC 목록 변경 푸시(앱 화면 전용). */
  'peer-agent:changed': { readonly peers: readonly PeerAgentSummaryDto[] };
  'project:transfer-progress': ProjectTransferProgress;
  'chat:queued-updated': RemoteQueuedChatSnapshot;
  'chat:queued-command': RemoteQueuedChatCommand;
  'remote-host:changed': RemoteHostStatusPayload;
  'remote-host:emulator-frame': RemoteEmulatorFrameDto;
  /** 3.13.0 (DEC-562): 인앱 Android 빌드 도구 설치·빌드 진행률. */
  'android-builder:progress': AndroidBuildProgressPayload;
  'session:output': { readonly sessionId: string; readonly chunk: Uint8Array; readonly seq: number };
  'session:state': { readonly sessionId: string; readonly state: SessionState };
  'model:switch-state': ModelSwitchStatePayload;
  'queue:changed': { readonly items: readonly QueueItem[] };
  'hub:event': HubEvent;
  'gate:opened': GateOpenedPayload;
  'chain:estop-state': { readonly active: boolean };
  'setup:progress': SetupProgressPayload;
  'setup:helper-chunk': SetupHelperChunk;
  'quota:state': { readonly snapshots: Readonly<Record<SubscriptionCliId, CliQuotaPayload>>; readonly updatedAt: string; /** 2.10.0 (TASK-138) */ readonly deepseek?: DeepSeekQuotaPayload; /** 2.15.0 (TASK-156) */ readonly grok?: GrokQuotaPayload };
  /** DEC-45: `_ai_hub/00_plan/ROLE_PROPOSALS.json` 변경 시 보류 중인 부서 신설 제안 목록 푸시. */
  'project:role-proposals': { readonly projectId: string; readonly proposals: readonly RoleProposalPayload[] };
  /** DEC-48(B-1): 새 활동(턴 완료·보고서 완료·지시서 발행·승인 결정)이 기록될 때 실시간 푸시. */
  'activity:recorded': { readonly event: ActivityEventRecord };
  /** DEC-48(B-2): 멀티 프로젝트 백그라운드 가동/승인 상태 변경 시 레일 갱신용 푸시. */
  'project:bg-status-changed': { readonly projects: readonly ProjectBackgroundStatus[] };
  /** DEC-53 · DEC-56 · DEC-418: Head/Body 동일 세션 인플레이스 권한대행 상태 전이 시 실시간 푸시. */
  'role:failover-changed': { readonly state: RoleFailoverStatePayload };
  /** DEC-52: Body 완료 보고서 감지 시 활성 Head 대기열 자동 적재 알림. */
  'head:review-queued': HeadReviewQueuedPayload;
  /** DEC-133 · DEC-139: 원격 승인 확인 코드 표시(앱 화면 전용). */
  'remote-approval:challenge': RemoteApprovalChallengePayload;
  'remote-approval:status': RemoteApprovalStatusPayload;
  /** DEC-238 · DEC-240: 자리비움 모드 상태 변경 푸시(수동 전환 · 타이머 만료 · Windows 화면보호기/잠금 감지). */
  'away:changed': AwayModeSettings;
  /** 2.18.0 (DEC-107 · A3~B1): 조직 개편 예약·실행·완료·동결 상태 변경 푸시. */
  'project:restructure-state': RestructureStatePayload;
  /** 2.19.0 (Q-27:2 · DEC-95): 안전 종료 프로토콜 단계·중단·인수인계 진행 푸시. */
  'app:shutdown-progress': ShutdownProgressPayload;
  /** 3.1.0 (Q-284:1 · DEC-442): GitHub Releases 업데이터 상태·다운로드 진행률 실시간 푸시. */
  'app:update-changed': AppUpdateStatePayload;
  /** 3.1.0 (DEC-423 · DEC-443): 임시 Set-UP 4단계 상태 변경 실시간 푸시. */
  'setup-session:changed': SetupSessionStatePayload;
  'android-emulator:scrcpy-frame': ScrcpyMirrorFrameEventDto;
  /** 3.3.0 (DEC-459): Body 초경량 막힘 핑(`<!-- BLOCKED: ... -->`) Head 인박스·사이드바 실시간 푸시. */
  'chat:blocker-ping-changed': BlockerPingStatePayload;
  /** 3.5.0 (DEC-335 · DEC-409): Computer Use 활성 1-AI 락·1회 허가·상단 제어 배너 실시간 푸시. */
  'computer-use:state': ComputerUseStatePayload;
  'computer-use:overlay': ComputerUseOverlayEventPayload;
}

export type IpcInvokeChannel = keyof IpcInvokeMap;
export type IpcSendChannel = keyof IpcSendMap;
export type IpcEventChannel = keyof IpcEventMap;

/** preload가 노출하는 API 형태. 채널 이름 문자열을 렌더러에 직접 노출하지 않고 이 함수들만 연다. */
export interface AiStroIpcBridge {
  invoke<C extends IpcInvokeChannel>(channel: C, request: IpcInvokeMap[C]['request']): Promise<IpcInvokeMap[C]['response']>;
  send<C extends IpcSendChannel>(channel: C, payload: IpcSendMap[C]): void;
  on<C extends IpcEventChannel>(channel: C, listener: (payload: IpcEventMap[C]) => void): () => void;
}
