/**
 * TASK-181 (DEC-261 · Q-145:1): Claude·Codex·Grok 자식 CLI에 API 키를 넘길지 3단계로 결정한다.
 * 키 원문·길이·앞글자는 반환값·오류·로그에 싣지 않는다. 진단은 boolean만.
 */

import { execFile as nodeExecFile, execFileSync as nodeExecFileSync } from 'node:child_process';
import { win32 } from 'node:path';
import type { AnyCliId } from '../../../../contracts/cli-adapter';
import type { ApiTokenCliId, ApiTokenMode, SetupApiKeyProvider, SetupApiKeyResult } from '../../../../contracts/ipc-channels';

export const API_TOKEN_ENV_KEYS: Readonly<Record<ApiTokenCliId, readonly string[]>> = {
  claude: ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'],
  codex: ['OPENAI_API_KEY'],
  grok: ['XAI_API_KEY'],
};

export const SETUP_API_KEY_ENV_NAMES = {
  claude: 'ANTHROPIC_API_KEY',
  codex: 'OPENAI_API_KEY',
  grok: 'XAI_API_KEY',
  deepseek: 'DEEPSEEK_API_KEY',
  gemini: 'GEMINI_API_KEY',
} as const satisfies Record<SetupApiKeyProvider, string>;

const LIVE_USER_API_ENV_KEYS: readonly string[] = [
  ...API_TOKEN_ENV_KEYS.claude,
  ...API_TOKEN_ENV_KEYS.codex,
  ...API_TOKEN_ENV_KEYS.grok,
  SETUP_API_KEY_ENV_NAMES.deepseek,
  SETUP_API_KEY_ENV_NAMES.gemini,
  'GOOGLE_API_KEY',
];

const WINDOWS_REG_QUERY_TIMEOUT_MS = 1_500;
const USER_API_ENV_CACHE_TTL_MS = 30_000;
const windowsRoot = process.env.SystemRoot;
const WINDOWS_REG_EXE = win32.join(windowsRoot && win32.isAbsolute(windowsRoot) ? windowsRoot : 'C:\\Windows', 'System32', 'reg.exe');
const SAFE_ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

export type RegQueryExecFileSync = (
  file: string,
  args: readonly string[],
  options: {
    readonly encoding: 'utf8';
    readonly timeout: number;
    readonly windowsHide: boolean;
    readonly shell: false;
    readonly stdio: ['ignore', 'pipe', 'ignore'];
  },
) => string;

const DEEPSEEK_API_KEY = SETUP_API_KEY_ENV_NAMES.deepseek;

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

export type ApiKeysDetected = Readonly<Record<ApiTokenCliId, boolean> & Partial<Record<'deepseek' | 'gemini', boolean>>>;

