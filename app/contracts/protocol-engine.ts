/**
 * C-07 프로토콜 엔진 계약 (AI-Stro v1.7.0)
 * 버전: 1.10.0 · 상태: `DEC-677`·`DEC-678` v2.6.2 가산 개정
 * 근거: DEC-37~DEC-42, DEC-47, DEC-50~DEC-56(동일 세션 인플레이스 핫스왑 · 메시지별 Undo), DEC-133 · DEC-139(임시 장치 원격 승인), DEC-127 · DEC-128 · DEC-184(파일·폴더 원본 경로 첨부), DEC-319(문맥 압축), DEC-478(full-access 권한), DEC-481(동적 슬래시 명령어)
 * 인코딩: UTF-8(무 BOM) · LF
 *
 * 1.10.0 변경 (TASK-715 · `DEC-677`, 가산만):
 * - 확장: `ChatPermissionMode`에 `'custom'`(사용자지정 권한), `ApprovalOrigin`에 `'custom-permission'`(사용자지정 권한 자동 허용) 가산.
 * - 추가: `CustomPermissionProfile`(프로젝트별 허용 항목). 드라이버는 `'custom'`을 CLI·OS 수준에서 `'ask'`로 낮춰 실행하고, 허용 판정은 메인이 전담한다.
 *
 * 1.9.0 변경 (`DEC-319` · `DEC-478` · `DEC-481`, 가산만):
 * - 확장: `ChatPermissionMode`에 `'full-access'`(전체 권한·위험, 자리비움 시 `proactive` 자동 강등) 및 `ApprovalOrigin`에 `'full-access'` 가산.
 * - 추가: `ProtocolSlashCommand`, `CommandsUpdatedEvent` (`commands.updated`), `ContextCompactedEvent` (`context.compacted`) 보조 이벤트를 `NormalizedChatEvent`에 가산(필수 12종 불변).
 * - 추가: `ProtocolSessionDriver.compactContext?` 선택 메서드 가산(하위 호환 100%).
 *
 * 1.8.0 변경 (TASK-156 · DEC-236, 가산만): 5번째 프로토콜 엔진 `'grok-acp'`(Grok Build, `grok agent --no-leader stdio`, `jsonrpc-2.0`)를 `ProtocolEngineId`·`PROTOCOL_ENGINE_BY_CLI.grok`·`PROTOCOL_ENVELOPE`·`PROTOCOL_BASE_ARGS`·`DRIVER_CAPABILITIES`에 더했다. 기존 값·필드는 그대로.
 *
 * 1.7.0 변경 (TASK-135 · DEC-127 · DEC-128 · DEC-184, 가산만): 모든 파일·폴더를 **원본 경로 그대로**(복사 없음) 채팅에 첨부한다.
 * - 추가: `ChatPathAttachment`(`kind: 'file' | 'folder'` 메타) — `UserMessageEvent`와 `ChatTranscriptItem`(user)의 **새 선택 필드** `pathAttachments?`가 이 형태를 쓴다. 기존 `attachments`(이미지 `{ kind: 'image', path }`)는 모양·의미 그대로다.
 * - 추가: `UserInputPart`에 `{ type: 'file' | 'folder', path, … }` 두 종류. 렌더러는 경로만 보내고(`path`), 이름·크기·비밀 경고·없음 표시는 메인이 경로를 다시 검사해 채운다(렌더러 값은 믿지 않는다).
 * - 추가: 채널 `chat:pick-attachments`(파일/폴더 선택 대화상자)·`chat:inspect-attachments`(드롭한 경로 일괄 검사). 파일당 20MB 상한, 비밀 패턴은 경고 메타(`secretWarning`)만 주고 막지 않는다.
 * - 추가: 거부된 `SendTurnResult`의 선택 필드 `message?`(한국어 이유). 첨부가 거부되면(20MB 초과·종류 불가·개수 초과) `reason: 'empty-input'`과 `message`를 함께 준다(`TurnRejectReason`은 바꾸지 않아 기존 화면 코드가 그대로 컴파일된다).
 *
 * 1.6.0 변경 (TASK-118 · DEC-133 · DEC-139): `ApprovalOrigin`에 `'remote-approval'`(임시 장치 원격 승인) 추가.
 * 드라이버는 이 출처를 받지 않는다(허용 출처는 그대로 `'user-click'`·`'head-delegate'`) — 원격 결정은 서비스 토큰 검사를 거친 뒤 `'user-click'`으로 전달되고 감사에만 이 출처가 남는다.
 *
 * 실측 기준 버전(2026-12-14, Windows 10 19045): claude 2.1.332 · codex-cli 0.172.0 · agy 1.5.30 · copilot 1.0.125
 *
 * 1.5.0 변경 (DEC-77): 위임 검토 턴 출처 및 승인 결과의 선택적 결정 주체 추가.
 * 1.4.0 변경 (DEC-74): `ApprovalOrigin`에 비잠금 요청의 Head 위임 출처 추가.
 *
 * 1.3.0 변경 (DEC-53 · DEC-56)
 * - 확장: `chat:undo` 요청에 선택적 `targetTurnId?: string` 추가 (이미 전송된 임의 사용자 메시지 시점까지 대화/파일 롤백 지원)
 *
 * 1.2.0 변경 (DEC-50 · DEC-51)
 * - 확장: `TurnOrigin`에 `'handover'` 추가 (Head 권한대행 취임 브리핑 및 원대복귀 역방향 인계 브리핑 전용)
 * - 확장: `SessionExitReason`에 `'failover-return'` 추가 (원래 Head 복구 시 권한대행 세션 정상 퇴장 사유)
 * - 신설: `ChatPermissionMode`에 `'proactive'`(능동적 처리: 크리티컬 이슈 G-05/G-08/G-09·권한·질문·외부경로 제외 자동 컨펌) 및 `ApprovalOrigin` 추가
 *
 * 1.1.0 변경 (DEC-47)
 * - 추가: 4번째 공식 프로토콜 엔진 `'copilot-acp'` (`copilot --acp --stdio`, `jsonrpc-2.0`, ACP `protocolVersion: 1`)
 * - 실측 확인: `initialize` · `session/new` (`models`, `configOptions[mode, model, allow_all]`) · `loadSession: true` · `imageInput: true`
 *
 * 1.0.0 정본 확정 변경(TASK-023-R1 + TASK-024 + DEC-42 반영)
 * - `PROTOCOL_BASE_ARGS['claude-stream-json']`에 `--permission-prompt-tool stdio` 고정
 * - Codex `TASK-024` 실측 반영: `editApprovalInAskMode: 'auto-allowed'`, `thread/tokenUsage/updated` total-diff 집계 규칙,
 *   `availableDecisions` 교집합·숫자 `id: 0` 보존·`serverRequest/resolved` 닫기, `-32600`+메시지 재개 오류 판정, `windowsSandbox/readiness` 확인
 * - `UsageUpdatedEvent` (`type: 'usage.updated'`) 추가(DEC-42 Q2=A안): 3사 모두 턴 도중 사용량 알림이 실측되어 2D 픽셀 오피스 실시간 토큰 게이지에 직결
 * - `agy` / `codex` `ask` 모드 파일 수정 안내 정책 확정(DEC-42 Q1=A안): 사실대로 안내 + 범위 밖 수정은 `G-06` 워처가 감시
 *
 * 원칙
 * - 앱은 사용자가 로그인한 공식 CLI를 "앱 통신 모드"로 실행하고 stdin/stdout의 줄 단위 JSON만 주고받는다.
 *   자격 증명·토큰을 읽거나 주입하지 않는다. 화면 긁어오기(PTY 해석)는 이 계약의 범위가 아니다.
 * - 3사 프로토콜의 차이는 드라이버 안에서 끝낸다. 메인 프로세스의 나머지와 렌더러는 `NormalizedChatEvent`만 본다.
 * - 잠금 승인과 초고비용 모델 승격은 사용자 클릭에서 온다. 비잠금 도구 승인은 기존 능동적 처리 정책 또는 검증된 Head 위임 출처를 쓸 수 있다(G-03, G-19).
 * - 한 세션은 한 시점에 "프로토콜 엔진" 또는 "보조 터미널(PTY)" 중 하나로만 실행한다(배타적 전환).
 */

import type { CliId, ModelSelection, SessionRole } from './cli-adapter';
import type { SessionState } from './hub-events';

export const PROTOCOL_ENGINE_CONTRACT_VERSION = '1.10.0' as const;

