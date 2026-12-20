/**
 * C-01 CLI 어댑터 계약 (AI-Stro v1.0.0)
 * 버전: 1.6.0 · 상태: TASK-156 가산 반영(CONTRACTS.md 등록은 Head 몫)
 * 근거: DEC-27 ①, DEC-28 ①②⑤, DEC-29 ②, DEC-30 ①, DEC-38, DEC-47(GitHub Copilot CLI 4번째 AI), TASK-013, TASK-024, DEC-193·DEC-194·DEC-196(딥시크 5번째 AI), DEC-191·DEC-194·DEC-219·DEC-234(Grok Build 6번째 AI)
 * 인코딩: UTF-8(무 BOM) · LF
 *
 * 1.6.0 변경 (TASK-156 · DEC-236, 가산만): `CliId`를 `'grok'`까지 넓혔다(6종, Body 전용). `CLI_IDS`를 6종으로, `HIGH_COST_RULES.grok`·`SUPPORTED_EFFORTS.grok`을 채웠다.
 * `SubscriptionCliId`는 구독형 4종 그대로(딥시크·Grok 제외). `AnyCliId`·`CliIdOrGrok`은 `CliId`, `ANY_CLI_IDS`·`CLI_IDS_WITH_GROK`은 `CLI_IDS`의 호환 별칭으로 통일했다.
 *
 * 1.5.0 변경 (TASK-154, 하위 호환 가산만): 6번째 AI Grok Build. 기존 `CliId`(5종)·`CLI_IDS`·`HIGH_COST_RULES`·`SUPPORTED_EFFORTS`는 **바꾸지 않았다**(렌더러 `tsc` 0 유지).
 * `GrokCliId`·`GROK_CLI_ID`·`isGrokCli`·`GROK_MODELS`·`GrokModelId`·`GROK_EFFORTS`·`GROK_HIGH_COST_RULE`와 합집합 `CliIdOrGrok`(= `CliId | GrokCliId`)·`CLI_IDS_WITH_GROK`(= `[...CLI_IDS, 'grok']`)를 더했다.
 * `AnyCliId`·`ANY_CLI_IDS`는 호환 별칭 그대로다(넓히면 `main/chat/driver-factory.ts`가 깨져 합집합은 새 이름으로 뒀다). `CliId` 자체를 6종으로 넓히는 일은 후속 라운드(그록 ②-B, TASK-156)에서 한다.
 *
 * 1.4.0 변경 (TASK-139, 가산만): `CliId` 자체를 `'deepseek'`까지 넓혔다(DEC-201). `AnyCliId`·`ANY_CLI_IDS`는 TASK-138 코드가 그대로 컴파일되도록 호환 별칭으로 남긴다.
 * `HIGH_COST_RULES`·`SUPPORTED_EFFORTS`에 `deepseek` 항목을 채웠다(`DEEPSEEK_HIGH_COST_RULE`·`DEEPSEEK_EFFORTS`와 같은 값). `CLI_IDS`(5종 목록)를 더했다.
 *
 * 1.3.0 변경 (TASK-138, 가산만): 5번째 AI 딥시크. `CliId`(4종)는 **바꾸지 않고** `DeepSeekCliId`·`AnyCliId`(= `CliId | 'deepseek'`)·`DEEPSEEK_MODELS`(4종)·`DEEPSEEK_EFFORTS`·
 * `DEEPSEEK_HIGH_COST_RULE`을 더했다. 이유: `CliId`를 넓히면 `Record<CliId, …>`로 선언된 기존 화면·저장 코드가 모두 새 키를 요구해 수정 없이는 컴파일되지 않는다
 * (TASK-136 병행 중 렌더러 수정 금지). 5번째 AI까지 다루는 곳만 `AnyCliId`를 쓰고, 화면이 5번째 AI를 받는 시점(TASK-139)에 `CliId` 자체를 넓힐지 정한다.
 *
 * 원칙
 * - 앱은 사용자가 로그인한 공식 CLI 바이너리를 PTY에서 대화형으로 그대로 실행한다. 바이너리 수정, 자격 증명 추출·주입은 하지 않는다.
 * - 비대화형 호출은 버전 조회(--version)에만 쓴다. 프롬프트를 대신 만들어 보내지 않는다(DEC-12).
 */

export const CLI_ADAPTER_CONTRACT_VERSION = '1.6.0' as const;

/**
 * TASK-139 (DEC-201): 5번째 AI 딥시크까지 포함한 식별자. 딥시크는 Claude 드라이버 위에서 환경 변수·격리 프로필로 구동한다(공식 DeepSeek·Deploy.com 겸용).
 * TASK-138의 `AnyCliId`·`ANY_CLI_IDS`는 호환 별칭으로 남긴다(중복 제거는 후속).
 */
