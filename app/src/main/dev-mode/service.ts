/**
 * v1.11.0 (DEC-536 · DEC-537): 개발자 모드 메인 프로세스 코어 보안·진단 엔진.
 * - Electron 샌드박스 · DEC-33 CSP · 비밀키 · 치명 4종 · 계약 불변 원칙.
 * - 모든 예외 규칙·CLI 오버라이드·제안 파서는 실패 시 거부(fail-closed)한다.
 */

import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import type { CliId } from '../../../contracts/cli-adapter';
import type {
  DeveloperModeCliOverride,
  DeveloperModeDiagnosticsPayload,
  DeveloperModePolicyException,
  DeveloperModeSettings,
  GlobalAppSettings,
} from '../../../contracts/ipc-channels';
import { AdapterError, assertNoForbiddenArgs } from '../adapters/common.js';
import { redactSecrets } from '../shutdown/mask.js';

export const DEV_MODE_MAX_EXCEPTIONS = 64;
export const DEV_MODE_DIAGNOSTICS_TAIL_LINES = 20;
export const DEV_MODE_DIAGNOSTICS_MAX_READ_BYTES = 64 * 1024;
export const DEV_MODE_DIAGNOSTICS_MAX_LINE_LEN = 240;
export const DEV_MODE_DIAGNOSTICS_MAX_TOTAL_LEN = 64 * 1024;
export const DEV_MODE_MAX_PROPOSAL_INPUT_BYTES = 64 * 1024;
export const DEV_MODE_MAX_PROPOSALS = 8;
const DEV_MODE_MIN_PATTERN_LEN = 3;
const DEV_MODE_MAX_PATTERN_LEN = 240;