// ---------------------------------------------------------------------------
// 1. 엔진 식별과 실행 규격
// ---------------------------------------------------------------------------

export type ProtocolEngineId = 'claude-stream-json' | 'codex-app-server' | 'agy-acp' | 'copilot-acp' | 'grok-acp';

/** CLI별 주력 엔진(TASK-023 · DEC-47 실측). agy와 copilot 모두 표준 `acp`가 주력이다. */
export const PROTOCOL_ENGINE_BY_CLI: Readonly<Record<CliId, ProtocolEngineId>> = {
  claude: 'claude-stream-json',
  codex: 'codex-app-server',
  agy: 'agy-acp',
  copilot: 'copilot-acp',
  /** TASK-139: 딥시크는 Claude 드라이버(`claude-stream-json`) 위에서 구동한다(TASK-138). */
  deepseek: 'claude-stream-json',
  /** TASK-156: Grok Build는 `grok-acp` 드라이버(ACP + `failClosed` PreToolUse 훅 브리지, TASK-154). */
  grok: 'grok-acp',
};

/**
 * 봉투 형식. 세 엔진 모두 UTF-8 한 줄에 JSON 하나(NDJSON)다.
 * - 'jsonrpc-2.0': `{"jsonrpc":"2.0","id":..,"method":..,"params":..}` (agy acp)
 * - 'jsonrpc-lite': JSON-RPC 구조이지만 `jsonrpc` 필드가 없다 (codex app-server 실측)
 * - 'claude-stream': `{"type":"user"|"control_request"|...}` 메시지 (claude stream-json)
 */
export type ProtocolEnvelope = 'jsonrpc-2.0' | 'jsonrpc-lite' | 'claude-stream';

export const PROTOCOL_ENVELOPE: Readonly<Record<ProtocolEngineId, ProtocolEnvelope>> = {
  'claude-stream-json': 'claude-stream',
  'codex-app-server': 'jsonrpc-lite',
  'agy-acp': 'jsonrpc-2.0',
  'copilot-acp': 'jsonrpc-2.0',
  'grok-acp': 'jsonrpc-2.0',
};

/**
 * 실측으로 확인한 고정 실행 인자. 모델·재개 인자는 드라이버가 뒤에 붙인다.
 * - claude: 권한 모드를 항상 명시한다. 생략하면 사용자 설정값(실측: `auto`)이 그대로 적용돼 승인 요청이 앱으로 오지 않을 수 있다.
 * - claude: `--permission-prompt-tool stdio`가 있어야 승인 요청(`control_request` `can_use_tool`)이 stdout으로 온다(TASK-023-R1 실측).
 *   `--permission-mode manual --permission-prompts host`만 주면 요청이 오지 않고 도구가 자동 거부된다
 *   (`system/permission_denied`, 결과 문구 "…but you haven't granted it yet."). 세 인자를 함께 준 조합으로 허용 1건·거부 1건을 실측했다.
 * - claude: 새 대화는 드라이버가 UUID를 만들어 `--session-id <uuid>`를, 이어받기는 `--resume <id>`를 뒤에 붙인다(둘 다 실측).
 * - codex: `.cmd`이므로 실행은 C-01 `CliLaunchSpec`과 같이 `cmd.exe /d /c codex.cmd app-server`로 감싼다.
 * - agy: 인자는 `acp`뿐이다. 권한 모드·모델은 `session/new` 뒤에 `session/set_mode`·`session/set_model`로 정한다(실측).
 */
export const PROTOCOL_BASE_ARGS: Readonly<Record<ProtocolEngineId, readonly string[]>> = {
  'claude-stream-json': [
    '--print',
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    '--include-partial-messages',
    '--verbose',
    '--replay-user-messages',
    '--permission-mode', 'manual',
    '--permission-prompts', 'host',
    '--permission-prompt-tool', 'stdio',
  ],
  'codex-app-server': ['app-server'],
  'agy-acp': ['acp'],
  'copilot-acp': ['--acp', '--stdio'],
  /** TASK-154 설계 메모(TASK-115): ACP 표준 입출력. 라이브 확인 전이라 드라이버가 `args`로 바꿀 수 있다. */
  'grok-acp': ['agent', '--no-leader', 'stdio'],
};

export interface ProtocolLaunchSpec {
  readonly engine: ProtocolEngineId;
  /** 실행 파일 절대 경로(C-01과 같은 PATH 탐색 규칙). */
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  /**
   * 기존 `src/main/pty/env.ts`의 `buildChildEnv` 규칙을 그대로 쓴다(ELECTRON_RUN_AS_NODE 제거, LANG·PYTHONIOENCODING, PATH 병합).
   * 자격 증명·토큰을 주입하지 않고, 사용자가 설정한 인증 관련 변수도 지우지 않는다.
   */
  readonly env: Readonly<Record<string, string>>;
  /** PTY를 쓰지 않는다. stdin/stdout/stderr 모두 파이프. */
  readonly stdio: 'pipe';
}

/** 공급자(CLI)가 발급한 대화 ID. 세 CLI 모두 UUID 문자열이다(claude: v4, codex: v7, agy: v4). */
export type ProviderSessionId = string;

export const PROVIDER_SESSION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isProviderSessionId(value: unknown): value is ProviderSessionId {
  return typeof value === 'string' && PROVIDER_SESSION_ID_PATTERN.test(value);
}

// ---------------------------------------------------------------------------
// 2. 드라이버 능력표(실측)
// ---------------------------------------------------------------------------

/**
 * 과거 대화를 다시 얻는 방법.
 * - 'driver-replay': 재개 요청에 공급자가 과거 이벤트를 다시 흘려 준다 (agy `session/load`)
 * - 'provider-read': 별도 조회 요청으로 읽는다 (codex `thread/resume`의 `turns`, `thread/turns/list`)
 * - 'none': 재개해도 과거 이벤트가 오지 않는다 (claude `--resume` 실측) → 앱 캐시가 유일한 화면 복원 원천
 */
export type HistorySource = 'driver-replay' | 'provider-read' | 'none';

export interface DriverCapabilities {
  readonly resume: boolean;
  readonly historySource: HistorySource;
  /** 프로세스를 다시 띄우지 않고 모델을 바꿀 수 있는가. */
  readonly liveModelSwitch: boolean;
  readonly liveEffortSwitch: boolean;
  readonly livePermissionModeSwitch: boolean;
  readonly interrupt: boolean;
  /** 사고 과정이 스트림으로 오는가(요약 포함). */
  readonly thinkingStream: boolean;
  /**
   * 사고 과정의 글자가 오는가. false면 진행 신호와 추정 토큰 수만 온다.
   * claude 실측(haiku): `thinking_delta.thinking`은 빈 문자열이고 `estimated_tokens`와 `system/thinking_tokens`만 왔다.
   */
  readonly thinkingText: boolean;
  /**
   * 새 대화의 공급자 대화 ID를 언제 알게 되는가.
   * - 'at-start': 시작할 때 정해진다. claude는 앱이 만든 UUID를 `--session-id`로 넘기고, 대화 파일은 첫 입력 때 생긴다(실측).
   * - 'at-first-turn': 첫 입력 직전에 만든다. agy는 `session/new`를 부르는 즉시 대화 DB가 생기므로 첫 입력까지 미룬다(DEC-38).
   *   그 전의 `session.bound.providerSessionId`는 null이다.
   * codex 값은 TASK-024 실측 결과로 다시 확인한다.
   */
  readonly newSessionIdTiming: 'at-start' | 'at-first-turn';
  /**
   * 권한 모드 `ask`에서 작업 폴더 안 파일 수정 전에 승인 요청이 오는가.
   * - 'asks': 요청이 온다(claude 실측).
   * - 'auto-allowed': 작업 폴더 안 파일 수정은 요청 없이 실행하고, 셸 명령·읽기 전용 경계 초과는 승인 요청이 온다
   *   (agy 1.5.30 `default` 실측 · codex 0.172.0 `on-request + workspace-write` 실측).
   * 'asks'가 아니면 화면은 `ask` 모드를 사실대로 안내하며, 허용 경로 외 수정은 기존 `G-06` 워처가 감시한다(DEC-42 Q1=A안).
   */
  readonly editApprovalInAskMode: 'asks' | 'auto-allowed' | 'unmeasured';
  readonly imageInput: boolean;
  /** 생성 이미지가 전용 이벤트로 오는가. false면 드라이버가 본문 링크·폴더에서 찾아 `media.generated`를 만든다. */
  readonly nativeMediaEvent: boolean;
  /** 턴 종료 응답에 토큰 사용량이 들어 있는가. */
  readonly usageOnTurnEnd: boolean;
  /** 하나의 CLI 프로세스가 여러 세션을 동시에 맡을 수 있는가. v1.0.0은 true여도 세션당 프로세스 1개로 쓴다. */
  readonly multiSessionProcess: boolean;
}