export type DeepSeekCliId = 'deepseek';
/**
 * TASK-154·156 (DEC-191·DEC-234): 6번째 AI Grok Build 식별자. `CliId`는 TASK-156(1.6.0)에서 `'grok'`까지 넓어졌다.
 */
export type GrokCliId = 'grok';
export type CliId = 'claude' | 'codex' | 'agy' | 'copilot' | DeepSeekCliId | GrokCliId;
export const GROK_CLI_ID: GrokCliId = 'grok';
export const isGrokCli = (cli: unknown): cli is GrokCliId => cli === 'grok';
export const DEEPSEEK_CLI_ID: DeepSeekCliId = 'deepseek';
export const isDeepSeekCli = (cli: unknown): cli is DeepSeekCliId => cli === 'deepseek';
/** 6종(`CliId`는 TASK-156에서 `'grok'`까지 넓어졌다). */
export const CLI_IDS: readonly CliId[] = ['claude', 'codex', 'agy', 'copilot', 'deepseek', 'grok'];
/** 구독형(공식 CLI 로그인·5시간/주간 한도 막대) 4종. 딥시크(종량제)·Grok은 이 목록에 넣지 않고 한도도 별도 `deepseek`·`grok` 필드로 싣는다(C-02 2.11.0 · 2.15.0). */
export type SubscriptionCliId = Exclude<CliId, DeepSeekCliId | GrokCliId>;
export const SUBSCRIPTION_CLI_IDS: readonly SubscriptionCliId[] = ['claude', 'codex', 'agy', 'copilot'];
/** @deprecated TASK-138·154 호환 별칭 — `CliId`를 쓴다. */
export type AnyCliId = CliId;
/** @deprecated TASK-154 호환 별칭 — `CliId`를 쓴다. */
export type CliIdOrGrok = CliId;
/** @deprecated TASK-138 호환 별칭 — `CLI_IDS`를 쓴다. */
export const ANY_CLI_IDS: readonly CliId[] = CLI_IDS;
/** @deprecated TASK-154 호환 별칭 — `CLI_IDS`를 쓴다. */
export const CLI_IDS_WITH_GROK: readonly CliId[] = CLI_IDS;

/** Grok Build가 고를 수 있는 모델(TASK-115 실측). 모델 목록이 늘면 가산한다. */
export const GROK_MODELS = ['grok-4.6'] as const;
export type GrokModelId = (typeof GROK_MODELS)[number];

/** 딥시크가 고를 수 있는 모델(TASK-137 공급자 판별 결과와 같은 이름). 앞의 둘은 Deploy.com(OpenAI 호환) 계열, 뒤의 둘은 공식 DeepSeek 계열. */
export const DEEPSEEK_MODELS = ['deepseek-ai/deepseek-v4.1-flash-1214', 'zai-org/glm-5.3-flash', 'deepseek-flash', 'deepseek-v4-pro'] as const;
export type DeepSeekModelId = (typeof DEEPSEEK_MODELS)[number];
export type SessionRole = 'Head' | 'Body';

/** node-pty 생성 옵션 중 계약으로 고정하는 값. */
export interface PtySpawnPolicy {
  /**
   * 반드시 true. 동봉 conpty.dll + OpenConsole.exe 모드.
   * TASK-013 실측: OS ConPTY(conhost) 모드는 자식 종료·taskkill·kill() 뒤에도 conhost.exe가 남았고,
   * conpty.dll 모드는 잔여 0건이었다.
   */
  readonly useConptyDll: true;
  readonly name: 'xterm-256color';
  readonly cols: number;
  readonly rows: number;
}

export interface CliLaunchSpec {
  /**
   * 실행 파일 절대 경로. 레지스트리의 시스템·사용자 PATH를 현재 프로세스 PATH에 병합해 찾는다.
   * TASK-013 실측: 앱보다 늦게 설치된 agy.exe는 프로세스 PATH에 없고 사용자 PATH(레지스트리)에만 있었다.
   */
  readonly command: string;
  /** 대화형 실행 인자. `.cmd`(예: codex.cmd)는 CreateProcess로 직접 못 띄우므로 command=cmd.exe, args=['/d','/c',<cmd>, ...]로 감싼다. */
  readonly args: readonly string[];
  readonly cwd: string;
  /** UTF-8 강제 값 등. 자격 증명·토큰 주입 금지. ELECTRON_RUN_AS_NODE는 자식에게 넘기지 않는다. */
  readonly env: Readonly<Record<string, string>>;
  readonly pty: PtySpawnPolicy;
}

