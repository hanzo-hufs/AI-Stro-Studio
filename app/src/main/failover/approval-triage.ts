import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DeveloperModeSettings } from '../../../contracts/ipc-channels';
import { isAllowedByDevModeException } from '../dev-mode';
import { CHAT_LIMITS, type ApprovalRequestedEvent } from '../../../contracts/protocol-engine';
import { isSimplePowerShellReview } from '../protocol/core/gate-patterns';
import { decideFullAccessApproval } from './full-access-guard';
import { HARD_BLOCKED_REASONS, evaluateCustomPermissionApproval, type CustomPermissionGrant, type CustomPermissionProfile } from './custom-permission';
import { commandHasHighRiskGate, evaluateProactiveApproval, INVISIBLE_CHARACTERS, isLocalReadOnlyGit, isLocalReadOnlyGitLoose, isProtectedMetaPath, policyCommandText } from './proactive-policy';
import { inspectWebRequest, isReadOnlyLocalTool, isWebLookupTool } from './web-lookup-guard';

// G-08(삭제·강제·배포·결제·비밀값 키워드)은 아래 `triageApproval`에서 정책 판정과 함께 따로 다룬다(로컬 사유로 설명될 때만 연다).
const LOCKED_GATES = new Set(['G-05', 'G-06', 'G-09', 'G-10', 'G-18', 'G-19']);

/** DEC-90: 온라인 영향이 없는 로컬 사유. 이 사유만 있으면 사용자 확인 없이 자동 허용하고 감사에 사유를 남긴다. */
// TASK-091 (DEC-93): 치명 4종(A 외부 업로드 `network-upload`, B 디스크 파괴 `destructive-or-deploy`, C 통째 삭제 `dangerous-delete-target`,
// D 부팅·보안·권한 설정 `critical-system-setting`)은 이 목록에 넣지 않는다 → 항상 사용자 카드(allow-once만).
const LOCAL_ONLY_REASONS: ReadonlySet<string> = new Set([
  'external-write', 'external-delete', 'external-path', 'sensitive-config-edit',
  'system-setting-change', 'critical-gate:G-08',
]);

export { HARD_BLOCKED_REASONS } from './custom-permission';

/** 사유 목록에 하드 치명 사유가 하나라도 있는가. 빈 목록은 false(사유가 없다는 뜻이지 안전하다는 보증이 아니다 — 호출부가 따로 판정한다). */
export function isHardBlockedReasons(reasons: readonly string[]): boolean {
  return reasons.some(reason => HARD_BLOCKED_REASONS.has(reason));
}

/**
 * TASK-379 (SEC-101): 코드 블록 `▶ 실행`의 2차 위험 확인 대상.
 * 전역 `HARD_BLOCKED_REASONS`에는 넣지 않는다 — proactive 자동 허용·2단계 위임 경로는 그대로 두고,
 * 사용자가 버튼을 누른 셸 실행에만 확인 팝업을 요구한다.
 */
export const CODE_BLOCK_CONFIRM_REASONS: ReadonlySet<string> = new Set([
  'obfuscated-command',
  'system-setting-change',
  'git-unrecognized-option',
  'external-write',
  'critical-gate:G-08',
]);

export function isCodeBlockHardBlockedReasons(reasons: readonly string[]): boolean {
  return isHardBlockedReasons(reasons) || reasons.some((reason) => CODE_BLOCK_CONFIRM_REASONS.has(reason));
}

/**
 * TASK-274: 분류가 불확실할 뿐 위험이 확인되지 않은 사유. 하드 치명 사유 없이 이 사유만 남은 로컬 읽기 명령은 사용자 카드 대신 `delegate`(Head·2단계 안전 분류기 검토)로 보낸다.
 * `obfuscated-command`(실제 실행 난독화)는 여기에 넣지 않는다 — 인코딩·평가·디코드 실행은 위임 없이 항상 사용자 카드다.
 * TASK-313: `ambiguous-shell-script`는 비위험 모호 로컬 스크립트(허용 목록 밖 `node -e`·PS `$var`/정규식 오탐)만 담는다.
 */
const UNCERTAIN_REASONS: ReadonlySet<string> = new Set([
  'non-lock-review', 'unclassified-review', 'unverified-command', 'shell-subcommand', 'git-unrecognized-option',
  'ambiguous-shell-script',
]);

export const APPROVAL_TRIAGE_REASONS = [
  ...[...LOCKED_GATES].map(gate => `critical-gate:${gate}`), 'critical-gate:G-08',
  'stopped', 'mode-not-proactive', 'head-session', 'head-self-check', 'workspace-unavailable', 'permission-change', 'user-question', 'unknown-kind',
  'allow-once-unavailable', 'invisible-character', 'external-path', 'sensitive-config-edit', 'destructive-or-deploy',
  'dangerous-delete-target', 'safety-bypass', 'target-swap', 'review-or-permission', 'git-history-or-remote', 'network-upload',
  'system-setting-change', 'secret-file', 'obfuscated-command', 'ambiguous-shell-script', 'oversize-command', 'external-write', 'external-service-write',
  'external-delete', 'non-lock-review', 'unclassified-review', 'policy-error',
  'critical-system-setting', 'git-unrecognized-option',
  // TASK-249 (DEC-413): 원격 `git push`는 사용자 전용. LOCAL_ONLY·DELEGABLE에 넣지 않는다.
  'git-remote-push',
  'shell-subcommand', 'unverified-command',
  // TASK-108: 웹 조회 보호(요청 유출 모양 · 웹 결과가 들어온 턴의 위험 행동).
  'web-request-sensitive', 'web-content-tainted',
  // TASK-304: 보호 메타 경로 쓰기. HARD_BLOCKED와 같은 문자열.
  'protected-meta-path',
  // TASK-747 (SEC-CL11): Body 세션의 허브 지시서·현황판·루트 규칙 파일 쓰기 차단.
  'body-hub-write',
  // TASK-319 (DEC-478): `full-access` 모드의 자동 허용 사유.
  'full-access',
  'custom-permission-allowed', 'custom-permission-confirm',
];

export type ApprovalPolicy = typeof evaluateProactiveApproval;

export interface ApprovalTriage {
  readonly route: 'auto' | 'delegate' | 'user';
  readonly reasons: readonly string[];
}

export interface ApprovalTriageInput {
  readonly devMode?: DeveloperModeSettings | null | undefined;
  readonly projectId?: string;
  readonly permissionMode: string;
  readonly customProfile?: CustomPermissionProfile;
  readonly event: ApprovalRequestedEvent;
  readonly workspaceRoot: string | null;
  /** Head는 확인 가능한 로컬 읽기 요청에 한해 2차 검진을 수행한다. */
  readonly isHeadSession?: boolean;
  /**
   * TASK-292 (DEC-469): Head 세션의 비하드·비오염 애매 로컬 명령을 2단계 안전 분류기(`delegate`)로 보낸다.
   * 생략·false면 기존처럼 Head의 `delegate`는 사용자 카드다. 하드 치명 6종·웹 오염·E-STOP·비-proactive는 이 플래그와 무관하게 차단한다.
   */
  readonly allowHeadClassifier?: boolean;
  readonly stopped?: boolean;
  /**
   * TASK-319 (DEC-478): E-STOP 활성. `stopped`와 같은 뜻이며 둘 중 하나라도 true면 `stopped` 사용자 카드다.
   */
  readonly estopActive?: boolean;
  /**
   * TASK-319 (DEC-478) · TASK-340 (DEC-497): 자리비움 활성.
   * `full-access`에서는 자리비움이 켜져 있거나 생략되어도 모드를 강등하지 않는다. E-STOP·사용자 클릭 경계만 차단한다.
   */
  readonly awayActive?: boolean;
  readonly policy?: ApprovalPolicy;
  /**
   * TASK-108: 승인을 요청한 세션의 AI. 웹 조회 도구 이름을 공급자별로 가리고(생략하면 Claude·Codex 이름만 인정),
   * TASK-108-R1: 오염 턴의 로컬 읽기 도구 면제를 Claude(또는 생략)에게만 준다(다른 공급자의 도구 이름은 사람이 읽는 제목일 수 있다).
   */
  readonly cli?: string | null;
  /**
   * TASK-108: 이 승인이 속한 턴에 웹 도구 결과가 들어왔다(오염 턴). true이면 자동·위임으로 갈 승인이 사용자 카드(`web-content-tainted`)가 된다.
   * 웹 조회 도구 자체는 영향이 없다. 로컬 읽기·검색(`Read`·`Grep`·`Glob`·`LS`·`NotebookRead`)은 작업 폴더 안의 비밀이 아닌 경로일 때만 자동 유지된다(TASK-108-R1 REQ-4: 링크를 푼 실제 경로·비밀 파일 이름·글로브 갈래까지 본다). 생략·false면 기존 동작과 같다.
   * TASK-108-R1: 정확히 `git status`·`git status --short`(일반 명령, 작업 폴더의 git 실행 설정이 없을 때)만 오염 턴에서도 자동 유지한다.
   */
  readonly webTainted?: boolean;
  /** TASK-108-R1: 오염 턴 판정이 파일 시스템을 읽는 방법(시험 주입용). 생략하면 실제 파일 시스템. */
  readonly fileSystem?: TriageFileSystem;
}