export const DRIVER_CAPABILITIES: Readonly<Record<ProtocolEngineId, DriverCapabilities>> = {
  'claude-stream-json': {
    resume: true,
    historySource: 'none',
    liveModelSwitch: true,
    liveEffortSwitch: false,
    livePermissionModeSwitch: true,
    interrupt: true,
    thinkingStream: true,
    thinkingText: false,
    newSessionIdTiming: 'at-start',
    editApprovalInAskMode: 'asks',
    imageInput: true,
    nativeMediaEvent: false,
    usageOnTurnEnd: true,
    multiSessionProcess: false,
  },
  'codex-app-server': {
    resume: true,
    historySource: 'provider-read',
    liveModelSwitch: true,
    liveEffortSwitch: true,
    livePermissionModeSwitch: true,
    interrupt: true,
    thinkingStream: true,
    thinkingText: true,
    newSessionIdTiming: 'at-start',
    editApprovalInAskMode: 'auto-allowed',
    imageInput: true,
    nativeMediaEvent: true,
    usageOnTurnEnd: false,
    multiSessionProcess: true,
  },
  'agy-acp': {
    resume: true,
    historySource: 'driver-replay',
    liveModelSwitch: true,
    liveEffortSwitch: true,
    livePermissionModeSwitch: true,
    interrupt: true,
    thinkingStream: true,
    thinkingText: true,
    newSessionIdTiming: 'at-first-turn',
    editApprovalInAskMode: 'auto-allowed',
    imageInput: true,
    nativeMediaEvent: false,
    usageOnTurnEnd: true,
    multiSessionProcess: true,
  },
  'copilot-acp': {
    resume: true,
    historySource: 'driver-replay',
    liveModelSwitch: true,
    liveEffortSwitch: false,
    livePermissionModeSwitch: true,
    interrupt: true,
    thinkingStream: true,
    thinkingText: true,
    newSessionIdTiming: 'at-first-turn',
    editApprovalInAskMode: 'asks',
    imageInput: true,
    nativeMediaEvent: false,
    usageOnTurnEnd: true,
    multiSessionProcess: true,
  },
  /**
   * TASK-154·156: Grok Build(`grok-acp`). 훅(`PreToolUse`)이 모든 도구를 가로채므로 `editApprovalInAskMode: 'asks'`.
   * 과거 대화는 앱 캐시로 복원하고(`historySource: 'none'`), 대화 후 모델 전환은 프로세스 재시작(resume)으로 한다(`liveModelSwitch: false`). 값은 라이브 확인 전의 설계값이다.
   */
  'grok-acp': {
    resume: true,
    historySource: 'none',
    liveModelSwitch: false,
    liveEffortSwitch: false,
    livePermissionModeSwitch: true,
    interrupt: true,
    thinkingStream: true,
    thinkingText: true,
    newSessionIdTiming: 'at-first-turn',
    editApprovalInAskMode: 'asks',
    imageInput: true,
    nativeMediaEvent: false,
    usageOnTurnEnd: true,
    multiSessionProcess: false,
  },
};

// ---------------------------------------------------------------------------
// 3. 정규화 이벤트
// ---------------------------------------------------------------------------

/** 앱이 쓰는 권한 모드. 공급자 값과의 대응은 설계서 §3-4 표를 따른다. */
/**
 * 앱이 노출하는 권한 모드 6종(DEC-51 · DEC-478 · DEC-677).
 * - 'ask': 직접 확인(매번 승인 요청)
 * - 'accept-edits': 편집 자동 · 명령 확인(파일 편집만 자동)
 * - 'proactive': AI 안전 심사(크리티컬 이슈 G-05/G-08/G-09·권한상승·질문·워크스페이스 외부 경로 외 자동 컨펌)
 * - 'plan': 읽기 · 계획 전용(편집·실행 안 함)
 * - 'full-access': 전체 권한(위험 — E-STOP·사용자 클릭 IPC 경계 외 자동 허용, 자리비움 중 `proactive` 자동 강등, 전역 기본값 금지)
 * - 'custom': 사용자지정 권한(`CustomPermissionProfile.grants`로 항목별 허용, 프로젝트 단위 전용 · 전역 기본값 금지). CLI에는 'ask'로 전달한다.
 */
export type ChatPermissionMode = 'ask' | 'accept-edits' | 'proactive' | 'plan' | 'full-access' | 'custom';

/** 1.10.0 (DEC-677): 프로젝트별 사용자지정 권한. `grants`에 없거나 false인 항목은 사용자 확인으로 처리한다. */
export interface CustomPermissionProfile {
  readonly name: string;
  readonly grants: Readonly<Record<string, boolean>>;
  readonly updatedAt?: string;
}

/** 승인 결정 원천. 'proactive-policy'는 'proactive' 비크리티컬, 'full-access'는 'full-access' 모드(자리비움 OFF) 자동 허용, 'custom-permission'은 'custom' 모드 허용 항목 자동 허용 시 ChatService가 사용한다. */
export type ApprovalOrigin = 'user-click' | 'proactive-policy' | 'head-delegate' | 'remote-approval' | 'full-access' | 'custom-permission';

/**
 * 도구 종류. 공급자 값이 여기에 없으면 'other'로 둔다.
 * 실측 대응: agy `kind` "edit"(write_file) · "execute"(run_command) · "read" · "other"는 같은 이름으로, claude `Write`는 'edit'로 둔다.
 */
export type ToolKind = 'read' | 'edit' | 'execute' | 'search' | 'fetch' | 'mcp' | 'subagent' | 'image' | 'plan' | 'other';

/**
 * 도구가 끝난 상태. 'declined'는 사용자가 승인을 거부했거나 승인 대기 중에 턴이 중단된 경우다.
 * 공급자는 이 경우를 실패로 알린다(실측: claude `tool_result.is_error: true` + `tool_result_meta[].permission_decision.decision: "reject"`,
 * agy `tool_call_update.status: "failed"` + "user denied permission…" 문구). 드라이버는 문구를 해석하지 않고,
 * 자신이 그 `toolCallId`의 승인에 거부·취소로 답했다는 기록으로 'declined'를 정한다.
 */
export type ToolStatus = 'completed' | 'failed' | 'declined';

export interface FileChangeSummary {
  readonly path: string;
  readonly kind: 'add' | 'delete' | 'update';
  /** 통합 diff 본문. 없으면 null(공급자가 주지 않은 경우). 크기 상한은 `CHAT_LIMITS.diffChars`. */
  readonly diff: string | null;
}

export interface TurnUsage {
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly cachedInputTokens: number | null;
  readonly thinkingTokens: number | null;
  /** 문맥 창 사용량(공급자가 줄 때만). */
  readonly contextUsed: number | null;
  readonly contextSize: number | null;
}

export type ApprovalKind = 'command' | 'file-change' | 'permissions' | 'tool' | 'question';

/** 사용자가 고를 수 있는 결정. 공급자가 지원하지 않는 값은 `ApprovalRequestedEvent.allowed`에서 빠진다. */
export type ApprovalDecision = 'allow-once' | 'allow-session' | 'deny' | 'cancel';

/** 실측 대응: agy `stopReason` "end_turn" → 'end_turn', "cancelled"(`session/cancel` 뒤) → 'interrupted'. claude `result.stop_reason` "end_turn" → 'end_turn'. */
export type TurnStopReason = 'end_turn' | 'interrupted' | 'max_tokens' | 'refusal' | 'other';

export type TurnErrorCode =
  | 'quota' // 사용량 한도 → G-16
  | 'auth' // 로그인 만료·미로그인 → G-16
  | 'model-unavailable'
  | 'context-overflow'
  | 'network'
  | 'protocol' // 알 수 없는 메시지·핸드셰이크 실패 → G-17
  | 'provider'
  | 'unknown';

export type SessionExitReason = 'user-closed' | 'new-chat' | 'model-switch' | 'surface-switch' | 'failover-return' | 'app-quit' | 'crash';