const VALID_CLI_IDS: ReadonlySet<string> = new Set<CliId>(['claude', 'codex', 'agy', 'copilot', 'deepseek', 'grok']);
const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/;
const UNICODE_CONFUSABLE_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/;
const SHELL_META_RE = /[;&|<>`$()'"\r\n]/;
const CMD_META_RE = /[&|<>^%!'"\r\n;`$()]/;
const WILDCARD_RE = /[*?]/;
const PATH_TRAVERSAL_RE = /(?:^|[\\/])\.\.(?:[\\/]|$)/;
const DRIVE_ROOT_RE = /^[a-z]:[\\/]*$/i;
const DRIVE_PREFIX_RE = /^[a-z]:/i;
const WINDOWS_UNC_RE = /^(?:\\\\|\/\/)/;
const WINDOWS_DEVICE_RE = /^(?:\\\\[?.]\\|\/\/[?.]\/)/;
const WINDOWS_SHORT_NAME_RE = /(?:^|[\\/])[^\\/]*~[1-9](?:\.[^\\/]*)?(?:[\\/]|$)/;
const ENV_REF_RE = /%[^%\s]+%|\$\{[^}]*\}|\$[A-Za-z_][A-Za-z0-9_]*/;
const SENSITIVE_EXT_RE = /\.(?:pem|key|p12|pfx)(?:[\\/]|$)/i;
const WINDOWS_EXE_EXT_RE = /\.(?:exe|cmd|bat|ps1)$/i;
const MULTILINE_PEM_BLOCK_RE = /-----BEGIN (?:[A-Z0-9]+ ){0,4}PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END (?:[A-Z0-9]+ ){0,4}PRIVATE KEY(?: BLOCK)?-----|$)/g;
const USER_HOME_WIN_RE = /[A-Za-z]:\\Users\\[^\\/:*?"<>|\r\n]+(?:\\|$)/gi;
const USER_HOME_WIN_SLASH_RE = /[A-Za-z]:\/Users\/[^\\/:*?"<>|\r\n]+(?:\/|$)/gi;
const USER_HOME_POSIX_RE = /\/(?:Users|home)\/[^/\s:*?"<>|\r\n]+(?:\/|$)/g;
const FORBIDDEN_CONFIG_FLAG_RE = /^(?:-c|--config)(?:=.*|.+)?$/i;

const FORBIDDEN_COMMAND_PREFIX_PATTERNS: readonly RegExp[] = [
  /(?:^|\s)rm(?:\s|$)/i,
  /(?:^|\s)del(?:\s|$)/i,
  /(?:^|\s)rmdir(?:\s|$)/i,
  /\bremove-item\b/i,
  /^format(?:\s|$)/i,
  /\bdiskpart\b/i,
  /\bbcdedit\b/i,
  /(?:^|\s)reg(?:\s|$)/i,
  /\bregedit\b/i,
  /\bnetsh\b/i,
  /\bschtasks\b/i,
  /(?:^|\s)sc(?:\s|$)/i,
  /\bicacls\b/i,
  /\btakeown\b/i,
  /\bshutdown\b/i,
  /\brestart-computer\b/i,
  /\bcurl\b/i,
  /\bwget\b/i,
  /\biwr\b/i,
  /\binvoke-webrequest\b/i,
  /\binvoke-restmethod\b/i,
  /\bssh\b/i,
  /\bscp\b/i,
  /\bsftp\b/i,
  /\bgit\s+push\b/i,
  /\bnpm\s+publish\b/i,
  /\bpowershell\s+-enc/i,
  /\bcmd\s+\/c\b/i,
  /\bsudo\b/i,
  /\brunas\b/i,
];

const FORBIDDEN_PATH_TOKENS: readonly string[] = [
  '/windows',
  '/system32',
  '/syswow64',
  '/program files',
  '/program files (x86)',
  '/programdata',
  '/appdata',
  '/etc',
  '/usr',
  '/var',
  '/root',
  '/.ssh',
  '/.aws',
  '/.gnupg',
  '/.env',
  'secret',
  'token',
  'credential',
  'id_rsa',
];

const PROPOSAL_MARKER_RE = /<!--\s*DEV-EXCEPTION-PROPOSAL:\s*(\{[\s\S]*?\})\s*-->/g;

export type DevModeExceptionKind = DeveloperModePolicyException['kind'];

export interface DevModeExceptionInput {
  readonly kind: string;
  readonly pattern: string;
}

export type DevModeValidationResult =
  | { readonly ok: true; readonly normalizedPattern: string }
  | { readonly ok: false; readonly error: string };

export type DevModeCliOverrideValidationResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: string };

export interface ApplyDevModeExceptionRequest {
  readonly projectId: string;
  readonly kind: DevModeExceptionKind;
  readonly pattern: string;
  readonly reason: string;
}

export interface ApplyDevModeExceptionResult {
  readonly ok: boolean;
  readonly settings: GlobalAppSettings;
  readonly exception: DeveloperModePolicyException | null;
  readonly error: string | null;
}

export interface BuildDevModeDiagnosticsInput {
  readonly enabled: boolean;
  readonly activePreviewViews: number;
  readonly policyExceptionCount: number;
  readonly cliOverrideCount: number;
  readonly errorLogPath?: string | null;
  readonly auditLogPath?: string | null;
  readonly nowIso?: string;
}

export interface DevExceptionProposal {
  readonly projectId: string;
  readonly kind: DevModeExceptionKind;
  readonly pattern: string;
  readonly reason: string;
}

export interface DevModeDiagnosePromptContext {
  readonly projectId?: string | null;
  readonly projectName?: string | null;
  readonly activePreviewViews: number;
  readonly recentErrors?: readonly string[];
  readonly note?: string | null;
}

function normalizeNfkc(value: string): string {
  return value.normalize('NFKC');
}

function normalizeSlashPath(value: string): string {
  const replaced = normalizeNfkc(value).trim().replace(/\\/g, '/').replace(/\/+/g, '/');
  if (replaced === '/' || DRIVE_ROOT_RE.test(replaced)) return replaced;
  return replaced.replace(/\/+$/, '');
}

function hasForbiddenCommand(value: string): boolean {
  const normalized = normalizeNfkc(value).trim();
  return FORBIDDEN_COMMAND_PREFIX_PATTERNS.some((re) => re.test(normalized));
}

function isUserHomeRoot(normalizedLower: string): boolean {
  if (normalizedLower === '~' || normalizedLower === '~/') return true;
  if (/^[a-z]:\/users\/[^/]+$/i.test(normalizedLower)) return true;
  if (/^\/(?:home|users)\/[^/]+$/i.test(normalizedLower)) return true;
  const home = normalizeSlashPath(homedir()).toLowerCase();
  return home !== '' && normalizedLower === home;
}

function isAbsoluteOrDevicePath(raw: string): boolean {
  const nfkc = normalizeNfkc(raw).trim();
  if (nfkc.startsWith('/') || nfkc.startsWith('\\')) return true;
  if (DRIVE_PREFIX_RE.test(nfkc)) return true;
  if (WINDOWS_UNC_RE.test(nfkc) || WINDOWS_DEVICE_RE.test(nfkc)) return true;
  if (path.win32.isAbsolute(nfkc) || path.posix.isAbsolute(nfkc)) return true;
  return false;
}

function isForbiddenPath(rawPattern: string): boolean {
  const nfkc = normalizeNfkc(rawPattern);
  const trimmed = nfkc.trim();
  if (trimmed === '/' || trimmed === '\\' || DRIVE_ROOT_RE.test(trimmed)) return true;
  if (WINDOWS_UNC_RE.test(trimmed) || WINDOWS_DEVICE_RE.test(trimmed)) return true;
  if (WINDOWS_SHORT_NAME_RE.test(trimmed)) return true;
  if (ENV_REF_RE.test(trimmed)) return true;
  if (SENSITIVE_EXT_RE.test(trimmed)) return true;

  const normalized = normalizeSlashPath(trimmed);
  const lower = normalized.toLowerCase();

  if (lower === '/' || DRIVE_ROOT_RE.test(lower)) return true;
  if (isUserHomeRoot(lower)) return true;
  if (lower.includes('%appdata%') && lower.includes('ai-stro')) return true;
  if (lower.includes('/appdata/') && lower.includes('/ai-stro')) return true;
  if (/(?:^|\/)\.env(?:\.|$|\/)/i.test(lower)) return true;

  for (const token of FORBIDDEN_PATH_TOKENS) {
    if (token.startsWith('/')) {
      const bare = token.slice(1);
      const escaped = bare.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (
        lower === bare ||
        lower.startsWith(`${bare}/`) ||
        lower.includes(`/${bare}/`) ||
        lower.endsWith(`/${bare}`) ||
        new RegExp(`^[a-z]:/${escaped}(?:/|$)`, 'i').test(lower)
      ) {
        return true;
      }
    } else if (lower.includes(token)) {
      return true;
    }
  }
  return false;
}

function normalizePathForCompare(value: string): string {
  const resolved = path.resolve(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isWithinDirectory(rootDir: string, targetPath: string): boolean {
  const normRoot = normalizePathForCompare(rootDir);
  const normTarget = normalizePathForCompare(targetPath);
  if (normTarget === normRoot) return true;
  const sep = path.sep;
  const rootWithSep = normRoot.endsWith(sep) ? normRoot : `${normRoot}${sep}`;
  return normTarget.startsWith(rootWithSep);
}

/**
 * 개발자 모드 예외 규칙(`command-prefix` / `path-prefix`) 불변 안전 코어 검증.
 */
export function validateDevModeException(input: DevModeExceptionInput): DevModeValidationResult {
  if (!input || typeof input !== 'object') {
    return { ok: false, error: '예외 입력 형식이 올바르지 않습니다.' };
  }
  if (input.kind !== 'command-prefix' && input.kind !== 'path-prefix') {
    return { ok: false, error: '허용되지 않는 예외 종류입니다(command-prefix 또는 path-prefix만 허용).' };
  }
  if (typeof input.pattern !== 'string') {
    return { ok: false, error: '예외 패턴은 문자열이어야 합니다.' };
  }

  const raw = input.pattern;
  const nfkc = normalizeNfkc(raw);
  if (CONTROL_CHARS_RE.test(raw) || CONTROL_CHARS_RE.test(nfkc) || UNICODE_CONFUSABLE_RE.test(raw)) {
    return { ok: false, error: '제어문자·줄바꿈·유니코드 혼동문자가 포함된 패턴은 허용되지 않습니다.' };
  }
  if (SHELL_META_RE.test(raw) || SHELL_META_RE.test(nfkc)) {
    return { ok: false, error: '셸 메타문자(; & | < > ` $ ( ) \' ")가 포함된 패턴은 허용되지 않습니다.' };
  }
  if (WILDCARD_RE.test(raw) || WILDCARD_RE.test(nfkc)) {
    return { ok: false, error: '와일드카드(*, ?)가 포함된 패턴은 허용되지 않습니다.' };
  }
  if (PATH_TRAVERSAL_RE.test(raw) || PATH_TRAVERSAL_RE.test(nfkc)) {
    return { ok: false, error: '상위 경로 탈출(..)이 포함된 패턴은 허용되지 않습니다.' };
  }

  const trimmed = nfkc.trim();
  if (trimmed.length < DEV_MODE_MIN_PATTERN_LEN || trimmed.length > DEV_MODE_MAX_PATTERN_LEN) {
    return {
      ok: false,
      error: `패턴 길이는 ${DEV_MODE_MIN_PATTERN_LEN}자 이상 ${DEV_MODE_MAX_PATTERN_LEN}자 이하만 허용됩니다.`,
    };
  }

  if (input.kind === 'command-prefix') {
    if (ENV_REF_RE.test(raw) || ENV_REF_RE.test(nfkc)) {
      return { ok: false, error: '환경변수 참조가 포함된 명령 패턴은 허용되지 않습니다.' };
    }
    if (hasForbiddenCommand(raw) || hasForbiddenCommand(trimmed)) {
      return { ok: false, error: '불변 안전 코어에서 금지된 치명 명령 접두사입니다.' };
    }
    return { ok: true, normalizedPattern: trimmed };
  }

  if (isAbsoluteOrDevicePath(trimmed)) {
    return { ok: false, error: '경로 예외는 프로젝트 상대 경로만 허용됩니다(절대·UNC·디바이스 경로 차단).' };
  }
  if (isForbiddenPath(trimmed)) {
    return { ok: false, error: '시스템·홈 루트·민감 경로·AI-Stro 앱 데이터 경로는 예외로 허용할 수 없습니다.' };
  }
  return { ok: true, normalizedPattern: normalizeSlashPath(trimmed) };
}

/**
 * 개발자 모드 CLI 오버라이드(실행 파일 경로 · 추가 인자) 안전 검증.
 * `extraArgs`는 `-c`/`--config` 전면 금지 및 `assertNoForbiddenArgs` 통과가 필수다.
 */
export function validateDevModeCliOverride(cli: string, override: DeveloperModeCliOverride): DevModeCliOverrideValidationResult {
  if (typeof cli !== 'string' || !VALID_CLI_IDS.has(cli)) {
    return { ok: false, error: `지원하지 않는 CLI 식별자입니다: ${String(cli)}` };
  }
  if (!override || typeof override !== 'object') {
    return { ok: false, error: 'CLI 오버라이드 형식이 올바르지 않습니다.' };
  }

  if (override.executablePath !== undefined) {
    const exe = override.executablePath;
    if (typeof exe !== 'string' || exe.trim() === '') {
      return { ok: false, error: '실행 파일 경로는 비어 있지 않은 문자열이어야 합니다.' };
    }
    const nfkcExe = normalizeNfkc(exe).trim();
    if (CONTROL_CHARS_RE.test(exe) || CONTROL_CHARS_RE.test(nfkcExe) || UNICODE_CONFUSABLE_RE.test(exe)) {
      return { ok: false, error: '실행 파일 경로에 제어문자 또는 유니코드 혼동문자를 포함할 수 없습니다.' };
    }
    if (PATH_TRAVERSAL_RE.test(exe) || PATH_TRAVERSAL_RE.test(nfkcExe)) {
      return { ok: false, error: '실행 파일 경로에 상위 경로 탈출(..)을 포함할 수 없습니다.' };
    }
    if (WINDOWS_UNC_RE.test(nfkcExe) || WINDOWS_DEVICE_RE.test(nfkcExe)) {
      return { ok: false, error: 'UNC/디바이스 네트워크 경로는 허용되지 않습니다.' };
    }
    if (CMD_META_RE.test(nfkcExe)) {
      return { ok: false, error: '실행 파일 경로에 셸 메타문자 또는 따옴표를 포함할 수 없습니다.' };
    }
    const isWinAbs = path.win32.isAbsolute(nfkcExe) && DRIVE_PREFIX_RE.test(nfkcExe);
    const isPosixAbs = nfkcExe.startsWith('/') && path.posix.isAbsolute(nfkcExe);
    if (!isWinAbs && !isPosixAbs) {
      return { ok: false, error: '실행 파일 경로는 절대 경로여야 합니다.' };
    }
    if (isWinAbs && !WINDOWS_EXE_EXT_RE.test(nfkcExe)) {
      return { ok: false, error: 'Windows 실행 파일은 .exe/.cmd/.bat/.ps1 확장자여야 합니다.' };
    }
  }

  if (override.extraArgs !== undefined) {
    if (!Array.isArray(override.extraArgs)) {
      return { ok: false, error: '추가 인자는 문자열 배열이어야 합니다.' };
    }
    for (const arg of override.extraArgs) {
      if (typeof arg !== 'string') {
        return { ok: false, error: '추가 인자에 문자열이 아닌 값이 포함되어 있습니다.' };
      }
      const nfkcArg = normalizeNfkc(arg);
      if (CONTROL_CHARS_RE.test(arg) || CONTROL_CHARS_RE.test(nfkcArg) || UNICODE_CONFUSABLE_RE.test(arg)) {
        return { ok: false, error: '추가 인자에 제어문자 또는 유니코드 혼동문자가 포함되어 있습니다.' };
      }
      if (FORBIDDEN_CONFIG_FLAG_RE.test(nfkcArg.trim())) {
        return { ok: false, error: '보안상 -c/--config 설정 덮어쓰기 인자는 허용되지 않습니다.' };
      }
    }
    try {
      assertNoForbiddenArgs(override.extraArgs);
    } catch (err) {
      const msg = err instanceof AdapterError ? err.message : '금지된 CLI 인자가 포함되어 있습니다.';
      return { ok: false, error: msg };
    }
  }

  return { ok: true };
}

/**
 * 프로젝트별 개발자 모드 예외 허용 여부를 판정한다(비활성·타 프로젝트·체이닝 밀수·워크스페이스 탈출 원천 차단).
 */
export function isAllowedByDevModeException(
  settings: DeveloperModeSettings | null | undefined,
  projectId: string,
  kind: DevModeExceptionKind,
  candidate: string,
  workspaceRoot?: string,
): boolean {
  if (settings?.enabled !== true) return false;
  if (typeof projectId !== 'string' || !projectId.trim()) return false;
  if (typeof candidate !== 'string' || candidate.trim() === '') return false;
  const nfkcCandidate = normalizeNfkc(candidate);
  if (CONTROL_CHARS_RE.test(candidate) || CONTROL_CHARS_RE.test(nfkcCandidate) || UNICODE_CONFUSABLE_RE.test(candidate)) {
    return false;
  }

  const exceptions = settings.policyExceptions ?? [];
  if (exceptions.length === 0) return false;

  if (kind === 'command-prefix') {
    if (SHELL_META_RE.test(candidate) || SHELL_META_RE.test(nfkcCandidate)) return false;
    if (ENV_REF_RE.test(candidate) || ENV_REF_RE.test(nfkcCandidate)) return false;
    if (hasForbiddenCommand(nfkcCandidate)) return false;
    const normCandidate = nfkcCandidate.trim().toLowerCase();
    for (const ex of exceptions) {
      if (ex.projectId !== projectId || ex.kind !== 'command-prefix') continue;
      const check = validateDevModeException({ kind: ex.kind, pattern: ex.pattern });
      if (!check.ok) continue;
      const normPrefix = check.normalizedPattern.toLowerCase();
      if (normCandidate === normPrefix || normCandidate.startsWith(`${normPrefix} `)) {
        const tokens = nfkcCandidate.trim().split(/\s+/);
        try {
          assertNoForbiddenArgs(tokens.slice(1));
        } catch {
          return false;
        }
        return true;
      }
    }
    return false;
  }

  if (WILDCARD_RE.test(nfkcCandidate) || PATH_TRAVERSAL_RE.test(nfkcCandidate)) return false;
  if (isAbsoluteOrDevicePath(nfkcCandidate) || isForbiddenPath(nfkcCandidate)) return false;

  if (typeof workspaceRoot === 'string' && workspaceRoot.trim() !== '') {
    try {
      const resolvedRoot = path.resolve(workspaceRoot);
      const resolvedTarget = path.resolve(resolvedRoot, nfkcCandidate.trim());
      if (!isWithinDirectory(resolvedRoot, resolvedTarget)) return false;
      if (existsSync(resolvedTarget)) {
        const stat = lstatSync(resolvedTarget);
        if (stat.isSymbolicLink()) return false;
        const realRoot = existsSync(resolvedRoot) ? realpathSync(resolvedRoot) : resolvedRoot;
        const realTarget = realpathSync(resolvedTarget);
        if (!isWithinDirectory(realRoot, realTarget)) return false;
      }
    } catch {
      return false;
    }
  }

  const normCandidate = normalizeSlashPath(nfkcCandidate).toLowerCase();
  for (const ex of exceptions) {
    if (ex.projectId !== projectId || ex.kind !== 'path-prefix') continue;
    const check = validateDevModeException({ kind: ex.kind, pattern: ex.pattern });
    if (!check.ok) continue;
    const normPrefix = check.normalizedPattern.toLowerCase();
    if (normCandidate === normPrefix || normCandidate.startsWith(`${normPrefix}/`)) {
      return true;
    }
  }
  return false;
}

/**
 * 안전한 기본값으로 개발자 모드를 초기화한다.
 */
export function resetDevModeDefaults(): DeveloperModeSettings {
  return {
    enabled: false,
    policyExceptions: [],
    cliOverrides: {},
  };
}

/**
 * 사용자 1클릭 승인 요청으로 개발자 모드 예외 규칙 1건을 추가한다.
 */
export function applyDevModeException(
  currentSettings: GlobalAppSettings,
  request: ApplyDevModeExceptionRequest,
  nowIso: string = new Date().toISOString(),
): ApplyDevModeExceptionResult {
  const dev = currentSettings?.developerMode;
  if (dev?.enabled !== true) {
    return {
      ok: false,
      settings: currentSettings,
      exception: null,
      error: '개발자 모드가 꺼져 있어 예외 규칙을 추가할 수 없습니다.',
    };
  }
  if (!request || typeof request !== 'object') {
    return { ok: false, settings: currentSettings, exception: null, error: '요청 형식이 올바르지 않습니다.' };
  }
  if (typeof request.projectId !== 'string' || typeof request.reason !== 'string') {
    return { ok: false, settings: currentSettings, exception: null, error: '프로젝트 ID와 사유는 문자열이어야 합니다.' };
  }

  const projectId = request.projectId.trim();
  const reason = request.reason.trim();
  if (!projectId) {
    return { ok: false, settings: currentSettings, exception: null, error: '프로젝트 ID가 필요합니다.' };
  }
  if (!reason) {
    return { ok: false, settings: currentSettings, exception: null, error: '예외 적용 사유를 입력해 주세요.' };
  }

  const validation = validateDevModeException({ kind: request.kind, pattern: request.pattern });
  if (!validation.ok) {
    return { ok: false, settings: currentSettings, exception: null, error: validation.error };
  }

  const existing = dev.policyExceptions ?? [];
  if (existing.length >= DEV_MODE_MAX_EXCEPTIONS) {
    return {
      ok: false,
      settings: currentSettings,
      exception: null,
      error: `예외 규칙은 최대 ${DEV_MODE_MAX_EXCEPTIONS}건까지만 등록할 수 있습니다.`,
    };
  }

  const dupKey =
    request.kind === 'path-prefix'
      ? normalizeSlashPath(validation.normalizedPattern).toLowerCase()
      : normalizeNfkc(validation.normalizedPattern).trim().toLowerCase();
  const duplicate = existing.some((item) => {
    if (item.projectId !== projectId || item.kind !== request.kind) return false;
    const itemKey =
      item.kind === 'path-prefix'
        ? normalizeSlashPath(item.pattern).toLowerCase()
        : normalizeNfkc(item.pattern).trim().toLowerCase();
    return itemKey === dupKey;
  });
  if (duplicate) {
    return { ok: false, settings: currentSettings, exception: null, error: '이미 동일한 예외 규칙이 등록되어 있습니다.' };
  }

  const exception: DeveloperModePolicyException = {
    id: `dev-ex-${randomUUID()}`,
    projectId,
    kind: request.kind,
    pattern: validation.normalizedPattern,
    reason,
    createdAt: nowIso,
  };

  const nextDev: DeveloperModeSettings = {
    enabled: true,
    policyExceptions: [...existing, exception],
    cliOverrides: dev.cliOverrides ?? {},
  };

  return {
    ok: true,
    settings: { ...currentSettings, developerMode: nextDev },
    exception,
    error: null,
  };
}

function maskSensitiveDiagnosticText(text: string): string {
  const withoutPem = text.replace(MULTILINE_PEM_BLOCK_RE, '[REDACTED_PRIVATE_KEY]');
  let masked = withoutPem;
  const home = homedir();
  if (home) {
    const escapedWin = home.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const escapedSlash = home.replace(/\\/g, '/').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    masked = masked.replace(new RegExp(escapedWin, 'gi'), '<USER_HOME>');
    masked = masked.replace(new RegExp(escapedSlash, 'gi'), '<USER_HOME>');
  }
  masked = masked
    .replace(USER_HOME_WIN_RE, (m) => (m.endsWith('\\') ? '<USER_HOME>/' : '<USER_HOME>'))
    .replace(USER_HOME_WIN_SLASH_RE, (m) => (m.endsWith('/') ? '<USER_HOME>/' : '<USER_HOME>'))
    .replace(USER_HOME_POSIX_RE, (m) => (m.endsWith('/') ? '<USER_HOME>/' : '<USER_HOME>'));
  return redactSecrets(masked);
}

function clampLine(line: string, maxLen = DEV_MODE_DIAGNOSTICS_MAX_LINE_LEN): string {
  const clean = line.replace(CONTROL_CHARS_RE, ' ');
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 3)}...` : clean;
}

function readTailBytesSafe(filePath: string, maxBytes: number): string | null {
  let fd: number | null = null;
  try {
    const st = lstatSync(filePath);
    if (!st.isFile() || st.isSymbolicLink() || st.size <= 0) return null;
    const readLen = Math.min(st.size, maxBytes);
    const offset = st.size - readLen;
    fd = openSync(filePath, 'r');
    const buf = Buffer.allocUnsafe(readLen);
    let totalRead = 0;
    while (totalRead < readLen) {
      const n = readSync(fd, buf, totalRead, readLen - totalRead, offset + totalRead);
      if (n === 0) break;
      totalRead += n;
    }
    return buf.subarray(0, totalRead).toString('utf8');
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        /* ignore */
      }
    }
  }
}

function readMaskedTailLines(filePath: string | null | undefined, maxLines = DEV_MODE_DIAGNOSTICS_TAIL_LINES): string[] {
  if (typeof filePath !== 'string' || filePath.trim() === '') return [];
  const tail = readTailBytesSafe(filePath, DEV_MODE_DIAGNOSTICS_MAX_READ_BYTES);
  if (tail === null) return [];
  const sanitized = maskSensitiveDiagnosticText(tail);
  const rawLines = sanitized
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.trim().length > 0);
  const selected = rawLines.slice(-maxLines).map((line) => clampLine(line));

  const bounded: string[] = [];
  let totalLen = 0;
  for (const line of selected) {
    if (totalLen + line.length > DEV_MODE_DIAGNOSTICS_MAX_TOTAL_LEN) break;
    bounded.push(line);
    totalLen += line.length;
  }
  return bounded;
}

/**
 * 실시간 진단 스냅샷을 구성한다. 로그 파일은 끝 최대 64 KiB만 읽어 멀티라인 PEM/사용자 경로/비밀을 전량 마스킹한다.
 */
export function buildDevModeDiagnostics(input: BuildDevModeDiagnosticsInput): DeveloperModeDiagnosticsPayload {
  return {
    enabled: Boolean(input.enabled),
    immutableCoreLocked: true,
    activePreviewViews: Math.max(0, Math.floor(input.activePreviewViews)),
    policyExceptionCount: Math.max(0, Math.floor(input.policyExceptionCount)),
    cliOverrideCount: Math.max(0, Math.floor(input.cliOverrideCount)),
    recentErrors: readMaskedTailLines(input.errorLogPath),
    recentAudits: readMaskedTailLines(input.auditLogPath),
    capturedAt: input.nowIso ?? new Date().toISOString(),
  };
}

/**
 * Head 응답에서 `<!-- DEV-EXCEPTION-PROPOSAL: {...} -->` 마커를 안전 파싱한다.
 * 입력 64 KiB·최대 8건 상한, 중첩 마커 거부, 불변 안전 코어 검증 통과 항목만 반환한다.
 */
export function parseDevExceptionProposals(text: string): DevExceptionProposal[] {
  if (typeof text !== 'string' || !text.includes('DEV-EXCEPTION-PROPOSAL:')) return [];
  if (Buffer.byteLength(text, 'utf8') > DEV_MODE_MAX_PROPOSAL_INPUT_BYTES) return [];

  const results: DevExceptionProposal[] = [];
  PROPOSAL_MARKER_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = PROPOSAL_MARKER_RE.exec(text)) !== null) {
    if (results.length >= DEV_MODE_MAX_PROPOSALS) break;
    const rawJson = match[1];
    if (!rawJson) continue;
    if (rawJson.includes('DEV-EXCEPTION-PROPOSAL:') || rawJson.includes('<!--') || rawJson.includes('-->')) {
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
    const record = parsed as Record<string, unknown>;
    const projectId = typeof record.projectId === 'string' ? record.projectId.trim() : '';
    const kind = typeof record.kind === 'string' ? record.kind : '';
    const pattern = typeof record.pattern === 'string' ? record.pattern : '';
    const reason = typeof record.reason === 'string' ? record.reason.trim() : '';
    if (!projectId || projectId.length > 128 || !reason || reason.length > 400) continue;

    const validation = validateDevModeException({ kind, pattern });
    if (!validation.ok) continue;

    results.push({
      projectId,
      kind: kind as DevModeExceptionKind,
      pattern: validation.normalizedPattern,
      reason,
    });
  }

  return results;
}

/**
 * 개발자 모드 진단 요청용 Head 프롬프트를 생성한다.
 */
export function buildDevModeDiagnosePrompt(ctx: DevModeDiagnosePromptContext): string {
  const rawLabel =
    typeof ctx.projectName === 'string' && ctx.projectName.trim() !== ''
      ? ctx.projectName
      : typeof ctx.projectId === 'string' && ctx.projectId.trim() !== ''
        ? ctx.projectId
        : '미지정';
  const safeLabel = clampLine(maskSensitiveDiagnosticText(rawLabel), 120);

  const lines = [
    '[개발자 모드 안전 진단 요청]',
    `- 프로젝트: ${safeLabel}`,
    `- 활성 프리뷰 뷰 수: ${Math.max(0, Math.floor(ctx.activePreviewViews))}`,
  ];
  if (ctx.recentErrors && ctx.recentErrors.length > 0) {
    lines.push('- 최근 오류(마스킹됨):');
    for (const err of ctx.recentErrors.slice(-5)) {
      if (typeof err !== 'string') continue;
      lines.push(`  - ${clampLine(maskSensitiveDiagnosticText(err))}`);
    }
  }
  if (typeof ctx.note === 'string' && ctx.note.trim() !== '') {
    lines.push(`- 참고 메모: ${clampLine(maskSensitiveDiagnosticText(ctx.note.trim()), 400)}`);
  }
  lines.push(
    '- 안전 규칙: Electron 샌드박스·CSP·비밀키·치명 명령·계약은 우회할 수 없습니다.',
    '- 안전한 프로젝트별 예외가 필요하면 아래 형식으로만 제안하세요(사용자 1클릭 승인 후 적용됩니다):',
    '<!-- DEV-EXCEPTION-PROPOSAL: {"projectId":"<id>","kind":"command-prefix","pattern":"<안전한 접두>","reason":"<사유>"} -->',
  );
  return lines.join('\n');
}