/** 플랫폼별 실행 금지 인자. 예: Windows 10에서 agy `--mode auto` 샌드박스 미지원(DEC-30 ①). */
export interface LaunchConstraint {
  readonly platform: 'win32';
  /** 이 빌드 번호 이하의 Windows에서 적용한다(Windows 10 = 19045 이하). */
  readonly maxOsBuild: number;
  /** 금지 인자 순서쌍. 예: ['--mode', 'auto'] */
  readonly forbiddenArgs: readonly (readonly string[])[];
  readonly reason: string;
}

export interface PromptDetection {
  /** IDLE_PROMPT 판정(입력 대기 프롬프트). 3초간 출력이 없어야 확정한다. */
  readonly idlePrompt: readonly RegExp[];
  /** 권한·도구 승인·선택 메뉴·모델 확인 게이트 → AWAITING_USER_TUI (앱은 절대 대신 응답하지 않음, G-02/G-03). */
  readonly userTuiRequired: readonly RegExp[];
  /** 사용량 한도·인증 만료·요금 메시지 → G-16. */
  readonly quotaOrAuth: readonly RegExp[];
}

/** 가독성 뷰 원천 단계(DEC-28 ⑤): L1 대화 기록 → L2 PTY 해석 → L3 원본 터미널. */
export type ReadableLevel = 'L1' | 'L2' | 'L3';

export type ReadableTurnEvent =
  | { readonly type: 'user'; readonly text: string; readonly at: string }
  | { readonly type: 'assistant'; readonly markdown: string; readonly at: string }
  | { readonly type: 'thinking'; readonly summary: string; readonly at: string }
  | { readonly type: 'tool'; readonly callId: string; readonly name: string; readonly summary: string; readonly at: string }
  | { readonly type: 'toolResult'; readonly callId: string; readonly isError: boolean; readonly summary: string; readonly at: string }
  | { readonly type: 'turnBoundary'; readonly phase: 'start' | 'end'; readonly at: string }
  | { readonly type: 'modelObserved'; readonly model: string; readonly effort: string | null; readonly at: string }
  | { readonly type: 'system'; readonly level: 'info' | 'warning' | 'error'; readonly text: string; readonly at: string };

/**
 * L1 원천.
 * - claude: ~/.claude/projects/<cwd의 [^A-Za-z0-9]를 '-'로 바꾼 이름>/<sessionId>.jsonl
 * - codex: ~/.codex/sessions/YYYY/MM/DD/rollout-<datetime>-<uuid>.jsonl (session_meta.payload.cwd로 매칭)
 * - agy: ~/.gemini/antigravity-cli/conversations/<id>.db (SQLite + protobuf BLOB) → 본문은 L2, DB는 활동 감지만
 */
export interface TranscriptSource {
  readonly kind: 'jsonl-tail' | 'sqlite-activity' | 'none';
  /** 본문을 L1으로 읽을 수 있으면 'L1', 아니면 'L2'. */
  readonly bodyLevel: ReadableLevel;
  locate(cwd: string, sessionRef: string | null): Promise<string | null>;
  /** 완결된 한 줄만 받는다(개행으로 끝나지 않은 마지막 줄은 호출하지 않음). 모르는 유형은 null. 예외를 던지지 않는다. */
  parse(line: string): readonly ReadableTurnEvent[] | null;
}

/** 모델·추론 수준 선택. effort 값은 어댑터의 supportedEfforts 안에서만 쓴다. */
export interface ModelSelection {
  readonly model: string;
  readonly effort: string | null;
}

/**
 * 초고비용 등급 정의(DEC-29 ②: xhigh · Fable · Astra extra high).
 * 이 조건에 새로 진입하는 전환은 자동으로 하지 않고 G-19 수동 승인으로 보낸다.
 */
export interface HighCostRule {
  /** 이 값 이상이면 초고비용. supportedEfforts 순서를 기준으로 비교한다. */
  readonly effortAtOrAbove: string | null;
  /** 모델 이름이 하나라도 일치하면 초고비용(대소문자 무시 부분 일치). */
  readonly modelNameIncludes: readonly string[];
}

/**
 * 모델 자동 전환 규격(DEC-29 ②).
 * 방식: 현재 세션을 정상 종료한 뒤 같은 세션을 resume 인자 + 모델 인자로 다시 실행해 문맥을 유지한다.
 * 실측 플래그(TASK-013, --help):
 * - claude 2.1.332: `--resume <session-id>` `--model <model>` `--effort <low|medium|high|xhigh|max>`
 * - codex 0.172.0: `codex resume <SESSION_ID>` `-m <model>`; 추론 수준 플래그는 없고 `-c model_reasoning_effort=<값>`
 * - agy 1.5.28: `--resume <id>`(= --conversation) `--model <model>` `--effort <none|low|medium|high|xhigh|max>`
 */