/**
 * 턴을 누가 시작했는가.
 * - 'user': 작성창 입력
 * - 'kickoff': 새 프로젝트의 START.md 킥오프(프로젝트·역할당 1회, `PersistedChatSession.kickoffSent`로 영속)
 * - 'chain': 체이닝 엔진의 자동 트리거('<ID> 진행해' 등). IDLE_PROMPT에서만 허용
 * - 'handover': Head 권한대행 취임·원대복귀 0토큰 로컬 인계 브리핑. IDLE_PROMPT에서만 허용(DEC-50·DEC-51)
 */
export type TurnOrigin = 'user' | 'kickoff' | 'chain' | 'handover' | 'approval-review';

interface ChatEventBase {
  /** 앱 세션 ID(C-02의 sessionId와 같은 값 공간). */
  readonly sessionId: string;
  /** 세션 안에서 1부터 증가. 렌더러의 중복·순서 판정과 저장소 이어쓰기에 쓴다. */
  readonly seq: number;
  /** ISO 8601 시각. */
  readonly at: string;
}

interface TurnScoped extends ChatEventBase {
  readonly turnId: string;
}

export interface SessionBoundEvent extends ChatEventBase {
  readonly type: 'session.bound';
  readonly cli: CliId;
  readonly engine: ProtocolEngineId;
  /**
   * null이면 "입력을 받을 준비는 됐고 공급자 대화는 아직 만들지 않았다"는 뜻이다(`newSessionIdTiming: 'at-first-turn'`인 엔진의 새 대화).
   * 이 경우 첫 `sendTurn` 때 대화를 만들고, 그 턴의 `turn.started` 앞에 실제 ID를 담은 `session.bound`를 한 번 더 낸다.
   */
  readonly providerSessionId: ProviderSessionId | null;
  readonly cliVersion: string | null;
  readonly model: string | null;
  readonly effort: string | null;
  readonly permissionMode: ChatPermissionMode;
  /** 저장된 대화를 이어받았으면 true. true면 START.md 킥오프를 보내지 않는다. */
  readonly resumed: boolean;
}

/** 사용자의 입력 1건. 화면 복원과 재생에 필요해 필수 12종에 더한 보조 이벤트다. */
export interface UserMessageEvent extends TurnScoped {
  readonly type: 'user.message';
  readonly text: string;
  readonly origin: TurnOrigin;
  readonly attachments: readonly ChatImageAttachment[];
  /** TASK-135: 원본 경로로 붙인 파일·폴더(없으면 생략). */
  readonly pathAttachments?: readonly ChatPathAttachment[];
}

/** 붙인 이미지(기존 모양 그대로: 붙여넣기 스테이징 경로). */
export interface ChatImageAttachment {
  readonly kind: 'image';
  readonly path: string;
}

/**
 * TASK-135: 원본 경로로 붙인 파일·폴더. 복사하지 않고 경로만 가진다. 메인이 `lstat`/`stat`으로 채운 메타이고 내용은 읽지 않는다.
 * `missing`이 true면 원본이 지워졌거나 옮겨진 것이다(기록을 열어도 깨지지 않고 칩만 흐리게 표시한다).
 */
export interface ChatPathAttachment {
  readonly kind: 'file' | 'folder';
  readonly path: string;
  readonly name: string;
  /** 소문자·점 포함(예: '.pdf'). 폴더나 확장자가 없으면 생략. */
  readonly ext?: string;
  readonly sizeBytes?: number;
  readonly mime?: string;
  /** 비밀 패턴(.env·.ssh·*.pem·id_rsa·credentials·secret·token 등)에 걸렸을 때의 한국어 경고. 막지 않고 알리기만 한다. */
  readonly secretWarning?: string;
  readonly missing?: boolean;
}


export interface TurnStartedEvent extends TurnScoped {
  readonly type: 'turn.started';
  readonly origin: TurnOrigin;
}

export interface TextDeltaEvent extends TurnScoped {
  readonly type: 'text.delta';
  /** 같은 messageId의 delta를 이어 붙이면 한 메시지가 된다. */
  readonly messageId: string;
  readonly delta: string;
}

export interface ThinkingDeltaEvent extends TurnScoped {
  readonly type: 'thinking.delta';
  readonly messageId: string;
  /** 사고 과정 글자. 공급자가 글자를 주지 않으면 빈 문자열이다(`DriverCapabilities.thinkingText: false`). */
  readonly delta: string;
  /** 원문이 아니라 공급자가 만든 요약이면 true. */
  readonly summarized: boolean;
  /** 지금까지의 사고 토큰 추정치(공급자가 줄 때만). 글자가 없을 때 화면은 이 값과 경과 시간만 보여 준다. */
  readonly estimatedTokens: number | null;
}

export interface ToolStartedEvent extends TurnScoped {
  readonly type: 'tool.started';
  readonly toolCallId: string;
  readonly kind: ToolKind;
  /** 공급자 도구 이름 원문(예: 'Bash', 'read_file', 'commandExecution'). */
  readonly name: string;
  /** 카드 제목으로 쓸 한 줄(명령·파일 경로 등). */
  readonly title: string;
  /** 입력 요약. 상한 `CHAT_LIMITS.toolInputChars`. */
  readonly input: string;
  readonly paths: readonly string[];
  /**
   * 이 도구를 부른 서브에이전트 도구 호출의 `toolCallId`. 주 에이전트가 직접 불렀으면 null.
   * claude는 모든 메시지에 `parent_tool_use_id`가 있다(실측: 주 에이전트 호출에서 null). agy는 대응 필드를 확인하지 못해 null로 둔다.
   */
  readonly parentToolCallId: string | null;
  /** `kind`가 'subagent'·'image'일 때 화면에 보일 역할 이름(agy `args.Role`·`args.TypeName` 실측). 없으면 null. */
  readonly subagentLabel: string | null;
}

/**
 * 도구 입력·출력의 조각.
 * - claude: `input_json_delta.partial_json`이 `stream: 'input'`이다(실측: Write 1건에 9~10조각).
 * - agy: `tool_call_update`는 조각이 아니라 상태 전체를 다시 보낸다(pending → in_progress → completed|failed, 실측).
 *   드라이버는 상태 변화만 반영하고 `tool.delta`를 만들지 않는다. 끝 상태는 `tool.completed`가 된다.
 */
export interface ToolDeltaEvent extends TurnScoped {
  readonly type: 'tool.delta';
  readonly toolCallId: string;
  readonly stream: 'input' | 'output';
  readonly delta: string;
}

export interface ToolCompletedEvent extends TurnScoped {
  readonly type: 'tool.completed';
  readonly toolCallId: string;
  readonly status: ToolStatus;
  /** 출력 요약. 상한 `CHAT_LIMITS.toolOutputChars`. */
  readonly output: string;
  readonly exitCode: number | null;
  readonly changes: readonly FileChangeSummary[];
}

export interface MediaGeneratedEvent extends TurnScoped {
  readonly type: 'media.generated';
  readonly mediaId: string;
  readonly kind: 'image';
  /** 로컬 절대 경로. 렌더러는 이 경로를 직접 읽지 않고 C-02 `preview:read`의 허용 경로 검사를 거친다. */
  readonly path: string;
  readonly mime: string | null;
  readonly toolCallId: string | null;
  /** 'provider-event': 전용 이벤트. 'text-link': 본문의 file:// 링크에서 추출. 'directory-watch': 공급자 산출물 폴더 감시. */
  readonly origin: 'provider-event' | 'text-link' | 'directory-watch';
}

/**
 * 승인 요청. 공급자 요청과의 대응(TASK-023-R1 실측)
 * - claude `control_request` `can_use_tool`: `request_id` → approvalId, `tool_use_id` → toolCallId, `tool_name` → toolName,
 *   `description` → title, `input` → detail. 응답은 `{behavior:"allow", updatedInput}` 또는 `{behavior:"deny", message}`.
 * - agy `session/request_permission`: JSON-RPC `id`(문자열 "1", "2"…) → approvalId, `toolCall.toolCallId`·`name`·`title`,
 *   `options[].kind` → allowed. 응답은 `{outcome:{outcome:"selected", optionId}}` 또는 `{outcome:{outcome:"cancelled"}}`.
 * 두 CLI 모두 같은 `toolCallId`의 `tool.started`가 승인 요청보다 먼저 온다.
 * 'allow-session'은 공급자가 그 선택지를 준 요청에서만 `allowed`에 넣는다. 실측한 agy 요청에는 `allow_once`·`reject_once`만 있었고,
 * claude가 준 제안은 "세션 권한 모드를 acceptEdits로 변경"이었다(적용 동작은 미실측). 그래서 v1.0.0 드라이버는 'allow-session'을 넣지 않는다.
 */