// ── TASK-108-R1: 오염 턴의 파일 시스템 조회(동기·읽기 전용) ─────────────────────────

export interface TriageFileSystem {
  /** 파일 내용(UTF-8). 없으면 null. 상한을 넘는 크기·그 밖의 읽기 오류는 예외(호출부가 카드로 처리한다). */
  readonly readText: (file: string, maxBytes: number) => string | null;
  /** 링크·정션을 푼 실제 경로. 없으면 null. */
  readonly realpath: (file: string) => string | null;
  /** 링크가 아닌 실제 폴더인가(`lstat`). 없으면 false. */
  readonly isRealDirectory: (file: string) => boolean;
  /** 사용자 홈 폴더(전역 git 설정 위치). 알 수 없으면 null. */
  readonly homeDir: () => string | null;
}

/** 존재하지 않음으로 보는 오류: 경로가 없거나(ENOENT), 중간이 파일이거나(ENOTDIR), 글로브 글자처럼 경로로 쓸 수 없는 이름(EINVAL). */
const MISSING_CODES: ReadonlySet<string> = new Set(['ENOENT', 'ENOTDIR', 'EINVAL', 'ENAMETOOLONG']);
const isMissing = (error: unknown): boolean => typeof error === 'object' && error !== null && MISSING_CODES.has((error as { code?: string }).code ?? '');

/** 승인 한 건의 판정이 쓸 수 있는 파일 시스템 호출의 총량(경로·갈래가 많은 병적 입력이 메인 스레드를 오래 잡지 않게). 넘으면 예외 → 각 호출부가 카드로 바꾼다. */
const MAX_FILE_SYSTEM_CALLS = 512;

function withCallBudget(files: TriageFileSystem, maxCalls: number): TriageFileSystem {
  let calls = 0;
  const spend = (): void => { calls += 1; if (calls > maxCalls) throw new Error('file-system-call-budget-exceeded'); };
  return {
    readText: (file, maxBytes) => { spend(); return files.readText(file, maxBytes); },
    realpath: (file) => { spend(); return files.realpath(file); },
    isRealDirectory: (file) => { spend(); return files.isRealDirectory(file); },
    homeDir: () => files.homeDir(),
  };
}

export const defaultTriageFileSystem: TriageFileSystem = {
  readText(file, maxBytes) {
    // 열기 전에 일반 파일인지 본다(POSIX에서 FIFO를 열면 메인 스레드가 멈춘다).
    try { if (!fs.statSync(file).isFile()) throw new Error('not-a-regular-file'); } catch (error) { if (isMissing(error)) return null; throw error; }
    let fd: number;
    try { fd = fs.openSync(file, 'r'); } catch (error) { if (isMissing(error)) return null; throw error; }
    try {
      if (fs.fstatSync(fd).size > maxBytes) throw new Error('file-too-large');
      return fs.readFileSync(fd, 'utf8');
    } finally { fs.closeSync(fd); }
  },
  realpath(file) {
    try { return fs.realpathSync.native(file); } catch (error) { if (isMissing(error)) return null; throw error; }
  },
  isRealDirectory(file) {
    try { return fs.lstatSync(file).isDirectory(); } catch (error) { if (isMissing(error)) return false; throw error; }
  },
  homeDir() { return os.homedir() || null; },
};

// ── 오염 턴의 `git status` ───────────────────────────────────────────────────────────
// 허용은 **입력 전체가 정확히 두 문자열 중 하나**일 때만이다(앞부분 일치·정규화 없음: 공백·대소문자·따옴표·환경 변수 접두·연결·치환이 하나라도 있으면 카드).
// `git status`는 저장소 설정이 가리키는 외부 프로그램(`core.fsmonitor`, 사용자 필터)을 실행할 수 있어, 작업 폴더의 `.git/config`가 알려진 안전한 모양일 때만 허용한다.
// 설정 확인은 승인 한 건마다 동기로 작은 파일(64KB 이하) 몇 개를 읽는다(캐시하지 않음: 오래된 캐시가 새로 쓴 설정을 놓치지 않게 하고, 승인 빈도가 낮아 비용이 무시할 만하다).
const PLAIN_STATUS_COMMANDS: ReadonlySet<string> = new Set(['git status', 'git status --short']);
/** 윈도 cmd는 현재 폴더의 실행 파일을 먼저 찾는다(PATHEXT의 모든 확장자): 작업 폴더에 이 이름이 있으면 그 파일이 `git`을 가로챌 수 있다. */
const GIT_SHADOW_NAMES: readonly string[] = ['git', ...['exe', 'cmd', 'bat', 'com', 'ps1', 'vbs', 'vbe', 'js', 'jse', 'wsf', 'wsh', 'msc', 'py', 'pyw', 'lnk'].map((extension) => `git.${extension}`)];
/**
 * `.git` 안에서 `git status`가 설정·훅을 따로 읽게 만드는 파일: 설정을 다른 폴더에서 읽는 `commondir`, 작업 트리별 설정 `config.worktree`,
 * 색인을 다시 쓸 때 실행되는 훅 `post-index-change`(`git status`는 색인 통계가 낡으면 색인을 다시 쓴다).
 */
const GIT_DIR_REDIRECTS: readonly string[] = ['commondir', 'config.worktree', 'modules', path.join('hooks', 'post-index-change'), path.join('hooks', 'post-index-change.exe')];
/** 작업 폴더 루트의 `.gitmodules`: 하위 모듈이 있으면 `git status`가 모듈 안에서 따로 실행되어 그쪽 설정은 읽지 못한다. */
const GIT_ROOT_BLOCKERS: readonly string[] = [...GIT_SHADOW_NAMES, '.gitmodules'];
const MAX_GIT_CONFIG_BYTES = 64 * 1024;

interface RepoSection { readonly subsection: boolean; readonly keys: ReadonlySet<string> }
const keySet = (...keys: string[]): ReadonlySet<string> => new Set(keys);
/** 저장소 설정에서 허용하는 구역·키(허용 목록). 목록에 없는 구역·키가 하나라도 있으면 카드. */
const REPO_CONFIG_ALLOWED: Readonly<Record<string, RepoSection>> = {
  core: { subsection: false, keys: keySet('repositoryformatversion', 'filemode', 'bare', 'logallrefupdates', 'ignorecase', 'precomposeunicode', 'symlinks', 'autocrlf', 'safecrlf', 'eol', 'longpaths', 'ignorestat', 'sparsecheckout') },
  remote: { subsection: true, keys: keySet('url', 'pushurl', 'fetch', 'tagopt', 'prune') },
  branch: { subsection: true, keys: keySet('remote', 'merge', 'rebase', 'description', 'pushremote', 'vscode-merge-base') },
  user: { subsection: false, keys: keySet('name', 'email', 'signingkey') },
  pull: { subsection: false, keys: keySet('rebase', 'ff') },
  push: { subsection: false, keys: keySet('default', 'autosetupremote') },
  fetch: { subsection: false, keys: keySet('prune') },
  init: { subsection: false, keys: keySet('defaultbranch') },
};

interface ConfigEntry { readonly section: string; readonly subsection: string | null; readonly key: string; readonly value: string }
/** `bad`: 읽을 수 없는 줄이 있다(값 이어짐 줄 등 정상 설정에도 생길 수 있다). `overflow`: 한 줄에 머리줄이 8개를 넘어 읽다 멈췄다(정상 설정에는 없다). */
interface ConfigScan { readonly entries: readonly ConfigEntry[]; readonly bad: boolean; readonly overflow: boolean }

// `.` 대신 `[^\r\n]`: `.`은 U+2028·2029에서 멈춰 줄이 "읽을 수 없음"으로 빠지지만 git은 그 글자를 값의 일부로 본다.
const CONFIG_HEADER = /^\[([A-Za-z0-9.-]+)(?:[ \t]+"((?:[^"\\\r\n]|\\.)*)")?\][ \t]*([^\r\n]*)$/;
const CONFIG_KEY = /^([A-Za-z][A-Za-z0-9-]*)[ \t]*(?:=([^\r\n]*))?$/;
/** 머리줄을 읽을 수 없을 때 뒤따르는 키를 붙이는 가짜 구역 이름(허용 목록에 없고 전역 검사가 의심 구역으로 본다). */
const UNKNOWN_SECTION = '?';

