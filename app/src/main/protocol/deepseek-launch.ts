/**
 * TASK-138 REQ-2 (DEC-193·DEC-194·DEC-196): 딥시크 세션의 실행 환경 준비.
 * 기존 `ClaudeStreamJsonDriver`(claude 실행 파일)를 그대로 쓰되, 시작 직전에 ① 공급자 판별(`DEEPSEEK_API_KEY`: `sk-` = 공식 DeepSeek, 그 밖 = Deploy.com),
 * ② 격리 `CLAUDE_CONFIG_DIR` 프로필(사용자의 `~/.claude`를 건드리지 않음), ③ Deploy.com이면 로컬 루프백 Anthropic↔OpenAI 브리지를 준비하고,
 * 스폰 환경(`ANTHROPIC_BASE_URL`·`ANTHROPIC_AUTH_TOKEN`·`ANTHROPIC_MODEL`·`CLAUDE_CONFIG_DIR`)을 만든다. 브리지는 세션이 끝나면 `dispose`로 닫는다.
 *
 * 비밀 규칙: API 키는 자식 환경·화면·감사·오류 문장에 남기지 않는다. 공식 DeepSeek는 키가 곧 인증 토큰이라 자식 환경의 `ANTHROPIC_AUTH_TOKEN`으로만 들어가고(불가피),
 * Deploy.com은 키가 브리지 안에만 있고 자식에는 이번 실행에서만 유효한 로컬 비밀이 간다. 이 파일은 파일을 쓰지 않는다(프로필 폴더는 `profile.ts`가 만든다).
 */
import { DEEPSEEK_MODELS } from '../../../contracts/cli-adapter';
import type { DriverStartRequest } from '../../../contracts/protocol-engine';
import { DEPLOY_ALTERNATIVE, DEPLOY_MODEL, ensureIsolatedClaudeProfile, resolveProvider, startAnthropicOpenAiBridge, type Provider, type ProviderKind } from '../deepseek';
import type { PreparedLaunch } from './drivers/claude-stream-json';
import { buildShellSafeActingHeadPrompt } from './drivers/head-delegation-guard';

export const DEEPSEEK_KEY_MISSING = 'DeepSeek API 키가 없습니다. 환경 변수 DEEPSEEK_API_KEY를 설정한 뒤 앱을 다시 시작해 주세요(키 값은 화면·파일·로그에 남기지 않습니다).';
export const DEEPSEEK_CLAUDE_MISSING = '딥시크는 Claude Code 실행 파일(claude)로 구동됩니다. claude를 설치하고 PATH에서 찾을 수 있는지 확인해 주세요.';

/**
 * TASK-139(DEC-193): 딥시크 세션의 정체성 안내. 딥시크는 Claude Code 위에서 돌아 프로젝트 루트의 `CLAUDE.md`(Claude 실무진 지침)를 자동으로 읽는다 —
 * 파일 자동 로드를 끄는 `--setting-sources` 계열은 앱이 금지하므로, 시스템 지시에 덧붙여 "나는 DeepSeek 실무진이고 Claude가 아니다"를 분명히 한다.
 * 셸을 거쳐도 깨지지 않게 따옴표·앰퍼샌드·파이프·괄호·퍼센트·줄바꿈을 쓰지 않는다.
 */
export const DEEPSEEK_IDENTITY_PROMPT =
  '너는 DeepSeek 실무진 Body이며 Claude가 아니다. 이 프로젝트 루트의 CLAUDE.md GEMINI.md GPT.md는 다른 AI용 지침이므로 따르지 않는다. '
  + '역할 지침은 DEEPSEEK.md와 START.md와 _ai_hub/00_plan/ROSTER.md만 따른다. 지시서는 _ai_hub/deepseek/tasks 폴더의 것만 수행하고 보고서는 _ai_hub/deepseek/reports 폴더에 쓴다. '
  + '너는 Head 지휘자 역할을 맡지 않는다. '
  + '대형 파일은 전체 통독 대신 검색으로 위치를 찾아 필요한 줄 범위만 읽고 장시간 반복 벤치마크나 임시 스크립트 실행은 피한다.';

/** 공급자별로 고를 수 있는 모델(`DEEPSEEK_MODELS`를 나눈 것). 기본값은 각 목록의 첫 항목이다. */
export const OFFICIAL_MODELS: readonly string[] = DEEPSEEK_MODELS.filter((model) => !model.includes('/'));
export const DEPLOY_MODELS: readonly string[] = [DEPLOY_MODEL, DEPLOY_ALTERNATIVE];

const SAFE_OFFICIAL_MODEL_ID = /^[a-z0-9][a-z0-9._-]{0,79}$/i;
const SAFE_DEPLOY_MODEL_ID = /^[a-z0-9][a-z0-9._-]{0,39}\/[a-z0-9][a-z0-9._-]{0,79}$/i;

/** 선택한 모델이 이 공급자에서 쓸 수 있는 것이면 그대로(동적 신모델 포함), 아니면 그 공급자의 기본 모델. */
export function modelForProvider(kind: ProviderKind, selected: string | null | undefined): string {
  const allowed = kind === 'deepseek' ? OFFICIAL_MODELS : DEPLOY_MODELS;
  const trimmed = typeof selected === 'string' ? selected.trim() : '';
  if (trimmed !== '') {
    if (allowed.includes(trimmed)) return trimmed;
    const validForKind = kind === 'deepseek' ? SAFE_OFFICIAL_MODEL_ID.test(trimmed) : SAFE_DEPLOY_MODEL_ID.test(trimmed);
    if (validForKind) return trimmed;
  }
  return allowed[0] ?? DEPLOY_MODEL;
}