export interface ApprovalRequestedEvent extends TurnScoped {
  readonly type: 'approval.requested';
  readonly approvalId: string;
  readonly toolCallId: string | null;
  /** 공급자 도구 이름 원문(예: 'Write', 'run_command'). 공급자가 주지 않으면 null. */
  readonly toolName: string | null;
  readonly kind: ApprovalKind;
  readonly title: string;
  /** 명령 원문·대상 경로·사유. 감사 로그에는 넣지 않는다. */
  readonly detail: string;
  readonly changes: readonly FileChangeSummary[];
  readonly allowed: readonly ApprovalDecision[];
  /** 항상 G-03을 포함한다. 고위험 패턴에 걸리면 G-05/G-08/G-09가 추가된다. */
  readonly gateRules: readonly ProtocolGateId[];
}

/** 승인 요청이 끝났다(사용자 결정, 턴 중단, 공급자 취소). 카드를 닫는 신호. 보조 이벤트. */
export interface ApprovalResolvedEvent extends TurnScoped {
  readonly type: 'approval.resolved';
  readonly approvalId: string;
  readonly outcome: ApprovalDecision | 'expired';
  /** 실제 결정을 보낸 주체. 공급자 만료나 옛 기록에서는 생략된다. */
  readonly decidedBy?: ApprovalOrigin;
}

export interface TurnCompletedEvent extends TurnScoped {
  readonly type: 'turn.completed';
  readonly stopReason: TurnStopReason;
  readonly usage: TurnUsage | null;
}

export interface TurnErrorEvent extends ChatEventBase {
  readonly type: 'turn.error';
  readonly turnId: string | null;
  readonly code: TurnErrorCode;
  /** 공급자 원문 요약. 사용자에게 보여 줄 한국어 문구는 렌더러가 code로 고른다. */
  readonly message: string;
  readonly retryable: boolean;
  readonly gateRule: ProtocolGateId | null;
}

/**
 * 턴 도중 실시간 토큰·문맥 사용량 갱신(DEC-42 Q2=A안, 2D 픽셀 오피스 실시간 토큰 게이지용 보조 이벤트).
 * - codex: `thread/tokenUsage/updated` — `total`은 스레드 누적값이므로 턴 전후 `total` 차이로 계산(중복 합산 금지), `contextSize ← modelContextWindow`, `outputTokens`에 추론 토큰 재가산 금지(TASK-024 실측).
 * - agy: `usage_update` 알림.
 * - claude: `stream_event` `message_delta.usage`.
 */
export interface UsageUpdatedEvent extends ChatEventBase {
  readonly type: 'usage.updated';
  readonly turnId: string | null;
  readonly usage: TurnUsage;
}

/** 사용량 경고·모델 우회·MCP 연결 실패처럼 턴과 무관한 알림. 보조 이벤트. */
export interface SessionNoticeEvent extends ChatEventBase {
  readonly type: 'session.notice';
  readonly level: 'info' | 'warning' | 'error';
  readonly code: 'rate-limit' | 'model-rerouted' | 'config-changed' | 'mcp' | 'hook' | 'other';
  readonly text: string;
  readonly gateRule: ProtocolGateId | null;
}

/** 1.9.0 (DEC-481): 공급자 CLI가 현재 세션에서 동적으로 광고한 슬래시(`/`) 명령어 1건. */
export interface ProtocolSlashCommand {
  /** 선행 `/` 없이 정규화된 명령어 이름(예: 'compact', 'plan'). */
  readonly name: string;
  readonly description: string;
  readonly argHint?: string;
}

/** 1.9.0 (DEC-481): 공급자 세션이 지원하는 슬래시 명령어 목록 실시간 갱신(보조 이벤트). */
export interface CommandsUpdatedEvent extends ChatEventBase {
  readonly type: 'commands.updated';
  readonly commands: readonly ProtocolSlashCommand[];
}

/** 1.9.0 (DEC-319 · Q-197): 같은 세션 문맥 압축 완료 알림(보조 이벤트). */
export interface ContextCompactedEvent extends ChatEventBase {
  readonly type: 'context.compacted';
  readonly trigger: 'manual' | 'auto';
  readonly preTokens: number | null;
  readonly postTokens: number | null;
  readonly detail?: string;
}

export interface SessionExitedEvent extends ChatEventBase {
  readonly type: 'session.exited';
  readonly reason: SessionExitReason;
  readonly exitCode: number | null;
  readonly signal: string | null;
}

export type NormalizedChatEvent =
  | SessionBoundEvent
  | UserMessageEvent
  | TurnStartedEvent
  | TextDeltaEvent
  | ThinkingDeltaEvent
  | ToolStartedEvent
  | ToolDeltaEvent
  | ToolCompletedEvent
  | MediaGeneratedEvent
  | ApprovalRequestedEvent
  | ApprovalResolvedEvent
  | TurnCompletedEvent
  | TurnErrorEvent
  | UsageUpdatedEvent
  | SessionNoticeEvent
  | CommandsUpdatedEvent
  | ContextCompactedEvent
  | SessionExitedEvent;

export type NormalizedChatEventType = NormalizedChatEvent['type'];

/** 필수 12종. 나머지 4종(user.message, approval.resolved, usage.updated, session.notice)은 보조다. */
export const REQUIRED_CHAT_EVENT_TYPES = [
  'session.bound',
  'turn.started',
  'text.delta',
  'thinking.delta',
  'tool.started',
  'tool.delta',
  'tool.completed',
  'media.generated',
  'approval.requested',
  'turn.completed',
  'turn.error',
  'session.exited',
] as const satisfies readonly NormalizedChatEventType[];

/** 한 필드에 담는 문자 수 상한. 넘으면 드라이버가 자르고 끝에 '…'를 붙인다. */
export const CHAT_LIMITS = {
  toolInputChars: 4_000,
  toolOutputChars: 20_000,
  diffChars: 200_000,
  approvalDetailChars: 8_000,
  /** 렌더러로 보내는 묶음 주기(ms). 한 프레임(16ms) 안의 delta를 한 번에 보낸다. */
  ipcBatchMs: 16,
} as const;

/** TASK-135: 원본 경로 첨부 한도. 파일당 20MB를 넘으면 거부한다(폴더는 폴더 자체 메타만 보고 안을 읽거나 세지 않는다). */
export const ATTACHMENT_LIMITS = {
  maxFileBytes: 20 * 1024 * 1024,
  /** 한 번에 검사·첨부할 수 있는 경로 수. */
  maxPaths: 50,
  maxPathChars: 4_096,
} as const;

/** `chat:pick-attachments`·`chat:inspect-attachments`의 한 항목: 첨부 메타 + 첨부할 수 없는 이유(있을 때만). */
export interface AttachmentInspection {
  /** 'image': 이미지 확장자의 작은 파일(5MB 이하, 기존 이미지 조각으로 전달). 'file'·'folder': 원본 경로 첨부. */
  readonly kind: 'image' | 'file' | 'folder';
  readonly path: string;
  readonly name: string;
  readonly ext?: string;
  readonly sizeBytes?: number;
  readonly mime?: string;
  readonly secretWarning?: string;
  readonly missing?: boolean;
  /** 첨부할 수 없는 이유(20MB 초과·파일/폴더가 아님·경로 형식 오류). 있으면 렌더러는 칩을 만들지 않고 이 문구를 보여 준다. */
  readonly rejected?: string;
}

// ---------------------------------------------------------------------------
// 4. 세션 상태 연결(C-03 SessionState 재사용)
// ---------------------------------------------------------------------------

/**
 * 프로토콜 세션도 C-03 `SessionState`를 그대로 쓴다. 그래서 체이닝 엔진의 `AUTO_INPUT_ALLOWED`가 바뀌지 않는다.
 * - STARTING: 프로세스 시작 ~ `session.bound` 전
 * - IDLE_PROMPT: 턴이 없고 입력을 받을 수 있음(화면 프롬프트 감지 3초 대기가 필요 없어진다)
 * - BUSY: `turn.started` ~ `turn.completed`/`turn.error`
 * - AWAITING_USER_TUI: 승인 요청이 1건 이상 열려 있음(이름은 유지하되 뜻은 "사용자 결정 대기")
 * - SWITCHING_MODEL / PAUSED / EXITED: 기존과 같음
 *
 * 순수 함수다. `openApprovals`는 이 이벤트를 반영한 뒤의 열린 승인 수이며 호출자가 센다.
 */