/**
 * git 설정 글자를 구역·키 목록으로 푼다. 구역 머리줄 뒤의 같은 줄 키(`[core] fsmonitor = x`)도 키로 센다.
 * 줄 잇기(`\`로 끝나는 줄)는 이어 붙이지 않고 **다음 줄도 독립 줄로** 읽는다: 값으로 가려진 키를 놓치지 않는 쪽(더 많이 보는 쪽)이다.
 * 읽을 수 없는 줄이 있으면 `bad`, 제어 문자(NUL·홀로 CR)가 있으면 null.
 */
function scanGitConfig(text: string): ConfigScan | null {
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]|\r(?!\n)/.test(text)) return null;
  const entries: ConfigEntry[] = [];
  let bad = false;
  let overflow = false;
  let section: string | null = null;
  let subsection: string | null = null;
  const addKey = (line: string): void => {
    const match = CONFIG_KEY.exec(line);
    if (match === null) { bad = true; return; }
    if (section === null) bad = true; // 구역 밖 키: 읽을 수 없는 줄이지만 전역 검사가 놓치지 않게 키는 남긴다.
    entries.push({ section: section ?? UNKNOWN_SECTION, subsection, key: match[1]!.toLowerCase(), value: (match[2] ?? '').trim() });
  };
  for (const raw of text.split('\n')) {
    let line = raw.trim();
    // 한 줄에 머리줄이 여러 개(`[x][core]fsmonitor=1`)여도 git은 받아들인다: 머리줄을 계속 벗기고 마지막 남은 글자를 키로 읽는다.
    // 머리줄은 줄마다 최대 8개까지만 벗긴다(그 이상은 읽을 수 없음으로 처리해 긴 `[a][a]…` 줄에서 시간이 길어지지 않게 한다).
    for (let stripped = 0; line.startsWith('['); stripped += 1) {
      const header = stripped >= 8 ? null : CONFIG_HEADER.exec(line);
      if (header === null) { bad = true; overflow ||= stripped >= 8; section = UNKNOWN_SECTION; subsection = null; line = ''; break; }
      section = header[1]!.toLowerCase();
      subsection = header[2] ?? null;
      line = (header[3] ?? '').trim();
    }
    if (line === '' || line.startsWith('#') || line.startsWith(';')) continue;
    addKey(line);
  }
  return { entries, bad, overflow };
}

/** 저장소 설정: 허용 목록의 구역·키만 있고 줄 잇기가 없을 때만 true. */
function repoConfigIsPlain(text: string): boolean {
  const scan = scanGitConfig(text);
  if (scan === null || scan.bad || /\\[ \t]*$/m.test(text)) return false;
  return scan.entries.every((entry) => {
    const allowed = Object.hasOwn(REPO_CONFIG_ALLOWED, entry.section) ? REPO_CONFIG_ALLOWED[entry.section]! : null;
    return allowed !== null && allowed.subsection === (entry.subsection !== null) && allowed.keys.has(entry.key);
  });
}

/** git-lfs가 설치할 때 쓰는 표준 필터 명령(셸 메타 글자 없음). */
const LFS_FILTER_COMMAND = /^"?git[- ]lfs (?:clean|smudge|filter-process)(?: [-\w.%/ ]*)?"?$/;

const MAX_INCLUDE_DEPTH = 3;