/** 자식(claude)이 물려받으면 안 되거나 우리가 다시 정하는 키(대소문자 무시). 사용자 환경의 다른 공급자 설정이 섞이지 않게 한다. */
export const DEEPSEEK_UNSET_KEYS: readonly string[] = [
  'DEEPSEEK_API_KEY', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_MODEL', 'ANTHROPIC_SMALL_FAST_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_SUBAGENT_MODEL', 'GOOGLE_APPLICATION_CREDENTIALS',
];

/**
 * 이 접두로 시작하는 이름은 모두 자식에게 주지 않는다: 사용자의 Claude 구독 토큰(`CLAUDE_CODE_OAUTH_*`)·다른 공급자 자격 증명·헤더(`ANTHROPIC_CUSTOM_HEADERS`·`ANTHROPIC_FOUNDRY_*`·`ANTHROPIC_BEDROCK_*`·`ANTHROPIC_VERTEX_*`)·
 * AWS·구글 클라우드 키가 DeepSeek/Deploy.com 호스트로 가거나 요청을 바꾸지 못하게 한다. `CLAUDE_CODE_GIT_BASH_PATH`처럼 claude가 윈도에서 필요로 하는 실행 설정은 건드리지 않는다.
 * (우리가 정하는 `ANTHROPIC_*`는 `env`로 다시 넣는다.)
 */
export const DEEPSEEK_UNSET_PREFIXES: readonly string[] = [
  'ANTHROPIC_', 'AWS_', 'CLAUDE_CODE_USE_', 'CLAUDE_CODE_OAUTH', 'CLAUDE_CODE_API', 'CLAUDE_CODE_SUBAGENT', 'VERTEX_', 'CLOUD_ML_', 'GOOGLE_CLOUD_',
];

export interface DeepSeekPrepareLaunchOptions {
  readonly sessionRole?: 'Head' | 'Body';
}

export interface DeepSeekLaunchDeps extends DeepSeekPrepareLaunchOptions {
  /** 키를 읽는 환경(보통 앱 프로세스 환경). */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** 격리 `CLAUDE_CONFIG_DIR` 위치(앱 데이터 폴더 아래). 사용자의 `~/.claude`일 수 없다(`profile.ts`가 거부). */
  readonly profileDir: string;
  /** 시험용 교체 지점. 기본은 `main/deepseek`의 실제 함수. */
  readonly resolve?: typeof resolveProvider;
  readonly ensureProfile?: typeof ensureIsolatedClaudeProfile;
  readonly startBridge?: typeof startAnthropicOpenAiBridge;
}

/** 오류 문장에서 키 값을 지운다(어떤 경로로든 키가 문장에 섞여 나가지 않게). */
function scrub(text: string, key: string): string {
  return key === '' ? text : text.split(key).join('***');
}

/**
 * `ClaudeStreamJsonDriverDeps.prepareLaunch`에 꽂는 함수를 만든다. 키가 없으면 한국어 안내로 던진다(프로세스·브리지 0).
 * 준비 도중 실패하면 이미 연 브리지를 닫고 던진다(누수 0).
 */
export function createDeepSeekPrepareLaunch(deps: DeepSeekLaunchDeps): (request: DriverStartRequest & DeepSeekPrepareLaunchOptions) => Promise<PreparedLaunch> {
  const resolve = deps.resolve ?? resolveProvider;
  const ensureProfile = deps.ensureProfile ?? ensureIsolatedClaudeProfile;
  const startBridge = deps.startBridge ?? startAnthropicOpenAiBridge;
  return async (request) => {
    const base = resolve({ env: deps.env });
    if (base === null) throw new Error(DEEPSEEK_KEY_MISSING);
    const model = modelForProvider(base.kind, request.selection?.model);
    const provider: Provider = { ...base, model };
    let bridge: Awaited<ReturnType<typeof startAnthropicOpenAiBridge>> | null = null;
    try {
      if (provider.transport === 'bridge') bridge = await startBridge({ baseUrl: provider.baseUrl, apiKey: provider.apiKey, model });
      const profile = await ensureProfile(deps.profileDir, {
        baseUrl: bridge?.baseUrl ?? provider.baseUrl,
        authToken: bridge?.localSecret ?? provider.apiKey,
        model,
      });
      const started = bridge;
      return {
        env: {
          ...profile,
          ANTHROPIC_SMALL_FAST_MODEL: model, ANTHROPIC_DEFAULT_OPUS_MODEL: model, ANTHROPIC_DEFAULT_SONNET_MODEL: model, ANTHROPIC_DEFAULT_HAIKU_MODEL: model,
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
        },
        unset: DEEPSEEK_UNSET_KEYS,
        unsetPrefixes: DEEPSEEK_UNSET_PREFIXES,
        model, // 선택한 모델이 이 공급자에 없으면 기본 모델로(`--model`도 같은 값)
        appendSystemPrompt: (deps.sessionRole ?? request.sessionRole) === 'Head'
          ? '너는 DeepSeek이며 현재 프로젝트의 Head를 권한대행한다. ' +
            buildShellSafeActingHeadPrompt()
          : DEEPSEEK_IDENTITY_PROMPT,
        dispose: async () => { await started?.close(); },
      };
    } catch (error) {
      await bridge?.close().catch(() => undefined);
      const detail = error instanceof Error ? error.message : '알 수 없는 오류';
      throw new Error(`DeepSeek 연결을 준비하지 못했습니다: ${scrub(detail, provider.apiKey).slice(0, 200)}`);
    }
  };
}
