/**
 * 클라이언트 설정 도우미 세션 순수 로직(TASK-669 · DEC-650 · Q-446/Q-447: 1안).
 * 진단 스냅샷 요약·초기 인사·내장 규칙 응답기·HELPER-ACTION 화이트리스트 파서·API 키 붙여넣기 가드.
 * UI·IPC·메인 프로세스에 의존하지 않는 결정적 순수 TypeScript만 둔다.
 */

export type SetupApiKeyProvider = 'claude' | 'codex' | 'grok' | 'deepseek' | 'gemini';

export type SetupHelperToolId = 'git' | 'node' | 'claude' | 'codex' | 'agy' | 'copilot';

export type SetupHelperLoginToolId = 'claude' | 'codex' | 'agy' | 'copilot';

export type SetupHelperAction =
  | { readonly kind: 'install-cli'; readonly tool: SetupHelperToolId; readonly label: string; readonly description?: string }
  | { readonly kind: 'login-cli'; readonly tool: SetupHelperLoginToolId; readonly label: string; readonly description?: string }
  | { readonly kind: 'api-key'; readonly provider: SetupApiKeyProvider; readonly label: string; readonly description?: string }
  | { readonly kind: 'open-settings-tab'; readonly tab: string; readonly label: string; readonly description?: string }
  | { readonly kind: 'open-project-wizard'; readonly mode?: 'create' | 'import'; readonly label: string; readonly description?: string };

/** `SetupDiagnoseResult`의 구조적 부분집합(도구 배열·딥시크/Grok 블록·API 키 감지 여부). */
export interface SetupHelperToolInput {
  readonly id: SetupHelperToolId;
  readonly installed: boolean;
  readonly loggedIn?: boolean | null;
}

export interface SetupHelperDiagnosticInput {
  readonly tools: readonly SetupHelperToolInput[];
  readonly readyForFreeStart?: boolean;
  readonly deepseek?: { readonly claudeInstalled?: boolean; readonly keyDetected: boolean };
  readonly grok?: { readonly installed: boolean; readonly version?: string | null };
  /** 환경변수 API 키 감지 여부(boolean만). `gemini`는 구버전 호환용 추가 키. */
  readonly apiKeysDetected?: Readonly<Partial<Record<SetupApiKeyProvider, boolean>>>;
}

export interface SetupHelperMessage {
  readonly role: 'assistant';
  readonly text: string;
  readonly actions: readonly SetupHelperAction[];
}

/** 도우미 응답 엔진 선택지(내장 규칙 응답기 / 연결된 AI). */
export interface SetupHelperBrainOption {
  readonly id: 'builtin' | 'ai';
  readonly label: string;
  readonly description: string;
  readonly available: boolean;
}

export interface SetupReadinessSummary {
  /** 설치된 AI CLI 수(로그인 대상 4종: claude·codex·agy·copilot). */
  readonly installedCliCount: number;
  /** 설치되어 있고 로그인된 AI CLI 목록. */
  readonly loggedInClis: readonly SetupHelperLoginToolId[];
  /** API 키가 설정된 공급자 목록. */
  readonly configuredApiKeyProviders: readonly SetupApiKeyProvider[];
  /** 바로 세션을 실행할 수 있는 AI CLI(로그인된 CLI · Grok · DeepSeek+Claude)가 1개 이상 있는지 여부. */
  readonly hasExecutableCli: boolean;
  /** API 키만 감지됐고 실행 가능한 Head CLI가 아직 없는 상태인지 여부. */
  readonly hasApiKeyOnly: boolean;
  /** 실행 가능한 AI CLI 준비 여부(API 키 단독 보유와 분리). */
  readonly hasAnyReadyAi: boolean;
  /** 우선순위 agy → claude → codex → copilot → grok → deepseek. */
  readonly recommendedAiCli: string | null;
}

export const HELPER_QUICK_PROMPTS: readonly string[] = [
  'AI 도구 설치 도와줘',
  '브라우저 로그인 방법',
  'API 키 안전하게 설정하기',
  '모바일·태블릿·다른 PC 연결법',
  '처음 사용법 알려줘',
];

/** `open-settings-tab`으로 허용하는 설정 탭 12종(helper + 전역 11탭). */
export const HELPER_SETTINGS_TABS = [
  'helper',
  'quota',
  'dispatch',
  'security',
  'away',
  'display',
  'system',
  'remote-host',
  'remote-pc',
  'plugins',
  'labs',
  'guide',
] as const;

export type HelperSettingsTab = (typeof HELPER_SETTINGS_TABS)[number];