export function nextSessionState(previous: SessionState, event: NormalizedChatEvent, openApprovals: number): SessionState {
  if (previous === 'EXITED') return 'EXITED';
  switch (event.type) {
    case 'session.exited':
      return 'EXITED';
    case 'session.bound':
      return previous === 'STARTING' || previous === 'SWITCHING_MODEL' ? 'IDLE_PROMPT' : previous;
    case 'turn.started':
      return 'BUSY';
    case 'approval.requested':
      return 'AWAITING_USER_TUI';
    case 'approval.resolved':
      return openApprovals > 0 ? 'AWAITING_USER_TUI' : 'BUSY';
    case 'turn.completed':
      return 'IDLE_PROMPT';
    case 'turn.error':
      return event.turnId === null && previous === 'STARTING' ? 'STARTING' : 'IDLE_PROMPT';
    default:
      return previous;
  }
}

// ---------------------------------------------------------------------------
// 5. 드라이버 인터페이스
// ---------------------------------------------------------------------------

export type UserInputPart =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'image'; readonly path: string }
  /** TASK-135: 원본 경로 첨부. 렌더러는 `path`만 보내고 나머지는 메인이 검사해 채운다(드라이버에는 채워진 값이 온다). */
  | { readonly type: 'file' | 'folder'; readonly path: string; readonly name?: string; readonly ext?: string; readonly sizeBytes?: number; readonly mime?: string; readonly secretWarning?: string; readonly missing?: boolean };

export interface DriverStartRequest {
  readonly sessionId: string;
  readonly role: SessionRole;
  readonly cwd: string;
  readonly selection: ModelSelection | null;
  readonly permissionMode: ChatPermissionMode;
  /** null이면 새 대화. 값이 있으면 그 대화를 이어받는다(호출자가 로컬 대화 파일 실존을 먼저 확인). */
  readonly resume: ProviderSessionId | null;
}

export interface DriverStartResult {
  /** 새 대화를 첫 입력 때 만드는 엔진(agy)은 null을 돌려준다. 실제 ID는 첫 턴의 `session.bound`로 온다. */
  readonly providerSessionId: ProviderSessionId | null;
  readonly resumed: boolean;
  readonly model: string | null;
  readonly effort: string | null;
}

export type TurnRejectReason = 'busy' | 'awaiting-approval' | 'not-started' | 'exited' | 'empty-input';

export type SendTurnResult =
  | { readonly accepted: true; readonly turnId: string }
  | { readonly accepted: false; readonly reason: TurnRejectReason; /** TASK-135: 사람이 읽을 한국어 이유(첨부 거부 등). 있으면 화면은 `reason`의 기본 문구 대신 이것을 보여 준다. */ readonly message?: string };

/** 모델 변경 승인 근거. 초고비용 승격(C-01 `isHighCostUpgrade`)이면 'user-click'만 통과한다(G-19). */
export type ModelChangeApproval = 'not-high-cost' | 'user-click';

export interface ProtocolSessionDriver {
  readonly cli: CliId;
  readonly engine: ProtocolEngineId;
  readonly capabilities: DriverCapabilities;
  /** semver 범위. 밖이면 시작하지 않고 `turn.error(code: 'protocol')` + G-17. */
  readonly supportedVersions: string;

  /** 실행 규격만 만든다(부작용 없음). 테스트와 감사에 쓴다. */
  launchSpec(request: DriverStartRequest): ProtocolLaunchSpec;

  /**
   * 프로세스를 띄우고 핸드셰이크를 마친 뒤 `session.bound`를 낸다.
   * 이어받기(`request.resume`이 있음)는 여기서 공급자 대화에 붙는다. 새 대화는 엔진마다 다르다(`capabilities.newSessionIdTiming`).
   * agy 새 대화는 `initialize`까지만 하고 `session/new`는 부르지 않는다(실측: `initialize`만으로는 대화 DB가 생기지 않는다).
   * 대화를 만들기 전의 `setModel`·`setPermissionMode`는 값을 기억해 두었다가 `session/new` 직후에 적용한다.
   */
  start(request: DriverStartRequest): Promise<DriverStartResult>;

  /**
   * 과거 대화를 정규화 이벤트로 돌려준다. `capabilities.historySource`가 'none'이면 빈 배열.
   * 앱 캐시가 비었거나 깨졌을 때의 복구용이며, 평소 화면 복원은 앱 캐시가 맡는다.
   */
  loadHistory(): Promise<readonly NormalizedChatEvent[]>;

  sendTurn(parts: readonly UserInputPart[], origin: TurnOrigin): Promise<SendTurnResult>;

  /**
   * 진행 중인 턴을 멈춘다. 열린 승인은 'cancel'로 닫힌다.
   * agy는 `session/cancel` 알림을 보낸 뒤 열린 승인 요청마다 `{outcome:{outcome:"cancelled"}}`로 답해야 턴이 끝난다
   * (실측: 답한 뒤 23ms 만에 `stopReason: "cancelled"`). claude는 `interrupt` 제어 요청을 쓴다.
   */
  interrupt(): Promise<void>;

  /** 사용자 클릭 또는 'proactive' 모드의 비크리티컬 정책 결정만 허용한다. 그 외 origin은 거부한다. */
  decideApproval(approvalId: string, decision: ApprovalDecision, origin: ApprovalOrigin): Promise<boolean>;

  /** 프로세스 유지 전환을 지원하지 않는 조합이면 false를 돌려주고, 호출자가 종료 후 resume 재시작을 한다. */
  setModel(selection: ModelSelection, approval: ModelChangeApproval): Promise<boolean>;

  setPermissionMode(mode: ChatPermissionMode): Promise<boolean>;

  /** 1.9.0 (DEC-319 · DEC-481): 같은 세션의 문맥을 공식 수단으로 압축한다(미지원 드라이버는 생략 가능). */
  compactContext?(instructions?: string): Promise<{ readonly ok: boolean; readonly error?: string }>;

  /** stdin을 닫아 정상 종료시키고, 제한 시간 뒤에도 살아 있으면 프로세스 트리를 끝낸다. */
  close(reason: SessionExitReason): Promise<void>;

  onEvent(listener: (event: NormalizedChatEvent) => void): () => void;
}

// ---------------------------------------------------------------------------
// 6. 민감 게이트(G-01~G-19) · hub-watcher · START.md 킥오프와의 결합
// ---------------------------------------------------------------------------

export type ProtocolGateId =
  | 'G-01' | 'G-02' | 'G-03' | 'G-04' | 'G-05' | 'G-06' | 'G-07' | 'G-08' | 'G-09' | 'G-10'
  | 'G-11' | 'G-12' | 'G-13' | 'G-14' | 'G-15' | 'G-16' | 'G-17' | 'G-18' | 'G-19';

/**
 * 게이트의 신호 원천.
 * - 'hub-watcher': `_ai_hub/` 파일 감시(C-03). 프로토콜 전환과 무관하게 그대로 둔다.
 * - 'chain-engine': 대기열·루프 카운터. 그대로 둔다.
 * - 'protocol': 정규화 이벤트에서 판정한다(기존 PTY 화면 정규식 대체).
 * - 'user': 사용자의 핀.
 */
export type GateSignalSource = 'hub-watcher' | 'chain-engine' | 'protocol' | 'user';

export interface GateCoupling {
  readonly source: GateSignalSource;
  /** 'protocol'일 때 판정에 쓰는 이벤트. 그 밖에는 빈 배열. */
  readonly events: readonly NormalizedChatEventType[];
  readonly rule: string;
}