/** `include.path` 값을 파일 경로로 바꾼다(`~/…`는 홈 기준, 상대 경로는 포함한 설정 파일 폴더 기준). 풀 수 없으면 null. */
function includeTarget(rawValue: string, baseDir: string, home: string | null): string | null {
  let value = rawValue.trim();
  // 값 뒤의 `# 주석`·`; 주석`은 git이 버린다(따옴표로 감싼 값은 닫는 따옴표까지가 값).
  if (value.startsWith('"')) { const close = value.indexOf('"', 1); if (close > 0) value = value.slice(1, close); } else { const comment = /[#;]/.exec(value); if (comment !== null) value = value.slice(0, comment.index); }
  value = value.trim();
  if (value === '' || /\u0000/.test(value) || (value.startsWith('~') && !/^~[\\/]/.test(value))) return null;
  if (value.startsWith('~')) return home === null ? null : path.join(home, value.slice(2));
  return path.resolve(baseDir, value);
}

/**
 * 전역 설정: 파일 감시 프로그램(`fsmonitor`)·전역 훅 폴더(`core.hooksPath`: 상대 값은 작업 폴더 기준)·사용자 정의 필터만 막는다
 * (별칭·자격 증명 등 일반 설정은 `git status`가 실행하지 않는다). `include`·`includeIf`는 조건과 상관없이 대상 파일을 읽어 같은 검사를 한다(3단계까지).
 */
function globalConfigIsPlain(text: string, baseDir: string, home: string | null, files: TriageFileSystem, depth = 0): boolean {
  const scan = scanGitConfig(text);
  if (scan === null || scan.overflow) return false;
  for (const entry of scan.entries) {
    const [section] = entry.section.split('.');
    if (entry.key === 'fsmonitor') return false; // 구역이 무엇이든(읽을 수 없는 머리줄 뒤 포함) 파일 감시 프로그램 키는 카드
    if ((section === 'core' || section === UNKNOWN_SECTION) && entry.key === 'hookspath') return false;
    if ((section === 'filter' || section === UNKNOWN_SECTION) && ['clean', 'smudge', 'process'].includes(entry.key) && !LFS_FILTER_COMMAND.test(entry.value)) return false;
    if ((section === 'include' || section === 'includeif') && entry.key === 'path') {
      const target = depth >= MAX_INCLUDE_DEPTH ? null : includeTarget(entry.value, baseDir, home);
      if (target === null) return false;
      const included = files.readText(target, MAX_GIT_CONFIG_BYTES); // 읽기 오류는 예외 → 카드
      if (included !== null && !globalConfigIsPlain(included, path.dirname(target), home, files, depth + 1)) return false;
    }
  }
  return true;
}

function globalConfigFiles(home: string | null): readonly string[] {
  const xdg = process.env['XDG_CONFIG_HOME'];
  return [
    ...(home === null ? [] : [path.join(home, '.gitconfig'), path.join(home, '.config', 'git', 'config')]),
    ...(typeof xdg === 'string' && xdg !== '' ? [path.join(xdg, 'git', 'config')] : []),
  ];
}

function plainGitStatusIsSafe(workspaceRoot: string, files: TriageFileSystem): boolean {
  const rootReal = files.realpath(workspaceRoot);
  if (rootReal === null) return false;
  for (const name of GIT_ROOT_BLOCKERS) if (files.realpath(path.join(rootReal, name)) !== null) return false;
  const gitDir = path.join(rootReal, '.git');
  if (!files.isRealDirectory(gitDir)) return false;
  for (const name of GIT_DIR_REDIRECTS) if (files.realpath(path.join(gitDir, name)) !== null) return false;
  const configFile = path.join(gitDir, 'config');
  const configReal = files.realpath(configFile);
  if (configReal === null || escapesRoot(gitDir, configReal)) return false;
  const config = files.readText(configFile, MAX_GIT_CONFIG_BYTES);
  if (config === null || !repoConfigIsPlain(config)) return false;
  const home = files.homeDir();
  for (const file of globalConfigFiles(home)) {
    const text = files.readText(file, MAX_GIT_CONFIG_BYTES);
    if (text !== null && !globalConfigIsPlain(text, path.dirname(file), home, files)) return false;
  }
  return true;
}

/** 입력이 정확히 `git status` 또는 `git status --short`인 일반 명령인가. */
function isPlainGitStatus(event: ApprovalRequestedEvent): boolean {
  return event.kind === 'command' && event.changes.length === 0 && PLAIN_STATUS_COMMANDS.has(event.detail);
}

/** TASK-319 (DEC-478) · TASK-340 (DEC-497): `full-access` 한 건 판정. 자리비움은 강등하지 않는다. */
function triageFullAccess(input: ApprovalTriageInput): ApprovalTriage {
  const user = (reason: string): ApprovalTriage => ({ route: 'user', reasons: [reason] });
  const estopActive = input.stopped === true || input.estopActive === true;
  if (estopActive) return user('stopped');
  const { kind, allowed } = input.event;
  const boundary = kind === 'permissions' ? 'permission-change'
    : kind === 'question' ? 'user-question'
      : kind !== 'command' && kind !== 'file-change' && kind !== 'tool' ? 'unknown-kind'
        : !allowed.includes('allow-once') ? 'allow-once-unavailable' : null;
  const decision = decideFullAccessApproval({
    estopActive, awayActive: input.awayActive === true, isUserClickBoundary: boundary !== null,
  });
  return decision.allow ? { route: 'auto', reasons: ['full-access'] } : user(boundary ?? 'policy-error');
}

export function triageApproval(input: ApprovalTriageInput): ApprovalTriage {
  if (input.customProfile !== undefined) return triageBase({
    ...input, stopped: input.stopped === true || input.estopActive === true, permissionMode: 'proactive',
  });
  if (input.permissionMode === 'full-access') return triageFullAccess(input);
  if (input.estopActive === true && input.stopped !== true) return triageApproval({ ...input, stopped: true });
  const base = triageBase(input);
  if (input.webTainted === true && base.route === 'delegate') return { route: 'user', reasons: ['web-content-tainted'] };
  const headReviewed = input.isHeadSession === true && input.permissionMode === 'proactive'
    && base.route !== 'auto' && isHeadSelfCheckSafe(input, base)
    ? { route: 'auto' as const, reasons: ['head-self-check', ...base.reasons] }
    : input.isHeadSession === true && base.route === 'delegate' && input.allowHeadClassifier !== true
      ? { ...base, route: 'user' as const } : base;
  if (input.webTainted !== true || headReviewed.route === 'user') return headReviewed;
  try {
    const { event } = input;
    const files = withCallBudget(input.fileSystem ?? defaultTriageFileSystem, MAX_FILE_SYSTEM_CALLS);
    if (event.kind === 'tool' && isWebLookupTool({ cli: input.cli ?? null, toolName: event.toolName })) return base;
    // TASK-108-R1(DEC-117): 정확히 `git status`·`git status --short`만 자동 유지. 설정을 읽지 못하거나 안전하지 않으면 카드.
    if (isPlainGitStatus(event) && input.workspaceRoot !== null && base.route === 'auto' && base.reasons.length === 0) {
      try { if (plainGitStatusIsSafe(input.workspaceRoot, files)) return base; } catch { /* 읽기 실패는 카드(안전 쪽) */ }
      return { route: 'user', reasons: ['web-content-tainted'] };
    }
    // 로컬 읽기·검색은 자동 유지. 단 비밀 파일이나 작업 폴더 밖을 읽는 경우는 오염 턴에서 카드(읽은 내용을 웹 요청으로 내보내는 연쇄를 끊는다).
    // 기존 정책은 Read·Grep류에 `external-path`를 붙이지 않으므로(쓰기·편집 이름에만) 작업 폴더 밖 판정은 입력란의 경로로 직접 한다.
    // 읽기 도구 이름(`Read`·`Grep`…)은 Claude의 이름이다: 다른 공급자는 도구 이름이 사람이 읽는 제목일 수 있어(예: MCP 도구 제목 `Grep`) 면제하지 않는다. `cli`를 모르면(생략) 이름만 본다.
    const claudeReadTool = (input.cli === undefined || input.cli === null || input.cli === 'claude') && isReadOnlyLocalTool(event.toolName);
    if (event.kind === 'tool' && claudeReadTool && input.workspaceRoot !== null
      && !base.reasons.includes('secret-file') && !readsOutsideWorkspace(event, input.workspaceRoot, files)
      && !readsHiddenSecret(input, event, input.workspaceRoot, files)) return base;
    return { route: 'user', reasons: ['web-content-tainted'] };
  } catch {
    return { route: 'user', reasons: ['policy-error'] };
  }
}

/** 분류가 불확실하더라도 동작과 로컬 경계를 독립적으로 확인할 수 있는 읽기만 허용한다. */
function isHeadSelfCheckSafe(input: ApprovalTriageInput, base: ApprovalTriage): boolean {
  const { workspaceRoot, event } = input;
  if (input.stopped || input.webTainted || workspaceRoot === null || event.changes.length > 0
      || base.reasons.length === 0
      || !base.reasons.every(reason => reason === 'non-lock-review' || reason === 'unclassified-review')) return false;
  try {
    const files = withCallBudget(input.fileSystem ?? defaultTriageFileSystem, MAX_FILE_SYSTEM_CALLS);
    if (isPlainGitStatus(event)) return plainGitStatusIsSafe(workspaceRoot, files);
    if (event.kind !== 'tool' || input.cli !== 'claude' || !isReadOnlyLocalTool(event.toolName)) return false;
    const targets = readTargets(event);
    return targets !== null && targets.length > 0
      && targets.every(target => !target.glob && target.value.trim().length > 0)
      && !readsOutsideWorkspace(event, workspaceRoot, files)
      && !readsHiddenSecret(input, event, workspaceRoot, files);
  } catch {
    return false;
  }
}

// ── 오염 턴 읽기 도구의 경로 판정(TASK-108-R1 REQ-4) ──────────────────────────────────
const MAX_JSON_DEPTH = 8;
/** 한 번에 판정하는 경로 수와 존재하지 않는 경로에서 부모로 올라가는 횟수의 상한(병적 입력에서 동기 파일 조회가 길어지지 않게). 넘으면 카드. */
const MAX_READ_TARGETS = 64;
const MAX_CLIMB_STEPS = 64;
/** 표현식 안의 `..`를 링크 검사하는 최대 횟수와 JSON 배열 값 하나가 펼치는 항목 수의 상한. 넘으면 카드. */
const MAX_DOTDOT_CHECKS = 16;
const MAX_INLINE_ITEMS = 16;
const READ_TARGET_LINE = /^[ \t]*["']?([A-Za-z_][A-Za-z0-9_]*)["']?[ \t]*:[ \t]*([^\r\n]*)$/gim;
/** 경로로 읽는 입력란 이름(소문자). Claude 읽기·검색 도구가 실제로 내는 이름은 file_path·path·glob·pattern·notebook_path뿐이고 나머지는 다른 도구 대비 여분이다. */
const PATH_KEYS: ReadonlySet<string> = new Set([
  'file_path', 'filepath', 'notebook_path', 'notebookpath', 'path', 'paths', 'files', 'directory', 'dir', 'cwd', 'root',
  'target_directory', 'absolutepath', 'searchpath', 'glob',
]);
/** 드라이버가 승인 본문을 상한에서 자르면 `…`를 붙이고, 서로게이트 쌍의 가운데면 한 글자를 더 덜어 상한-1이 된다: 그 이상이거나 `…`로 끝나면 잘렸을 수 있다. */
const detailMayBeTruncated = (detail: string): boolean => detail.length >= CHAT_LIMITS.approvalDetailChars - 1 || detail.endsWith('…');
/** 경로가 필수인 읽기 도구: 경로를 하나도 찾지 못하면 본문을 읽을 수 없는 것으로 본다(검색·목록 도구는 경로가 선택이라 작업 폴더 기준으로 본다). */
const PATH_REQUIRED_TOOLS: ReadonlySet<string> = new Set(['Read', 'NotebookRead']);

interface ReadTarget {
  readonly value: string;
  /** 글로브 패턴인가(`Glob`의 `pattern`·검색 도구의 `glob`). 글로브는 도구가 괄호·`..`를 해석할 수 있어 `..`가 있으면 카드. */
  readonly glob: boolean;
}

/** 글로브 목록 값을 조각으로 나눈다: 공백으로 나누고, 중괄호가 없는 조각은 쉼표로 더 나눈다(빈 조각은 버린다). */
function splitGlobList(value: string): string[] {
  const pieces = value.trim().split(/\s+/).flatMap((piece) => (/[{}]/.test(piece) ? [piece] : piece.split(',')));
  return pieces.filter((piece) => piece !== '');
}

/** 입력란의 경로(검색 도구의 `glob`·`Glob`의 `pattern` 포함)를 모은다. 읽을 수 없는 입력은 null. */
function readTargets(event: ApprovalRequestedEvent): ReadTarget[] | null {
  const { detail, toolName } = event;
  // 드라이버는 승인 본문을 상한에서 자르고 `…`를 붙인다(웹 도구 검사와 같은 이유): 상한 이상이면 뒤쪽 경로 줄이 잘렸을 수 있어 판정할 수 없다.
  if (typeof detail !== 'string' || detailMayBeTruncated(detail) || detail.includes('\u0000')) return null;
  const globPattern = toolName === 'Glob';
  const kindOf = (key: string): ReadTarget['glob'] | null => {
    const lower = key.toLowerCase();
    if (lower === 'glob') return true;
    if (lower === 'pattern') return globPattern ? true : null;
    return PATH_KEYS.has(lower) ? false : null;
  };
  const targets: ReadTarget[] = [];
  // Claude의 검색 도구는 `glob` 값을 공백으로, 쉼표(중괄호 없는 조각)로 나눠 각각 패턴으로 쓴다: 조각마다 따로 판정한다.
  const push = (value: string, glob: boolean): void => { for (const piece of glob ? splitGlobList(value) : [value]) targets.push({ value: piece, glob }); };
  const first = detail.trimStart()[0];
  if (first === '{' || first === '[') {
    let parsed: unknown;
    try { parsed = JSON.parse(detail); } catch { return null; }
    const walk = (value: unknown, depth: number): boolean => {
      if (depth > MAX_JSON_DEPTH) return false;
      if (Array.isArray(value)) return value.every((item) => walk(item, depth + 1));
      if (typeof value !== 'object' || value === null) return true;
      for (const [key, child] of Object.entries(value)) {
        const glob = kindOf(key);
        if (glob === null) { if (!walk(child, depth + 1)) return false; continue; }
        const items: unknown[] = Array.isArray(child) ? child : [child];
        if (items.length > MAX_INLINE_ITEMS) return false;
        for (const item of items) {
          if (typeof item !== 'string') return false; // 배열 안의 객체·숫자 등 경로 값은 읽을 수 없음
          push(item, glob);
        }
      }
      return true;
    };
    // 최상위가 객체가 아닌 JSON(`["/etc/passwd"]`)은 어떤 입력란의 값인지 알 수 없어 읽을 수 없음.
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed) || !walk(parsed, 0)) return null;
  } else {
    for (const match of detail.matchAll(READ_TARGET_LINE)) {
      const glob = kindOf(match[1]!);
      if (glob !== null) push(match[2] ?? '', glob);
    }
  }
  if (targets.length > MAX_READ_TARGETS || (targets.length === 0 && typeof toolName === 'string' && PATH_REQUIRED_TOOLS.has(toolName))) return null;
  return targets;
}

const MAX_GLOB_EXPANSIONS = 64;
const GLOB_GROUP = /([@?*+!]?)\(([^()]*)\)|\{([^{}]*)\}/;
/**
 * 글로브의 `{a,b}`·`@(a|b)` 갈래를 모두 펼친다(최대 64개). 괄호가 짝이 안 맞거나 너무 깊거나 갈래가 너무 많으면 null(카드).
 * 펼친 결과를 각각 경로로 판정하므로 `{C,D}:/x`·`.{.,x}/**`처럼 갈래를 이어 붙여 만든 루트·`..`도 본다.
 */
function expandGlobGroups(pattern: string): string[] | null {
  let results = [pattern];
  for (let round = 0; round < 8; round += 1) {
    const next: string[] = [];
    let expandedAny = false;
    for (const text of results) {
      const match = GLOB_GROUP.exec(text);
      if (match === null) { next.push(text); continue; }
      expandedAny = true;
      const alternatives = match[2] !== undefined ? match[2].split('|') : (match[3] ?? '').split(',');
      if (match[1] === '?' || match[1] === '*') alternatives.push(''); // 없어도 되는 갈래
      for (const alternative of alternatives) next.push(text.slice(0, match.index) + alternative + text.slice(match.index + match[0].length));
      if (next.length > MAX_GLOB_EXPANSIONS) return null;
    }
    results = next;
    if (!expandedAny) break;
  }
  return results.some((text) => /[{}()]/.test(text)) ? null : results;
}

/** 끝의 점·공백을 지운다(정규식 `+$`는 점이 긴 입력에서 이차 시간이라 한 번 훑는다). 전부 점·공백이면 그대로 둔다. */
function stripTrailingDotsAndSpaces(name: string): string {
  let end = name.length;
  while (end > 0 && (name[end - 1] === '.' || name[end - 1] === ' ')) end -= 1;
  return end === 0 ? name : name.slice(0, end);
}

/**
 * 윈도는 경로 이름 끝의 점·공백을 지우고(`.env.`) 이름 뒤 `:스트림`(`.env::$DATA`)을 같은 파일로 연다. 비밀 파일 이름 검사가 글자 그대로만 보면 놓치므로
 * 그 정규화를 한 이름으로 같은 검사를 다시 한다.
 */
function normalizeWindowsName(value: string): string {
  const unquoted = /^(["'])(.*)\1$/s.exec(value.trim())?.[2] ?? value.trim();
  const parts = unquoted.split(/([\\/])/);
  const lastIndex = parts.length - 1;
  return parts.map((part, index) => {
    if (index % 2 === 1 || part === '.' || part === '..') return part;
    const name = stripTrailingDotsAndSpaces(part);
    const colon = index === lastIndex && !/^[A-Za-z]:$/.test(name) ? name.indexOf(':') : -1;
    return colon >= 0 ? stripTrailingDotsAndSpaces(name.slice(0, colon)) : name;
  }).join('');
}

/**
 * 비밀 파일·폴더 이름(작업 폴더 기준 경로의 한 조각). 기존 정책의 `secret-file` 패턴이 놓치는 흔한 이름(`.env.production.local`·`.envrc`·`*.key`·`.git/` 등)을 더한다.
 * 이름을 글자로만 보므로 완전하지 않다(보고서 §6: 디렉터리 단위 내용 검색은 이 검사로 막을 수 없다).
 */
const SECRET_SEGMENT_NAME = /^(?:\.env.*|\.htpasswd|\.npmrc|\.netrc|\.pypirc|\.git-credentials|.+\.(?:key|tfvars|tfstate|pem|p12|pfx|jks|keystore|ppk|kdbx))$/i;
const SECRET_DIRECTORIES: ReadonlySet<string> = new Set(['.ssh', '.aws', '.gnupg', '.kube', '.azure', '.docker', '.git']);
/** 윈도 8.3 짧은 이름(`ENV~1`): 긴 이름이 무엇인지 글자로는 알 수 없다. */
const SHORT_NAME_SEGMENT = /~\d/;

function isSecretRelativePath(relative: string): boolean {
  return relative.split(/[\\/]/).some((segment) => {
    const trimmed = segment.trim();
    return SECRET_SEGMENT_NAME.test(trimmed) || SECRET_DIRECTORIES.has(trimmed.toLowerCase()) || SHORT_NAME_SEGMENT.test(trimmed);
  });
}

/** 글로브가 점 파일(`.env`·`.npmrc`…)을 글자 없이 가리킬 수 있는가: 점으로 시작하며 글로브 글자를 품은 이름, `[.]`·`?`·`[`로 시작하는 이름. */
function globNamesDotfile(expansion: string): boolean {
  return expansion.split(/[\\/]/).some((raw) => {
    const segment = raw.trim().replace(/^["']|["']$/g, '');
    return (segment.startsWith('.') && /[*?[{]/.test(segment)) || segment.startsWith('[') || segment.startsWith('?') || segment.includes('[.');
  });
}

/** 배열 모양 값(`["a","b"]`)은 항목으로 풀고, 아니면 값 하나. 풀 수 없으면 null. */
function targetValues(entry: ReadTarget): string[] | null {
  const trimmed = entry.value.trim();
  if (entry.glob || !trimmed.startsWith('[')) return [entry.value];
  try {
    const items: unknown = JSON.parse(trimmed);
    return Array.isArray(items) && items.length <= MAX_INLINE_ITEMS && items.every((item): item is string => typeof item === 'string') ? items : null;
  } catch { return null; }
}

/** 오염 턴 읽기에서 비밀 파일을 가리는지 본다(이름 정규화·실제 경로·글로브 펼침 포함). 판정할 수 없거나 파일 시스템 오류가 나면 true(카드). */
function readsHiddenSecret(input: ApprovalTriageInput, event: ApprovalRequestedEvent, workspaceRoot: string, files: TriageFileSystem): boolean {
  try { return scanHiddenSecret(input, event, workspaceRoot, files); } catch { return true; }
}

function scanHiddenSecret(input: ApprovalTriageInput, event: ApprovalRequestedEvent, workspaceRoot: string, files: TriageFileSystem): boolean {
  const targets = readTargets(event);
  if (targets === null) return true;
  const rootReal = files.realpath(workspaceRoot);
  const names: string[] = [];
  for (const entry of targets) {
    const values = targetValues(entry);
    if (values === null) return true;
    for (const value of values) {
      const literals = entry.glob ? expandGlobGroups(value) : [value];
      if (literals === null) return true;
      for (const literal of literals) {
        if (entry.glob && globNamesDotfile(literal)) return true;
        if (entry.glob && /[*?[]/.test(literal)) {
          // 글로브 글자가 든 조각은 판정할 수 없지만(§6 한계) 글자 그대로인 조각(`**/.git/**`의 `.git`)은 비밀 이름·폴더인지 본다.
          if (isSecretRelativePath(literal.split(/[\\/]/).filter((segment) => !/[*?[]/.test(segment)).join('/'))) return true;
          continue;
        }
        // 먼저 작업 폴더 기준으로 풀고(드라이브 상대 `C:.envrc`가 `C:`+이름이 아니라 작업 폴더의 `.envrc`가 되게) 그 상대 경로의 이름을 정규화한다.
        const text = /^(["'])(.*)\1$/s.exec(literal.trim())?.[2] ?? literal.trim();
        const name = normalizeWindowsName(path.relative(workspaceRoot, path.resolve(workspaceRoot, text)));
        if (name === '') continue;
        const resolved = path.resolve(workspaceRoot, name);
        if (isSecretRelativePath(name)) return true;
        names.push(name);
        // 링크·하드 링크가 아닌 존재하는 실제 경로(긴 이름)로도 본다: 짧은 이름·링크가 가린 비밀 파일.
        const real = files.realpath(resolved);
        if (real !== null && rootReal !== null) {
          const relativeReal = path.relative(rootReal, real);
          if (!path.isAbsolute(relativeReal) && isSecretRelativePath(relativeReal)) return true;
          names.push(relativeReal);
        }
      }
    }
  }
  if (names.length === 0) return false;
  const probe: ApprovalRequestedEvent = { ...event, title: names[0] ?? '', detail: names.map((name) => `file_path: ${name}`).join('\n') };
  return evaluateProactiveApproval({ permissionMode: input.permissionMode, event: probe, workspaceRoot }).reasons.includes('secret-file');
}

function escapesRoot(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return path.isAbsolute(relative) || /^\.\.(?:[\\/]|$)/.test(relative);
}

/** 경로 하나가 작업 폴더 밖(또는 판정할 수 없음)인가. `rootReal`은 작업 폴더의 실제 경로(폴더가 실제로 없으면 null → 글자 비교만). */
function targetEscapes(entry: ReadTarget, workspaceRoot: string, rootReal: string | null, files: TriageFileSystem): boolean {
  let target = entry.value.trim();
  if (target === '') return false;
  const quote = target[0];
  if (quote === '"' || quote === "'") {
    if (target.length < 2 || target[target.length - 1] !== quote) return true; // 짝이 안 맞는 따옴표
    target = target.slice(1, -1).trim();
    if (target === '') return false;
  } else if (/["']$/.test(target)) return true;
  if (target.includes('\u0000')) return true;
  // 경로 값이 JSON 배열·객체 모양이면(`path: ["C:\\Windows"]`) 배열의 문자열만 각각 판정하고 그 밖은 읽을 수 없음. 글로브의 `{a,b}`·`[ab]`는 패턴 글자다.
  if (!entry.glob && (target.startsWith('[') || target.startsWith('{'))) {
    let items: unknown;
    try { items = JSON.parse(target); } catch { return true; }
    if (!Array.isArray(items) || items.length > MAX_INLINE_ITEMS) return true;
    return items.some((item) => typeof item !== 'string' || /^[[{]/.test(item.trim()) || targetEscapes({ value: item, glob: false }, workspaceRoot, rootReal, files));
  }
  // 글로브는 도구가 괄호 확장·`..`를 해석할 수 있어 글자 비교로 안쪽을 보장할 수 없다: `..`가 있으면 카드이고, 괄호·확장 글로브는 갈래를 모두 펼쳐 각각 판정한다.
  if (entry.glob) {
    if (target.includes('..')) return true;
    const expansions = expandGlobGroups(target);
    if (expansions === null) return true;
    if (expansions.length !== 1 || expansions[0] !== target) {
      return expansions.some((expansion) => expansion.includes('..') || targetEscapes({ value: expansion, glob: true }, workspaceRoot, rootReal, files));
    }
  }
  // 홈·환경 변수로 시작하거나 변수가 든 경로는 확장 결과를 알 수 없어 밖으로 본다(도구가 확장하지 않아도 안전 쪽).
  if (target.startsWith('~') || /\$[A-Za-z_{(0-9]|%[A-Za-z_][^%\\/\s]*%/.test(target)) return true;
  if (/^[A-Za-z][A-Za-z0-9+.-]+:\/\//.test(target) || /^(?:file|https?|ftp):/i.test(target)) return true;
  const resolved = path.resolve(workspaceRoot, target);
  if (escapesRoot(workspaceRoot, resolved)) return true;
  if (rootReal === null) return false;
  const segments = target.split(/[\\/]/);
  // 끝에 점·공백이 붙은 이름(`.. `·`file.`)은 윈도가 점·공백을 지운 이름으로 열 수 있어 글자 비교로 판정할 수 없다.
  if (segments.some((segment) => segment !== '.' && segment !== '..' && /[. ]$/.test(segment))) return true;
  // 링크를 거친 `..`: 윈도는 `..`를 글자로 접지만 POSIX는 링크를 따른 뒤 올라간다. 모든 `..` 앞 부분이 링크면(글자 경로 ≠ 실제 경로) 판정할 수 없어 카드.
  // 비교 기준은 작업 폴더 자체가 링크·짧은 이름을 거치는 경우를 위해 `rootReal`로 옮긴 경로다.
  let dotdots = 0;
  for (let index = 1; index < segments.length; index += 1) {
    if (segments[index] !== '..') continue;
    dotdots += 1;
    if (dotdots > MAX_DOTDOT_CHECKS) return true;
    const lexicalPrefix = path.resolve(workspaceRoot, segments.slice(0, index).join(path.sep));
    const realPrefix = files.realpath(lexicalPrefix);
    const expected = path.join(rootReal, path.relative(workspaceRoot, lexicalPrefix));
    if (realPrefix !== null && path.relative(expected, realPrefix) !== '') return true;
  }
  // 실제 경로(링크·정션을 푼 뒤)로 다시 확인한다: 존재하지 않으면 가장 가까운 존재하는 부모로 확인한다.
  const rest: string[] = [];
  let current = resolved;
  for (let step = 0; step <= MAX_CLIMB_STEPS; step += 1) {
    const real = files.realpath(current);
    if (real !== null) return escapesRoot(rootReal, path.join(real, ...rest));
    const parent = path.dirname(current);
    if (parent === current) return true;
    rest.unshift(path.basename(current));
    current = parent;
  }
  return true; // 존재하지 않는 부모가 너무 깊다
}

/** 읽기 도구의 경로가 작업 폴더 밖이거나 판정할 수 없는가(오류 포함). 경로가 없으면(작업 폴더 기준 검색) 안쪽으로 본다. */
function readsOutsideWorkspace(event: ApprovalRequestedEvent, workspaceRoot: string, files: TriageFileSystem): boolean {
  try {
    const targets = readTargets(event);
    if (targets === null) return true;
    const rootReal = targets.length === 0 ? null : files.realpath(workspaceRoot);
    return targets.some((entry) => targetEscapes(entry, workspaceRoot, rootReal, files));
  } catch {
    return true; // 파일 시스템 오류는 카드(안전 쪽)이고 사유도 web-content-tainted로 통일한다
  }
}

const DELEGABLE_REASONS = new Set([
  'git-unrecognized-option', 'obfuscated-command', 'shell-subcommand', 'unverified-command', 'non-lock-review', 'unclassified-review',
  'ambiguous-shell-script',
]);
const REVIEW_STATUS = /^git\s+(?:--no-optional-locks\s+|--no-pager\s+)*status(?:\s+(?:--short|--porcelain(?:=v[12])?|-s|--branch|-b))*$/i;
const REVIEW_GIT_LOG = /^git\s+(?:--no-optional-locks\s+|--no-pager\s+)*log(?:\s+(?:--oneline|--stat|--graph|--decorate|--all|--no-merges|--first-parent|--abbrev-commit|--name-only|--name-status|--numstat|--shortstat|--reverse|--no-color|--cached|--staged|-n\s+\d+|-\d+))*$/i;
const REVIEW_GIT_DIFF_STAT = /^git\s+(?:--no-optional-locks\s+|--no-pager\s+)*diff(?:\s+(?:--stat|--cached|--staged|--name-only|--name-status|--numstat|--shortstat|--no-color|--color=never|--exit-code|-U\d+))*$/i;
const REVIEW_SIMPLE_READ = /^(?:pwd|Get-Location|ls|Get-ChildItem)(?:\s+(?:\.|-a|-l|-la|-Name))*$/i;
const REVIEW_UNSAFE_META = /[\r\n$|<>()`;&]/;
const REVIEW_DANGEROUS_GIT_OPTION = /(?:^|\s)(?:--output|--upload-pack|--ext-diff|--textconv|--exec-path|--git-dir|--work-tree|--bare)(?:=|\s|$)/i;
const REVIEW_GIT_CONFIG_INJECT = /(?:^|\s)-c(?:\s|=)/;

/** 셸 메타문자·파이프·리다이렉션·위험 옵션이 없는 검증된 `git log`/`git diff --stat`/`git status` 변형. */
function isVerifiedSafeGitRead(text: string): boolean {
  if (text.length === 0 || text.length > 2_048 || REVIEW_UNSAFE_META.test(text)) return false;
  if (REVIEW_DANGEROUS_GIT_OPTION.test(text) || REVIEW_GIT_CONFIG_INJECT.test(text)) return false;
  return REVIEW_STATUS.test(text) || REVIEW_GIT_LOG.test(text) || REVIEW_GIT_DIFF_STAT.test(text);
}

/** 동적 평가, 경로 지정, 실행 설정 및 쓰기 옵션 없이 검토할 수 있는 로컬 명령만 고른다. */
function localReviewCommand(event: ApprovalRequestedEvent, root: string): string | null {
  if (event.kind !== 'command' || event.changes.length > 0 || event.detail.length > 2_048) return null;
  const text = policyCommandText(event.detail, root).trim();
  if (isLocalReadOnlyGit(text, root) || isSimplePowerShellReview(text)) return text;
  if (isVerifiedSafeGitRead(text)) return text;
  // 따옴표 안에 연산자나 확장이 있는 명령은 이 범위에 포함하지 않는다.
  if (!/^(?:[\w.\t =-]|'[\w.=-]*'|"[\w.=-]*"|&&|;)+$/u.test(text)) return null;
  const safe = text.split(/&&|;/).every(part => {
    const command = part.replace(/['"]/g, '').trim();
    return REVIEW_STATUS.test(command) || REVIEW_GIT_LOG.test(command) || REVIEW_GIT_DIFF_STAT.test(command) || REVIEW_SIMPLE_READ.test(command);
  });
  return safe ? text : null;
}

const CUSTOM_RULE_PATH = /(?:^|[\\/\s"'`])(?:AGENTS\.md|GPT\.md|GEMINI\.md|CLAUDE\.md|COPILOT\.md|DEEPSEEK\.md|GROK\.md|HEAD_RULES\.md|settings\.json)(?:$|[:.\s"'`])/i;

function customApprovalGrants(input: ApprovalTriageInput, root: string, reasons: readonly string[], web: boolean): readonly CustomPermissionGrant[] {
  const { event } = input;
  if (detailMayBeTruncated(event.detail)) return [];
  if (web) return event.changes.length === 0 ? ['net-web'] : [];
  if (event.kind === 'file-change') {
    if (event.changes.length === 0 || CUSTOM_RULE_PATH.test(event.title)) return [];
    const files = withCallBudget(input.fileSystem ?? defaultTriageFileSystem, MAX_FILE_SYSTEM_CALLS);
    const rootReal = files.realpath(root);
    if (rootReal === null) return [];
    const grants = new Set<CustomPermissionGrant>();
    const declared = readTargets(event);
    const changed = new Set(event.changes.map(change => path.resolve(root, change.path)));
    if (declared === null || declared.some(target => target.glob || !changed.has(path.resolve(root, target.value)))) return [];
    if (reasons.includes('external-path') || reasons.includes('external-delete')) grants.add('file-outside');
    for (const change of event.changes) {
      if (!change.path || /[\x00-\x1f<>|?*]/.test(change.path) || change.path.split(/[\\/]/).some(part => part === '..')) return [];
      const resolved = path.resolve(root, change.path);
      const projected = path.resolve(rootReal, path.relative(root, resolved));
      let candidate = resolved;
      let expected = projected;
      let verified = false;
      for (let step = 0; step <= MAX_CLIMB_STEPS; step += 1) {
        const actual = files.realpath(candidate);
        if (actual !== null) {
          verified = path.relative(expected, actual) === '';
          break;
        }
        candidate = path.dirname(candidate);
        expected = path.dirname(expected);
      }
      // 링크나 정션을 통해 다른 대상으로 바뀌는 경로는 확인한다.
      if (!verified) return [];
      if (CUSTOM_RULE_PATH.test(change.path) || isProtectedMetaPath(resolved) || isSecretRelativePath(resolved)) return [];
      if (targetEscapes({ value: change.path, glob: false }, root, rootReal, files)) grants.add('file-outside');
      grants.add(change.kind === 'delete' ? 'file-delete' : 'file-write');
    }
    return [...grants];
  }
  if (event.changes.length > 0) return [];
  if (event.kind === 'tool') {
    if ((input.cli != null && input.cli !== 'claude') || !isReadOnlyLocalTool(event.toolName)) return [];
    const files = withCallBudget(input.fileSystem ?? defaultTriageFileSystem, MAX_FILE_SYSTEM_CALLS);
    if (files.realpath(root) === null) return [];
    if (readsHiddenSecret(input, event, root, files)) return [];
    return readsOutsideWorkspace(event, root, files) ? ['file-read', 'file-outside'] : ['file-read'];
  }
  const command = policyCommandText(event.detail, root).trim();
  if (command === '' || REVIEW_UNSAFE_META.test(command) || /[%^!]/.test(command) || reasons.includes('git-unrecognized-option')) return [];
  if (isLocalReadOnlyGit(command, root)) return ['shell-readonly'];
  if (REVIEW_SIMPLE_READ.test(command)) return ['shell-readonly'];
  if (CUSTOM_RULE_PATH.test(command)) return [];
  if (/^git\s+push(?:\s|$)/i.test(command)) return ['git-push'];
  if (/^git\s+(?:reset|revert|clean|restore)(?:\s|$)/i.test(command)) return ['git-destructive'];
  if (/^git\s+(?:add|commit|switch|checkout|branch)(?:\s|$)/i.test(command)) return ['git-local'];
  if (/^(?:npm|pnpm|yarn)\s+(?:install|i|ci|add|remove|uninstall|update)(?:\s|$)/i.test(command)) return ['shell-package'];
  if (/^(?:winget|pip|pip3)\s+(?:install|uninstall|upgrade)(?:\s|$)/i.test(command)) return ['shell-package'];
  if (/^(?:(?:npm|pnpm|yarn)\s+(?:run\s+)?(?:build|test|lint|typecheck)|(?:dotnet|cargo|go)\s+(?:build|test)|pytest)(?:\s|$)/i.test(command)) return ['shell-build-test'];
  if (reasons.includes('system-setting-change')) return ['sys-control'];
  return reasons.includes('external-write') ? ['shell-general', 'file-outside'] : ['shell-general'];
}

function triageBase(input: ApprovalTriageInput): ApprovalTriage {
  const user = (...reasons: string[]): ApprovalTriage => ({ route: 'user', reasons });
  try {
    const { event, workspaceRoot, permissionMode, policy } = input;
    if (input.stopped) return user('stopped');
    if (permissionMode !== 'proactive') return user('mode-not-proactive');
    if (workspaceRoot === null) return user('workspace-unavailable');
    if (event.kind === 'permissions') return user('permission-change');
    if (event.kind === 'question') return user('user-question');
    if (event.kind !== 'command' && event.kind !== 'file-change' && event.kind !== 'tool') return user('unknown-kind');
    if (!event.allowed.includes('allow-once')) return user('allow-once-unavailable');
    // TASK-091(REQ-0): command 종류의 공급자 G-05·G-09는 명령 전체 글자를 훑어 일상 `git commit`·`git push origin`·`npm ci`에도 붙는다.
    // 정책이 허용된 git·선언된 설치를 뺀 문장으로 이 둘을 직접 다시 계산하므로(DEC-71) 정책 결과(`critical-gate:G-05`·`G-09` 사유)를 따른다.
    // TASK-141(DEC-211): file-change도 같은 방어적 일관성을 둔다 — 파일 편집은 본문이 아니라 대상 경로로만 판정하는 것이 원칙이라(proactive-policy.ts), 드라이버가 본문 문구 때문에 붙인
    // G-05·G-09(문서·주석에 적힌 설치·Git 변이 안내)는 잠금으로 즉시 막지 않고 `evaluateProactiveApproval`의 경로 판정(.env·실행 설정·워크스페이스 밖·고위험 경로)에 맡긴다.
    // 나머지 잠금(G-06·G-10·G-18·G-19)과 tool 종류(MCP 등)의 공급자 게이트, 보이지 않는 글자·웹 오염은 그대로 잠금이다.
    const providerLock = (gate: string) => LOCKED_GATES.has(gate) && !((event.kind === 'command' || event.kind === 'file-change') && (gate === 'G-05' || gate === 'G-09'));
    const locked = event.gateRules.filter(providerLock);
    if (locked.length > 0) return user(...locked.map(gate => `critical-gate:${gate}`));
    if ([event.title, event.detail, event.toolName ?? '', ...event.changes.map(change => change.path)]
      .some(value => INVISIBLE_CHARACTERS.test(value))) return user('invisible-character');

    // TASK-108: 웹 조회 도구(검색·페이지 읽기)의 승인. `G-08`은 검색어·URL 문자열의 키워드에도 붙어 조회마다 카드를 만들었으므로
    // 웹 도구에서만 그 키워드 검사를 건너뛰고, 대신 요청의 모양·주소(비밀 값·사용자 정보·사설 주소·http(s) 외 스킴·비정상 길이)를 본다.
    // 다른 잠금(위 LOCKED_GATES)·보이지 않는 글자·중지·모드 판정은 이미 위에서 끝났고 그대로 유지된다.
    const web = event.kind === 'tool' && isWebLookupTool({ cli: input.cli ?? null, toolName: event.toolName });
    // 드라이버는 승인 본문을 상한에서 자른다: 잘린 뒤쪽(URL·쿼리)을 볼 수 없으면 요청을 확인할 수 없으므로 카드.
    if (web && (event.detail.length >= CHAT_LIMITS.approvalDetailChars || inspectWebRequest(event.title, event.detail).length > 0)) return user('web-request-sensitive');

    // Grok 훅에서 역할을 전달하지 않는 경우에도 Grok은 Body 전용이다.
    const body = input.isHeadSession === false || (input.isHeadSession === undefined && input.cli === 'grok');
    // 기존 잠금 판정은 항상 먼저 적용한다. 검토 정책이 잠금이나 미분류 입력을 덮어쓸 수 없다.
    const policyInput = {
      permissionMode,
      event,
      workspaceRoot,
      ...(body ? { sessionRole: 'Body' as const } : input.isHeadSession === true ? { sessionRole: 'Head' as const } : {}),
    };
    const baseline = evaluateProactiveApproval(policyInput);
    // TASK-292 (DEC-469): Head도 2단계 분류기가 켜져 있으면 비하드 애매 로컬 읽기를 `delegate`로 보낸다(자기 위임은 호출부가 막는다).
    const canDelegate = body || (input.isHeadSession === true && input.allowHeadClassifier === true);
    // DEC-90(사용자 지시 2안): 로컬에서 끝나는 위험 사유는 자동으로 열고, 열린 사유는 감사의 reasons에 남겨 사후 분석한다.
    const opened = baseline.reasons.filter(reason => LOCAL_ONLY_REASONS.has(reason));
    // TASK-091: command 종류의 G-08은 정책이 안전하다고 보는 캐시·산출물 삭제(DEC-68)와 데이터 heredoc 본문을 뺀 문장으로 다시 계산한다
    // (공급자 G-08은 `rm -rf node_modules`·시험 파일 본문의 키워드에도 붙었다). 공급자는 데이터 heredoc을 모양만 보고 본문을 빼므로,
    // 쓰기 대상이 안전하지 않아 정책이 본문까지 보는 경우의 G-08(본문의 비밀·키워드)도 이 재계산이 잡는다.
    const g08 = web ? false : event.kind === 'command'
      ? commandHasHighRiskGate(event.detail, workspaceRoot)
      : event.gateRules.includes('G-08');
    if (input.customProfile !== undefined) {
      if (input.webTainted === true) return user('web-content-tainted');
      const reviewed = policy?.(policyInput)?.reasons ?? [];
      const reasons = [...new Set([...baseline.reasons, ...reviewed])];
      if (isHardBlockedReasons(reasons)) return user(...reasons);
      if (g08 && (event.kind === 'tool' || event.kind === 'command')) return user(...reasons, 'critical-gate:G-08');
      if (reasons.includes('ambiguous-shell-script')) return user(...reasons);
      return evaluateCustomPermissionApproval(input.customProfile, customApprovalGrants(input, workspaceRoot, reasons, web), reasons) === 'allow'
        ? { route: 'auto', reasons: ['custom-permission-allowed', ...reasons] }
        : user('custom-permission-confirm', ...reasons);
    }
    const cleanReview = canDelegate && !g08 && !event.gateRules.includes('G-08')
      && event.gateRules.every(gate => gate === 'G-03') && !web;
    const localCommand = cleanReview ? localReviewCommand(event, workspaceRoot) : null;
    // TASK-274 (REQ-2): 허용 목록에 없는 옵션만 남은 단일 로컬 읽기 git은 하드 사유가 없을 때 `delegate`로 보낸다(위험 옵션·설정 주입·작업 폴더 밖 `-C`는 여기서 거부).
    const looseGit = cleanReview && event.kind === 'command' && event.changes.length === 0
      && isLocalReadOnlyGitLoose(policyCommandText(event.detail, workspaceRoot).trim(), workspaceRoot);
    // 위임 가능: 하드 치명 사유가 하나도 없고(`isHardBlockedReasons`), 모든 사유가 (엄격한 로컬 명령의 위임 사유) 또는 (느슨한 읽기 git의 불확실 사유)일 때만.
    // TASK-313: `ambiguous-shell-script`는 localReviewCommand/looseGit 밖(복합 `node -e`·PS 정규식)이어도 2단계 분류기로 보낸다. 공급자 G-08 오탐은 commandHasHighRiskGate가 재계산한다.
    const ambiguousLocal = canDelegate && !g08 && !web && event.kind === 'command' && event.changes.length === 0;
    const delegable = (reasons: readonly string[]): boolean => reasons.length > 0 && !isHardBlockedReasons(reasons)
      && reasons.every(reason => (localCommand !== null && DELEGABLE_REASONS.has(reason))
        || (looseGit && UNCERTAIN_REASONS.has(reason))
        || (ambiguousLocal && reason === 'ambiguous-shell-script'));
    if (baseline.reasons.includes('secret-file')) {
      if (g08 && event.kind === 'tool') return user('critical-gate:G-08');
      if (input.webTainted === true && !web && baseline.reasons.every(reason => reason === 'secret-file' || LOCAL_ONLY_REASONS.has(reason))) {
        return user('web-content-tainted');
      }
      return user(...baseline.reasons, ...(g08 ? ['critical-gate:G-08'] : []));
    }
    // TASK-401 OPT-04: 검증된 git log / git diff --stat / git status 는 2단계 LLM 없이 1단계 auto.
    // 미등록 옵션(`git log --some-future-flag`)은 isVerifiedSafeGitRead가 거부해 기존 delegate를 유지한다.
    const verifiedGitRead = cleanReview && event.kind === 'command' && event.changes.length === 0
      && isVerifiedSafeGitRead(policyCommandText(event.detail, workspaceRoot).trim());
    if (verifiedGitRead && !isHardBlockedReasons(baseline.reasons)
      && !baseline.reasons.some(reason => reason === 'ambiguous-shell-script' || reason === 'obfuscated-command')
      && baseline.reasons.every(reason => reason === 'git-unrecognized-option' || LOCAL_ONLY_REASONS.has(reason))) {
      return { route: 'auto', reasons: baseline.reasons.filter(reason => LOCAL_ONLY_REASONS.has(reason)) };
    }
    if (opened.length !== baseline.reasons.length) {
      if (delegable(baseline.reasons)) {
        return { route: 'delegate', reasons: baseline.reasons };
      }
      // 설정 주입(`-c core.*`)·작업 폴더 밖 `-C`·위험 옵션(`--upload-pack`·`--output` …)은 `looseGit`이 거부하므로 위임 없이 여기서 사용자 카드가 된다(사유는 기존 그대로 고정).
      const { devMode, projectId } = input;
      if (devMode?.enabled === true && projectId && !g08
        && !event.gateRules.some(gate => LOCKED_GATES.has(gate) || gate === 'G-08')
        && !input.webTainted && !isHardBlockedReasons(baseline.reasons)) {
        if (event.kind === 'command' && event.changes.length === 0 && !detailMayBeTruncated(event.detail)
          && baseline.reasons.every(reason => reason === 'git-unrecognized-option')) {
          const command = policyCommandText(event.detail, workspaceRoot);
          if (isLocalReadOnlyGitLoose(command, workspaceRoot)
            && isAllowedByDevModeException(devMode, projectId, 'command-prefix', command)) {
            return { route: 'auto', reasons: ['dev-mode-exception'] };
          }
        }
        if (event.kind === 'file-change' && event.changes.length > 0
          && !baseline.reasons.some(reason => ['external-path', 'external-delete', 'sensitive-config-edit'].includes(reason))) {
          const files = withCallBudget(input.fileSystem ?? defaultTriageFileSystem, MAX_FILE_SYSTEM_CALLS);
          const rootReal = files.realpath(workspaceRoot);
          const targets = readTargets(event);
          if (rootReal !== null && targets !== null && [...targets, ...event.changes.map(change => ({ value: change.path, glob: false }))]
            .every(target => !targetEscapes(target, workspaceRoot, rootReal, files)
              && isAllowedByDevModeException(devMode, projectId, 'path-prefix', target.value))) {
            return { route: 'auto', reasons: ['dev-mode-exception'] };
          }
        }
      }
      return user(...baseline.reasons);
    }
    if (g08 && (event.kind === 'tool' || (event.kind === 'command' && opened.length === 0))) return user('critical-gate:G-08');
    if (opened.length > 0 || g08) return { route: 'auto', reasons: g08 ? [...new Set([...opened, 'critical-gate:G-08'])] : opened };
    const result = policy?.(policyInput) ?? baseline;
    // TASK-274 (REQ-3): 정책이 사유 없이 허용한 로컬 읽기 명령은 Body·Head 모두 자동 허용한다. 예전에는 Body의 읽기 명령을 Head에 위임(`non-lock-review`)하고 Head는 사용자 카드로 돌려
    // 실측 팝업의 상당수를 만들었다. 웹 오염 턴은 호출부(`triageApproval`)가 자동·위임을 모두 `web-content-tainted` 카드로 바꾸므로 보호는 그대로다.
    if (result.autoApprove && result.reasons.length === 0) return { route: 'auto', reasons: [] };

    if (!result.autoApprove && delegable(result.reasons)) {
      return { route: 'delegate', reasons: result.reasons };
    }
    if (!result.autoApprove && result.reasons.length === 1 && result.reasons[0] === 'non-lock-review'
      && event.kind === 'tool' && event.toolCallId !== null && event.changes.length === 0
      && event.gateRules.length === 1 && event.gateRules[0] === 'G-03') {
      return { route: 'delegate', reasons: ['non-lock-review'] };
    }
    return user('unclassified-review');
  } catch {
    return user('policy-error');
  }
}