const TOOL_IDS: readonly SetupHelperToolId[] = ['git', 'node', 'claude', 'codex', 'agy', 'copilot'];
const LOGIN_TOOL_IDS: readonly SetupHelperLoginToolId[] = ['claude', 'codex', 'agy', 'copilot'];
const API_KEY_PROVIDERS: readonly SetupApiKeyProvider[] = ['claude', 'codex', 'grok', 'deepseek', 'gemini'];
const TOOL_ID_SET: ReadonlySet<string> = new Set(TOOL_IDS);
const LOGIN_TOOL_SET: ReadonlySet<string> = new Set(LOGIN_TOOL_IDS);
const PROVIDER_SET: ReadonlySet<string> = new Set(API_KEY_PROVIDERS);
const SETTINGS_TAB_SET: ReadonlySet<string> = new Set(HELPER_SETTINGS_TABS);

const TOOL_LABEL: Readonly<Record<SetupHelperToolId, string>> = {
  git: 'Git (작업 기록 도구)',
  node: 'Node.js (실행 기반)',
  claude: 'Claude Code',
  codex: 'Codex (ChatGPT)',
  agy: 'Gemini (무료 시작 · agy)',
  copilot: 'GitHub Copilot',
};

const PROVIDER_LABEL: Readonly<Record<SetupApiKeyProvider, string>> = {
  claude: 'Claude API 키',
  codex: 'OpenAI (Codex) API 키',
  grok: 'Grok (xAI) API 키',
  deepseek: 'DeepSeek API 키',
  gemini: 'Gemini API 키',
};

const RECOMMEND_LABEL: Readonly<Record<string, string>> = {
  agy: 'Gemini (agy)',
  claude: 'Claude Code',
  codex: 'Codex (ChatGPT)',
  copilot: 'GitHub Copilot',
  grok: 'Grok Build',
  deepseek: 'DeepSeek',
};

const INSTALL_HINT = '앱이 자동으로 내려받아 설치해요. 클릭하면 진행 상황을 보여 드려요.';
const LOGIN_HINT = '브라우저가 열리면 로그인만 마치면 돼요.';
const API_KEY_HINT = '키는 채팅에 붙여넣지 말고 이 보안 입력 카드에서 입력해요.';

function toolInput(diagnose: SetupHelperDiagnosticInput | null, id: SetupHelperToolId): SetupHelperToolInput | undefined {
  return diagnose?.tools.find((tool) => tool.id === id);
}

function isDeepseekReady(diagnose: SetupHelperDiagnosticInput | null): boolean {
  const deepseek = diagnose?.deepseek;
  if (deepseek?.keyDetected !== true) return false;
  return deepseek.claudeInstalled !== false;
}

/** 진단 스냅샷에서 준비 상태 요약을 계산한다. `null`이면 모두 비어 있다. */
export function summarizeSetupReadiness(diagnose: SetupHelperDiagnosticInput | null): SetupReadinessSummary {
  if (diagnose === null) {
    return {
      installedCliCount: 0,
      loggedInClis: [],
      configuredApiKeyProviders: [],
      hasExecutableCli: false,
      hasApiKeyOnly: false,
      hasAnyReadyAi: false,
      recommendedAiCli: null,
    };
  }
  let installedCliCount = 0;
  const loggedInClis: SetupHelperLoginToolId[] = [];
  for (const id of LOGIN_TOOL_IDS) {
    const status = toolInput(diagnose, id);
    if (status?.installed !== true) continue;
    installedCliCount += 1;
    if (status.loggedIn === true) loggedInClis.push(id);
  }
  const configuredApiKeyProviders: SetupApiKeyProvider[] = [];
  for (const provider of API_KEY_PROVIDERS) {
    const flagged =
      provider === 'deepseek'
        ? diagnose.apiKeysDetected?.deepseek === true || diagnose.deepseek?.keyDetected === true
        : diagnose.apiKeysDetected?.[provider] === true;
    if (flagged) configuredApiKeyProviders.push(provider);
  }
  const grokReady = diagnose.grok?.installed === true;
  const deepseekReady = isDeepseekReady(diagnose);
  let recommendedAiCli: string | null = null;
  for (const id of ['agy', 'claude', 'codex', 'copilot'] as const) {
    if (loggedInClis.includes(id)) {
      recommendedAiCli = id;
      break;
    }
  }
  if (recommendedAiCli === null && grokReady) recommendedAiCli = 'grok';
  if (recommendedAiCli === null && deepseekReady) recommendedAiCli = 'deepseek';
  // API 키 단독 보유는 Head/Body CLI 실행 가능 상태와 명확히 분리한다.
  const hasExecutableCli = loggedInClis.length > 0 || grokReady || deepseekReady;
  const hasApiKeyOnly = !hasExecutableCli && configuredApiKeyProviders.length > 0;
  const hasAnyReadyAi = hasExecutableCli;
  return {
    installedCliCount,
    loggedInClis,
    configuredApiKeyProviders,
    hasExecutableCli,
    hasApiKeyOnly,
    hasAnyReadyAi,
    recommendedAiCli,
  };
}