export const GATE_COUPLING: Readonly<Record<ProtocolGateId, GateCoupling>> = {
  'G-01': { source: 'hub-watcher', events: [], rule: '보고서 전체 상태가 부분완료·차단됨' },
  'G-02': { source: 'protocol', events: ['text.delta', 'turn.completed'], rule: '턴의 응답 본문에 "[모델 확인 게이트]"가 있으면 턴 종료 시 연다. 답은 항상 사용자가 한다' },
  'G-03': { source: 'protocol', events: ['approval.requested'], rule: '모든 승인 요청. 앱·체이닝 엔진은 대신 결정하지 않는다' },
  'G-04': { source: 'hub-watcher', events: [], rule: '보고서 §6의 구조화 질문·계약 변경·범위 외 수정 요청' },
  'G-05': { source: 'protocol', events: ['approval.requested', 'tool.started'], rule: 'execute 도구의 명령이 Git 상태 변경(commit/push/merge/reset/checkout/stash)이면 연다. 자동 입력 문구 검사는 기존 그대로' },
  'G-06': { source: 'hub-watcher', events: [], rule: '실제 변경 경로가 지시서 허용 경로 밖. `tool.completed.changes`는 보조 신호로만 쓴다' },
  'G-07': { source: 'hub-watcher', events: [], rule: '계약 상태·형식·해시 불일치' },
  'G-08': { source: 'protocol', events: ['approval.requested', 'tool.started'], rule: '명령·대상에 고위험 키워드(삭제·강제·배포·결제·비밀값)' },
  'G-09': { source: 'protocol', events: ['approval.requested', 'tool.started'], rule: '패키지·도구 설치 명령(npm install, pip install, winget, irm | iex)' },
  'G-10': { source: 'hub-watcher', events: [], rule: 'STATUS.md 보류·취소됨·대체됨 또는 대체 지시서' },
  'G-11': { source: 'hub-watcher', events: [], rule: '크기 L 지시서 또는 선행 미검수 D2 지시서' },
  'G-12': { source: 'chain-engine', events: [], rule: '대기열 상한·미검수 상한 초과' },
  'G-13': { source: 'chain-engine', events: [], rule: '루프 방지 카운터 초과' },
  'G-14': { source: 'hub-watcher', events: [], rule: '완료 마커 MALFORMED, 완료 후 재수정, DRAFT 30분 경과' },
  'G-15': { source: 'hub-watcher', events: [], rule: '파일 읽기 실패, 리비전 엇갈림, 동기화 충돌 사본' },
  'G-16': { source: 'protocol', events: ['turn.error', 'session.notice'], rule: '`turn.error.code`가 quota·auth이거나 `session.notice.code`가 rate-limit(한도 도달)' },
  'G-17': { source: 'protocol', events: ['turn.error'], rule: 'CLI 버전이 `supportedVersions` 밖이거나 핸드셰이크·메시지 해석 실패(`code: protocol`)' },
  'G-18': { source: 'user', events: [], rule: '사용자가 작업·세션에 수동 전용 핀을 꽂음' },
  'G-19': { source: 'protocol', events: [], rule: '`setModel` 요청이 초고비용 승격이면 사용자 클릭 승인 전까지 보류. 드라이버는 `ModelChangeApproval: user-click` 없이는 거부' },
};

/**
 * START.md 킥오프 결합 규칙(TASK-021의 렌더러 메모리 장부를 메인 프로세스 영속 기록으로 옮긴다).
 * 아래를 모두 만족할 때 한 번만 `sendTurn(..., 'kickoff')`을 호출하고, 수락되면 `kickoffSent`를 true로 저장한다.
 */
export interface KickoffRule {
  /** 새 프로젝트 생성으로 만들어진 Head 세션에서만. 기존 프로젝트 열기·데모는 대상이 아니다. */
  readonly onlyForNewProjectHead: true;
  /** `session.bound.resumed`가 false일 때만. */
  readonly onlyWhenNotResumed: true;
  /** 이 상태가 된 직후(첫 `session.bound` 뒤). 승인 대기·BUSY에서는 보내지 않는다. */
  readonly requiredState: SessionState;
}

export const KICKOFF_RULE: KickoffRule = {
  onlyForNewProjectHead: true,
  onlyWhenNotResumed: true,
  requiredState: 'IDLE_PROMPT',
};

// ---------------------------------------------------------------------------
// 7. 영속 대화 저장소(메인 프로세스 전용)
// ---------------------------------------------------------------------------

export const CHAT_STORE_SCHEMA_VERSION = 1 as const;