export interface ModelSwitchSpec {
  readonly mechanism: 'restart-with-resume';
  /** 낮은 것부터 높은 순서. */
  readonly supportedEfforts: readonly string[];
  readonly highCost: HighCostRule;
  /** resume 인자. codex는 서브커맨드 형태(['resume', id])다. */
  resumeArgs(sessionRef: string): readonly string[];
  modelArgs(selection: ModelSelection): readonly string[];
  /** to가 초고비용이고 from은 초고비용이 아니면 true. 같은 초고비용 등급 안의 이동도 모델이 바뀌면 true. */
  isHighCostUpgrade(from: ModelSelection, to: ModelSelection): boolean;
}

export interface VersionProbe {
  readonly version: string | null;
  readonly exitCode: number | null;
}

export interface CliAdapter {
  readonly id: CliId;
  readonly displayName: 'Claude' | 'Codex' | 'Gemini' | 'Copilot';
  /** semver 범위. 밖이면 G-17(파서가 모르는 버전 → 자동화 정지). */
  readonly supportedVersions: string;
  /** PATH 탐색 이름. codex는 'codex.cmd', 나머지는 '.exe'. */
  readonly executableName: string;
  readonly launchConstraints: readonly LaunchConstraint[];
  /** --version만 호출한다. */
  probeVersion(): Promise<VersionProbe>;
  launch(role: SessionRole, cwd: string, selection: ModelSelection | null): CliLaunchSpec;
  readonly detection: PromptDetection;
  readonly transcript: TranscriptSource;
  readonly modelSwitch: ModelSwitchSpec;
  /** 사용자가 원래 직접 치던 트리거 문구만 만든다: run → '<ID> 진행해', review → '<ID> 보고 확인해'. */
  formatTrigger(kind: 'run' | 'review', taskId: string): string;
}

/** TASK-138: 딥시크는 종량 요금이라 모델 이름으로는 초고비용 승격을 만들지 않고, 가장 높은 추론 수준(`max`)부터만 승격으로 본다. */
export const DEEPSEEK_HIGH_COST_RULE: HighCostRule = { effortAtOrAbove: 'max', modelNameIncludes: [] };
/** TASK-138: 딥시크는 Claude Code의 추론 수준 이름(`--effort`)을 그대로 받는다(같은 드라이버). */
export const DEEPSEEK_EFFORTS: readonly string[] = ['low', 'medium', 'high', 'xhigh', 'max'];

/**
 * TASK-154: Grok Build의 추론 수준 이름(낮은 순). 라이브 `grok` 실측 전의 가정값이다(보고서 §6) — 앱은 이 목록 안의 값만 보낸다.
 * 초고비용 기준은 아직 실측 근거가 없어 모델 이름·추론 수준 어느 쪽으로도 승격을 만들지 않는다(`effortAtOrAbove: null`, `modelNameIncludes: []`).
 */
export const GROK_EFFORTS: readonly string[] = ['low', 'medium', 'high'];
export const GROK_HIGH_COST_RULE: HighCostRule = { effortAtOrAbove: null, modelNameIncludes: [] };

/** 초고비용 판별 기준값(어댑터 구현이 따르는 정본 데이터). */
export const HIGH_COST_RULES: Readonly<Record<CliId, HighCostRule>> = {
  claude: { effortAtOrAbove: 'xhigh', modelNameIncludes: ['fable'] },
  codex: { effortAtOrAbove: 'xhigh', modelNameIncludes: [] },
  agy: { effortAtOrAbove: 'xhigh', modelNameIncludes: [] },
  copilot: { effortAtOrAbove: 'xhigh', modelNameIncludes: ['opus', 'fable', 'astra'] },
  deepseek: DEEPSEEK_HIGH_COST_RULE,
  grok: GROK_HIGH_COST_RULE,
};

/** 실측한 effort 목록(낮은 순). codex는 TASK-024 model/list 8종 합집합(Luna 2종은 ultra 미제공, 개별 모델별 허용값은 model/list 기준; xhigh/max/ultra는 G-19 대상). copilot은 1.0.125 --help 실측. */
export const SUPPORTED_EFFORTS: Readonly<Record<CliId, readonly string[]>> = {
  claude: ['low', 'medium', 'high', 'xhigh', 'max'],
  codex: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  agy: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
  copilot: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
  deepseek: DEEPSEEK_EFFORTS,
  grok: GROK_EFFORTS,
};

/** Windows 10에서 agy 자동 모드 금지(DEC-30 ①). */
export const AGY_WINDOWS10_CONSTRAINT: LaunchConstraint = {
  platform: 'win32',
  maxOsBuild: 19045,
  forbiddenArgs: [['--mode', 'auto']],
  reason: 'Windows 10에서는 agy --mode auto 샌드박스가 지원되지 않아 기본 대화형 모드로 실행한다(DEC-30 ①).',
};