function installAction(tool: SetupHelperToolId, description: string = INSTALL_HINT): SetupHelperAction {
  return { kind: 'install-cli', tool, label: `${TOOL_LABEL[tool]} 설치`, description };
}

function loginAction(tool: SetupHelperLoginToolId, description: string = LOGIN_HINT): SetupHelperAction {
  return { kind: 'login-cli', tool, label: `${TOOL_LABEL[tool]} 로그인`, description };
}

function apiKeyAction(provider: SetupApiKeyProvider, description: string = API_KEY_HINT): SetupHelperAction {
  return { kind: 'api-key', provider, label: `${PROVIDER_LABEL[provider]} 안전하게 입력`, description };
}

function freeStartCards(diagnose: SetupHelperDiagnosticInput | null): SetupHelperAction[] {
  const cards: SetupHelperAction[] = [];
  for (const id of ['agy', 'codex'] as const) {
    const status = toolInput(diagnose, id);
    if (status?.installed === true && status.loggedIn === true) continue;
    if (status?.installed === true) cards.push(loginAction(id));
    else cards.push(installAction(id, '무료 계정으로 시작할 수 있어요. 앱이 자동으로 내려받아 설치해요.'));
  }
  cards.push(apiKeyAction('gemini'));
  return cards;
}

function readyNamesOf(diagnose: SetupHelperDiagnosticInput, summary: SetupReadinessSummary): string[] {
  const names: string[] = [];
  for (const id of summary.loggedInClis) names.push(TOOL_LABEL[id]);
  if (diagnose.grok?.installed === true) names.push('Grok Build');
  if (isDeepseekReady(diagnose)) names.push('DeepSeek');
  for (const provider of summary.configuredApiKeyProviders) {
    const label = PROVIDER_LABEL[provider];
    if (!names.includes(label)) names.push(label);
  }
  return names;
}

/** 첫 화면·입력창 인사 메시지와 원클릭 카드. */
export function buildInitialHelperMessage(
  diagnose: SetupHelperDiagnosticInput | null,
  options: { readonly isFirstRun?: boolean } = {},
): SetupHelperMessage {
  if (diagnose === null) {
    return {
      role: 'assistant',
      text: '아직 준비 상태를 확인하지 못했어요. 무료로 시작할 수 있는 Gemini (agy) 또는 Codex를 설치·로그인하거나, Gemini API 키를 안전하게 입력해 주세요.',
      actions: freeStartCards(null),
    };
  }
  const summary = summarizeSetupReadiness(diagnose);
  if (!summary.hasAnyReadyAi) {
    const text = summary.hasApiKeyOnly
      ? 'API 키는 감지됐지만 바로 대화를 실행할 AI 도구가 아직 설치·로그인되지 않았어요. 무료 계정으로 시작할 수 있는 Gemini (agy) 또는 Codex를 먼저 설치·로그인해 주세요.'
      : '아직 바로 쓸 수 있는 AI가 없어요. 무료 계정으로 시작할 수 있는 Gemini (agy) 또는 Codex를 설치·로그인하거나, 필요한 API 키를 안전하게 입력해 주세요.';
    return {
      role: 'assistant',
      text,
      actions: freeStartCards(diagnose),
    };
  }
  const readyNames = readyNamesOf(diagnose, summary);
  const lines = [`지금 사용할 수 있는 AI: ${readyNames.join(', ')}.`];
  if (summary.recommendedAiCli !== null) {
    lines.push(`추천 AI CLI는 ${RECOMMEND_LABEL[summary.recommendedAiCli] ?? summary.recommendedAiCli}예요.`);
  }
  lines.push('다른 AI CLI를 추가로 설치하거나 API 키를 설정하면 더 많은 도우미를 쓸 수 있어요.');
  if (options.isFirstRun === true) {
    lines.push('아직 프로젝트가 없다면 새 프로젝트를 만들거나 기존 프로젝트를 불러와 시작해 보세요.');
  }
  const actions: SetupHelperAction[] = [];
  for (const id of ['agy', 'claude', 'codex', 'copilot'] as const) {
    const status = toolInput(diagnose, id);
    if (status?.installed === true && status.loggedIn === true) continue;
    if (status?.installed === true) actions.push(loginAction(id));
    else actions.push(installAction(id));
  }
  let actionCount = actions.length;
  for (const provider of ['gemini', 'deepseek', 'claude', 'codex', 'grok'] as const) {
    if (actionCount >= 3) break;
    if (summary.configuredApiKeyProviders.includes(provider)) continue;
    actions.push(apiKeyAction(provider));
    actionCount += 1;
  }
  if (options.isFirstRun === true) {
    actions.push({
      kind: 'open-project-wizard',
      mode: 'create',
      label: '새 프로젝트 만들기',
      description: '작업 폴더와 AI 팀을 골라 새 프로젝트를 시작해요.',
    });
    actions.push({
      kind: 'open-project-wizard',
      mode: 'import',
      label: '기존 프로젝트 불러오기',
      description: '이미 있는 프로젝트 폴더를 목록에 추가해요.',
    });
  }
  return { role: 'assistant', text: lines.join(' '), actions };
}