/** `%APPDATA%\AI-Stro\chat\index.json`의 한 항목. 키는 (projectId, roleKey). */
export interface PersistedChatSession {
  readonly projectId: string;
  /** 프로젝트 안의 역할 슬롯 키(예: 'role-0'). C-02 `session:create.roleKey`와 같다. */
  readonly roleKey: string;
  readonly cli: CliId;
  readonly engine: ProtocolEngineId;
  /**
   * 아직 공급자 대화가 없으면 null이다([새 대화] 직후, 그리고 새 슬롯에서 첫 입력을 보내기 전).
   * agy는 `session/new` 응답을 받은 직후, claude는 첫 턴이 접수된 뒤에 적는다(설계서 §4-5).
   * 대화 파일이 없는 ID를 재개 인자로 넘기지 않기 위해서다.
   */
  readonly providerSessionId: ProviderSessionId | null;
  readonly model: string | null;
  readonly effort: string | null;
  readonly kickoffSent: boolean;
  /** 대화 기록 파일 이름(같은 폴더 기준 이름만. 경로 구분자 금지). */
  readonly historyFile: string;
  readonly itemCount: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ChatStoreIndex {
  readonly schemaVersion: typeof CHAT_STORE_SCHEMA_VERSION;
  readonly sessions: readonly PersistedChatSession[];
}

/**
 * 대화 기록 파일(JSONL)의 한 줄. delta를 합쳐 "완성된 항목"만 저장한다(스트리밍 조각은 저장하지 않는다).
 * 렌더러는 이 항목 배열만으로 첫 화면을 그린다.
 */
export type ChatTranscriptItem =
  | { readonly kind: 'user'; readonly id: string; readonly at: string; readonly turnId: string; readonly text: string; readonly origin: TurnOrigin; /** TASK-135: 원본 경로로 붙인 파일·폴더 메타(없으면 생략 — 기존 기록과 호환). */ readonly pathAttachments?: readonly ChatPathAttachment[] }
  | { readonly kind: 'assistant'; readonly id: string; readonly at: string; readonly turnId: string; readonly markdown: string }
  | { readonly kind: 'thinking'; readonly id: string; readonly at: string; readonly turnId: string; readonly text: string; readonly summarized: boolean }
  | {
      readonly kind: 'tool';
      readonly id: string;
      readonly at: string;
      readonly turnId: string;
      readonly toolKind: ToolKind;
      readonly name: string;
      readonly title: string;
      readonly input: string;
      readonly status: ToolStatus | 'interrupted';
      readonly output: string;
      readonly exitCode: number | null;
      readonly changes: readonly FileChangeSummary[];
    }
  | { readonly kind: 'media'; readonly id: string; readonly at: string; readonly turnId: string; readonly path: string; readonly mime: string | null }
  | {
      readonly kind: 'approval';
      readonly id: string;
      readonly at: string;
      readonly turnId: string;
      readonly approvalKind: ApprovalKind;
      readonly title: string;
      readonly outcome: ApprovalDecision | 'expired';
      readonly decidedBy?: ApprovalOrigin;
    }
  | { readonly kind: 'turn-end'; readonly id: string; readonly at: string; readonly turnId: string; readonly stopReason: TurnStopReason; readonly usage: TurnUsage | null }
  | { readonly kind: 'notice'; readonly id: string; readonly at: string; readonly level: 'info' | 'warning' | 'error'; readonly text: string };

export const CHAT_STORE_LIMITS = {
  /** 대화 기록 파일 1개의 상한. 넘으면 오래된 항목부터 `*.1.jsonl`로 넘긴다(1세대만 보관). */
  historyFileBytes: 8 * 1024 * 1024,
  /** 첫 화면에 바로 보내는 최근 항목 수. 나머지는 위로 스크롤할 때 `chat:history`로 읽는다. */
  initialItems: 200,
  pageItems: 200,
  /** POSIX 권한(Windows에서는 사용자 프로필 ACL에 맡긴다). */
  fileMode: 0o600,
} as const;

// ---------------------------------------------------------------------------
// 8. C-02 `ipc-channels.ts` 2.0.0 확장안(초안) — 이 파일에서는 형태만 정의한다
// ---------------------------------------------------------------------------

/** 화면에 붙어 있는 실행 면. 한 세션은 한 시점에 하나만 실행한다. */
export type SessionSurface = 'chat' | 'terminal';

export const IPC_V2_CHAT = {
  chatOpen: 'chat:open',
  chatHistory: 'chat:history',
  chatSend: 'chat:send',
  chatInterrupt: 'chat:interrupt',
  chatNew: 'chat:new',
  chatClose: 'chat:close',
  chatSetPermissionMode: 'chat:set-permission-mode',
  chatSurfaceSwitch: 'chat:surface-switch',
  chatStageImage: 'chat:stage-image',
  chatPickAttachments: 'chat:pick-attachments',
  chatInspectAttachments: 'chat:inspect-attachments',
  chatUndo: 'chat:undo',
  chatApprovalDecide: 'chat:approval-decide',
  chatEvent: 'chat:event',
  chatSurfaceState: 'chat:surface-state',
} as const;

export interface ChatSessionKey {
  readonly projectId: string;
  readonly roleKey: string;
}

/** 렌더러 → 메인, 응답이 있는 호출. */
export interface IpcV2ChatInvokeMap {
  'chat:open': {
    readonly request: ChatSessionKey & {
      readonly cli: CliId;
      readonly role: SessionRole;
      readonly selection: ModelSelection | null;
      /** 'auto': 저장된 대화가 유효하면 이어받는다. 'fresh': 새 대화(= [새 대화]). */
      readonly resumeMode: 'auto' | 'fresh';
      /** false면 저장된 기록만 돌려주고 CLI는 띄우지 않는다(첫 화면 즉시 복원용). */
      readonly start: boolean;
      readonly allowHighCost?: boolean;
    };
    readonly response: {
      readonly sessionId: string | null;
      readonly resumed: boolean;
      /** 저장소에서 읽은 최근 항목(최대 `CHAT_STORE_LIMITS.initialItems`). */
      readonly items: readonly ChatTranscriptItem[];
      readonly hasMore: boolean;
      readonly state: SessionState | null;
      readonly error: string | null;
    };
  };
  'chat:history': {
    readonly request: ChatSessionKey & { readonly beforeItemId: string | null; readonly limit: number };
    readonly response: { readonly items: readonly ChatTranscriptItem[]; readonly hasMore: boolean };
  };
  /** 사용자 입력만 받는다. 자동 입력(kickoff·chain)은 메인 프로세스 내부에서만 생긴다. */
  'chat:send': {
    readonly request: { readonly sessionId: string; readonly parts: readonly UserInputPart[] };
    readonly response: SendTurnResult;
  };
  'chat:interrupt': { readonly request: { readonly sessionId: string }; readonly response: { readonly interrupted: boolean } };
  /** 실행 중이면 끝내고, 저장된 providerSessionId와 기록을 비운 뒤 새 대화로 시작한다. kickoffSent는 유지한다. */
  'chat:new': { readonly request: ChatSessionKey; readonly response: { readonly sessionId: string | null; readonly error: string | null } };
  'chat:close': { readonly request: { readonly sessionId: string }; readonly response: { readonly closed: boolean } };
  'chat:set-permission-mode': {
    readonly request: { readonly sessionId: string; readonly mode: ChatPermissionMode };
    readonly response: { readonly ok: boolean };
  };
  /**
   * 같은 역할 슬롯의 실행 면을 바꾼다. 메인이 현재 면의 프로세스를 끝낸 것을 확인한 뒤 다른 면을 같은 providerSessionId로 띄운다.
   * 턴 진행 중·승인 대기 중에는 거부한다.
   */
  'chat:surface-switch': {
    readonly request: ChatSessionKey & { readonly to: SessionSurface };
    readonly response: { readonly ok: boolean; readonly sessionId: string | null; readonly reason: 'busy' | 'awaiting-approval' | 'no-session' | 'failed' | null };
  };
  /** 클립보드·드래그·파일 선택 이미지를 `%APPDATA%\AI-Stro\attachments\<uuid>.<ext>`에 저장하고 경로를 돌려준다. */
  'chat:stage-image': {
    readonly request: {
      readonly mime: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
      readonly dataBase64: string;
      readonly name?: string;
    };
    readonly response: { readonly ok: boolean; readonly path: string | null; readonly error: string | null };
  };
  /**
   * TASK-135: 파일/폴더 선택 대화상자. 고른 경로를 검사한 결과로 돌려준다(복사 없음). 취소하면 `items`가 비어 있다.
   * 대화상자 연결이 없는 환경(시험 등)에서는 `ok: false`와 이유를 돌려준다.
   */
  'chat:pick-attachments': {
    readonly request: { readonly mode: 'file' | 'folder' };
    readonly response: { readonly ok: boolean; readonly canceled: boolean; readonly items: readonly AttachmentInspection[]; readonly error: string | null };
  };
  /** TASK-135: 끌어다 놓은 경로(최대 `ATTACHMENT_LIMITS.maxPaths`개)를 한꺼번에 검사한다. 읽기·복사 없이 `lstat`/`stat`만 쓴다. */
  'chat:inspect-attachments': {
    readonly request: { readonly paths: readonly string[] };
    readonly response: { readonly items: readonly AttachmentInspection[] };
  };
  /** 이미 전송된 사용자 턴(미지정 시 직전 턴, 지정 시 targetTurnId 포함 이후 턴)을 안전하게 되돌린다(사용자 클릭 전용, DEC-53). */
  'chat:undo': {
    readonly request: ChatSessionKey & { readonly revertFiles: boolean; readonly targetTurnId?: string };
    readonly response: {
      readonly ok: boolean;
      readonly restoredText: string | null;
      readonly revertedFiles: readonly string[];
      readonly items: readonly ChatTranscriptItem[];
      readonly hasMore: boolean;
      readonly error: string | null;
    };
  };
}

/** 렌더러 → 메인, 응답 없는 전송. 사용자의 클릭에서만 온다(C-02 `gate:decide`, `model:switch-decide`와 같은 규칙). */
export interface IpcV2ChatSendMap {
  'chat:approval-decide': { readonly sessionId: string; readonly approvalId: string; readonly decision: ApprovalDecision };
}

/** 메인 → 렌더러 푸시. */
export interface IpcV2ChatEventMap {
  /** 한 프레임(`CHAT_LIMITS.ipcBatchMs`) 동안 모은 이벤트 묶음. 묶음 안과 묶음 사이 모두 seq 오름차순이다. */
  'chat:event': { readonly sessionId: string; readonly events: readonly NormalizedChatEvent[] };
  'chat:surface-state': ChatSessionKey & { readonly surface: SessionSurface; readonly sessionId: string | null; readonly state: SessionState | null };
}

/**
 * C-02 2.0.0에서 바뀌는 기존 채널(주 버전을 올리는 이유).
 * - 제거: `readable:event`(L1/L2 가독성 뷰 폐지 → `chat:event`로 대체)
 * - 유지: `session:*`(보조 터미널 전용), `model:*`, `gate:*`, `chain:*`, `hub:event`, `preview:*`, `setup:*`, `project:*`
 * - 의미 변경: `session:create`는 보조 터미널을 띄울 때만 쓴다. 대화 시작은 `chat:open`이 맡는다.
 */
export const IPC_V2_REMOVED_CHANNELS = ['readable:event'] as const;

/**
 * 보안 규칙(C-02 2.0.0 머리말에 넣을 문장).
 * 1. `chat:approval-decide`와 초고비용 모델 승격 승인은 사용자의 클릭에서만 온다. 메인 프로세스 내부(체이닝 엔진·킥오프)에는 이 결정을 만드는 코드 경로를 두지 않는다.
 * 2. `chat:send`의 입력은 항상 origin 'user'로 기록한다. 렌더러는 origin을 지정할 수 없다.
 * 3. 대화 원문(`ChatTranscriptItem`, `NormalizedChatEvent`)은 `chat\` 폴더에만 저장한다. 감사 로그(`audit.jsonl`)에는
 *    세션 ID·승인 ID·결정·게이트 ID·시각 같은 메타데이터만 남기고 본문·명령·경로는 0바이트다.
 * 4. `media.generated.path`와 도구가 언급한 파일은 렌더러가 직접 읽지 않고 `preview:read`의 허용 경로 검사를 거친다.
 *    공급자 산출물 폴더(예: agy의 `brain\<대화ID>\`)는 그 세션의 대화 ID 하위만 허용 경로에 더한다.
 * 5. 렌더러에는 계정 정보(이메일·계정 ID·조직)를 보내지 않는다. 공급자 응답에 들어 있어도 드라이버가 버린다.
 */
export const IPC_V2_SECURITY_RULES = [
  'approval-and-high-cost-by-user-click-only',
  'renderer-input-origin-is-always-user',
  'transcript-separated-from-audit-log',
  'media-and-files-through-preview-read',
  'no-account-identity-to-renderer',
] as const;