/** 비어 있거나 공백뿐이거나 제어문자(\x00–\x1f)가 있으면 키가 없는 것으로 본다. */
export function isUsableApiKeyValue(value: string | undefined): boolean {
  if (value === undefined) return false;
  if (value.trim() === '') return false;
  if (/[\x00-\x1f\x7f]/.test(value)) return false;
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
    ...(isUsableApiKeyValue(envLookup(env, DEEPSEEK_API_KEY)) ? { deepseek: true } : {}),
    ...(CROSS_CLI_ENV_KEYS.agy!.some(name => isUsableApiKeyValue(envLookup(env, name))) ? { gemini: true } : {}),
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

/** `reg query` 출력에서 요청한 이름의 쓸 수 있는 문자열 값만 고른다(키는 대문자). 나머지 환경변수는 버린다. */
function parseRegQueryStringValues(stdout: string, names: readonly string[]): ReadonlyMap<string, string> {
  const pending = new Set(names.map(name => name.toUpperCase()));
  const values = new Map<string, string>();
  for (const rawLine of stdout.split(/\r?\n/)) {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s+REG_(?:EXPAND_)?SZ\s+(.+)$/i.exec(rawLine);
    if (match === null) continue;
    const name = match[1]!.toUpperCase();
    if (!pending.delete(name)) continue;
    const value = match[2]!.trim();
    if (isUsableApiKeyValue(value)) values.set(name, value);
  }
  return values;
}

/**
 * TASK-515: Windows 사용자 환경변수(`HKCU\Environment`)에서 지정 키의 최신 값을 안전 조회한다.
 * 키 원문은 로그·오류에 출력하지 않으며, 실패·미존재 시 `undefined`를 반환한다.
 */
export function readWindowsUserEnvValue(
  name: string,
  options?: { readonly execFileSync?: RegQueryExecFileSync },
): string | undefined {
  if (!SAFE_ENV_NAME_PATTERN.test(name)) return undefined;
  const run = options?.execFileSync ?? ((_file, args, execOpts) => nodeExecFileSync(WINDOWS_REG_EXE, args, execOpts));
  try {
    const stdout = run('reg.exe', ['query', 'HKCU\\Environment', '/v', name], {
      encoding: 'utf8',
      timeout: WINDOWS_REG_QUERY_TIMEOUT_MS,
      windowsHide: true,
      shell: false,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return typeof stdout === 'string' ? parseRegQueryStringValues(stdout, [name]).get(name.toUpperCase()) : undefined;
  } catch {
    return undefined;
  }
}

const REG_QUERY_USER_ENV_ARGS = ['query', 'HKCU\\Environment'];
/** 키 원문을 담는다. 로그·오류·반환 진단에 싣지 않는다. */
let userApiEnvCache: { readonly values: ReadonlyMap<string, string>; readonly expiresAt: number } | null = null;
/** 무효화할 때마다 새로 만든다. 그 전에 시작한 비동기 조회의 옛 결과를 버리는 데 쓴다. */
let userApiEnvEpoch = Symbol();
let userApiEnvWarming: Promise<void> | null = null;

function cachedUserApiEnv(): ReadonlyMap<string, string> | null {
  return userApiEnvCache !== null && Date.now() < userApiEnvCache.expiresAt ? userApiEnvCache.values : null;
}

function storeUserApiEnv(stdout: string): ReadonlyMap<string, string> {
  const values = parseRegQueryStringValues(stdout, LIVE_USER_API_ENV_KEYS);
  userApiEnvCache = { values, expiresAt: Date.now() + USER_API_ENV_CACHE_TTL_MS };
  return values;
}

/** 앱이 키를 저장·삭제하면 부른다. 다음 조회는 레지스트리를 다시 읽는다. */
export function invalidateUserApiEnvCache(): void {
  userApiEnvCache = null;
  userApiEnvEpoch = Symbol();
  userApiEnvWarming = null;
}

/** 레지스트리를 비동기로 1회 읽어 캐시를 채운다. 실패해도 던지지 않으며, 이때는 동기 조회가 대신 읽는다. */
export function warmUserApiEnvCache(platform: NodeJS.Platform = process.platform): Promise<void> {
  if (platform !== 'win32' || cachedUserApiEnv() !== null) return Promise.resolve();
  if (userApiEnvWarming !== null) return userApiEnvWarming;
  const epoch = userApiEnvEpoch;
  const warming = new Promise<void>((resolve) => {
    nodeExecFile(WINDOWS_REG_EXE, REG_QUERY_USER_ENV_ARGS, {
      encoding: 'utf8', timeout: WINDOWS_REG_QUERY_TIMEOUT_MS, windowsHide: true, shell: false,
    }, (error, stdout) => {
      if (epoch === userApiEnvEpoch) {
        userApiEnvWarming = null;
        if (error === null) storeUserApiEnv(stdout);
      }
      resolve();
    });
  });
  userApiEnvWarming = warming;
  return warming;
}

/** 유효한 캐시가 있으면 프로세스를 띄우지 않는다. 없으면 7개 키를 1회 조회로 읽는다. 실패는 캐시하지 않는다. */
function readLiveUserApiEnv(): ReadonlyMap<string, string> {
  const cached = cachedUserApiEnv();
  if (cached !== null) return cached;
  try {
    return storeUserApiEnv(nodeExecFileSync(WINDOWS_REG_EXE, REG_QUERY_USER_ENV_ARGS, {
      encoding: 'utf8', timeout: WINDOWS_REG_QUERY_TIMEOUT_MS, windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'ignore'],
    }));
  } catch {
    return new Map();
  }
}

/**
 * TASK-515: Windows 실행 중 `baseEnv`에 비어 있는 API 키에 한해 사용자 레지스트리 최신 값을 병합한 복사본을 반환한다.
 * 이미 `baseEnv`에 값이 있으면 기존 값을 우선하며, 비-Windows나 오류 시 `baseEnv`를 그대로 반환한다.
 */
export function mergeLiveUserApiEnv(
  baseEnv: Readonly<Record<string, string | undefined>>,
  options?: {
    readonly platform?: NodeJS.Platform;
    readonly readUserEnv?: (name: string) => string | undefined;
  },
): Readonly<Record<string, string | undefined>> {
  const platform = options?.platform ?? process.platform;
  if (platform !== 'win32') return baseEnv;
  let live: ReadonlyMap<string, string> | undefined;
  const readUserEnv = options?.readUserEnv ?? ((name: string) => (live ??= readLiveUserApiEnv()).get(name));
  let merged: Record<string, string | undefined> | null = null;
  for (const name of LIVE_USER_API_ENV_KEYS) {
    const existing = envLookup(baseEnv, name);
    if (existing !== undefined && existing !== '') continue;
    let liveValue: string | undefined;
    try {
      liveValue = readUserEnv(name);
    } catch {
      liveValue = undefined;
    }
    if (!isUsableApiKeyValue(liveValue)) continue;
    if (merged === null) merged = { ...baseEnv };
    for (const key of Object.keys(merged)) {
      if (key.toUpperCase() === name.toUpperCase()) delete merged[key];
    }
    merged[name] = liveValue;
  }
  return merged ?? baseEnv;
}

type RegMutationExec = (
  file: string,
  args: readonly string[],
  options: { shell: false; windowsHide: true; timeout: number; stdio: 'ignore' },
) => unknown;

interface ApiKeyStorageOptions {
  readonly platform?: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv;
  readonly mirrorEnv?: NodeJS.ProcessEnv;
  readonly execFileSync?: RegMutationExec;
  readonly readUserEnv?: (name: string) => string | undefined;
}

function mutateWindowsUserEnv(args: readonly string[], run?: RegMutationExec): boolean {
  try {
    const executable = run === undefined ? WINDOWS_REG_EXE : 'reg.exe';
    (run ?? nodeExecFileSync)(executable, args, {
      shell: false, windowsHide: true, timeout: WINDOWS_REG_QUERY_TIMEOUT_MS, stdio: 'ignore',
    });
    return true;
  } catch {
    // execFileSync 오류에는 인수가 들어갈 수 있다.
    return false;
  } finally {
    // 시간 초과로 실패해도 값은 이미 바뀌었을 수 있다.
    invalidateUserApiEnvCache();
  }
}

export function writeWindowsUserEnvValue(name: string, value: string, run?: RegMutationExec): boolean {
  return SAFE_ENV_NAME_PATTERN.test(name) && value.length <= 512 && isUsableApiKeyValue(value)
    && mutateWindowsUserEnv(['add', 'HKCU\\Environment', '/v', name, '/t', 'REG_SZ', '/d', value, '/f'], run);
}

export function deleteWindowsUserEnvValue(name: string, run?: RegMutationExec): boolean {
  return SAFE_ENV_NAME_PATTERN.test(name)
    && mutateWindowsUserEnv(['delete', 'HKCU\\Environment', '/v', name, '/f'], run);
}

function updateProviderApiKey(
  provider: SetupApiKeyProvider,
  value: string | undefined,
  options: ApiKeyStorageOptions,
): SetupApiKeyResult {
  if (!Object.hasOwn(SETUP_API_KEY_ENV_NAMES, provider)) throw new Error('지원하지 않는 API 키 공급자입니다.');
  const name = SETUP_API_KEY_ENV_NAMES[provider];
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const detected = () => detectApiKeys(mergeLiveUserApiEnv(env, { platform, readUserEnv: options.readUserEnv }))[provider] === true;
  if (value !== undefined && (value.length > 512 || !isUsableApiKeyValue(value))) {
    return { ok: false, provider, detected: detected(), message: 'API 키 입력 형식을 확인해 주세요.' };
  }
  if (platform === 'win32') {
    const ok = value === undefined
      ? deleteWindowsUserEnvValue(name, options.execFileSync)
      : writeWindowsUserEnvValue(name, value, options.execFileSync);
    if (!ok) return { ok: false, provider, detected: detected(), message: 'Windows 사용자 환경변수를 변경하지 못했습니다.' };
  }
  for (const target of new Set([env, options.mirrorEnv])) {
    if (target === undefined) continue;
    for (const key of Object.keys(target)) {
      if (key.toUpperCase() === name) delete target[key];
    }
    if (value !== undefined) target[name] = value;
  }
  return {
    ok: true, provider, detected: detected(),
    message: value === undefined ? '지정된 환경변수에서 API 키를 삭제했습니다.' : 'API 키를 저장했습니다.',
  };
}

export function setProviderApiKey(provider: SetupApiKeyProvider, value: string, options: ApiKeyStorageOptions = {}): SetupApiKeyResult {
  return updateProviderApiKey(provider, value, options);
}

export function clearProviderApiKey(provider: SetupApiKeyProvider, options: ApiKeyStorageOptions = {}): SetupApiKeyResult {
  return updateProviderApiKey(provider, undefined, options);
}

/** 알려진 API 키 값을 채팅이나 로그에 넣기 전에 마스킹한다. */
export function redactSetupApiKeys(text: string, env: Readonly<NodeJS.ProcessEnv>): string {
  const keys = LIVE_USER_API_ENV_KEYS.map(name => envLookup(env, name))
    .filter((value): value is string => isUsableApiKeyValue(value))
    .sort((a, b) => b.length - a.length);
  for (const key of new Set(keys)) text = text.replaceAll(key, '[비밀값 마스킹]');
  return text;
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
  // TASK-515: Claude API 키 모드에서는 OAuth 토큰을 제거해 OAuth vs ANTHROPIC_API_KEY 인증 충돌을 차단한다.
  if (cli === 'claude' && useApiToken) {
    strip.add('CLAUDE_CODE_OAUTH_TOKEN');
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