// --- HELPER-ACTION 파서 ---

const ACTION_PREFIX = '<!-- HELPER-ACTION:';
const MAX_HELPER_ACTIONS = 6;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(record: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(record).every((key) => allowed.includes(key));
}

function cleanText(value: unknown, maxChars: number): string | null {
  if (typeof value !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const cleaned = value.replace(/[\u0000-\u001F\u007F-\u009F]/g, ' ').trim();
  if (cleaned === '') return null;
  return cleaned.length > maxChars ? cleaned.slice(0, maxChars) : cleaned;
}

function parseAction(raw: unknown): SetupHelperAction | null {
  if (!isPlainObject(raw)) return null;
  const label = cleanText(raw.label, 80);
  if (label === null) return null;
  let description: string | undefined;
  if (raw.description !== undefined) {
    if (typeof raw.description !== 'string') return null;
    description = cleanText(raw.description, 200) ?? undefined;
  }
  const extra = description === undefined ? {} : { description };
  switch (raw.kind) {
    case 'install-cli': {
      if (!hasOnlyKeys(raw, ['kind', 'tool', 'label', 'description'])) return null;
      if (typeof raw.tool !== 'string' || !TOOL_ID_SET.has(raw.tool)) return null;
      return { kind: 'install-cli', tool: raw.tool as SetupHelperToolId, label, ...extra };
    }
    case 'login-cli': {
      if (!hasOnlyKeys(raw, ['kind', 'tool', 'label', 'description'])) return null;
      if (typeof raw.tool !== 'string' || !LOGIN_TOOL_SET.has(raw.tool)) return null;
      return { kind: 'login-cli', tool: raw.tool as SetupHelperLoginToolId, label, ...extra };
    }
    case 'api-key': {
      if (!hasOnlyKeys(raw, ['kind', 'provider', 'label', 'description'])) return null;
      if (typeof raw.provider !== 'string' || !PROVIDER_SET.has(raw.provider)) return null;
      return { kind: 'api-key', provider: raw.provider as SetupApiKeyProvider, label, ...extra };
    }
    case 'open-settings-tab': {
      if (!hasOnlyKeys(raw, ['kind', 'tab', 'label', 'description'])) return null;
      if (typeof raw.tab !== 'string' || !SETTINGS_TAB_SET.has(raw.tab)) return null;
      return { kind: 'open-settings-tab', tab: raw.tab, label, ...extra };
    }
    case 'open-project-wizard': {
      if (!hasOnlyKeys(raw, ['kind', 'mode', 'label', 'description'])) return null;
      const mode = raw.mode;
      if (mode !== undefined && mode !== 'create' && mode !== 'import') return null;
      return { kind: 'open-project-wizard', ...(mode === undefined ? {} : { mode }), label, ...extra };
    }
    default:
      return null;
  }
}

function actionKey(action: SetupHelperAction): string {
  switch (action.kind) {
    case 'install-cli':
      return `install-cli:${action.tool}`;
    case 'login-cli':
      return `login-cli:${action.tool}`;
    case 'api-key':
      return `api-key:${action.provider}`;
    case 'open-settings-tab':
      return `open-settings-tab:${action.tab}`;
    case 'open-project-wizard':
      return `open-project-wizard:${action.mode ?? ''}`;
  }
}

/**
 * 코드 펜스 바깥의 단독 줄 `<!-- HELPER-ACTION: {...} -->`만 엄격 화이트리스트로 파싱해 본문에서 제거한다.
 * 허용 5종·허용 값·허용 키 외에는 조용히 폐기한다. 최대 6개, `kind+대상` 중복은 버린다.
 */
export function parseHelperActions(markdown: string): { readonly markdown: string; readonly actions: readonly SetupHelperAction[] } {
  const lines = markdown.split('\n');
  const kept: string[] = [];
  const actions: SetupHelperAction[] = [];
  const seen = new Set<string>();
  let fenced = false;
  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      kept.push(line);
      continue;
    }
    if (fenced) {
      kept.push(line);
      continue;
    }
    const trimmed = line.trim();
    if (trimmed.startsWith(ACTION_PREFIX) && trimmed.endsWith('-->')) {
      // 단독 줄 마커는 유효 여부와 관계없이 본문에서 제거하고, 허용 목록에 맞는 것만 채택한다.
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed.slice(ACTION_PREFIX.length, trimmed.length - 3).trim());
      } catch {
        parsed = null;
      }
      const action = parseAction(parsed);
      if (action !== null) {
        const key = actionKey(action);
        if (!seen.has(key) && actions.length < MAX_HELPER_ACTIONS) {
          seen.add(key);
          actions.push(action);
        }
      }
      continue;
    }
    kept.push(line);
  }
  return { markdown: kept.join('\n').trim(), actions };
}

