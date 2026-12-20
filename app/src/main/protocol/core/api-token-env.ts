/**
 * TASK-181 (DEC-261 · Q-145:1): Claude·Codex·Grok 자식 CLI에 API 키를 넘길지 3단계로 결정한다.
 * 키 원문·길이·앞글자는 반환값·오류·로그에 싣지 않는다. 진단은 boolean만.
 */

import type { AnyCliId } from '../../../../contracts/cli-adapter';
import type { ApiTokenCliId, ApiTokenMode } from '../../../../contracts/ipc-channels';

export const API_TOKEN_ENV_KEYS: Readonly<Record<ApiTokenCliId, readonly string[]>> = {
  claude: ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'],
  codex: ['OPENAI_API_KEY'],
  grok: ['XAI_API_KEY'],
};

const DEEPSEEK_API_KEY = 'DEEPSEEK_API_KEY';

/** SEC-106 · SEC-107: 어떤 AI 자식 프로세스에도 넘기면 안 되는 앱 내부 토큰. */
const ALWAYS_STRIP_ENV_KEYS: readonly string[] = [
  'AISTRO_UPDATE_TOKEN',
  'AISTRO_GROK_BRIDGE_TOKEN',
  'AISTRO_GROK_BRIDGE_URL',
];

/** SEC-106: CLI별 교차 차단 키(해당 CLI 자신의 실행에는 유지, 다른 CLI 자식 프로세스에서는 제거). */
const CROSS_CLI_ENV_KEYS: Readonly<Partial<Record<AnyCliId, readonly string[]>>> = {
  claude: ['CLAUDE_CODE_OAUTH_TOKEN'],
  agy: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
  copilot: ['GITHUB_TOKEN', 'GH_TOKEN', 'COPILOT_GITHUB_TOKEN'],
};

export type ApiKeysDetected = { readonly claude: boolean; readonly codex: boolean; readonly grok: boolean };

/** 비어 있거나 공백뿐이거나 제어문자(\x00–\x1f)가 있으면 키가 없는 것으로 본다. */
export function isUsableApiKeyValue(value: string | undefined): boolean {
  if (value === undefined) return false;
  if (value.trim() === '') return false;
  if (/[\x00-\x1f]/.test(value)) return false;
  return true;
}

function envLookup(env: Readonly<Record<string, string | undefined>>, name: string): string | undefined {
  const target = name.toUpperCase();
  for (const [key, value] of Object.entries(env)) {
    if (key.toUpperCase() === target) return value;
  }
  return undefined;
}

function cliHasKey(env: Readonly<Record<string, string | undefined>>, cli: ApiTokenCliId): boolean {
  return API_TOKEN_ENV_KEYS[cli].some((name) => isUsableApiKeyValue(envLookup(env, name)));
}

export function detectApiKeys(env: Readonly<Record<string, string | undefined>>): ApiKeysDetected {
  return {
    claude: cliHasKey(env, 'claude'),
    codex: cliHasKey(env, 'codex'),
    grok: cliHasKey(env, 'grok'),
  };
}

export function shouldUseApiToken(input: {
  readonly mode: ApiTokenMode | undefined;
  readonly exhausted: boolean;
  readonly keyPresent: boolean;
}): boolean {
  if (!input.keyPresent) return false;
  if (input.mode === 'always') return true;
  if (input.mode === 'on-exhausted') return input.exhausted === true;
  return false;
}

/** Claude MAX Extra Usage(구독 내장 OAuth overage)를 설정이 허용하는가. 별도 API 키는 필요 없다. */
export function isClaudeExtraUsageEnabled(mode: ApiTokenMode | undefined): boolean {
  return mode === 'on-exhausted' || mode === 'always';
}

/**
 * TASK-340: 한도 소진 뒤에도 원래 CLI가 계속 일할 수 있는지.
 * Claude는 Extra Usage 설정이면 키가 없어도 true. Codex·Grok은 기존처럼 키 필수.
 */
export function isApiTokenFallbackAvailable(input: {
  readonly cli: ApiTokenCliId | string;
  readonly mode: ApiTokenMode | undefined;
  readonly exhausted: boolean;
  readonly keyPresent: boolean;
}): boolean {
  if (input.cli === 'claude' && isClaudeExtraUsageEnabled(input.mode)) {
    return input.mode === 'always' || input.exhausted === true;
  }
  return shouldUseApiToken({ mode: input.mode, exhausted: input.exhausted, keyPresent: input.keyPresent });
}

function namesToStrip(cli: AnyCliId, useApiToken: boolean): ReadonlySet<string> {
  const strip = new Set<string>(ALWAYS_STRIP_ENV_KEYS);
  if (cli !== 'deepseek') strip.add(DEEPSEEK_API_KEY);
  for (const id of Object.keys(API_TOKEN_ENV_KEYS) as ApiTokenCliId[]) {
    if (id === cli && useApiToken) continue;
    for (const name of API_TOKEN_ENV_KEYS[id]) strip.add(name);
  }
  for (const [id, keys] of Object.entries(CROSS_CLI_ENV_KEYS) as [AnyCliId, readonly string[]][]) {
    if (id === cli) continue;
    for (const name of keys) strip.add(name);
  }
  return strip;
}

/** 대상 CLI 자식 환경에서 다른 AI·(필요 시 자기) API 키를 대소문자 무시로 뺀다. 원본은 바꾸지 않는다. */
export function filterDriverEnvForCli(
  cli: AnyCliId,
  env: Readonly<Record<string, string | undefined>>,
  useApiToken: boolean,
): Readonly<Record<string, string | undefined>> {
  const strip = namesToStrip(cli, useApiToken);
  return Object.fromEntries(Object.entries(env).filter(([key]) => !strip.has(key.toUpperCase())));
}