// --- 내장 규칙 응답기 ---

type SpecificAi = 'claude' | 'codex' | 'agy' | 'copilot' | 'deepseek' | 'grok';

const AI_MATCHERS: readonly { readonly ai: SpecificAi; readonly pattern: RegExp }[] = [
  { ai: 'claude', pattern: /claude|클로드/i },
  { ai: 'codex', pattern: /codex|코덱스|chatgpt|openai|오픈ai/i },
  { ai: 'agy', pattern: /gemini|제미니|제미나이|\bagy\b|antigravity/i },
  { ai: 'copilot', pattern: /copilot|코파일럿/i },
  { ai: 'deepseek', pattern: /deepseek|딥시크|딥식/i },
  { ai: 'grok', pattern: /\bgrok\b|그록/i },
];

const AI_TOOL: Readonly<Partial<Record<SpecificAi, SetupHelperLoginToolId>>> = {
  claude: 'claude',
  codex: 'codex',
  agy: 'agy',
  copilot: 'copilot',
};

const AI_PROVIDER: Readonly<Partial<Record<SpecificAi, SetupApiKeyProvider>>> = {
  claude: 'claude',
  codex: 'codex',
  agy: 'gemini',
  deepseek: 'deepseek',
  grok: 'grok',
};

const API_KEY_RE = /api\s*키|api\s*key|apikey|토큰|발급|키\s*설정|키를?\s*(?:입력|넣|설정)/i;
const LOGIN_RE = /로그인|login|sign\s*in|인증|브라우저|계정\s*연결/i;
const INSTALL_RE = /설치|install|\bcli\b|도구/i;
const REMOTE_PC_RE = /다른\s*pc|pc\s*↔\s*pc|pc\s*연결|노트북|보조\s*pc|집\s*(?:메인\s*)?pc|연결\s*코드/i;
const LABS_RE = /실험실|커스텀\s*테마|테마\s*스튜디오|배경\s*(?:이미지|장면|사진)|용어\s*도우미|전문\s*용어|드라이브\s*백업|구글\s*드라이브|claude\s*code\s*mode/i;
const MOBILE_RE = /모바일|태블릿|원격|휴대폰|스마트폰|qr|페어링|remote|mobile|tablet/i;
const PROJECT_RE = /프로젝트|불러오기|가져오기|만들기|생성|import|create/i;
const HELP_RE = /도움|사용법|처음|어떻게|가이드|help|시작\s*방법|뭐부터|무엇부터/i;

function matchSpecificAi(text: string): SpecificAi | null {
  for (const matcher of AI_MATCHERS) if (matcher.pattern.test(text)) return matcher.ai;
  return null;
}

function toolSetupActions(diagnose: SetupHelperDiagnosticInput | null, tool: SetupHelperLoginToolId): SetupHelperAction[] {
  const status = toolInput(diagnose, tool);
  if (status?.installed === true) {
    if (status.loggedIn === true) return [];
    return [loginAction(tool)];
  }
  return [installAction(tool)];
}

function aiMessage(ai: SpecificAi, diagnose: SetupHelperDiagnosticInput | null): SetupHelperMessage {
  const name = RECOMMEND_LABEL[ai] ?? ai;
  const tool = AI_TOOL[ai];
  const provider = AI_PROVIDER[ai];
  if (tool !== undefined) {
    const status = toolInput(diagnose, tool);
    const actions: SetupHelperAction[] = [];
    if (status?.installed === true && status.loggedIn === true) {
      if (provider !== undefined) actions.push(apiKeyAction(provider));
      return {
        role: 'assistant',
        text: `${name}은 이미 설치되어 있고 로그인도 되어 있어요. 바로 프로젝트에서 사용할 수 있어요.`,
        actions,
      };
    }
    if (status?.installed === true) {
      actions.push(loginAction(tool));
      if (provider !== undefined) actions.push(apiKeyAction(provider));
      return {
        role: 'assistant',
        text: `${name}은 설치되어 있지만 아직 로그인이 필요해요. 아래 로그인 카드를 누르면 브라우저가 열려요.`,
        actions,
      };
    }
    actions.push(installAction(tool));
    if (provider !== undefined) actions.push(apiKeyAction(provider));
    return {
      role: 'assistant',
      text: `${name} 설치를 도와드릴게요. 아래 설치 카드를 누르면 앱이 자동으로 내려받아 설치하고, 이어서 로그인할 수 있어요.`,
      actions,
    };
  }
  if (ai === 'deepseek') {
    const actions: SetupHelperAction[] = [];
    const claudeStatus = toolInput(diagnose, 'claude');
    if (claudeStatus?.installed !== true) actions.push(installAction('claude', 'DeepSeek를 실행하려면 Claude Code가 먼저 설치되어 있어야 해요.'));
    actions.push(apiKeyAction('deepseek'));
    return {
      role: 'assistant',
      text: 'DeepSeek는 아래 보안 입력 카드에 DeepSeek API 키를 안전하게 저장하면 바로 사용할 수 있어요. 실행을 위해 Claude Code가 먼저 설치되어 있어야 해요. 키는 채팅창에 직접 붙여넣지 말고 아래 보안 입력 카드를 이용해 주세요.',
      actions,
    };
  }
  return {
    role: 'assistant',
    text: 'Grok은 아래 보안 입력 카드에 xAI API 키를 안전하게 저장하거나, 공식 Grok 도구에 로그인해 사용할 수 있어요. 키는 채팅창에 직접 붙여넣지 말고 아래 보안 입력 카드를 이용해 주세요.',
    actions: [apiKeyAction('grok')],
  };
}

function apiKeyMessage(diagnose: SetupHelperDiagnosticInput | null): SetupHelperMessage {
  const summary = summarizeSetupReadiness(diagnose);
  const missing = API_KEY_PROVIDERS.filter((provider) => !summary.configuredApiKeyProviders.includes(provider)).map(
    (provider) => apiKeyAction(provider),
  );
  // 이미 키가 설정된 공급자만 있으면 다시 입력하지 않도록 설정 탭 안내만 남긴다.
  const actions: SetupHelperAction[] =
    missing.length > 0
      ? missing
      : [
          {
            kind: 'open-settings-tab',
            tab: 'quota',
            label: 'AI 요금제 · API 설정 열기',
            description: '설정된 API 키 상태를 확인해요.',
          },
        ];
  return {
    role: 'assistant',
    text: 'API 키는 채팅 입력창에 붙여넣지 말고 아래 보안 입력 카드에서 입력해 주세요. 키는 화면에 다시 보여 주지 않아요. 사용할 AI의 카드를 고르면 발급처와 입력 방법을 안내해요.',
    actions,
  };
}

function loginMessage(diagnose: SetupHelperDiagnosticInput | null): SetupHelperMessage {
  const actions: SetupHelperAction[] = [];
  for (const tool of LOGIN_TOOL_IDS) actions.push(...toolSetupActions(diagnose, tool));
  const text =
    actions.length === 0
      ? '이미 모든 AI CLI에 로그인되어 있어요. 바로 프로젝트를 시작할 수 있어요.'
      : '브라우저 로그인으로 AI CLI를 연결해요. 로그인 카드를 누르면 기본 브라우저가 열리고, 로그인을 마친 뒤 창을 닫으면 돼요. 아직 설치되지 않은 CLI는 먼저 설치 카드를 눌러 주세요.';
  return { role: 'assistant', text, actions };
}

function installMessage(diagnose: SetupHelperDiagnosticInput | null): SetupHelperMessage {
  const actions: SetupHelperAction[] = [];
  for (const tool of ['agy', 'codex', 'claude', 'copilot'] as const) actions.push(...toolSetupActions(diagnose, tool));
  const text =
    actions.length === 0
      ? '모든 AI CLI가 이미 설치되어 있고 로그인도 끝났어요. 바로 프로젝트를 시작할 수 있어요.'
      : 'CLI 설치는 설치 카드를 누르면 앱이 자동으로 내려받아 설치해요. 무료 계정으로 시작할 수 있는 Gemini (agy)와 Codex를 먼저 추천해요. 이미 설치되어 있고 로그인만 남았다면 로그인 카드를 눌러 주세요.';
  return { role: 'assistant', text, actions };
}

function remotePcMessage(): SetupHelperMessage {
  return {
    role: 'assistant',
    text: '집 메인 PC의 [원격 호스트 · 모바일] 설정에서 [PC 연결 코드 복사 (노트북용)]를 누른 뒤, 노트북·보조 PC의 [다른 PC 연결 (PC ↔ PC)] 탭에 코드를 붙여 넣으면 바로 연결돼요. 연결 후에는 좌측 하단 PC 버튼으로 로컬 모드와 원격 모드를 1클릭으로 오갈 수 있어요.',
    actions: [
      {
        kind: 'open-settings-tab',
        tab: 'remote-pc',
        label: '다른 PC 연결 (PC ↔ PC) 설정 열기',
        description: '노트북·보조 PC에서 집 메인 PC 연결 코드 붙여넣기 · 연결 해제',
      },
      {
        kind: 'open-settings-tab',
        tab: 'remote-host',
        label: '원격 호스트 · 모바일 설정 열기',
        description: '메인 PC에서 PC 연결 코드 복사 · QR 페어링 관리',
      },
    ],
  };
}

function labsMessage(): SetupHelperMessage {
  return {
    role: 'assistant',
    text: '커스텀 테마 · 4구역 배경 이미지·장면 · 디자인·전문 용어 도우미 · 구글 드라이브 백업 · Claude Code Mode는 모두 전역 설정 [실험실] 탭에서 켜고 끌 수 있어요. 실험 기능은 기본 꺼짐 상태이므로 필요한 기능만 골라 사용해 보세요.',
    actions: [
      {
        kind: 'open-settings-tab',
        tab: 'labs',
        label: '실험실 설정 열기',
        description: '커스텀 테마 · 배경 이미지 · 용어 도우미 · 드라이브 백업',
      },
    ],
  };
}

function mobileMessage(): SetupHelperMessage {
  return {
    role: 'assistant',
    text: '휴대폰·태블릿을 PC에 연결하려면 [원격 호스트 · 모바일] 설정을 열어 같은 Wi-Fi에서 QR 코드를 찍어 페어링해요. 밖에서도 접속하려면 외부망 연결(Cloudflare 터널)을 켤 수 있고, 노트북 연결은 [다른 PC 연결 (PC ↔ PC)] 탭을 이용해요.',
    actions: [
      {
        kind: 'open-settings-tab',
        tab: 'remote-host',
        label: '원격 호스트 · 모바일 설정 열기',
        description: 'Wi-Fi QR 페어링 · 외부망 터널 · Android 기기 관리',
      },
      {
        kind: 'open-settings-tab',
        tab: 'remote-pc',
        label: '다른 PC 연결 (PC ↔ PC) 설정 열기',
        description: '노트북·보조 PC에서 집 메인 PC 접속',
      },
      {
        kind: 'open-settings-tab',
        tab: 'guide',
        label: '사용 가이드 열기',
        description: '모바일·태블릿·PC 연결 안내를 그림과 함께 확인해요.',
      },
    ],
  };
}

function projectMessage(diagnose: SetupHelperDiagnosticInput | null): SetupHelperMessage {
  const summary = summarizeSetupReadiness(diagnose);
  const actions: SetupHelperAction[] = summary.hasAnyReadyAi ? [] : freeStartCards(diagnose);
  actions.push(
    {
      kind: 'open-project-wizard',
      mode: 'create',
      label: '새 프로젝트 만들기',
      description: '작업 폴더와 AI 팀을 골라 새 프로젝트를 시작해요.',
    },
    {
      kind: 'open-project-wizard',
      mode: 'import',
      label: '기존 프로젝트 불러오기',
      description: '이미 있는 프로젝트 폴더를 목록에 추가해요.',
    },
  );
  return {
    role: 'assistant',
    text: '새 프로젝트는 작업 폴더와 AI 팀을 고르면 AI-Stro가 필요한 파일과 폴더를 만들어 줘요. 이미 작업하던 폴더가 있다면 기존 프로젝트 불러오기로 목록에 추가해요.',
    actions,
  };
}

function helpMessage(diagnose: SetupHelperDiagnosticInput | null, fallback: boolean): SetupHelperMessage {
  const summary = summarizeSetupReadiness(diagnose);
  const actions: SetupHelperAction[] = [];
  if (!summary.hasAnyReadyAi) actions.push(...freeStartCards(diagnose));
  actions.push({
    kind: 'open-settings-tab',
    tab: 'guide',
    label: '사용 가이드 열기',
    description: '시작 가이드와 제품 사용설명서를 확인해요.',
  });
  const text = fallback
    ? '질문을 이해했어요. CLI 설치·브라우저 로그인·API 키 안전 입력·모바일·태블릿 연결·프로젝트 시작 중 필요한 것을 말해 주세요. 아래 카드로도 바로 도와드릴 수 있어요.'
    : '저는 AI-Stro 클라이언트 설정을 도와드려요. CLI 설치, 브라우저 로그인, API 키 안전 입력, 모바일·태블릿 연결, 프로젝트 시작을 카드 버튼으로 도와드릴 수 있어요.';
  return { role: 'assistant', text, actions };
}

/** AI가 없거나 IPC 미연결·데모 환경에서도 즉시 답하는 내장 규칙 응답기. */
export function runBuiltinSetupHelper(
  message: string,
  diagnose: SetupHelperDiagnosticInput | null,
  _options: { readonly isFirstRun?: boolean } = {},
): SetupHelperMessage {
  const text = message.trim();
  if (LABS_RE.test(text)) return labsMessage();
  if (REMOTE_PC_RE.test(text)) return remotePcMessage();
  const ai = matchSpecificAi(text);
  if (ai !== null) return aiMessage(ai, diagnose);
  if (API_KEY_RE.test(text)) return apiKeyMessage(diagnose);
  if (LOGIN_RE.test(text)) return loginMessage(diagnose);
  if (INSTALL_RE.test(text)) return installMessage(diagnose);
  if (MOBILE_RE.test(text)) return mobileMessage();
  if (PROJECT_RE.test(text)) return projectMessage(diagnose);
  if (HELP_RE.test(text)) return helpMessage(diagnose, false);
  return helpMessage(diagnose, true);
}

// --- API 키 붙여넣기 사전 차단 가드 ---

interface SecretPattern {
  readonly pattern: RegExp;
  readonly provider: SetupApiKeyProvider | null;
  readonly reason: string;
}

const SECRET_PATTERNS: readonly SecretPattern[] = [
  {
    pattern: /sk-ant-[A-Za-z0-9_-]{20,}/,
    provider: 'claude',
    reason: 'Claude API 키로 보이는 값을 감지했어요. 키는 채팅에 붙여넣지 말고 API 키 보안 입력 카드나 설정 화면에서 입력해 주세요.',
  },
  {
    pattern: /sk-proj-[A-Za-z0-9_-]{20,}/,
    provider: 'codex',
    reason: 'OpenAI API 키로 보이는 값을 감지했어요. 키는 채팅에 붙여넣지 말고 API 키 보안 입력 카드나 설정 화면에서 입력해 주세요.',
  },
  {
    pattern: /sk-svcacct-[A-Za-z0-9_-]{20,}/,
    provider: 'codex',
    reason: 'OpenAI API 키로 보이는 값을 감지했어요. 키는 채팅에 붙여넣지 말고 API 키 보안 입력 카드나 설정 화면에서 입력해 주세요.',
  },
  {
    pattern: /\bsk-[A-Za-z0-9]{20,}/,
    provider: 'deepseek',
    reason: 'OpenAI 또는 DeepSeek API 키로 보이는 값을 감지했어요. 키는 채팅에 붙여넣지 말고 API 키 보안 입력 카드나 설정 화면에서 입력해 주세요.',
  },
  {
    pattern: /\bxai-[A-Za-z0-9]{20,}/,
    provider: 'grok',
    reason: 'Grok(xAI) API 키로 보이는 값을 감지했어요. 키는 채팅에 붙여넣지 말고 API 키 보안 입력 카드나 설정 화면에서 입력해 주세요.',
  },
  {
    pattern: /\bAIza[0-9A-Za-z_-]{30,}/,
    provider: 'gemini',
    reason: 'Gemini API 키로 보이는 값을 감지했어요. 키는 채팅에 붙여넣지 말고 API 키 보안 입력 카드나 설정 화면에서 입력해 주세요.',
  },
  {
    pattern: /\bghp_[A-Za-z0-9]{20,}/,
    provider: null,
    reason: 'GitHub 토큰으로 보이는 값을 감지했어요. 토큰은 채팅에 붙여넣지 말고, 이미 노출됐다면 GitHub에서 바로 폐기해 주세요.',
  },
  {
    pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}/,
    provider: null,
    reason: 'GitHub 토큰으로 보이는 값을 감지했어요. 토큰은 채팅에 붙여넣지 말고, 이미 노출됐다면 GitHub에서 바로 폐기해 주세요.',
  },
];

export interface PastedSecretDetection {
  readonly detected: boolean;
  readonly suspectedProvider: SetupApiKeyProvider | null;
  readonly reason: string | null;
}

/**
 * 채팅 입력창에 붙여넣은 API 키·토큰 패턴을 전송 전에 감지한다.
 * 반환값에는 매칭된 원문·일부 조각을 절대 넣지 않고 고정 문구만 돌려준다.
 */
export function detectPastedApiSecret(text: string): PastedSecretDetection {
  for (const secret of SECRET_PATTERNS) {
    if (secret.pattern.test(text)) {
      return { detected: true, suspectedProvider: secret.provider, reason: secret.reason };
    }
  }
  return { detected: false, suspectedProvider: null, reason: null };
}
