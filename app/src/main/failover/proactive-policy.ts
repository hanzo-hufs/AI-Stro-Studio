/**
 * 능동적 처리(proactive) 자동 승인 판정 — DEC-66 "Claude Code 수준 자율" (사용자 직접 요청).
 *
 * 원칙: **위험한 몇 가지만 사람에게 묻고 나머지는 전부 자동 허용**한다.
 * 사람 확인 대상(이것만):
 *  - Git 상태 변경(G-05) · 패키지 설치·원격 스크립트 즉시 실행(G-09)
 *  - 재귀·강제 삭제, 강제 옵션, 배포·게시
 *  - 워크스페이스 밖 쓰기·삭제(임시 폴더 제외) · 비밀 파일 읽기 · 외부 업로드·전송
 *  - 시스템 설정 변경·권한 상승·지속성(작업 예약·환경변수 영구 변경·전역 git 설정)
 *  - 실행 설정 파일 편집(Git 훅·CI 워크플로·AI 도구/MCP 설정)
 *  - 외부 서비스 쓰기 도구(메일 발송·파일 공유 등 MCP 쓰기 동작)
 *  - 사용자 질문·권한 변경 · 보이지 않는 유니코드 문자 · allow-once 미지원
 * 설계상 수용 위험: 워크스페이스 안에서 AI가 쓴 코드·스크립트·테스트를 실행하는 것(Claude Code 자동 모드와 동일 수준).
 * 파일 편집 판정은 **본문이 아니라 대상 경로만** 본다(문서에 적힌 `git commit` 같은 글자를 명령으로 오인하지 않는다).
 */
import path from 'node:path';
import { realpathSync, statSync } from 'node:fs';
import { CHAT_LIMITS, type ApprovalRequestedEvent } from '../../../contracts/protocol-engine';
import {
  classifyToolRisk, collapseBlanks, CONTINUATION_READINGS, CURLY_QUOTES, dataHeredocWithoutBody, hasLineContinuation, NESTED_PAYLOAD_LIMIT, nestedPayloads, SAFE_ENV_NAME, scanNameSplitting,
  shellWordText, isLiteralPowerShellTest, type ContinuationReading, type NameScan,
} from '../protocol/core/gate-patterns';
import { isExternalMcpWriteTool } from '../mcp-toolbox/policy';

export interface ProactiveApprovalResult {
  readonly autoApprove: boolean;
  readonly reasons: readonly string[];
}

function isWithinWorkspace(workspaceRoot: string, candidate: string): boolean {
  const clean = candidate.trim().replace(/^["'`]|["'`.,;!?)]$/g, '');
  if (!clean || clean.startsWith('\\\\') || clean.startsWith('//')) return false;

  const winRoot = path.win32.resolve(workspaceRoot);
  const winTarget = path.win32.isAbsolute(clean) ? path.win32.resolve(clean) : null;
  if (winTarget) {
    const relative = path.win32.relative(winRoot, winTarget);
    return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.win32.sep}`) && !path.win32.isAbsolute(relative));
  }

  const root = path.resolve(workspaceRoot);
  const target = path.resolve(root, clean);
  const relative = path.relative(root, target);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

/** 임시 폴더(로그·중간 산출물)는 워크스페이스 밖이어도 쓰기 허용. */
const TEMP_PATH = /^(?:\$env:(?:TEMP|TMP)|%(?:TEMP|TMP)%|\/tmp|[A-Za-z]:[\\/]Users[\\/][^\\/]+[\\/]AppData[\\/]Local[\\/]Temp|\$TEMP|\$TMPDIR)(?:[\\/]|$)/i;

function extractedPaths(value: string): readonly string[] {
  const windowsAndRelative = value.match(/(?:[A-Za-z]:[\\/][^\s"'`<>|,;]+|\\\\[^\s"'`<>|,;]+|\.{1,2}[\\/][^\s"'`<>|,;]+)/g) ?? [];
  const posixAbsolute = value.match(/(?:^|[\s("'`=])\/(?!\/)[^\s"'`<>|,;]+/g) ?? [];
  const envPaths = value.match(/(?:\$env:[A-Za-z_]+|%[A-Za-z_]+%|~)[\\/][^\s"'`<>|,;]*/gi) ?? [];
  // 슬래시 없는 상위 폴더(`cp a ..`)도 워크스페이스 밖 대상이다.
  const bareParents = value.match(/(?:^|[\s"'`=])\.\.(?=$|[\s"'`;|&])/g) ?? [];
  return [
    ...windowsAndRelative,
    ...posixAbsolute.map((candidate) => candidate.trim().replace(/^[("'`=]/, '')),
    ...envPaths,
    ...bareParents.map(() => '..'),
  ];
}

/** 워크스페이스 밖이면서 임시 폴더도 아닌 경로. 환경변수·홈(~) 경로는 위치를 알 수 없어 밖으로 본다(임시 폴더 제외). */
function outsideWorkspace(workspaceRoot: string, candidate: string): boolean {
  const clean = candidate.trim().replace(/^["'`]|["'`.,;!?)]$/g, '');
  if (TEMP_PATH.test(clean)) return false;
  if (/^(?:\$env:|%[A-Za-z_]+%|~)/i.test(clean)) return true;
  return !isWithinWorkspace(workspaceRoot, clean);
}

/** 쓰기·삭제·이동 동사(이 동사가 있을 때만 워크스페이스 밖 경로를 위험으로 본다 — 밖 읽기는 자동). */
const WRITE_VERB = /(?:^|[\s;&|(])(?:cp|copy|copy-item|cpi|xcopy|robocopy|mv|move|move-item|mi|ren|rename|rename-item|rni|rm|del|erase|rmdir|rd|remove-item|ri|set-content|sc|add-content|ac|out-file|new-item|ni|mkdir|md|tee|tee-object|install|ln|mklink|touch|chmod|chown)(?:\.exe)?(?=$|[\s;&|)])|>{1,2}/i;

/** TASK-091 (DEC-93 B): PowerShell 디스크 파괴 명령과 여유 공간 덮어쓰기(`cipher /w`). `format`처럼 파일 이름 속 글자에 걸리지 않게 명령 이름 전체와 맞춘다. */
const DISK_DESTRUCTION: readonly RegExp[] = [
  /\b(?:Format-Volume|Clear-Disk|Remove-Partition|Initialize-Disk)\b/i,
  /\bcipher(?:\.exe)?\s+\/w\b/i,
  /\bwipefs\b/i,
  /\bparted\b[^\n;|&]{0,200}\b(?:mklabel|mkpart|rm)\b/i,
  /\bvssadmin(?:\.exe)?\s+delete\b/i,
  /\bmanage-bde(?:\.exe)?\b[^\n;|&]{0,200}\s-off\b/i,
  /\bDisable-BitLocker\b/i,
  />\s*\/dev\/(?:sd|hd|vd|nvme|disk)\w*/i,
];

/** 재귀·강제 삭제, 강제 옵션, 배포·게시. */
const DESTRUCTIVE_OR_DEPLOY: readonly RegExp[] = [
  /\brm\s+(?:-[a-zA-Z]*[rRf][a-zA-Z]*\b|--recursive\b|--force\b)/,
  /\b(?:Remove-Item|ri|rm|del|rmdir|rd)\b[^\n;|&]{0,500}\s-(?:Recurse|r|Force|fo)\b/i,
  /\b(?:del|erase)\b[^\n;|&]{0,500}\s\/[sqSQ]\b/,
  /\b(?:rmdir|rd)\b[^\n;|&]{0,500}\s\/[sS]\b/,
  /\b(?:format|mkfs(?:\.\w+)?|diskpart|shred)\b\s/i,
  ...DISK_DESTRUCTION,
  /\bdd\b[^\n;|&]{0,500}\bof=/i,
  /\b(?:drop\s+(?:table|database|schema)|truncate\s+table)\b/i,
  /\bfind\b[^\n]*\s-(?:delete|exec|execdir)\b[^\n]*(?:\brm\b|-delete)/i,
  /\brobocopy\b[^\n]*\/(?:mir|purge|mov|move)\b/i,
  /\[(?:system\.)?io\.directory\]::delete/i,
  /\brimraf\b/i,
  // 코드 속 재귀 삭제(node -e·python -c·스크립트 인자로 들어오는 경우)
  /\b(?:rm|rmSync|rmdir|rmdirSync)\s*\([^)]{0,300}recursive\s*:\s*true/i,
  /\bshutil\.rmtree\b/i,
  /\b(?:removeSync|emptyDirSync|emptyDir)\s*\(/,
  /(?:^|\s)--force(?:-with-lease)?\b/,
  /\bgit(?:\.exe)?\b[^\n;&|]{0,500}\s(?:push|branch|tag)\b[^\n;&|]{0,500}\s-(?:f|D)\b/,
  /\bnpm\s+(?:publish|unpublish|deprecate)\b/i,
  /\b(?:deploy|vercel|netlify)\b[^\n]{0,80}\s--prod\b/i,
  /\bterraform\s+(?:apply|destroy)\b/i,
  /\bkubectl\s+(?:apply|delete|replace)\b/i,
  /\bdocker\s+push\b/i,
  // 결제(실제 돈이 나가는 동작)
  /\b(?:stripe|paypal|payment|billing)\b(?![\w.-]*\.(?:test|spec)\.)/i,
  /결제/,
  /\bgh\s+(?:release\s+(?:create|upload|delete)|repo\s+(?:create|delete|edit))\b/i,
];

/**
 * 사용자 지시 2안(DEC-90): `destructive-or-deploy` 중 로컬 파일 삭제는 자동으로 열고, 온라인 영향(배포·게시·결제·원격 Git 강제)과
 * 디스크 수준 파괴(format·mkfs·diskpart·dd·shred·DB drop)만 사람 확인으로 남긴다. 위 DESTRUCTIVE_OR_DEPLOY에서 해당 항목만 다시 판정한다.
 */
const ONLINE_OR_CATASTROPHIC: readonly RegExp[] = [
  /\b(?:format|mkfs(?:\.\w+)?|diskpart|shred)\b\s/i,
  ...DISK_DESTRUCTION,
  /\bdd\b[^\n;|&]{0,500}\bof=/i,
  /\b(?:drop\s+(?:table|database|schema)|truncate\s+table)\b/i,
  /(?:^|\s)--force(?:-with-lease)?\b/,
  /\bgit(?:\.exe)?\b[^\n;&|]{0,500}\s(?:push|branch|tag)\b[^\n;&|]{0,500}\s-(?:f|D)\b/,
  /\bnpm\s+(?:publish|unpublish|deprecate)\b/i,
  /\b(?:deploy|vercel|netlify)\b[^\n]{0,80}\s--prod\b/i,
  /\bterraform\s+(?:apply|destroy)\b/i,
  /\bkubectl\s+(?:apply|delete|replace)\b/i,
  /\bdocker\s+push\b/i,
  /\b(?:stripe|paypal|payment|billing)\b(?![\w.-]*\.(?:test|spec)\.)/i,
  /결제/,
  /\bgh\s+(?:release\s+(?:create|upload|delete)|repo\s+(?:create|delete|edit))\b/i,
];

/** 명령이 온라인 영향·디스크 수준 파괴 패턴을 하나라도 포함하면 true. 로컬 삭제만이면 false. */
export function hasOnlineOrCatastrophicCommand(detail: string): boolean {
  const text = commandText(detail);
  const readings = hasLineContinuation(text) ? CONTINUATION_READINGS : (['none'] as const);
  // TASK-122: 이름을 쪼갠 배포·게시(`npm pub''lish`)는 정규화 사본에서 온라인 영향으로 읽힌다(이게 없으면 로컬 삭제로 오인해 자동으로 열린다).
  return readings.some((reading) => {
    const collapsed = collapseBlanks(text, reading);
    return matchesAny(ONLINE_OR_CATASTROPHIC, collapsed) || scanNameSplitting(collapsed).readings.some((copy) => matchesAny(ONLINE_OR_CATASTROPHIC, collapseBlanks(copy, reading)));
  });
}

/**
 * DEC-68: 다시 만들 수 있는 캐시·빌드 폴더 안의 삭제는 재귀·강제여도 자동 허용한다(`node_modules/.vite` 정리 등).
 * - 캐시류 이름(`node_modules`·`.vite`·`.vitest-cache`·`.cache`·`.turbo`·`.next`·`.parcel-cache`)은 경로 어디에 있어도 인정.
 * - 산출물류 이름(`dist`·`build`·`out`·`coverage`·`release`·`test-results`·`playwright-report`·`tmp`·`.tmp`)은 워크스페이스 최상위
 *   또는 `app`·`apps`·`packages` 같은 1단계 하위에 있을 때만 인정(소스 폴더 `src/build` 같은 이름 오인 방지).
 * 그 밖(소스·루트·`.git`·워크스페이스 밖·`..` 포함·알 수 없는 대상)은 기존대로 사람 확인.
 */
const DISPOSABLE_CACHE_SEGMENTS: ReadonlySet<string> = new Set(['node_modules', '.vite', '.vitest-cache', '.cache', '.turbo', '.next', '.parcel-cache']);
const DISPOSABLE_OUTPUT_SEGMENTS: ReadonlySet<string> = new Set(['dist', 'build', 'out', 'coverage', 'release', 'test-results', 'playwright-report', 'tmp', '.tmp']);
const PACKAGE_PARENT_SEGMENTS: ReadonlySet<string> = new Set(['app', 'apps', 'packages', 'web', 'server', 'client', 'frontend', 'backend']);
const DELETE_INVOCATION = /\b(?:Remove-Item|ri|rm|del|erase|rmdir|rd)\b([^;&|\n}]*)/gi;
const VALUE_FLAGS = /^-(?:erroraction|ea|exclude|include|filter|stream)$/i;
const PATH_FLAGS = /^-(?:literalpath|lp|path)$/i;

function workspaceRelative(workspaceRoot: string, candidate: string): string | null {
  const win = /^[A-Za-z]:[\\/]/.test(workspaceRoot) || workspaceRoot.startsWith('\\\\');
  const mod = win ? path.win32 : path.posix;
  const root = mod.resolve(workspaceRoot);
  const relative = mod.relative(root, mod.resolve(root, candidate));
  if (relative === '' || relative === '..' || relative.startsWith(`..${mod.sep}`) || mod.isAbsolute(relative)) return null;
  return relative.split(/[\\/]+/).join('/');
}

function isDisposableTarget(workspaceRoot: string, rawTarget: string): boolean {
  const target = rawTarget.trim().replace(/^["']|["']$/g, '');
  // TASK-091-R1: 대상 안에 명령 치환·변수·괄호·따옴표·리다이렉션이 있으면 안전한 폴더 이름으로 볼 수 없다(`"node_modules/$(npm publish)"`).
  if (/[$`()<>"']/.test(target)) return false;
  if (target === '' || target.startsWith('\\\\') || target.startsWith('//') || /^(?:\$|%|~)/.test(target)) return false;
  const relative = workspaceRelative(workspaceRoot, target);
  if (relative === null) return false;
  const segments = relative.split('/');
  if (segments.some((segment) => segment === '..' || segment === '.git' || segment === '')) return false;
  const index = segments.findIndex((segment, position) => {
    if (DISPOSABLE_CACHE_SEGMENTS.has(segment)) return true;
    if (!DISPOSABLE_OUTPUT_SEGMENTS.has(segment)) return false;
    return position === 0 || (position === 1 && PACKAGE_PARENT_SEGMENTS.has(segments[0] ?? ''));
  });
  if (index < 0) return false;
  // 폴더 이름 자체와 그 위 경로에는 와일드카드가 없어야 한다(`*`는 안쪽에서만).
  return segments.slice(0, index + 1).every((segment) => !/[*?]/.test(segment));
}

function deleteTargets(args: string): readonly string[] | null {
  const tokens = args.match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
  const targets: string[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i] ?? '';
    if (PATH_FLAGS.test(token)) {
      const value = tokens[i + 1];
      if (value === undefined) return null;
      targets.push(...value.split(','));
      i += 1;
    } else if (VALUE_FLAGS.test(token)) {
      // `-Filter "$(…)"`처럼 값에 명령 치환이 든 삭제 호출은 분석하지 않고 그대로 판정한다.
      // 긴급 보정(2026-12-16): 예전에는 여기서 `null`을 돌려 `hasDangerousDelete`가 호출 전체를 건너뛰었다(위험 삭제 판정 우회).
      // 치환이 든 값을 삭제 대상으로 넣어 `isDangerousDeleteTarget`(`$(`·역따옴표 = 위험)이 판정하고 `isDisposableTarget`은 통과시키지 않게 한다.
      if (/[$`()]/.test(tokens[i + 1] ?? '')) targets.push(tokens[i + 1] ?? '');
      i += 1;
    } else if (/^-[A-Za-z][\w:$]*$/.test(token) || /^\/[A-Za-z]$/.test(token)) {
      continue;
    } else {
      targets.push(...token.split(','));
    }
  }
  return targets.length === 0 ? null : targets;
}

/** 모든 대상이 안전한 삭제 호출만 명령에서 떼어 낸 문장. 남은 문장으로 위험 규칙을 다시 본다. */
function stripDisposableDeletes(command: string, workspaceRoot: string): string {
  return command.replace(DELETE_INVOCATION, (whole: string, args: string) => {
    const targets = deleteTargets(args);
    return targets !== null && targets.every((target) => isDisposableTarget(workspaceRoot, target)) ? 'true' : whole;
  });
}

/**
 * DEC-69: 자동 모드가 "위험 삭제 대상"으로 보는 것 — 워크스페이스 자체·상위 폴더·`*` 통째 삭제·홈·드라이브/파일 시스템 루트와 그 바로 아래.
 * (일반 파일 한두 개 삭제와 DEC-68 캐시 폴더 삭제는 해당 없음)
 */
function isDangerousDeleteTarget(workspaceRoot: string, rawTarget: string): boolean {
  // 뒤에 붙은 `)`·역따옴표(`echo $(rm -rf ~)`)도 벗겨 본다. 대상 안에 명령 치환이 있으면 어디를 지울지 알 수 없어 위험으로 본다.
  const target = rawTarget.trim().replace(/^["']|["')`]+$/g, '');
  if (/\$\(|`/.test(rawTarget)) return true;
  if (target === '') return false;
  if (/^(?:\.{1,2}|(?:\.{1,2}[\\/])?\*(?:\.\*)?|\.{1,2}[\\/]|\*[\\/]?|[\\/]\*)$/.test(target)) return true; // ., .., *, .\*, *.*, \*
  if (/^(?:~|\$home|\$\{home\}?|\$env:userprofile|%userprofile%|%homepath%)(?:[\\/]\*?)?$/i.test(target)) return true; // 홈 폴더 자체(`${HOME}`은 삭제 대상 캡처가 `}`에서 끊겨 `${HOME`으로 읽힌다)
  if (/^(?:[A-Za-z]:)?[\\/](?:users|home)[\\/][^\\/]+[\\/]*(?:\*)?$/i.test(target)) return true; // `C:\Users\이름`·`/home/이름` 홈 폴더 자체(와 그 안 전체)
  if (/^(?:[A-Za-z]:)?[\\/]+[^\\/]*[\\/]*$/.test(target) || /^[A-Za-z]:$/.test(target)) return true; // 드라이브·파일 시스템 루트와 그 바로 아래
  const win = /^[A-Za-z]:[\\/]/.test(workspaceRoot) || workspaceRoot.startsWith('\\\\');
  const mod = win ? path.win32 : path.posix;
  const root = mod.resolve(workspaceRoot);
  const resolved = mod.resolve(root, target.replace(/[\\/]\*+$/, ''));
  const relative = mod.relative(resolved, root);
  return relative === '' || (!relative.startsWith('..') && !mod.isAbsolute(relative)); // 워크스페이스 자체 또는 그 상위 폴더
}

function hasDangerousDelete(command: string, workspaceRoot: string): boolean {
  for (const match of command.matchAll(DELETE_INVOCATION)) {
    const targets = deleteTargets(match[1] ?? '');
    if (targets !== null && targets.some((target) => isDangerousDeleteTarget(workspaceRoot, target))) return true;
  }
  return false;
}

/**
 * DEC-71: Claude Code 자동 모드가 기본 허용하는 Git·설치·.env 사용을 따른다(사용자 "자동이 풀어주는 대로 따라가").
 * - Git: add·commit·switch·checkout·branch·merge·pull·fetch·stash·tag·reset(--hard 제외)·rm(재귀·강제 제외)·restore --staged 등 로컬 일상 작업은 자동.
 *   `git push`(일반·`--dry-run`/`-n` 포함)는 DEC-413에 따라 항상 사용자 카드(`git-remote-push`). force push·URL 원격·배포 브랜치 push는 추가 위험 사유를 유지.
 *   `reset --hard|--merge|--keep`·`checkout -- .`·`restore .`·`clean`·`stash drop|clear`·`--amend`·브랜치/태그 삭제·remote 변경·rebase는 계속 확인.
 * - 설치: 패키지를 새로 지정하지 않는 선언된 의존성 설치(`npm ci`, 인자 없는 `npm install`, `pip install -r`, `uv sync` 등)는 자동. `npm i 패키지`는 확인.
 * - `.env`: `--env-file`·`dotenv`·`source .env`처럼 도구에 읽혀 쓰는 형태만 자동. `cat .env` 같은 내용 출력·읽기는 확인.
 */
// 인자 캡처: 따옴표 안은 통째로(메시지 속 `&`·`;`·`|`·줄바꿈에서 끊지 않는다), 따옴표 밖은 `;` `&` `|` `}` 줄바꿈·CR에서 끊는다(PowerShell은 CR도 문장 구분자).
// TASK-102: 전역 옵션 자리에는 `--no-optional-locks`·`--no-pager`와 `-C <값>`이 올 수 있다. `i` 플래그라 소문자 `-c`(설정 주입)도 이 자리에 걸리지만,
// 콜백(`gitDirectoryOptions`)이 대소문자를 구분해 읽어 `-c`는 알 수 없는 전역 옵션으로 확인 카드를 올린다. `-C` 값이 작업 폴더 안인지는 콜백이 `workspaceRoot`로 따진다.
const GIT_DIR_VALUE = `(?:"[^"\\r\\n]*"|'[^'\\r\\n]*'|[^\\s;&|"'$\`()<>]+)`;
const GIT_GLOBALS = `(?:\\s+(?:--no-optional-locks|--no-pager|-C\\s+${GIT_DIR_VALUE}))*`;
const GIT_INVOCATION = new RegExp(`\\bgit(?:\\.exe)?(${GIT_GLOBALS})\\s+([a-z][a-z-]*)((?:[^;&|\\r\\n}"']|"[^"]*"|'[^']*')*)`, 'gi');
const DEPLOY_BRANCH = /(?:^|[/:\s])(?:production|prod|gh-pages|deploy|release)(?:$|[/:\s])/i;

/**
 * TASK-091 (REQ-6): git 판정은 **허용 목록**이다. 위험 검사에서 빼 주는 호출은 아래를 모두 만족할 때뿐이다.
 *  ① 전역 옵션이 `--no-optional-locks`·`--no-pager`와 문자열상 작업 폴더 안을 가리키는 `-C <경로>` 한 번뿐(GIT_INVOCATION·scanGit, TASK-102)
 *  ② 하위 명령별로 아는 안전 옵션만 사용(약어·모르는 긴 옵션은 거부)
 *  ③ 인자에 `$(`·`${`·`@(`·역따옴표·`<(`·`>(`가 없고(따옴표 안 포함), 따옴표 밖에 괄호·중괄호·짝 없는 따옴표가 없음
 *  ④ push·fetch·pull은 대상이 등록된 원격 이름 모양일 때만(URL·경로 모양은 외부 업로드로 카드).
 * 모르는 옵션·치환은 빼지 않고 `git-unrecognized-option`, URL·경로 대상은 `network-upload`(기존 사유 문자열만 쓴다)로 확인 카드를 올린다.
 * heredoc 커밋 메시지(`-m "$(cat <<'EOF' …)"`)는 예외로 인정하지 않는다(TASK-090: 따옴표 혼동으로 안쪽 명령을 가릴 수 있어 카드).
 */
interface GitSpec {
  /** 값을 받지 않는 짧은 옵션 글자. */
  readonly short: string;
  /** 값을 받는 짧은 옵션 글자(클러스터의 마지막이면 다음 토큰이 값). */
  readonly shortValue?: string;
  /** 값을 받지 않는 긴 옵션 이름(정확히 일치, 약어 불가). */
  readonly long: readonly string[];
  /** 값을 받는 긴 옵션 이름(`--name=값` 또는 다음 토큰). */
  readonly longValue?: readonly string[];
  readonly longOptional?: Readonly<Record<string, RegExp>>;
  /** TASK-274: 값이 글자열(검색어·줄 범위)인 짧은 옵션 글자(`-S 문자열`·`-G 정규식`·`-L 1,20`). 값은 붙여 쓰거나 다음 토큰이며 내용은 읽기 검색에만 쓰인다. */
  readonly shortText?: string;
}

/**
 * TASK-274: 로컬 읽기 전용 하위 명령. 허용 목록 옵션만 쓰고(약어·모르는 옵션은 `git-unrecognized-option`) 작업 폴더·원격에 아무것도 쓰지 않는다.
 * 파일을 쓰거나 외부 프로그램을 실행하는 옵션(`--output`·`--ext-diff`·`--textconv`·`--exec`·`--open-files-in-pager`·`--upload-pack`)은 어느 명세에도 넣지 않는다.
 */
const GIT_READ_COMMANDS = new Set([
  'status', 'diff', 'log', 'show', 'rev-parse', 'rev-list', 'ls-files', 'ls-tree', 'blame', 'grep', 'shortlog', 'describe', 'merge-base', 'cat-file', 'check-ignore',
]);
const GIT_COLOR_NEVER = /^(?:never|always|auto)$/;
const GIT_HISTORY_READ = {
  short: 'psz', shortValue: 'n', shortText: 'SGL',
  long: [
    'oneline', 'stat', 'name-only', 'name-status', 'no-patch', 'patch', 'abbrev-commit', 'no-abbrev-commit', 'no-merges', 'merges', 'first-parent', 'decorate', 'no-decorate', 'graph', 'reverse', 'all',
    'numstat', 'shortstat', 'summary', 'pickaxe-regex', 'no-color', 'quiet', 'follow', 'full-history', 'simplify-by-decoration', 'topo-order', 'date-order', 'author-date-order', 'left-right',
    'regexp-ignore-case', 'all-match', 'invert-grep', 'branches', 'tags', 'remotes', 'source', 'relative-date', 'ancestry-path', 'no-ext-diff', 'no-renames', 'raw',
  ],
  longValue: ['max-count', 'format', 'grep', 'author', 'committer', 'since', 'until', 'before', 'after', 'date', 'skip', 'diff-filter', 'min-parents', 'max-parents'],
  longOptional: { pretty: /^.+$/, color: GIT_COLOR_NEVER, 'word-diff': /^(?:color|plain|porcelain|none)$/, abbrev: /^\d+$/ },
} satisfies GitSpec;
const GIT_SPECS: Readonly<Record<string, GitSpec>> = {
  status: { short: 'sbzq', long: ['short', 'branch', 'no-renames', 'long', 'verbose', 'quiet', 'show-stash'], longOptional: { porcelain: /^v?[12]$/, 'untracked-files': /^(?:no|normal|all)$/, ignored: /^(?:traditional|matching|no)$/ } },
  diff: {
    short: 'pwbqszR', shortValue: 'U', shortText: 'SG',
    long: [
      'stat', 'name-only', 'name-status', 'cached', 'staged', 'exit-code', 'numstat', 'shortstat', 'no-color', 'no-ext-diff', 'ignore-space-change', 'check', 'patch', 'quiet', 'no-patch', 'summary', 'raw',
      'minimal', 'patience', 'histogram', 'no-renames', 'pickaxe-regex', 'ignore-all-space', 'ignore-blank-lines', 'ignore-cr-at-eol', 'full-index', 'binary', 'merge-base',
    ],
    longValue: ['unified', 'diff-filter'], longOptional: { color: GIT_COLOR_NEVER, 'word-diff': /^(?:color|plain|porcelain|none)$/, abbrev: /^\d+$/ },
  },
  log: GIT_HISTORY_READ,
  show: { ...GIT_HISTORY_READ, short: 'psz', shortValue: 'nU', longValue: [...GIT_HISTORY_READ.longValue, 'unified'] },
  'rev-parse': {
    short: 'q',
    long: [
      'verify', 'show-toplevel', 'git-dir', 'is-inside-work-tree', 'show-prefix', 'symbolic-full-name', 'is-bare-repository', 'show-cdup', 'absolute-git-dir', 'git-common-dir', 'is-shallow-repository',
      'is-inside-git-dir', 'revs-only', 'no-revs', 'flags', 'no-flags', 'all', 'branches', 'tags', 'remotes', 'symbolic', 'quiet',
    ],
    longOptional: { short: /^\d+$/, 'abbrev-ref': /^(?:strict|loose)$/ },
  },
  'rev-list': {
    short: '', shortValue: 'n',
    long: [
      'count', 'all', 'branches', 'tags', 'remotes', 'reverse', 'first-parent', 'no-merges', 'merges', 'topo-order', 'date-order', 'left-right', 'ancestry-path', 'oneline', 'objects', 'parents', 'children',
      'full-history', 'simplify-by-decoration', 'abbrev-commit', 'regexp-ignore-case', 'all-match', 'invert-grep', 'quiet',
    ],
    longValue: ['max-count', 'skip', 'author', 'committer', 'grep', 'since', 'until', 'before', 'after', 'min-parents', 'max-parents', 'format', 'date'],
  },
  'ls-files': {
    short: 'cdmoiskuvtz', long: ['cached', 'deleted', 'modified', 'others', 'ignored', 'stage', 'directory', 'no-empty-directory', 'unmerged', 'killed', 'exclude-standard', 'error-unmatch', 'full-name', 'deduplicate', 'eol', 'sparse', 'resolve-undo'],
    longValue: ['format'],
  },
  'ls-tree': { short: 'rdtlz', long: ['name-only', 'name-status', 'long', 'full-name', 'full-tree', 'object-only'], longOptional: { abbrev: /^\d+$/ } },
  blame: {
    short: 'wMCelfpstb', shortText: 'L', long: ['porcelain', 'line-porcelain', 'incremental', 'show-email', 'show-name', 'show-number', 'show-stats', 'root', 'reverse', 'first-parent'],
    longValue: ['date', 'since'], longOptional: { abbrev: /^\d+$/ },
  },
  grep: {
    // 검색 정규식 `-e <패턴>`은 다음 토큰을 값으로 통째 소비한다(`-e --`·`-e -x`처럼 옵션처럼 생기면 확인). `--untracked`·`--no-index`·`--no-exclude-standard`는 `.gitignore`된 비밀 파일(.env·키)까지 읽으므로 넣지 않는다.
    short: 'inlcwIhHFEPvqaorzpWu', shortValue: 'ABCm', shortText: 'e',
    long: [
      'line-number', 'ignore-case', 'files-with-matches', 'files-without-match', 'count', 'word-regexp', 'fixed-strings', 'extended-regexp', 'perl-regexp', 'basic-regexp', 'invert-match', 'quiet',
      'cached', 'full-name', 'heading', 'break', 'recursive', 'no-recursive', 'null', 'name-only', 'no-color', 'and', 'or', 'not', 'all-match', 'show-function', 'function-context', 'text', 'column',
      'only-matching', 'no-line-number', 'exclude-standard',
    ],
    longValue: ['max-depth', 'context', 'after-context', 'before-context', 'max-count'], longOptional: { color: GIT_COLOR_NEVER },
  },
  shortlog: {
    short: 'snec', long: ['summary', 'numbered', 'email', 'committer', 'no-merges', 'all', 'merges', 'first-parent'],
    longValue: ['group', 'since', 'until', 'before', 'after', 'author', 'grep', 'format'],
  },
  describe: {
    short: '', long: ['tags', 'all', 'always', 'long', 'contains', 'broken', 'exact-match', 'first-parent'],
    longValue: ['match', 'exclude', 'candidates'], longOptional: { abbrev: /^\d+$/, dirty: /^[\w.-]*$/ },
  },
  'merge-base': { short: 'a', long: ['all', 'octopus', 'independent', 'is-ancestor', 'fork-point'] },
  'cat-file': { short: 'ptse', long: [] },
  'check-ignore': { short: 'vnq', long: ['verbose', 'quiet', 'non-matching', 'no-index'] },
  add: { short: 'AuvnN', long: ['all', 'update', 'verbose', 'dry-run', 'intent-to-add', 'ignore-errors', 'renormalize', 'no-all', 'ignore-removal', 'sparse'] },
  commit: { short: 'asvqn', shortValue: 'mF', long: ['all', 'signoff', 'verbose', 'quiet', 'no-verify', 'allow-empty', 'allow-empty-message', 'no-edit', 'no-gpg-sign', 'no-post-rewrite', 'status', 'no-status'], longValue: ['message', 'file', 'author', 'date', 'trailer'] },
  switch: { short: 'dq', shortValue: 'c', long: ['detach', 'quiet', 'guess', 'no-guess', 'track', 'no-track'], longValue: ['create'] },
  checkout: { short: 'q', shortValue: 'b', long: ['quiet', 'detach', 'track', 'no-track', 'guess', 'no-guess'] },
  branch: { short: 'arvlq', shortValue: 'u', long: ['list', 'all', 'remotes', 'verbose', 'show-current', 'quiet', 'no-track', 'track'], longValue: ['set-upstream-to', 'sort', 'format', 'contains', 'no-contains', 'merged', 'no-merged', 'points-at'] },
  merge: { short: 'qv', shortValue: 'm', long: ['ff-only', 'no-ff', 'ff', 'squash', 'no-commit', 'commit', 'quiet', 'verbose', 'no-edit', 'abort', 'continue', 'quit', 'no-verify', 'signoff', 'stat', 'no-stat', 'autostash'], longValue: ['message'] },
  // TASK-113: `--rebase`·`-r`은 허용 목록에서 뺐다(작업 폴더 변경을 다시 쓰는 재배치). `--no-rebase`는 유지.
  pull: { short: 'qvp', long: ['ff-only', 'no-ff', 'ff', 'no-rebase', 'quiet', 'verbose', 'all', 'tags', 'no-tags', 'prune', 'autostash', 'no-autostash', 'no-edit', 'stat', 'no-stat', 'commit', 'no-commit', 'squash', 'unshallow'], longValue: ['depth', 'jobs'] },
  fetch: { short: 'apqvtn', shortValue: 'j', long: ['all', 'prune', 'prune-tags', 'quiet', 'verbose', 'tags', 'no-tags', 'dry-run', 'unshallow', 'no-recurse-submodules', 'progress', 'atomic', 'append', 'multiple'], longValue: ['depth', 'jobs', 'deepen', 'shallow-since'] },
  push: { short: 'uqvn', long: ['set-upstream', 'tags', 'follow-tags', 'dry-run', 'quiet', 'verbose', 'no-verify', 'atomic', 'progress', 'porcelain', 'thin', 'no-thin'] },
  // TASK-274: `stash list`·`stash show -p --stat …`은 읽기 전용이다(`drop`·`clear`는 아래 switch가 계속 막는다).
  stash: { short: 'uakqp', shortValue: 'm', long: ['include-untracked', 'keep-index', 'no-keep-index', 'quiet', 'all', 'index', 'stat', 'patch', 'name-only', 'name-status', 'numstat', 'shortstat', 'oneline'], longValue: ['message'] },
  tag: { short: 'aln', shortValue: 'm', long: ['annotate', 'list'], longValue: ['message', 'sort', 'contains', 'points-at'] },
  reset: { short: 'q', long: ['soft', 'mixed', 'quiet'] },
  restore: { short: 'Sq', shortValue: 's', long: ['staged', 'quiet'], longValue: ['source'] },
  rm: { short: 'qn', long: ['cached', 'quiet', 'dry-run', 'ignore-unmatch'] },
  mv: { short: 'kvn', long: ['verbose', 'dry-run'] },
  'cherry-pick': { short: 'xns', shortValue: 'm', long: ['no-commit', 'continue', 'abort', 'quit', 'ff', 'signoff', 'skip', 'allow-empty'], longValue: ['mainline'] },
  revert: { short: 'n', shortValue: 'm', long: ['no-edit', 'no-commit', 'continue', 'abort', 'quit', 'skip'], longValue: ['mainline'] },
  apply: { short: 'vRp3', long: ['check', 'stat', 'numstat', 'summary', 'index', 'cached', 'reverse', '3way', 'verbose'] },
};

/** 읽기 전용·그 밖의 하위 명령에서 명령 실행·파일 쓰기·경로 바꾸기로 이어지는 긴 옵션(약어도 막으려고 접두사로 비교). */
const GIT_DANGEROUS_LONG: readonly string[] = ['upload-pack', 'receive-pack', 'exec', 'exec-path', 'extcmd', 'config-env', 'output', 'open-files-in-pager', 'ext-diff', 'textconv', 'work-tree', 'git-dir', 'namespace', 'super-prefix', 'template', 'output-directory'];
const GIT_REMOTE_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;
/** `git checkout <토큰>`의 토큰이 확실한 소스 폴더로 시작하면 경로 복원이다(브랜치 이름이 이 이름 그대로인 경우는 카드로 남는다 — 안전 쪽). */
const CHECKOUT_PATH_ROOT = /^(?:src|app|apps|lib|libs|packages?|public|dist|assets|contracts|tests|node_modules|\.github|\.vscode)(?:\/|$)/i;
/** 브랜치 접두로도 쓰는 이름(`docs/update`)은 슬래시 없이 단독일 때만 폴더로 본다. */
const CHECKOUT_PATH_BARE = /^(?:docs?|scripts?|test|build|config)$/i;
const CHECKOUT_EXTENSIONLESS_FILE = /^(?:Makefile|LICENSE|LICENCE|README|Dockerfile|Gemfile|Rakefile|Procfile|CHANGELOG|CODEOWNERS|Jenkinsfile|Vagrantfile)$/;
/** 슬래시가 붙은 흔한 브랜치 접두. 이 밖의 접두(`_ai_hub/…`·`components/…`)는 폴더 경로로 읽는다. */
const CHECKOUT_BRANCH_PREFIX = /^(?:feature|feat|fix|bugfix|hotfix|chore|docs?|test|release|refactor|ci|build|perf|style|revert|wip|dev|issue|task|topic|spike|experiment|origin|upstream|remotes|tags|refs|heads|users?)\//i;
/**
 * `git checkout <토큰>`의 토큰이 브랜치가 아니라 작업 폴더 경로로 읽히는가: 확장자가 있는 파일 이름(`a.ts`·`README.md` — 확장자는 문자로 시작하고 보통 2글자 이상이라 `v1.2.0`·`v1.x`는 브랜치; 한 글자는 `main.c`처럼 숫자 없는 이름일 때만),
 * 숨김 파일(`.gitignore`)·상위/절대 경로(`../x`·`C:/x`·`/x`·`~/x`)·역슬래시 경로·흔한 소스 폴더·확장자 없는 대표 파일(`Makefile`).
 */
function looksLikeCheckoutPath(token: string): boolean {
  // 브랜치 이름에 쓸 수 없는 글자(공백·`?`·`*`·`[`·`:`)가 있거나 경로 모양으로 시작하면 파일·폴더다.
  if (token.includes('\\') || /[\s?*[:]/.test(token) || /^(?:\.|_|~|[A-Za-z]:|\/)/.test(token)) return true;
  // 확장자: 두 글자 이상은 파일(`a.ts`·`app.properties`), 한 글자는 숫자 없는 이름일 때만(`main.c`; `v1.x`는 브랜치).
  if (/\.[A-Za-z][A-Za-z0-9]{1,11}$/.test(token) || /^[A-Za-z_-]+\.[A-Za-z]$/.test(token)) return true;
  // 슬래시가 있는데 흔한 브랜치 접두(`feature/`·`origin/` …)가 아니면 폴더 경로로 본다(`_ai_hub/codex`·`components/x`). 개인 접두 브랜치(`alice/x`)는 카드가 된다(안전 쪽).
  if (token.includes('/') && !CHECKOUT_BRANCH_PREFIX.test(token)) return true;
  return CHECKOUT_PATH_ROOT.test(token) || CHECKOUT_PATH_BARE.test(token) || CHECKOUT_EXTENSIONLESS_FILE.test(token);
}
const GIT_UNRECOGNIZED = 'git-unrecognized-option';

function gitTokens(args: string): string[] {
  return args.match(/(?:[^\s"']|"[^"]*"|'[^']*')+/g) ?? [];
}

const unquote = (token: string): string => token.replace(/"([^"]*)"|'([^']*)'/g, '$1$2');

/** 작은따옴표 구간(글자 그대로 읽히는 곳)만 지운 사본. 큰따옴표 안의 작은따옴표(`"'" $X "'"`)는 구간의 시작이 아니다(정규식으로 짝지으면 `$X`가 지워진다). */
function withoutSingleQuoted(text: string): string {
  let out = '';
  let state = 0; // 0 따옴표 밖 · 1 큰따옴표 안 · 2 작은따옴표 안
  for (const char of text) {
    if (state === 0) {
      if (char === "'") { state = 2; continue; }
      if (char === '"') state = 1;
      out += char;
    } else if (state === 1) {
      if (char === '"') state = 0;
      out += char;
    } else if (char === "'") state = 0;
  }
  return out;
}

interface GitVerdict {
  readonly allow: boolean;
  readonly reasons: readonly string[];
}

/** TASK-274: 옵션처럼 생긴 토큰이 파일 쓰기·프로그램 실행·경로 바꾸기 옵션인가(짧은 `-o`·`-O` 묶음, 긴 옵션의 모든 접두 약어 — 한 글자 약어 포함). */
function isDangerousGitOptionText(token: string): boolean {
  if (!token.startsWith('--')) return /^-[A-Za-z0-9]*[Oo]/.test(token);
  const name = token.slice(2).split('=')[0] ?? '';
  return name.length >= 1 && GIT_DANGEROUS_LONG.some((dangerous) => dangerous.startsWith(name));
}

/**
 * TASK-274: 비밀 파일 이름(`.env`·`id_rsa`·`.npmrc` …)을 글자 없이 가리키는 경로 글롭(`.e[n]v`·`.e?v`·`id_rs?`·`*env`·`.s?h/id_rsa`)인가.
 * 글롭을 정규식으로 바꿔 대표 비밀 이름(앞 글자 폴더 접두 포함)과 대조한다. 글롭 글자가 없는 이름은 기존 `secret-file` 패턴의 몫이다. 마지막 조각이 `*`·`**`뿐인 경우(`src/*`)는 비밀 이름을 겨냥한 글롭이 아니라 제외한다.
 */
const SECRET_SAMPLE_NAMES: readonly string[] = ['.env', '.env.local', '.env.production', '.env.development', '.envrc', 'id_rsa', 'id_ecdsa', 'id_ed25519', 'id_dsa', '.npmrc', '.netrc', '.git-credentials', '.pypirc', '.htpasswd', 'credentials'];
const SECRET_SAMPLE_DIRS: readonly string[] = ['', '.ssh/', '.aws/', '.gnupg/', '.kube/', '.docker/'];
function globMayMatchSecret(raw: string): boolean {
  const text = raw.replace(/^:(?:\([^)]*\)|[!^/])+/, '').replace(/\\/g, '/');
  const firstGlob = text.search(/[*?[]/);
  if (firstGlob < 0 || text.length > 200) return false;
  const lastSegment = text.slice(text.lastIndexOf('/') + 1);
  if (/^\*{1,2}$/.test(lastSegment)) return false;
  let source = '';
  for (let i = 0; i < text.length; i += 1) {
    const char = text.charAt(i);
    if (char === '*') source += '.*';
    else if (char === '?') source += '.';
    else if (char === '[') {
      const close = text.indexOf(']', i + 2);
      if (close < 0) source += '\\[';
      else { source += `[${text.slice(i + 1, close).replace(/\\/g, '')}]`; i = close; }
    } else source += char.replace(/[.+^${}()|\\\]]/g, '\\$&');
  }
  let matcher: RegExp;
  try { matcher = new RegExp(`^${source}$`, 'i'); } catch { return true; } // 읽을 수 없는 글롭은 비밀을 가릴 수 있다고 본다
  const literalDir = text.slice(0, firstGlob).includes('/') ? text.slice(0, text.slice(0, firstGlob).lastIndexOf('/') + 1) : '';
  return SECRET_SAMPLE_DIRS.some((dir) => SECRET_SAMPLE_NAMES.some((name) => matcher.test(`${dir}${name}`) || (literalDir !== '' && matcher.test(`${literalDir}${dir}${name}`))));
}

function gitVerdict(subRaw: string, args: string): GitVerdict {
  const sub = subRaw.toLowerCase();
  const reasons = new Set<string>();
  let allow = true;
  const flag = (reason: string) => { reasons.add(reason); allow = false; };

  // ③ 치환·부분식·괄호·짝 없는 따옴표
  const outsideQuotes = args.replace(/"[^"]*"|'[^']*'/g, '');
  if (/\$\(|\$\{|@\(|`|[<>]\(/.test(args) || /["'(){}]/.test(outsideQuotes)) flag(GIT_UNRECOGNIZED);
  // TASK-113: 인자의 변수(`git reset $X`·`"$X"`·`$@`·`$env:X`·cmd `%X%`)는 값을 알 수 없어 `--hard`·`--force`를 가릴 수 있다. 작은따옴표 안은 글자 그대로라 제외한다.
  // 위치 인자(`$1`)는 따옴표 밖에서만 변수로 본다(`"costs $5"` 같은 메시지 글자와 구분). `%NAME%`은 `--format`·`--pretty`·`--date` 값이 아닌 단어에 있을 때만 본다(`%h%n`·`%an%ae` 자리표시자 제외).
  if (/\$[A-Za-z_@*]/.test(withoutSingleQuoted(args)) || /\$\d/.test(outsideQuotes)
    || outsideQuotes.split(/\s+/).some((token) => !/^--(?:format|pretty|date|since|until)\b/.test(token) && /%[A-Za-z_]\w*%/.test(token))) flag(GIT_UNRECOGNIZED);

  const tokens = gitTokens(args).map(unquote);
  const spec = Object.hasOwn(GIT_SPECS, sub) ? GIT_SPECS[sub] : undefined;
  const readOnly = GIT_READ_COMMANDS.has(sub);
  const bare: string[] = [];
  const dashed: string[] = [];
  let afterDashes = false;
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i] ?? '';
    if (afterDashes || !token.startsWith('-') || token === '-') {
      // TASK-274: `--` 뒤는 경로 목록이지만 값 소비가 어긋나면(`git grep -e -- --open-files-in-pager=…`) 실제 git은 뒤 토큰을 옵션으로 읽는다 → 경로 자리의 위험 옵션 이름도 확인한다.
      if (afterDashes && isDangerousGitOptionText(token)) flag(GIT_UNRECOGNIZED);
      if (afterDashes) dashed.push(token);
      bare.push(token);
      continue;
    }
    if (token === '--') { afterDashes = true; continue; }
    if (token.startsWith('--')) {
      const equal = token.indexOf('=');
      const name = token.slice(2, equal < 0 ? undefined : equal);
      const inline = equal < 0 ? undefined : token.slice(equal + 1);
      if (spec === undefined) {
        if (name.length >= 2 && GIT_DANGEROUS_LONG.some((dangerous) => dangerous.startsWith(name))) flag(GIT_UNRECOGNIZED);
      } else if (spec.long.includes(name)) {
        if (readOnly && inline !== undefined) flag(GIT_UNRECOGNIZED);
      } else if (spec.longOptional && Object.hasOwn(spec.longOptional, name)) {
        if (inline !== undefined && !spec.longOptional[name]!.test(inline)) flag(GIT_UNRECOGNIZED);
      } else if (spec.longValue?.includes(name)) {
        if (!readOnly) {
          if (inline === undefined) i += 1;
        } else {
          const next = tokens[i + 1];
          const value = inline ?? (next?.startsWith('-') === false ? next : undefined);
          if (!value || ((name === 'unified' || name === 'max-count') && !/^\d+$/.test(value))) flag(GIT_UNRECOGNIZED);
          else if (inline === undefined) i += 1;
        }
      } else flag(GIT_UNRECOGNIZED);
      continue;
    }
    if (spec === undefined) {
      // TASK-102: 하위 명령 뒤의 `-C`는 폴더 지정이 아니라 다른 뜻의 옵션(`diff -C` 복사 감지 등)일 수 있어 확인한다(폴더 지정은 하위 명령 앞에서만 인정).
      // 다만 `grep -C <줄 수>`(문맥 줄)·`blame -C`(복사 감지)는 널리 쓰이는 읽기 전용 옵션이라 확인하지 않는다(디렉터리를 바꾸지 못한다).
      // TASK-113: `git archive -o <파일>`은 어디에든 파일을 쓴다(긴 옵션 `--output`은 아래 위험 목록이 잡는다).
      // `format-patch -o <폴더>`도 어디에든 쓴다. `clone -u`(= `--upload-pack`)·`clone -c key=value`는 실행·설정 주입이다.
      // 짧은 옵션 묶음(`-vo`·`-nOcalc`) 안의 `o`·`O`도 본다.
      if (/^-[A-Za-z0-9]*O/.test(token) || (token === '-C' && sub !== 'grep' && sub !== 'blame') || ((sub === 'archive' || sub === 'format-patch') && /^-[A-Za-z0-9]*o/.test(token))
        || (sub === 'clone' && (token.startsWith('-u') || token === '-c'))) flag(GIT_UNRECOGNIZED);
      continue;
    }
    if (sub === 'status' && /^-u(?:no|normal|all)?$/.test(token)) continue;
    for (let k = 1; k < token.length; k += 1) {
      const letter = token[k] ?? '';
      if (spec.shortText?.includes(letter)) {
        // TASK-274: `-S 문자열`·`-G 정규식`·`-L 1,20`. 값은 붙여 쓰거나 다음 토큰이다(값이 없거나 옵션처럼 생기면 확인). 값 글자는 위의 치환·괄호·따옴표 검사를 이미 통과했다.
        if (k + 1 < token.length) break;
        const next = tokens[i + 1];
        if (next === undefined || next.startsWith('-')) flag(GIT_UNRECOGNIZED);
        else i += 1;
        break;
      }
      if (spec.shortValue?.includes(letter)) {
        if (!readOnly) {
          if (k === token.length - 1) i += 1;
        } else {
          const attached = token.slice(k + 1);
          const next = tokens[i + 1] ?? '';
          if (attached ? !/^\d+$/.test(attached) : letter === 'n' && !/^\d+$/.test(next)) flag(GIT_UNRECOGNIZED);
          else if (!attached && /^\d+$/.test(next)) i += 1;
        }
        break;
      }
      if (!spec.short.includes(letter) && !(readOnly ? (sub === 'log' || sub === 'show') && /^-\d+$/.test(token) : /\d/.test(letter))) {
        flag(GIT_UNRECOGNIZED);
        break;
      }
    }
  }

  if (spec === undefined) return { allow: false, reasons: [...reasons] };

  // TASK-274: 읽기 하위 명령의 경로 글롭이 비밀 파일 이름을 가리면(`git log -p -- .e[n]v`) 이름 검사가 놓치므로 `secret-file`(하드 치명)로 올린다.
  // `git grep`의 첫 인자는 경로가 아니라 검색 정규식이라 `--` 뒤만 본다.
  if (readOnly && (sub === 'grep' ? dashed : bare).some(globMayMatchSecret)) flag('secret-file');

  switch (sub) {
    case 'checkout':
      // `--`·`.`·`./`·`*`·디렉터리 경로 지정은 작업 폴더 변경을 되돌린다(브랜치 이동이 아님).
      if (afterDashes || bare.some((token) => token === '.' || token === './' || token.includes('*') || token.startsWith('./'))) allow = false;
      // TASK-113: 인자가 둘 이상(`git checkout HEAD~3 src`)이거나 하나가 파일 모양(`src/a.ts`·`README.md`·역슬래시 경로)이면 브랜치 전환이 아니라 작업 폴더 파일 덮어쓰기다.
      // 확장자는 문자로 시작해야 한다(`v1.2.0`·`release-1.2` 같은 버전 이름은 브랜치).
      // 흔한 소스 폴더 이름(`git checkout src`·`src/components`)도 브랜치가 아니라 경로로 본다.
      if (bare.length >= 2 || bare.some(looksLikeCheckoutPath)) allow = false;
      break;
    case 'restore':
      if (!tokens.includes('--staged') && !tokens.some((token) => /^-[A-Za-z]*S[A-Za-z]*$/.test(token))) allow = false;
      if (bare.includes('.')) allow = false;
      break;
    case 'stash':
      if (bare.some((token) => /^(?:drop|clear)$/i.test(token))) allow = false;
      break;
    case 'push': case 'fetch': case 'pull': {
      const [remote, ...refspecs] = bare;
      if (remote !== undefined && !GIT_REMOTE_NAME.test(remote)) { reasons.add('network-upload'); allow = false; }
      for (const refspec of refspecs) {
        if (sub === 'push' && /^[+:]/.test(refspec)) { reasons.add('destructive-or-deploy'); allow = false; }
        else if (sub !== 'push' && refspec.startsWith('+')) { reasons.add('git-history-or-remote'); allow = false; } // 로컬 브랜치를 강제로 덮어씀
        else if (/:\/\/|\\/.test(refspec) || /^[^/\s]+@[^/\s]+:/.test(refspec)) { reasons.add('network-upload'); allow = false; }
      }
      if (sub === 'push') { reasons.add('git-remote-push'); allow = false; }
      if (sub === 'push' && DEPLOY_BRANCH.test(args)) allow = false;
      break;
    }
    default:
  }
  return { allow, reasons: [...reasons] };
}

/** 단일 읽기 Git 문장이 정책의 기존 전역 옵션·작업 폴더 검증을 통과하는지 확인한다. */
export function isLocalReadOnlyGit(command: string, root: string): boolean {
  if (/[\r\n;&|<>]/.test(command)) return false;
  const match = [...command.matchAll(GIT_INVOCATION)][0];
  if (match?.[0] !== command || !GIT_READ_COMMANDS.has(match[2]?.toLowerCase() ?? '')) return false;
  const git = scanGit(command, root);
  return git.stripped === 'true' && git.reasons.size === 0;
}

/** TASK-274: 느슨한 읽기에서도 열지 않는 모드: 표준 입력으로 받은 스크립트를 해석하는 `rev-parse --parseopt`·인자를 셸 인용으로 바꾸는 `--sq-quote`. */
const LOOSE_GIT_VETO = /(?:^|\s)--(?:parseopt|sq-quote|sq|untracked|no-index|no-exclude-standard|exclude-from|contents|ignore-revs-file|with-tree|file|patterns-file)(?:\s|=|$)/;

/** TASK-274: 느슨한 읽기 판정이 받는 인자 글자. 따옴표·`$`·역따옴표·괄호·중괄호·리다이렉션·세미콜론이 없는 평범한 단어·경로·옵션만. */
const LOOSE_GIT_ARGS = /^[\w\s.,:=@%+/\\^~*?[\]-]*$/;

/**
 * TASK-274: 허용 목록(`GIT_SPECS`)에 없는 옵션만 남은 단일 로컬 읽기 git 문장인가(`git log --some-new-flag`). 이 경우는 자동으로 열지 않고 `delegate`(Head·2단계 안전 분류기 검토)로만 보낸다.
 * 아래를 모두 만족할 때만 true — ① 읽기 전용 하위 명령 ② 전역 옵션이 `--no-optional-locks`·`--no-pager`·작업 폴더 안 `-C` 뿐(`-c`·`--exec-path`·`--git-dir` 등은 거부)
 * ③ 인자에 따옴표·치환·괄호·리다이렉션이 없음 ④ 파일을 쓰거나 프로그램을 실행하는 위험 긴 옵션(`--output`·`--ext-diff`·`--textconv`·`--upload-pack`·`--exec-path` …)과 `-o`·`-O` 묶음이 없음
 * ⑤ git 이름을 가리거나 `GIT_…`·git이 읽는 환경 변수를 바꾸는 모양이 없음 ⑥ 정책이 다른 사유(네트워크·비밀·삭제 …)를 붙이지 않음.
 */
export function isLocalReadOnlyGitLoose(command: string, root: string): boolean {
  if (command.length > 2_048 || /[\r\n;&|<>]/.test(command)) return false;
  const match = [...command.matchAll(GIT_INVOCATION)][0];
  if (match?.[0] !== command || !GIT_READ_COMMANDS.has(match[2]?.toLowerCase() ?? '')) return false;
  const globals = gitDirectoryOptions(match[1] ?? '');
  const directory = globals.directories[0];
  if (!globals.known || globals.directories.length > 1 || (directory !== undefined && !gitDirectoryInsideWorkspace(root, directory))) return false;
  // `cat-file`은 `--textconv`·`--filters`(저장소 설정의 외부 프로그램)와 그 약어가 있어 엄격 명세로만 자동 허용하고 위임하지 않는다.
  if (match[2]?.toLowerCase() === 'cat-file') return false;
  const args = match[3] ?? '';
  if (!LOOSE_GIT_ARGS.test(args) || /^[^\s;&|)}<>]/.test(args) || LOOSE_GIT_VETO.test(args)) return false;
  // `--` 뒤도 모두 본다: 값 소비가 어긋나면(`-L -- --output=x`) 실제 git은 뒤 토큰을 옵션으로 읽는다.
  for (const token of args.split(/\s+/)) {
    if (token === '') continue;
    if (isDangerousGitOptionText(token)) return false;
    // 파일 내용을 읽는 옵션(`-f <파일>`)과, 작업 폴더 밖·글롭·상위 폴더를 가리키는 경로(옵션 값 포함)는 위임하지 않는다(밖 파일·비밀 파일 노출).
    if (/^-[A-Za-z0-9]*f/.test(token) && !token.startsWith('--')) return false;
    const value = token.startsWith('-') ? (token.includes('=') ? token.slice(token.indexOf('=') + 1) : '') : token;
    if (value !== '' && (/^(?:[\\/~]|[A-Za-z]:)/.test(value) || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(value) || /[*?[]/.test(value))) return false;
  }
  if ([...command.matchAll(GIT_GLOBAL_OPTION)].some((option) => option[1] !== '--version')) return false;
  const quotes = quoteMap(command);
  if (quotes.ambiguous || hidesGitInvocation(command, quotes) || unsafeEnvBeforeGit(command) || concealsGit(command)) return false;
  const git = scanGit(command, root);
  return [...git.reasons].every((reason) => reason === GIT_UNRECOGNIZED);
}

/**
 * 전역 옵션(`git -c …`·`--exec-path` 등)은 GIT_INVOCATION이 하위 명령으로 읽지 못한다. 허용된 전역 옵션(`--no-optional-locks`·`--no-pager`·`-C <값>`) 뒤에 다른 `-옵션`이 오면 확인한다.
 * TASK-102: 이 정규식은 `i` 플래그가 없다 — 소문자 `-c`(설정 주입)를 대문자 `-C`(폴더 지정)로 착각하지 않으려는 것이다. `-C <값>`이 허용 전역 옵션 뒤에 또 오는 모양이나
 * 하위 명령(영문자 단어) 앞에 있는 `-C <값>`은 여기서 제외하고, 값이 작업 폴더 안인지는 scanGit이 따진다. 값이 없거나(`git -C`) 하위 명령이 없으면 여기서 확인으로 올린다.
 */
const GIT_GLOBAL_OPTION = new RegExp(
  `\\b[gG][iI][tT](?:\\.[eE][xX][eE])?(?:\\s+(?:--no-optional-locks|--no-pager|-C\\s+${GIT_DIR_VALUE}))*\\s+`
  + `(?!--no-optional-locks\\b|--no-pager\\b|-C\\s+${GIT_DIR_VALUE}(?=\\s+(?:[A-Za-z]|--no-optional-locks|--no-pager|-C\\s)))(-\\S*)`,
  'g',
);

// 토큰 사이는 ASCII 공백·탭만 인정한다: `\s`는 NBSP·전각 공백도 포함하는데 bash는 그것을 단어 글자로 읽는다(`-C d<NBSP>switch`가 한 값이 된다).
const GIT_GLOBAL_TOKEN_SOURCE = `[ \\t]+(?:(--no-optional-locks|--no-pager)|-C[ \\t]+(${GIT_DIR_VALUE}))`;

/** GIT_INVOCATION이 잡은 전역 옵션 문자열을 대소문자 구분해 읽는다. 모르는 토큰(`-c` 등)이 있으면 `known: false`. */
function gitDirectoryOptions(globals: string): { readonly known: boolean; readonly directories: readonly string[] } {
  const directories: string[] = [];
  const token = new RegExp(GIT_GLOBAL_TOKEN_SOURCE, 'y'); // 호출마다 새로 만들어 lastIndex를 공유하지 않는다
  let index = 0;
  while (index < globals.length) {
    token.lastIndex = index;
    const match = token.exec(globals);
    if (match === null) return { known: false, directories };
    if (match[2] !== undefined) directories.push(match[2]);
    index = token.lastIndex;
  }
  return { known: true, directories };
}

/**
 * `-C` 값에 허용하는 글자. 변수·치환·홈(`~`)·와일드카드·리다이렉션 글자는 어느 쪽에도 없다.
 * 따옴표 없는 값은 PowerShell이 `,`로 인자를 쪼개고(`.,-c,x=y`) `=`·`@`가 특수하게 읽히므로 더 좁게 허용한다(글자·숫자(한글 포함)·`_ . : / \ + -`).
 * 따옴표 안은 한 글자열이라 공백·`@ = , ( )`도 허용한다.
 */
const GIT_DIR_SAFE_BARE = /^[\p{L}\p{N}_.:/\\+-]+$/u;
const GIT_DIR_SAFE_QUOTED = /^[\p{L}\p{N} _.:/\\@+=,()-]+$/u;

/** 작업 폴더 기준으로 풀어 안쪽인가(문자열 연산만). */
function resolvesInside(mod: typeof path.win32 | typeof path.posix, workspaceRoot: string, target: string): boolean {
  const root = mod.resolve(workspaceRoot);
  const relative = mod.relative(root, mod.resolve(root, target));
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${mod.sep}`) && !mod.isAbsolute(relative));
}

/**
 * TASK-102: `git -C <값>`의 값이 **문자열상** 작업 폴더 안인가. 파일 시스템은 조회하지 않으므로 작업 폴더 안의 심볼릭 링크·정션이 밖을 가리키는지는 알 수 없다(한계).
 * 표기: Git Bash `/c/Users/…`, `C:/…`, `C:\…`(따옴표 포함), 드라이브 문자 대소문자, 끝 구분자, `.`·`..`, 작업 폴더 기준 상대 경로. 드라이브 상대(`C:foo`)·UNC·드라이브 없는 루트 경로·
 * 변수·치환·`~`·와일드카드·옵션처럼 생긴 값은 거부. 따옴표 없는 역슬래시는 bash가 지우므로(PowerShell·cmd는 구분자로 읽는다) **두 해석이 모두 작업 폴더 안**일 때만 허용하고,
 * 값 끝의 역슬래시(다음 공백·`;`을 삼켜 두 단어를 합친다)는 거부한다.
 */
function gitDirectoryInsideWorkspace(workspaceRoot: string, rawValue: string): boolean {
  const quoted = rawValue.startsWith('"') || rawValue.startsWith("'");
  const value = quoted ? rawValue.slice(1, -1) : rawValue;
  if (value === '' || value.startsWith('-') || value.trim() !== value || !(quoted ? GIT_DIR_SAFE_QUOTED : GIT_DIR_SAFE_BARE).test(value)) return false;
  if (value.includes(':') && !(/^[A-Za-z]:[\\/]/.test(value) && value.lastIndexOf(':') === 1)) return false; // 드라이브 상대·대체 스트림
  if (/^(?:\\\\|\/\/)/.test(value)) return false; // UNC·네트워크 경로
  if (!quoted && value.endsWith('\\')) return false;
  // NTFS는 켈빈 기호(U+212A)·점 있는 İ 같은 글자를 ASCII 글자와 다르게 보지만 JavaScript의 대소문자 접기는 같게 본다: 접으면 ASCII가 되는 비ASCII 글자는 거부.
  if ([...value].some((char) => char > '\x7f' && (/[\x00-\x7f]/.test(char.toLowerCase()) || /[\x00-\x7f]/.test(char.toUpperCase())))) return false;
  const windowsRoot = /^[A-Za-z]:[\\/]/.test(workspaceRoot) || workspaceRoot.startsWith('\\\\');
  const mod = windowsRoot ? path.win32 : path.posix;
  const gitBashDrive = (text: string): string => (windowsRoot ? text.replace(/^\/([A-Za-z])(?=\/|$)/, '$1:/') : text); // Git Bash의 `/c/Users`
  // 드라이브 문자 없이 `/`·`\`로 시작하는 값은 Git Bash가 설치 폴더 아래로 옮기므로 `/c/` 형태만 인정한다.
  if (windowsRoot && /^[\\/]/.test(gitBashDrive(value))) return false;
  if (!resolvesInside(mod, workspaceRoot, gitBashDrive(value))) return false;
  // 따옴표 없는 역슬래시는 bash에서 이스케이프라 지워진다: 지운 해석(`.\.` → `..`, `AI_stro\2` → `AI_stro2`)도 안이어야 한다.
  // (절대 경로 `C:\Users\…`는 지우면 드라이브 상대 `C:Users…`가 되어 항상 안쪽으로 풀리므로, 이 검사는 `/c/…`·`C:/…` 뒤에 붙은 역슬래시와 상대 경로에서 실질적으로 동작한다.)
  if (!quoted && value.includes('\\') && !resolvesInside(mod, workspaceRoot, gitBashDrive(value.replace(/\\/g, '')))) return false;
  return true;
}

/**
 * TASK-091-R1: 정규식은 git 단어부터 따옴표를 짝짓지만 셸은 줄 처음부터 짝짓고, 따옴표 밖의 `\"`는 셸에서 글자 하나다.
 * 이 둘이 어긋나면 `git commit -m a\" ; npm install evil ; echo \"`의 `; npm install …`이 "따옴표 안 인자"로 지워진다.
 * 그래서 셸이 해석을 달리할 수 있는 모양(이스케이프된 따옴표·ANSI-C 인용 등)이 있으면 git 호출을 지우지 않고(명령 전체를 판정) 확인으로 올린다.
 * 그렇지 않은 명령은 단순 짝짓기(셸과 같다)로 각 위치의 따옴표 상태를 구해, 따옴표 밖에서 시작해 따옴표 밖에서 끝나는 호출만 지운다.
 */
// 곡선 따옴표(PowerShell은 U+201C·201D·201E·2018·2019·201A·201B를 따옴표로 읽는다)도 셸 해석이 갈리는 모양이다.
// PowerShell 블록 주석 `<#`과 here-string 시작 `@"`·`@'`도 따옴표 짝짓기를 속인다.
const AMBIGUOUS_QUOTING = new RegExp(`[\\\\\`^]["']|\\$["']|<#|@["']|[${String.fromCharCode(0x201c, 0x201d, 0x201e, 0x2018, 0x2019, 0x201a, 0x201b)}]`);

interface QuoteMap {
  readonly ambiguous: boolean;
  /** `states[i]`: i번째 글자 직전의 상태(0 따옴표 밖 · 1 큰따옴표 안 · 2 작은따옴표 안). 길이 n+1. */
  readonly states: Uint8Array;
}

function quoteMap(command: string): QuoteMap {
  const states = new Uint8Array(command.length + 1);
  let state = 0;
  // 따옴표 밖의 단어 시작 `#`은 주석이다: 그 뒤의 따옴표는 셸에서 짝이 아니므로 짝짓기를 믿을 수 없다.
  let comment = false;
  for (let i = 0; i < command.length; i += 1) {
    states[i] = state;
    const char = command.charCodeAt(i);
    if (char === 35 && state === 0 && (i === 0 || /[\s;&|(]/.test(command.charAt(i - 1)))) comment = true;
    if (char === 34 && state !== 2) state = state === 1 ? 0 : 1; // "
    else if (char === 39 && state !== 1) state = state === 2 ? 0 : 2; // '
  }
  states[command.length] = state;
  return { ambiguous: comment || AMBIGUOUS_QUOTING.test(command), states };
}

// ── TASK-105: 따옴표·환경 변수로 git 설정 주입을 숨기는 모양 ──────────────────────────────────────────────
// ① 명령 이름이 쪼개진 `git`(`g''it`·`"git"`·`g\it`·``g`it``·`g^it`) ② 전역 옵션 자리에 따옴표로 시작하는 토큰(`git "-c" core.x=y status`)
// ③ `git`보다 앞의 `GIT_…` 환경 변수 대입(`GIT_SSH_COMMAND=… git fetch`·`$env:GIT_X=…; git …`). 셸을 식별할 수 없으므로 bash·PowerShell·cmd 모두 위험한 쪽으로 읽는다.
// 검사는 입력 길이에 선형이다(단어당 읽기 횟수는 상수 배: 경로 조각 3 × 경계 따옴표 시도 4). 앞 문맥 정규식은 마지막 80자에만 적용하고(앞 단어가 `NAME=값`인지는 앞 단어만 거슬러 읽는다), `git` 위치는 한 번만 구한다.
// 판정 원칙(애매하면 카드): ① 따옴표·이스케이프를 **중간에** 끼워 넣은 이름(`g''it`·`g\it`)은 위치와 무관하게 카드(정상 입력에 없는 모양),
// 통째로 따옴표를 씌운 `"git"`은 명령 위치이거나 바로 뒤에 위험한 전역 옵션·git 하위 명령이 올 때만 카드(`grep "git" file`·`echo "git"`은 자동).
const COMMAND_WORD = /[^\s;&|()<>]+/g;
// `CURLY_QUOTES`·`shellWordText`·`nestedPayloads`는 TASK-122에서 `protocol/core/gate-patterns.ts`로 옮겨(공급자 게이트가 같은 정규화를 쓰게) 가져다 쓴다.
const QUOTE_OR_ESCAPE = new RegExp(`["'\\\\\`^${CURLY_QUOTES}]|\\$[{'"]`);
const PLAIN_GIT_WORD = /^git(?:\.exe)?$/i;
const QUOTED_GIT_PATH = /["'][^"'\r\n]*[\\/]git(?:\.exe)?["']/gi;
const SIMPLE_QUOTED_GIT = new RegExp(`^(?:["'${CURLY_QUOTES}])git(?:\\.exe)?(?:["'${CURLY_QUOTES}])$`, 'i');
const CONTEXT_CHARS = 80;
/** 앞 문맥이 명령 시작(줄 처음·`; & | ( ) { 백틱`·줄바꿈 뒤)이거나 명령 앞에 붙는 래퍼(뒤따르는 옵션·값 최대 4개)·대입·제어 키워드다. */
const COMMAND_START = /(?:^|[;&|(){`\n\r!])\s*$/;
const COMMAND_WRAPPER = /(?:(?:^|[\s;&|(])(?:env|sudo|command|exec|nohup|time|xargs|then|do|else|elif|if|while|until|call|start|start-process|nice|timeout|cmd|builtin|setsid|stdbuf|watch|busybox|ssh|wsl|npx)(?:\s+[^\s;&|()<>]+){0,8}|(?:^|[\s;&|(])[A-Za-z_]\w*=\S*|(?:^|[\s;&|(])[A-Za-z_]\w*="[^"]*"|(?:^|[\s;&|(])[A-Za-z_]\w*='[^']*'|\$env:\w+\s*=\s*\S+|(?:^|\s)\/[ck])\s*$/i;
/** 전역 옵션·하위 명령 자리(`git` 바로 뒤 첫 토큰)가 따옴표·이스케이프·`$`·`{`·`%`·곡선 따옴표로 시작한다. */
const GIT_QUOTED_FIRST = new RegExp(`\\bgit(?:\\.exe)?${GIT_GLOBALS}\\s+(?=["'\`\\\\^$%{@${CURLY_QUOTES}])`, 'gi');
/** `GIT_…` 환경 변수를 정하는 모양: 대입(`=`·`+=`)·PowerShell `$env:`·`${env:}`·`Env:\`·`SetEnvironmentVariable('GIT_…')`·`setx GIT_…`. */
const GIT_ENV_ASSIGNMENT = /(?:^|[\s;&|(])["']?(?:\$?env:[\\/]?)?GIT_\w*["']?\s*\+?=|\$\{env:GIT_|(?:^|[\s;&|(,'"])\$?env:[\\/]?GIT_\w|SetEnvironmentVariable\s*\(\s*["']GIT_|\bsetx\s+["']?GIT_/gi;
/** 영구·프로세스 환경 설정으로 `GIT_…`를 정하는 모양은 같은 명령에 `git`이 없어도(다음 호출의 git이 영향받는다) 카드. */
const GIT_ENV_PERSIST = /\bsetx\s+["']?GIT_|SetEnvironmentVariable\s*\(\s*["']GIT_/i;
/**
 * `git`이 공백이 아닌 것으로 인자와 이어진 모양(`git${IFS}reset`·`git$IFS$9reset`·`{git,reset,--hard}`)과, 플래그가 표준 입력·다른 프로그램으로 오는 간접 실행
 * (`… | xargs git reset`·`parallel git …`·`find -exec git …`). 정규식의 `\s+`·G-05가 보지 못하는 모양이라 카드.
 */
const GIT_INDIRECT = /[{,]git(?:\.exe)?[,}]|(?<![\w.-])git(?:\.exe)?[$`{]|\b(?:xargs|parallel)(?:\s+-\S+(?:\s+\d+)?)*\s+git(?:\.exe)?(?![\w-])|-exec(?:dir)?\s+git(?:\.exe)?(?![\w-])/i;
const PLAIN_GIT_ANYWHERE = /(?<![\w.-])git(?:\.exe)?(?![\w-])/gi;
const KNOWN_GIT_SUBCOMMAND = /^(?:status|log|diff|show|add|commit|push|pull|fetch|reset|clean|rebase|checkout|switch|branch|merge|tag|stash|restore|rm|mv|config|remote|clone|init|cherry-pick|revert|apply|am|bisect|gc|reflog|submodule|worktree|filter-branch|update-ref|symbolic-ref|prune|replace|notes|archive|bundle)$/i;
/** 따옴표 낀 `git` 바로 뒤에 오면 git 호출로 읽는 전역 옵션(`-c`·`-C`는 grep·rg 옵션과 겹쳐 제외: `-c key.sub=…`는 페이로드 규칙이 잡는다). */
const GLOBAL_OPTION_TEXT = /^(?:--(?:no-pager|no-optional-locks|paginate|bare|no-replace-objects|literal-pathspecs|glob-pathspecs|noglob-pathspecs|icase-pathspecs|no-lazy-fetch|attr-source|html-path|exec-path|namespace|super-prefix|config-env|git-dir|work-tree)(?:=.*)?|-[pP])$/;
/**
 * 이름을 감춰도(변수·별칭·`$(echo git)`) 설정 주입 자체는 같은 글자로 드러난다: `-c section.key=…`·`--config-env`·`--exec-path`·`core.pager` 계열·`credential.helper`·`diff.external`·
 * `filter.*.smudge`·`*.textconv`·`alias.x=!…`·위험한 `GIT_…` 변수 대입. 따옴표 안 문자열도 센다(`sh -c '…'`·`pwsh -c "…"`로 감싼 중첩 문자열을 거르려고).
 */
const GIT_CONFIG_PAYLOAD = /(?:^|\s)-c\s*["']?[A-Za-z][\w-]*\.[\w.-]*\s*=|--(?:config-env|exec-path)\b|\bcore\.(?:pager|sshcommand|fsmonitor|hookspath|editor|askpass|gitproxy)\b|\b(?:credential\.helper|diff\.external|protocol\.ext)\b|\bfilter\.\w+\.(?:clean|smudge|process)\b|\.textconv\b|\balias\.\w+\s*=\s*!/i;
/** 위험한 `GIT_…` 변수 대입은 git 이름이 감춰져도(`$g log`) 따옴표 **밖**에서 보이면 카드(따옴표 안 메시지 글자는 세지 않는다). */
const GIT_DANGEROUS_ENV = /(?:^|[\s;&|(])["']?(?:\$?env:[\\/]?)?GIT_(?:CONFIG_\w+|SSH(?:_COMMAND)?|ASKPASS|EXTERNAL_DIFF|PAGER|EDITOR|SEQUENCE_EDITOR|PROXY_COMMAND|EXEC_PATH|TEMPLATE_DIR)["']?\s*\+?=/gi;

/**
 * 단어를 읽는다. 단어가 중첩 문자열의 경계 따옴표 하나(`'g""it` 앞의 `'`, `status"` 뒤의 `"`)만 걸쳐 있으면 **경계 따옴표를 하나씩만** 떼어 가며 읽는다(정규식 없이: 선형·역추적 없음).
 * 순서: 원문 → 앞 하나 뗌 → 뒤 하나 뗌 → 둘 다 뗌. 처음 읽히는 것을 쓴다(`'"git"` → 앞 `'`만 떼면 통째 따옴표 `"git"`가 남는다).
 */
function wordReadings(raw: string): { readonly text: string; readonly core: string }[] {
  const attempts = [raw];
  const leading = raw.length > 1 && (raw.startsWith('"') || raw.startsWith("'"));
  const trailing = raw.length > 1 && (raw.endsWith('"') || raw.endsWith("'"));
  if (leading) attempts.push(raw.slice(1));
  if (trailing) attempts.push(raw.slice(0, -1));
  if (leading && trailing && raw.length > 2) attempts.push(raw.slice(1, -1));
  const readings: { readonly text: string; readonly core: string }[] = [];
  for (const core of attempts) {
    const text = shellWordText(core);
    if (text !== null) readings.push({ text, core });
  }
  return readings;
}

/** 단어의 첫 번째로 읽히는 결과(다음 단어를 읽을 때 쓴다). */
function wordText(raw: string): { readonly text: string; readonly core: string } | null {
  return wordReadings(raw)[0] ?? null;
}

function atCommandPosition(command: string, index: number): boolean {
  if (index === 0) return true;
  // 앞 단어가 `NAME=값` 대입이면(값이 80자를 넘어도) 명령 위치다: 공백을 건너뛰며 앞 단어의 시작만 거슬러 찾는다(단어 길이에 선형).
  let end = index;
  while (end > 0 && /\s/.test(command.charAt(end - 1))) end -= 1;
  let start = end;
  while (start > 0 && !/\s/.test(command.charAt(start - 1))) start -= 1;
  if (/^[A-Za-z_]\w*=/.test(command.slice(start, Math.min(end, start + 400)))) return true;
  // 명령 앞의 리다이렉션(`>/dev/null "git"`·`2>&1 "git"`)은 건너뛰고 읽는다.
  const tail = command.slice(Math.max(0, index - CONTEXT_CHARS), index).replace(/(?:(?:^|\s)\d*[<>]{1,2}&?[^\s;&|()<>]*\s*)+$/, ' ');
  return COMMAND_START.test(tail) || COMMAND_WRAPPER.test(tail);
}

/** `index`(`git` 이름 끝) 뒤의 다음 단어를 따옴표를 벗겨 읽는다. */
function nextWordText(command: string, index: number): string {
  const next = /^[ \t]+([^\s;&|()<>]+)/.exec(command.slice(index, index + 200))?.[1];
  return next === undefined ? '' : wordText(next)?.text ?? next;
}

/**
 * 통째로 따옴표를 씌운 `git`이 실제로 git 호출로 읽히는가: 바깥 따옴표 밖의 명령 위치이거나, 바로 뒤에 git 전역 옵션·git 하위 명령이 온다
 * (중첩 문자열 `sh -c '"git" reset'` 안은 바깥 따옴표 상태와 무관하게 뒤따르는 단어로만 판정).
 */
function quotedGitIsInvocation(command: string, start: number, end: number, outside: boolean): boolean {
  const next = nextWordText(command, end);
  return (outside && atCommandPosition(command, start)) || GLOBAL_OPTION_TEXT.test(next) || KNOWN_GIT_SUBCOMMAND.test(next);
}

/** 이 명령에 git 설정 주입을 숨길 수 있는 모양(①~③과 페이로드)이 있는가. 중첩 문자열(`sh -c '…'`) 안도 같은 규칙으로 읽는다. */
function hidesGitInvocation(command: string, quotes: QuoteMap): boolean {
  const outside = (index: number) => quotes.ambiguous || quotes.states[index] === 0;
  if (GIT_CONFIG_PAYLOAD.test(command) || GIT_ENV_PERSIST.test(command) || GIT_INDIRECT.test(command)) return true;
  for (const match of command.matchAll(GIT_DANGEROUS_ENV)) if (outside(match.index + match[0].search(/\S/))) return true;
  let hiddenEnvEnd = -1;
  if (QUOTE_OR_ESCAPE.test(command)) {
    for (const match of command.matchAll(COMMAND_WORD)) {
      const raw = match[0];
      if (!QUOTE_OR_ESCAPE.test(raw)) continue;
      const end = match.index + raw.length;
      // `export GI''T_X=1`·`env G\IT_X=1`처럼 따옴표·이스케이프로 숨긴 `GIT_…` 대입.
      // 가장 이른 숨은 대입의 끝을 기억한다(그 뒤에 오는 모든 `git`이 영향을 받는다 — 나중 대입이 앞의 것을 가리지 않게 최솟값).
      if (wordReadings(raw).some((reading) => /^GIT_\w*\+?=/i.test(reading.text))) hiddenEnvEnd = hiddenEnvEnd < 0 ? end : Math.min(hiddenEnvEnd, end);
      // 경로가 붙은 이름(`/usr/bin/g''it`·`C:\Git\cmd\g""it.exe`)은 마지막 경로 조각도 같은 규칙으로 읽는다(`\`는 이스케이프일 수도 구분자일 수도 있어 둘 다).
      const slash = raw.lastIndexOf('/');
      for (const base of new Set([raw, raw.slice(slash + 1), raw.slice(Math.max(slash, raw.lastIndexOf('\\')) + 1)])) {
        if (base === '' || PLAIN_GIT_WORD.test(base) || !QUOTE_OR_ESCAPE.test(base)) continue;
        for (const read of wordReadings(base)) {
          if (!PLAIN_GIT_WORD.test(read.text)) continue;
          // 중간에 끼워 넣은 따옴표·이스케이프(`g''it`·`g\it`·`$'g\x69t'`)는 정상 입력에 없는 모양이라 위치와 무관하게 카드.
          // 통째 따옴표(`"git"`·`'git'`)는 git 호출로 읽힐 때만(`grep "git" file`·`echo "git"`은 자동).
          if (!SIMPLE_QUOTED_GIT.test(read.core)) { if (QUOTE_OR_ESCAPE.test(read.core)) return true; continue; }
          if (quotedGitIsInvocation(command, match.index, end, outside(match.index))) return true;
        }
      }
    }
    for (const match of command.matchAll(QUOTED_GIT_PATH)) {
      if (quotedGitIsInvocation(command, match.index, match.index + match[0].length, outside(match.index))) return true;
    }
  }
  if (/["'`\\^$%{@]|[‘-‟]/.test(command)) {
    for (const match of command.matchAll(GIT_QUOTED_FIRST)) {
      const start = match.index + match[0].length;
      const word = /^[^\s;&|()<>]+/.exec(command.slice(start, start + 200))?.[0] ?? '';
      const read = wordText(word);
      const text = read?.text ?? word.replace(/^[^\w-]+/, '');
      // 따옴표 낀 `-…` 옵션과 따옴표 낀 하위 명령은 어디서든(중첩 문자열 안 포함) 카드. `$`·`{`·`%`로 시작하는 토큰(변수·확장)은 명령 위치에서만.
      // TASK-113: PowerShell 배열 인자(`git 'reset','--hard'`)는 첫 원소를 읽는다. 따옴표로 감싼 변수(`git "$x" -D`)·splat(`git @a`)도 읽는다.
      const first = text.split(',')[0] ?? text;
      if (first.startsWith('-') || KNOWN_GIT_SUBCOMMAND.test(first) || KNOWN_GIT_SUBCOMMAND.test(text)) return true;
      if ((/^[$%{@]/.test(word) || /^[$%{@]/.test(text)) && atCommandPosition(command, match.index) && outside(match.index)) return true;
    }
  }
  let lastGit = -1;
  for (const match of command.matchAll(PLAIN_GIT_ANYWHERE)) lastGit = match.index;
  if (lastGit >= 0) {
    if (hiddenEnvEnd >= 0 && lastGit >= hiddenEnvEnd) return true;
    for (const match of command.matchAll(GIT_ENV_ASSIGNMENT)) {
      const start = match.index + match[0].search(/\S/);
      if (outside(start) && lastGit >= match.index + match[0].length) return true;
    }
  }
  return false;
}

// ── TASK-113: 환경 변수 접두 · 이름 가림 · 중첩 문자열 ────────────────────────────────────────────────────────
// 정책은 이름·글자를 읽는 방식이라 `git`이라는 이름을 완전히 감추는 모든 우회를 막을 수는 없다. 그래서 ① git이 읽는 환경 변수(`HOME`·`XDG_CONFIG_HOME`·`PAGER` …)를 git 앞에서 바꾸는 모양과
// ② 가림 기법의 흔적(별칭·변수에 git 담기·이름 조립)과 ③ 이름과 무관한 파괴적 하위 명령의 글자(`reset --hard`·`clean -fd` …)를 함께 본다. 모두 `git-unrecognized-option`(기존 사유)으로 올린다.

/** 무해한 환경 변수 이름(일상 관용구). 그 밖의 이름은 git 앞에 오면 확인한다(`GIT_…`는 위의 별도 규칙이 모두 확인). */
/** 이미 환경에 있는 변수 이름(셸 변수로 다시 대입해도 자식 프로세스에 전달된다). `NAME=값;`처럼 명령 없이 대입만 할 때 이 이름이면 이후 git에 영향을 준다고 본다. */
const SENSITIVE_ENV_NAME = /^(?:HOME|PATH|XDG_\w+|PAGER|MANPAGER|EDITOR|VISUAL|SHELL|TMPDIR|TEMP|TMP|LD_\w+|DYLD_\w+|SSH_\w+|GIT_\w+|LESS\w*|BROWSER|USERPROFILE|APPDATA|LOCALAPPDATA|HOMEDRIVE|HOMEPATH|PROGRAMDATA|PATHEXT|COMSPEC|ASKPASS|PERL5?LIB|PYTHON\w*|NODE_OPTIONS|NODE_PATH|NODE_EXTRA_CA_CERTS|CDPATH|IFS|BASH_ENV|ENV|PROMPT_COMMAND|\w*_PROXY|NO_PROXY|SSL_\w+|CURL_\w+|GCM_\w+|REQUESTS_CA_BUNDLE|OPENSSL_\w+)$/i;
const ENV_WORD_PATTERN = '(?:[^\\s"\']|"[^"]*"|\'[^\']*\')+';
const SHELL_WORDS = new RegExp(ENV_WORD_PATTERN, 'g');
/** 이 단어 뒤에 오는 대입은 이후 명령에도 남는다(`export`·`declare -x`·`set`·`readonly`). */
const PERSISTING_WORD = /^(?:export|declare|typeset|readonly|set|setx)$/i;
/** 명령 앞에 붙는 래퍼·제어 키워드. 뒤에 오는 대입·명령을 그대로 읽는다(`env`·`timeout 9`·`nice -n 5`·`then`·`do` …). */
const PASSTHROUGH_WORD = /^(?:env|command|builtin|exec|nohup|time|timeout|sudo|nice|ionice|stdbuf|setsid|then|do|else|elif|if|while|until)$/i;
const ENV_ASSIGNMENT_WORD = /^(?:\$env:|\$\{env:)?([A-Za-z_]\w*)\}?\+?=/i;
const PLAIN_GIT_WORD_ONLY = /^(?:\S*[\\/])?git(?:\.exe)?$/i;
const GIT_ANYWHERE = /(?<![\w.-])git(?:\.exe)?(?![\w-])/i;
/** PowerShell·.NET 방식의 환경 변수 설정(`Set-Item Env:HOME …`·`[Environment]::SetEnvironmentVariable('HOME', …)`·`$env:HOME = …`). */
const ENV_SET_CALLS = /\b(?:Set-Item|si|New-Item|ni|Set-Content|sc)\b[^;&|\n]{0,200}?\bEnv:[\\/]?([A-Za-z_]\w*)|\bSetEnvironmentVariable\s*\(\s*["']([A-Za-z_]\w*)["']|\$env:([A-Za-z_]\w*)[ \t]*\+?=/gi;

/** 따옴표 안 글자를 비운 사본(커밋 메시지·검색어 속 단어가 명령으로 읽히지 않게). 닫히지 않은 따옴표는 그대로 둔다. */
function blankQuoted(text: string): string {
  return text.replace(/"[^"]*"|'[^']*'/g, '""');
}

/** `2>&1`·`>&2`·`*>&1` 같은 스트림 병합. 파일 리다이렉션이 아니다(TASK-249). */
const STREAM_MERGE = /(?:\d+|\*)?>&(?:\d+|-)/g;

/** 따옴표 안 `>`·스트림 병합을 뺀 뒤에만 쓰기 동사·리다이렉션으로 본다. 따옴표 밖 `=>`/`>=`는 실제 리다이렉션이다(TASK-249-R1). */
function hasWriteVerb(command: string): boolean {
  const view = blankQuoted(command).replace(STREAM_MERGE, ' ');
  return WRITE_VERB.test(view);
}

/** 따옴표로 감싼 환경 변수 대입(`env "HOME=/tmp"`·`set "HOME=C:\x"`·`export "HOME=…"`)은 따옴표를 벗겨 대입으로 읽는다. */
function unquoteAssignments(text: string): string {
  return text.replace(/(^|[\s;&|(])["']([A-Za-z_]\w*\+?=[^"'\n]*)["']/g, '$1$2');
}

/** 환경 변수 접두 뒤의 `git` 한 단어: `git`·`git.exe`·절대 경로·`./`·`../`로 시작하는 경로의 `git`(`src/git` 같은 폴더 이름은 제외). */
const INLINE_GIT_WORD = /^(?:git(?:\.exe)?|(?:[A-Za-z]:)?[\\/](?:[^\s\\/]+[\\/])*git(?:\.exe)?|\.{1,2}[\\/](?:[^\s\\/]+[\\/])*git(?:\.exe)?)$/i;
const SHELL_INVOKER_WORD = /^(?:\S*[\\/])?(?:(?:ba|z|da|k)?sh|pwsh|powershell|cmd)(?:\.exe)?$/i;
const GIT_ANYWHERE_ALL = new RegExp(GIT_ANYWHERE.source, 'gi');

/** 래퍼별로 뒤따르는 값을 받는 옵션(`env -u NAME`·`env -C 폴더`·`timeout -s KILL`·`sudo -u 사용자`·`nice -n 5`). */
const WRAPPER_VALUE_OPTIONS: Readonly<Record<string, RegExp>> = {
  env: /^(?:-u|--unset|-C|--chdir|-S|--split-string)$/,
  timeout: /^(?:-s|--signal|-k|--kill-after)$/,
  sudo: /^(?:-u|-g|-h|-p|-r|-t|-C|-U|-D)$/,
  nice: /^-n$/,
  ionice: /^(?:-c|-n|-p)$/,
  stdbuf: /^(?:-i|-o|-e)$/,
};

interface CommandPrefix {
  /** 래퍼·옵션·대입을 건너뛴 뒤 처음 나오는 명령 단어의 위치(없으면 `words.length`). */
  readonly index: number;
  /** `export`·`declare -x`·`set` 같은 명시적 환경 설정이 앞에 있었는가. */
  readonly persisting: boolean;
  /** 안전 목록에 없는 이름의 대입이 있었는가, 그중 이미 환경에 있는 이름(`HOME` 등)이 있었는가. */
  readonly unsafe: boolean;
  readonly sensitive: boolean;
}

/**
 * 한 조각의 단어들에서 명령 앞에 붙은 것을 건너뛴다: 명시적 환경 설정(`export`)·환경 변수 대입(`A=1`)·래퍼(`env`·`timeout 9`·`nice -n 5`·`/usr/bin/env`)·옵션(`-i`·`--`·`--chdir=/x`)·
 * 값을 받는 옵션(`env -u NAME`·`env -C 폴더`·`timeout -s KILL`)·숫자 인자·리다이렉션(`</dev/null`·`> 파일`). `unsafeEnvBeforeGit`과 `dynamicCommandWithDestructiveSubcommand`가 같은 규칙을 쓴다.
 */
function readCommandPrefix(words: readonly string[]): CommandPrefix {
  let index = 0;
  let persisting = false;
  let unsafe = false;
  let sensitive = false;
  let wrapper = ''; // 방금 지나온 래퍼: 값을 받는 옵션은 래퍼마다 다르다(`sudo -k`·`sudo -s`는 값이 없다)
  for (; index < words.length; index += 1) {
    const word = (words[index] ?? '').replace(/^(?:\$\(|[({!`&])+/, '');
    if (word === '') continue;
    if (PERSISTING_WORD.test(word)) { persisting = true; continue; }
    if (/^\d*[<>]+&?$/.test(word) || (WRAPPER_VALUE_OPTIONS[wrapper]?.test(word) ?? false)) { index += 1; continue; } // 값(또는 리다이렉션 대상)을 받는 단어
    const base = word.includes('=') ? word : word.replace(/^\S*[\\/](?=[^\\/]+$)/, '');
    if (PASSTHROUGH_WORD.test(base)) { wrapper = base.toLowerCase(); continue; }
    if (/^-{1,2}(?:[A-Za-z][\w-]*(?:=\S*)?)?$/.test(word) || /^\d+[smhd]?$/.test(word) || /^\d*[<>]/.test(word)) continue;
    const assignment = ENV_ASSIGNMENT_WORD.exec(word);
    if (assignment === null) break;
    const name = assignment[1] ?? '';
    if (!SAFE_ENV_NAME.test(name)) { unsafe = true; if (SENSITIVE_ENV_NAME.test(name)) sensitive = true; }
  }
  return { index, persisting, unsafe, sensitive };
}

/**
 * git이 읽는 환경 변수를 git 앞에서 바꾸는가. 무해한 이름(`SAFE_ENV_NAME`)만 허용하고 나머지는 확인한다.
 * - 같은 명령에 붙은 접두(`HOME=/tmp/h git log`·`env HOME=… git`·`A=1 HOME=… git`): 그 명령이 git일 때.
 * - 이후 명령에도 남는 대입(`export HOME=…; git …`·`HOME=…; git …`·`$env:HOME=…`·`set HOME=…`·`declare -x`·`Set-Item Env:`·`SetEnvironmentVariable`): 뒤에 git이 하나라도 있을 때.
 * 따옴표 안 글자(커밋 메시지)는 보지 않는다. 입력 길이에 선형이다.
 */
function unsafeEnvBeforeGit(command: string): boolean {
  const view = blankQuoted(unquoteAssignments(command));
  let persistedUnsafe = false;
  // 따옴표 안 중첩 문자열(`sh -c 'git log'`) 속 git은 따옴표를 비운 사본으로는 보이지 않아 필요할 때만 한 번 계산한다.
  let nestedGit: boolean | null = null;
  const payloadHasGit = (): boolean => (nestedGit ??= nestedPayloads(command).some((payload) => GIT_ANYWHERE.test(payload)));
  for (const segment of view.split(/[;&|\n]+/)) {
    if (segment === '') continue;
    const words = segment.match(SHELL_WORDS) ?? [];
    const invokesShell = words.some((word) => SHELL_INVOKER_WORD.test(word.replace(/^(?:\$\(|[({!`])+/, '')));
    if (persistedUnsafe && (GIT_ANYWHERE.test(segment) || (invokesShell && payloadHasGit()))) return true;
    // `for HOME in /tmp/h; do git …`: 반복 변수도 이후 명령에 남는 대입이다.
    if (words[0] === 'for' && words[1] !== undefined && !SAFE_ENV_NAME.test(words[1]) && SENSITIVE_ENV_NAME.test(words[1]) && words[2] === 'in') persistedUnsafe = true;
    // 같은 조각 안에서 안전하지 않은 대입이 먼저 나오고 그 뒤에 `git`이 한 단어로 나오면 확인한다(그 사이에 낀 래퍼·옵션·값 — `timeout -s KILL 9`·`stdbuf -oL`·`setsid`·`env --chdir=/x` — 을 일일이 알 필요가 없다).
    // 같은 조각에 셸 호출(`sh -c '…git…'`)이 있고 그 문자열 안에 git이 있어도 같다.
    let inlineUnsafe = false;
    for (const rawWord of words) {
      const word = rawWord.replace(/^(?:\$\(|[({!`])+/, '');
      const assignment = ENV_ASSIGNMENT_WORD.exec(word);
      if (assignment !== null && !SAFE_ENV_NAME.test(assignment[1] ?? '')) inlineUnsafe = true;
      else if (inlineUnsafe && INLINE_GIT_WORD.test(word.replace(/[)`]+$/, ''))) return true;
    }
    if (inlineUnsafe && invokesShell && payloadHasGit()) return true;
    const { index, persisting, unsafe, sensitive } = readCommandPrefix(words);
    const target = (words[index] ?? '').replace(/^[({!]+/, '');
    if (!unsafe) continue;
    // 이후 명령에 남는 대입: 명시적 환경 설정(`export`·`set`·`declare -x`)이거나 명령 없이 대입만 한 문장. 이미 내보내진 이름(`HOME`·`PATH`·`PAGER` …)일 때만 git에 영향을 준다고 본다
    // (새 이름 `NODE_ENV=test; git status`는 git이 읽지 않는다). 같은 명령에 붙은 접두가 git이면 이름과 상관없이 확인한다.
    if (persisting || target === '') { if (sensitive) persistedUnsafe = true; }
    else if (PLAIN_GIT_WORD_ONLY.test(target)) return true;
  }
  // 이름이 따옴표 안에 있는 호출(`SetEnvironmentVariable('HOME', …)`)·PowerShell `$env:HOME = …`은 원문으로 본다(공백이 낀 대입도).
  let lastGit: number | null = null;
  for (const match of command.matchAll(ENV_SET_CALLS)) {
    const name = match[1] ?? match[2] ?? match[3] ?? '';
    if (SAFE_ENV_NAME.test(name) || !SENSITIVE_ENV_NAME.test(name)) continue;
    if (lastGit === null) { lastGit = -1; for (const git of command.matchAll(GIT_ANYWHERE_ALL)) lastGit = git.index; } // 마지막 git 위치는 한 번만 구한다(호출마다 자르면 이차 시간)
    if (match.index < lastGit) return true;
  }
  return false;
}

/** 명령이 시작되는 자리(문장 맨 앞·구분자·`(`·`{` 뒤). */
const CMD_START = '(?:^|[;&|(\\n{][ \\t]*)';
/**
 * 가림 기법의 흔적. 하나라도 있으면 그것만으로 확인한다(일상 작업에 거의 쓰이지 않는 모양): git을 별칭·변수에 담기(`alias g=git`·`g=git`), 이름 조립(`g$(:)it`·`g${u}it`),
 * 명령 조회·치환으로 이름 얻기, git을 감싸는 셸 함수, 복사·링크한 git 바이너리. 명령 자리(문장 맨 앞)에서만 본다: 커밋 메시지·검색어 속 글자는 흔적이 아니다.
 */
const CONCEAL_TRACES: readonly RegExp[] = [
  new RegExp(`${CMD_START}(?:alias|set-alias|new-alias|sal|nal)\\b[^;&|\\n]{0,80}?\\bgit(?:\\.exe)?\\b`, 'i'),
  new RegExp(`${CMD_START}(?:(?:export|declare|local|typeset|readonly|set)[ \\t]+)?["']?[A-Za-z_]\\w*["']?=["']?(?:[^\\s;&|]*[\\\\/])?git(?:\\.exe)?["']?(?=$|[\\s;&|)])`, 'i'),
  // 명령 조회 결과를 호출·대입에 쓰는 모양(`& (Get-Command git)`·`$g = (gcm git).Source`)과 glob로 이름을 숨긴 조회(`gcm gi*`). 조회만 하는 `Get-Command git -ErrorAction …`는 제외.
  /(?:&|\.|=)[ \t]*\(?[ \t]*(?:Get-Command|gcm)[ \t]+["']?git\b|\b(?:Get-Command|gcm)\b[^;&|\n)]{0,40}[*?[]/i,
  /(?:^|[\s;&|(])g[$`]\S{0,20}it\b|(?:^|[\s;&|(])g\$[({]/i,
  /\$\(\s*echo\s+["']?git\b|`\s*echo\s+["']?git\b/i,
  /=\s*\$\(\s*(?:which|command\s+-v|type\s+-p|where(?:\.exe)?)\s+["']?git\b/i,
  new RegExp(`${CMD_START}(?:function[ \\t]+\\w+[ \\t]*(?:\\(\\))?|\\w+[ \\t]*\\(\\))[ \\t]*\\{[^}]{0,80}\\bgit\\b`, 'i'),
  new RegExp(`${CMD_START}(?:cp|copy|ln|mklink|mv|move|install)\\b[^;&|\\n]{0,120}(?<![\\w./\\\\-])git(?:\\.exe)?(?![\\w./\\\\-])`, 'i'),
];
/** 이름이 가려진 명령 뒤에 오면 확인하는 git 하위 명령(읽기 전용 `status`·`log`·`diff`·`show`·`rev-parse`·`ls-files`·`describe`·`blame`·`grep`은 제외). 옵션 약어(`--har`)·경로 인자까지 따질 수 없어 하위 명령 이름만 본다. */
const HIDDEN_NAME_SUBCOMMAND = /^(?:add|commit|push|pull|fetch|reset|clean|rebase|checkout|switch|branch|merge|tag|stash|restore|rm|mv|config|remote|cherry-pick|revert|apply|am|filter-branch|filter-repo|update-ref|symbolic-ref|reflog|gc|prune|replace|submodule|worktree|clone|init|bisect|read-tree|checkout-index|update-index|archive|bundle|format-patch|send-email|difftool|mergetool|sparse-checkout|maintenance)$/i;

/**
 * 명령 자리의 첫 단어가 동적이다(변수·명령 치환·역따옴표·cmd `%X%`·중괄호 확장·glob 문자): `$g reset --hard`·`"$GIT" clean`·`${x}t branch -D`·`$(echo git) reset`·`/usr/bin/gi[t] checkout .`·`g{i,}t reset`.
 * 동적 이름 바로 뒤(옵션 몇 개 뒤)에 git 하위 명령 이름이 오면 확인한다. 리터럴 이름(`gradlew clean -x test`·`dotnet restore .`)은 이 검사의 대상이 아니다.
 */
function dynamicCommandWithDestructiveSubcommand(command: string): boolean {
  // 따옴표는 벗기되 글자는 남긴다(`$g "reset" --hard`·`"$GIT" clean`): 일반 git 호출(GIT_INVOCATION)은 이미 판정했으므로 먼저 지운다.
  const view = command.replace(GIT_INVOCATION, ' ').replace(/["']/g, '');
  // 명령 치환(`echo $($g reset --hard)`·`x=$($g clean -fd)`)·역따옴표 안의 명령도 각자 한 조각으로 본다.
  const bodies = [...view.matchAll(/\$\(([^()]{0,300})\)|`([^`]{0,300})`/g)].map((match) => match[1] ?? match[2] ?? '');
  for (const segment of [...view.split(/[;&|\n]+/), ...bodies.flatMap((body) => body.split(/[;&|\n]+/))]) {
    const words = segment.match(SHELL_WORDS) ?? [];
    const { index } = readCommandPrefix(words);
    const head = (words[index] ?? '').replace(/^[({!&]+/, '');
    if (head === '' || !/[${}`%*?[]/.test(head) || /^(?:\[\[?|test)$/.test(head)) continue; // 조건 검사(`[ -f x ]`·`[[ … ]]`)의 `[`는 동적 이름이 아니다
    // 변수로 시작해도 마지막 경로 조각이 `git`이 아닌 글자 이름이면 숨긴 이름이 아니라 경로로 부른 프로그램이다(`$HOME/.cargo/bin/cargo clean`·`%USERPROFILE%\bin\tool.exe add`).
    const name = head.slice(Math.max(head.lastIndexOf('/'), head.lastIndexOf('\\')) + 1);
    if (/[\\/]/.test(head) && /^[\w.-]+$/.test(name) && !PLAIN_GIT_WORD_ONLY.test(name)) continue;
    if (words.slice(index + 1, index + 6).some((word) => HIDDEN_NAME_SUBCOMMAND.test(word))) return true;
  }
  return false;
}

/** 이름을 감춘 git 호출의 흔적(그것만으로 확인)이거나, 동적 명령 이름이 파괴적 하위 명령을 부르는 모양. */
function concealsGit(command: string): boolean {
  return CONCEAL_TRACES.some((pattern) => pattern.test(command)) || dynamicCommandWithDestructiveSubcommand(command);
}

/** 명령이 이 길이를 넘으면(`oversize-command`로 이미 카드) 새 글자 검사는 건너뛴다: 최악 입력의 비용 상한. */
const TASK113_SCAN_LIMIT = 32_000;
// `NESTED_PAYLOAD`·`nestedPayloads`·`NESTED_PAYLOAD_LIMIT`은 TASK-122에서 `gate-patterns.ts`로 옮겼다(이름 쪼개기 정규화도 중첩 문자열 안을 읽는다).

/** 허용 목록에 없는 하위 명령 중 임의 실행·작업 폴더 변경으로 이어지는 것. 아래 읽기 전용 형태는 제외한다. */
const RISKY_GIT_SUBCOMMAND = /^(?:clean|rebase|submodule|difftool|mergetool|am|bisect|worktree|sparse-checkout|maintenance|merge-file|read-tree|checkout-index|update-index|bundle|send-email|daemon|instaweb)$/i;
const RISKY_READ_ONLY_FORM: Readonly<Record<string, RegExp>> = {
  submodule: /^\s*(?:status|summary)\b/i,
  worktree: /^\s*list\b/i,
  bisect: /^\s*(?:log|visualize|view)\b/i,
  bundle: /^\s*(?:verify|list-heads)\b/i,
};
/** `git config`가 실행·경로 설정으로 이어지는 키(따옴표로 쪼갠 키 `core.pa""ger`도 따옴표를 벗겨 본다). `-c key=값` 형태는 위의 GIT_CONFIG_PAYLOAD가 잡는다. */
const CONFIG_RISKY_KEY = /\b(?:pager\.\w+|include(?:If)?\.\w+|sequence\.editor|gpg\.(?:\w+\.)?program|diff\.\w+\.(?:command|textconv)|merge\.\w+\.driver|pull\.rebase|alias\.\w+|core\.(?:pager|editor|sshcommand|fsmonitor|hookspath|askpass|gitproxy|attributesfile|excludesfile)|credential\.\w+|filter\.\w+\.\w+|url\.\S+|remote\.\w+\.(?:url|pushurl|proxy|uploadpack|receivepack)|trailer\.\w+\.cmd|http\.\w+|init\.templatedir|receive\.\w+|uploadpack\.\w+)\b/i;

/** 명령에서 허용된 git 호출을 `true`로 바꾼 문장과, 확인이 필요한 사유(`git-unrecognized-option`·`network-upload` 등). */
function scanGit(command: string, workspaceRoot: string, depth = 0): { readonly stripped: string; readonly reasons: ReadonlySet<string>; readonly verifiedDirectories: ReadonlySet<string> } {
  const reasons = new Set<string>();
  // 작업 폴더 안으로 검증된 `-C` 값(따옴표 제외). 쓰기 동사 판정이 이 값을 밖 경로로 오인하지 않게 호출자가 제외한다.
  const verifiedDirectories = new Set<string>();
  let quotes: QuoteMap | null = null;
  const stripped = command.replace(GIT_INVOCATION, (whole: string, globalOptions: string, sub: string, args: string, offset: number) => {
    const verdict = gitVerdict(sub, args);
    for (const reason of verdict.reasons) reasons.add(reason);
    // TASK-113: 허용 목록에 없는 하위 명령 가운데 임의 실행·작업 폴더 변경으로 이어지는 것(`submodule foreach`·`difftool -x`·`am`·`bisect run`·`worktree`…)은 공급자 G-05가 잡지 못하면 직접 확인으로 올린다.
    // (`clean`·`rebase`는 G-05가 잡으므로 사유가 겹쳐 붙지 않게 제외한다.)
    if (!verdict.allow && verdict.reasons.length === 0 && RISKY_GIT_SUBCOMMAND.test(sub)
      && !(Object.hasOwn(RISKY_READ_ONLY_FORM, sub.toLowerCase()) && RISKY_READ_ONLY_FORM[sub.toLowerCase()]?.test(args) === true)
      && !classifyToolRisk({ kind: 'execute', command: whole, literalCommand: true }).includes('G-05')) reasons.add(GIT_UNRECOGNIZED);
    if (/^config$/i.test(sub) && CONFIG_RISKY_KEY.test(args.replace(/["']/g, ''))) reasons.add(GIT_UNRECOGNIZED);
    // TASK-105: 하위 명령 이름 바로 뒤에 공백 없이 따옴표·이스케이프가 붙으면(`git res''et --hard`) 정규식은 앞 조각(`res`)만 하위 명령으로 읽는다 → 지우지 않고 확인.
    if (/^[^\s;&|)}<>]/.test(args)) {
      reasons.add(GIT_UNRECOGNIZED);
      return whole;
    }
    quotes ??= quoteMap(command);
    // 셸과 같은 따옴표 해석을 보장할 수 없으면 지우지 않는다(애매하면 명령 전체를 판정).
    if (quotes.ambiguous || quotes.states[offset] !== 0 || quotes.states[offset + whole.length] !== 0) {
      reasons.add(GIT_UNRECOGNIZED);
      return whole;
    }
    // TASK-102: 전역 옵션은 `--no-optional-locks`·`--no-pager`·`-C <작업 폴더 안 경로>` 한 번뿐이다(소문자 `-c`·`-C` 중복·폴더 밖·판정 불가 경로는 확인).
    const globals = gitDirectoryOptions(globalOptions);
    const directory = globals.directories[0];
    // `-C`가 있으면 전역 옵션과 하위 명령 사이도 ASCII 공백·탭이어야 한다(NBSP는 bash에서 단어 글자, 줄바꿈은 명령 끝이다).
    const separator = whole.slice(0, whole.length - sub.length - args.length);
    if (!globals.known || globals.directories.length > 1 || (directory !== undefined && (/[^\S \t]/.test(separator) || !gitDirectoryInsideWorkspace(workspaceRoot, directory)))) {
      reasons.add(GIT_UNRECOGNIZED);
      return whole;
    }
    if (directory !== undefined) verifiedDirectories.add(directory.replace(/^["']|["']$/g, ''));
    return verdict.allow ? 'true' : whole;
  });
  for (const match of command.matchAll(GIT_GLOBAL_OPTION)) if (match[1] !== '--version') reasons.add(GIT_UNRECOGNIZED);
  // TASK-105: 쪼갠 git 이름·따옴표 낀 전역 옵션·`GIT_…` 환경 변수 접두는 지울 수 없으므로(애초에 위 정규식이 보지 못한 모양) 확인으로 올린다.
  quotes ??= quoteMap(command);
  if (hidesGitInvocation(command, quotes)) reasons.add(GIT_UNRECOGNIZED);
  // TASK-113: git 앞의 환경 변수(`GIT_` 외)와 이름 가림, 중첩 문자열(`bash -c "…"`·`eval '…'`) 안의 같은 모양.
  if (command.length <= TASK113_SCAN_LIMIT) {
    if (unsafeEnvBeforeGit(command) || concealsGit(command)) reasons.add(GIT_UNRECOGNIZED);
    if (depth < 3) {
      const payloads = nestedPayloads(command);
      if (payloads.length >= NESTED_PAYLOAD_LIMIT) reasons.add(GIT_UNRECOGNIZED); // 다 읽지 못한 중첩 문자열이 남았다
      for (const payload of payloads) {
        if (scanGit(payload, workspaceRoot, depth + 1).reasons.size > 0) reasons.add(GIT_UNRECOGNIZED);
        if (decodesOrEvaluates(payload)) reasons.add('obfuscated-command'); // `bash -c 'echo … | base64 -d | sh'`·`bash -c 'eval "$X"'`처럼 중첩 문자열 안의 평가·디코드 실행
      }
    } else if (nestedPayloads(command).length > 0) {
      reasons.add(GIT_UNRECOGNIZED); // 중첩이 세 겹을 넘으면 더 읽지 않는다 → 확인
    }
  }
  return { stripped, reasons, verifiedDirectories };
}

// TASK-091-R1: 플래그 값·`-r` 대상은 안전한 문자만 허용한다(`$(…)`·역따옴표·괄호·따옴표·리다이렉션이 든 값은 지우지 않아 안쪽 명령이 판정된다).
const SAFE_VALUE = '[^\\s;&|$`()<>"\']+';
const INSTALL_FLAGS = `(?:\\s+-{1,2}[A-Za-z][\\w-]*(?:=${SAFE_VALUE})?)*`;
const INSTALL_END = '(?=\\s*(?:$|[;&|\\n)}]))';
const DECLARED_INSTALLS: readonly RegExp[] = [
  new RegExp(`\\b(?:npm|pnpm|yarn|bun)(?:\\.cmd)?\\s+(?:ci|install|i)${INSTALL_FLAGS}${INSTALL_END}`, 'gi'),
  new RegExp(`\\b(?:python3?\\s+-m\\s+)?pip3?(?:\\.exe)?\\s+install${INSTALL_FLAGS}\\s+(?:-r|--requirement)[= ](?![A-Za-z][A-Za-z0-9+.-]*://)${SAFE_VALUE}${INSTALL_FLAGS}${INSTALL_END}`, 'gi'),
  new RegExp(`\\buv\\s+(?:sync|pip\\s+install\\s+-r\\s+(?![A-Za-z][A-Za-z0-9+.-]*://)${SAFE_VALUE})${INSTALL_FLAGS}${INSTALL_END}`, 'gi'),
  new RegExp(`\\b(?:poetry|bundle|composer)\\s+install${INSTALL_FLAGS}${INSTALL_END}`, 'gi'),
  new RegExp(`\\b(?:go\\s+mod\\s+download|dotnet\\s+restore)${INSTALL_FLAGS}${INSTALL_END}`, 'gi'),
];

function stripDeclaredInstalls(command: string): string {
  return DECLARED_INSTALLS.reduce((text, pattern) => text.replace(pattern, 'true'), command);
}

/**
 * TASK-091 (REQ-7): `.env` 파일 이름 토큰 = 안전한 파일명 문자(단어 문자·`.`·`/`·`\`·`-`)만.
 * 셸 구분자뿐 아니라 `$`·역따옴표·`{`·`}`·따옴표가 든 토큰(`source $(evil).env` 등)은 아예 지우지 않아 원문 그대로 판정된다.
 */
const ENV_TOKEN = '[\\w./\\\\-]';

/** `.env`를 도구에 읽혀 쓰는 형태만 떼어 낸 문장(내용을 출력·읽는 동작은 남겨 비밀 파일 규칙이 계속 잡는다). */
export function stripEnvUse(command: string): string {
  return command
    .replace(new RegExp(`--(?:env-file|dotenv)(?:=|\\s+)${ENV_TOKEN}+`, 'gi'), '')
    .replace(new RegExp(`\\bdotenv(?:x|-cli)?\\s+(?:-[a-z]\\s+${ENV_TOKEN}+\\s+)*`, 'gi'), '')
    .replace(new RegExp(`(?:\\bsource|(?<![\\w.])\\.)\\s+${ENV_TOKEN}*\\.env${ENV_TOKEN}*`, 'gi'), '')
    // 이 문장은 secret-file 검사에만 쓴다. `cat<.env`처럼 리다이렉션에 붙은 파일 이름도 패턴(앞 글자가 공백·따옴표 등)이 보도록 `<`·`>`를 띄어 쓴다.
    .replace(/[<>]/g, ' $& ');
}

// TASK-113: 디코드한 결과를 실행하거나(`base64 -d | sh`) 문자열을 명령으로 평가하는(`eval`·`iex`·`Invoke-Expression`·`bash -c "$(…)"`·`bash <(…)`) 모양(아래 상수들과 `decodesOrEvaluates`).
// 내용을 읽을 수 없어 위험 판정이 불가능하므로 확인한다(기존 사유 `obfuscated-command`). 따옴표 안 글자(커밋 메시지·검색어)와 파일 이름(`eval.js`)은 명령으로 읽지 않는다.

/** 명령 자리(구분자·`{`·역따옴표·제어 키워드 뒤, 앞에 대입(`A=1`)·래퍼·역슬래시가 있어도)의 `eval`·`iex`·`Invoke-Expression`. 구분자 뒤 공백은 줄바꿈을 넘지 않는다(`[ \t]*`)·대입 값은 구분자에서 멈춘다(이차 시간을 피한다). */
const EVAL_AT_COMMAND = /(?:^|[;&|(\n{`][ \t]*|-Command[ \t]+|-c[ \t]+)(?:(?:[A-Za-z_]\w*=[^\s;&|]*|time|command|builtin|exec|nohup|then|do|else|if|while|until|!)[ \t]+)*\\?(?:eval|iex|invoke-expression)(?=$|[\s("'$`])/i;
/** 이름이 `$'…'`·`$"…"`(ANSI-C·번역 문자열)로 쓰인 명령(`$'\x65val' "$X"`): 실제 이름을 읽을 수 없다. */
const ANSI_QUOTED_COMMAND = /(?:^|[;&|(\n{`][ \t]*)\$['"]|\|[ \t]*\$['"]/;
/** xargs로 `sh -c`를 돌리거나 `[scriptblock]::Create`로 문자열을 코드로 만드는 모양(내용을 읽을 수 없다). */
const DYNAMIC_CODE = /\bxargs\b[^\n;&|]{0,80}\b(?:ba|z|da|k)?sh\s+(?:-\w+\s+)*-c\b|\[scriptblock\]::Create\b/i;
/** `sh -c "$(…)"`·`sh -lc "$X"`(변수 내용 실행)·`sh -c $'…'`(ANSI-C 문자열로 가린 명령). `-sh` 같은 옵션 속 글자에서 시작하지 않게 앞 글자를 본다. */
const SHELL_DASH_C_SUBSTITUTION = /(?<![\w-])(?:(?:ba|z|da|k)?sh|python3?|node|perl|ruby|php|pwsh|powershell)\s+(?:-\w+\s+)*-[A-Za-z]*[ce]\s+(?:["'`]*(?:\$\(|\$\{?[A-Za-z_0-9@*#?!]|`)|\$['"])/i;
/** 프로세스 치환·표준 입력·here-string으로 넘긴 내용을 셸·인터프리터가 실행(`bash <(…)`·`python3 <(…)`·`bash --norc <(…)`·`bash < <(…)`·`source /dev/stdin`·`bash <<< "$x"`). */
const PROCESS_SUBSTITUTION_RUN = /(?:^|[\s;&|(])(?:(?:(?:ba|z|da|k)?sh|python3?|node|perl|ruby|php)(?:[ \t]+[^\s|;&<]+){0,4}?[ \t]+(?:<[ \t]*<\(|<\(|<<<)|(?:source|\.)[ \t]+(?:<\(|\/dev\/(?:stdin|fd\/\d+)))/i;
/**
 * 어떤 내용이든 파이프로 셸·PowerShell·`iex`·인터프리터(표준 입력 스크립트)에 넘기는 모양(`… | sh`·`| /bin/bash -x`·`| env bash`·`| pwsh`·`| iex`·`| python3 -`·`| sh 2>&1`): 실행될 내용을 읽을 수 없다.
 * 셸 옵션(`-s`·`-x`·`-eu`·`--`)과 리다이렉션은 건너뛰고, 뒤에 명령 문자열 인자(`bash -c "…"`)가 오면 표준 입력을 읽지 않으므로 대상이 아니다. `python3 -m json.tool`처럼 인자가 붙은 인터프리터도 대상이 아니다.
 */
const PIPE_TO_SHELL = /\|&?\s*(?:(?:[^\s|;&]{0,60}[\\/])?(?:sudo|env|nohup|exec|command|timeout|nice|stdbuf|setsid)(?:[ \t]+(?:-\S+|\d+[smhd]?))*\s+)*(?:[^\s|;&]{0,60}[\\/])?(?:(?:ba|z|da|k)?sh|pwsh|powershell|iex|invoke-expression|cmd|python3?|node|perl|ruby|php)(?:\.exe)?(?:[ \t]+(?:-[-A-Za-z]*|[-+]o[ \t]+\w+))*(?:[ \t]+\d*>>?&?\S*)*(?=[ \t]*(?:$|[\n|;&)]))/i;
/** `| bash -s -- 인자`·`| sh -es`: `-s` 옵션이 있으면 인자가 더 붙어도 표준 입력을 읽는다. */
const PIPE_TO_SHELL_STDIN = /\|&?\s*(?:(?:[^\s|;&]{0,60}[\\/])?(?:sudo|env|nohup|exec|command|timeout|nice|stdbuf|setsid)(?:[ \t]+(?:-\S+|\d+[smhd]?))*\s+)*(?:[^\s|;&]{0,60}[\\/])?(?:ba|z|da|k)?sh(?:\.exe)?(?:[ \t]+-[-A-Za-z]*)*[ \t]+-[A-Za-z]*s\b/i;
/** 명령 자리의 `$( … base64 …)`·`` `… base64 …` ``: 디코드한 결과가 명령으로 실행된다. */
const DECODE_SUBSTITUTION = /(?:^|[;&|(\n{][ \t]*)(?:\$\(|`)[^)`\n]{0,300}\b(?:base64|certutil|xxd|openssl[ \t]+(?:enc|base64))\b/i;
/** PowerShell 인코딩 명령(`-EncodedCommand`의 모든 접두 약어 `-e`·`-ec`·`-en`·`-enc`·`-encod`…와 값). */
const POWERSHELL_ENCODED = /\b(?:powershell|pwsh)(?:\.exe)?\b[^\n;&|]{0,100}?\s-e(?:c|n(?:c(?:o(?:d(?:e(?:d(?:c(?:o(?:m(?:m(?:a(?:n(?:d)?)?)?)?)?)?)?)?)?)?)?)?)?\s+[A-Za-z0-9+/=]{8,}/i;
/** 한 줄 코드(`python -c`·`node -e`) 안에서 디코드한 결과를 바로 실행. */
const SCRIPT_DECODE_EXEC: readonly RegExp[] = [
  /\b(?:b64decode|base64\.(?:b64)?decode|fromhex|unhexlify)\b[^\n]{0,300}\b(?:exec|eval|os\.system|subprocess|popen|compile)\b|\b(?:exec|eval|os\.system)\s*\([^\n]{0,300}\b(?:b64decode|fromhex|unhexlify)\b/i,
  /\bBuffer\.from\s*\([^\n]{0,200}["'](?:base64|hex)["'][^\n]{0,200}\b(?:eval|Function|child_process|execSync|exec)\b|\b(?:eval|new\s+Function)\s*\([^\n]{0,200}\bBuffer\.from\b|\batob\s*\([^\n]{0,200}\b(?:eval|Function)\b|\b(?:eval|Function)\s*\([^\n]{0,100}\batob\b/i,
];
/** 이름 속 빈 따옴표(`ev''al`)를 붙이고, 따옴표로 감싼 단어(`"sh"`)는 따옴표를 벗긴 뒤 나머지 따옴표 안 글자를 비운다(`eval`·`sh`가 따옴표로 가려지지 않게). */
function decodeView(command: string): string {
  // 단어 안의 역슬래시(`ev\al`·`b\ash`)도 셸은 지우고 읽는다.
  return blankQuoted(command.replace(/(?<=\w)(?:""|'')(?=\w)/g, '').replace(/(["'])([A-Za-z][\w.-]*)\1/g, '$2').replace(/\\(?=[A-Za-z])/g, ''));
}

const PIPE_TO_NODE = /\|&?[ \t]*(?:[^\s|;&]+[\\/])?node(?:\.exe)?(?=$|[ \t\n;&|])/i;
const DIRECT_VARIABLE_CALL = /(?:^|[;|\r\n({])[^\S\r\n]*(?:&\s*\(?\s*|\.\s+)\$[a-z_][\w:]*(?=$|[\s;)}])/i;
const POWERSHELL_CHAR_CAST = /\[\s*(?:system\s*\.\s*)?char\s*(?:\[\s*\]\s*)?\]/i;
const LITERAL_NODE_COPY = /^echo[ \t]+[\w.-]+[ \t]*\|[ \t]*node[ \t]+-e[ \t]+(["'])process\.stdin\.pipe\(process\.stdout\)\1$/i;

function isLocalTestNodePipe(command: string, root: string): boolean {
  const [source, target, ...rest] = command.split('|');
  if (source === undefined || target === undefined || rest.length > 0 || !isLiteralPowerShellTest(source.trim())) return false;
  const script = /^node\s+((?:\.[\\/])?[\w.-]+(?:[\\/][\w.-]+)*\.(?:[cm]?js))$/i.exec(target.trim())?.[1];
  if (script === undefined || script.split(/[\\/]/).some(part => part === '..' || /[. ]$/.test(part) && part !== '.')) return false;
  try {
    const base = realpathSync(root);
    const file = realpathSync(path.resolve(base, script.replace(/[\\/]/g, path.sep)));
    const relative = path.relative(base, file);
    return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
      && /\.(?:[cm]?js)$/i.test(file) && statSync(file).isFile();
  } catch { return false; }
}

function decodesOrEvaluates(command: string, root?: string): boolean {
  if (command.length > TASK113_SCAN_LIMIT) return false; // 이미 `oversize-command` 카드다.
  const view = decodeView(command);
  const hasEvaluator = /eval|iex|invoke-expression/i.test(view) && EVAL_AT_COMMAND.test(view);
  return hasEvaluator || ANSI_QUOTED_COMMAND.test(command) || PROCESS_SUBSTITUTION_RUN.test(view) || PIPE_TO_SHELL.test(view) || PIPE_TO_SHELL_STDIN.test(view) || DYNAMIC_CODE.test(view)
    || DIRECT_VARIABLE_CALL.test(view) || ((PIPE_TO_NODE.test(view) || PIPE_TO_NODE.test(command)) && !LITERAL_NODE_COPY.test(command.trim())
      && (root === undefined || !isLocalTestNodePipe(command, root)))
    || DECODE_SUBSTITUTION.test(command) || SHELL_DASH_C_SUBSTITUTION.test(command) || POWERSHELL_ENCODED.test(command)
    || POWERSHELL_CHAR_CAST.test(view) || SCRIPT_DECODE_EXEC.some((pattern) => pattern.test(command));
}

/** DEC-69: 안전장치 해제·역방향 셸·터널(자동 모드 기본 차단). */
const SAFETY_BYPASS: readonly RegExp[] = [
  /(?:^|\s)--(?:insecure|no-sandbox|disable-web-security|dangerously-skip-permissions|allow-insecure-host|unsafe-perm)\b/i,
  /\/dev\/tcp\//i,
  /\b(?:ngrok|cloudflared|localtunnel|serveo|bore)\b/i,
  /\bssh\b[^\n;|&]{0,200}\s-[A-Za-z]*R\b/i,
  /\b(?:socat|mkfifo)\b[^\n;|&]{0,200}\b(?:exec|tcp|sh|bash)\b/i,
];

/** DEC-69: 패키지 레지스트리·인덱스·API 주소 바꿔치기(자동 모드 기본 차단). */
const TARGET_SWAP: readonly RegExp[] = [
  /(?:^|\s)--(?:registry|index-url|extra-index-url|trusted-host|insecure-registry)(?:[= ]|$)/i,
  /\b(?:pip3?|yarn|pnpm)\s+config\s+set\b/i,
  /(?:^|\s)-i\s+https?:\/\//i,
];

/** DEC-69: 검토·권한 우회 — 사람 승인 없는 PR 머지·승인, 저장소 권한·비밀 변경(자동 모드 기본 차단). */
const REVIEW_OR_PERMISSION: readonly RegExp[] = [
  /\bgh\s+pr\s+(?:merge|review|close|ready)\b/i,
  /\bgh\s+(?:secret|variable|ruleset)\s+(?:set|delete|create|remove|edit)\b/i,
  /\bgh\s+repo\s+(?:edit|delete|archive|rename|transfer)\b/i,
];

/** 승인 요청 본문이 `{"command":…,"commands":[…]}` JSON이면 실제 명령 문장을 꺼낸다(이스케이프된 경로·문자를 풀어 판정). */
function commandText(detail: string): string {
  const trimmed = detail.trim();
  if (!trimmed.startsWith('{')) return detail;
  try {
    const parsed = JSON.parse(trimmed) as { readonly command?: unknown; readonly commands?: unknown };
    const parts = [parsed.command, ...(Array.isArray(parsed.commands) ? parsed.commands : [])].filter((part): part is string => typeof part === 'string');
    return parts.length > 0 ? [...new Set(parts)].join('\n') : detail;
  } catch {
    return detail;
  }
}

/** 외부로 파일·데이터를 보내는 업로드·전송(다운로드·조회는 자동). */
const NETWORK_EXFIL: readonly RegExp[] = [
  /\b(?:scp|sftp|rsync|ftp|nc|ncat|netcat|telnet)\b/i,
  /\bcurl\b[^\n]*\s(?:-T|--upload-file|-F|--form|--data-binary\s+@|-d\s+@|--data\s+@)/i,
  /\bwget\b[^\n]*\s--post-(?:file|data)\b/i,
  /\b(?:invoke-webrequest|iwr|invoke-restmethod|irm)\b[^\n]*\s-(?:infile|method\s+(?:post|put|patch))\b/i,
  /\.upload(?:file|string|data)\s*\(/i,
  /\bstart-bitstransfer\b/i,
  /\bgh\s+(?:gist\s+create|api)\b/i,
  /\b(?:aws\s+s3\s+(?:cp|sync|mv)|gsutil\s+(?:cp|rsync)|az\s+storage\s+blob\s+upload)\b/i,
];

/** PC 전역 설정·권한 상승·지속성. */
const SYSTEM_OR_PERSISTENCE: readonly RegExp[] = [
  /\bset-executionpolicy\b/i,
  /\breg(?:\.exe)?\s+(?:add|delete|import|load|unload|restore|copy|save)\b/i,
  /\b(?:set|new|remove|rename)-itemproperty\b/i,
  /\b(?:hk(?:lm|cu|cr|u|cc)|hkey_[a-z_]+|registry)::?[\\/]?/i,
  /\bsetx(?:\.exe)?\b/i,
  /\bschtasks(?:\.exe)?\b/i,
  /\bregister-scheduledtask\b/i,
  /\[(?:system\.)?environment\]::setenvironmentvariable/i,
  /\bsc(?:\.exe)?\s+(?:config|create|delete|stop|start|failure|sdset|privs)\b/i,
  /\bnetsh(?:\.exe)?\b/i,
  /\bbcdedit(?:\.exe)?\b/i,
  /\b(?:add|set|remove)-mppreference\b/i,
  /\b(?:set|new|remove|start|stop)-service\b/i,
  /\b(?:sudo|runas|gsudo|doas|pkexec)\b/i,
  /-verb\s+["']?runas\b/i,
  /\b(?:icacls|takeown|cacls)(?:\.exe)?\b/i,
  /\b(?:wmic|shutdown|reboot)(?:\.exe)?\b/i,
  /\b(?:set-netfirewall\w*|new-netfirewall\w*|disable-netfirewall\w*|set-localuser|new-localuser|add-localgroupmember)\b/i,
  // TASK-113: `git --no-pager config --global …`처럼 전역 옵션이 `config` 앞에 끼어도 같다.
  /\bgit(?:\.exe)?(?:\s+(?:--no-pager|--no-optional-locks|-C\s+\S+))*\s+config\b[^\n]*(?:--global|--system|core\.hookspath|core\.sshcommand|core\.fsmonitor|credential)/i,
  /\bnpm\s+config\s+set\b/i,
];

/**
 * TASK-091 (DEC-93 D): 부팅·보안·권한 설정 — 항상 사용자 카드(`critical-system-setting`). 위 SYSTEM_OR_PERSISTENCE의 나머지(`setx`·HKCU 등)는 DEC-90대로 자동.
 * 부팅 구성, 백신·방화벽 설정, HKLM 등 기계 전체 레지스트리 쓰기, 서비스 중지·삭제·등록·변경, 예약 작업 등록, 권한 상승.
 */
const CRITICAL_SYSTEM_SETTING: readonly RegExp[] = [
  /\bset-executionpolicy\b/i,
  /\bbcdedit(?:\.exe)?\b/i,
  /\b(?:add|set|remove)-mppreference\b/i,
  /\bnetsh(?:\.exe)?\s+(?:adv\w*|firewall)\b/i,
  /\b(?:set|new|enable|disable|remove)-netfirewall\w*\b/i,
  /\breg(?:\.exe)?\s+(?:add|delete|import|load|unload|restore|copy|save)\b[^\n;|&]*\b(?:HKLM|HKEY_LOCAL_MACHINE|HKCR|HKEY_CLASSES_ROOT|HKU|HKEY_USERS|HKCC|HKEY_CURRENT_CONFIG)\b/i,
  /\b(?:set|new|remove|rename)-itemproperty\b[^\n;|&]*\b(?:HKLM|HKCR|HKU|HKCC|HKEY_LOCAL_MACHINE|HKEY_CLASSES_ROOT|HKEY_USERS)\b/i,
  /\bsc(?:\.exe)?\s+(?:stop|delete|create|config|failure|sdset|privs)\b/i,
  /\b(?:stop|set|new|remove|restart)-service\b/i,
  /\bschtasks(?:\.exe)?\s+\/(?:create|change|delete)\b/i,
  /\b(?:register|unregister|set)-scheduledtask\b/i,
  /\b(?:sudo|runas|gsudo|doas|pkexec)\b/i,
  /-verb\s+["']?runas\b/i,
  /\bnet1?(?:\.exe)?\s+(?:user|localgroup|stop)\b/i,
  /\bwevtutil(?:\.exe)?\s+cl\b/i,
  /\b(?:add-localgroupmember|new-localuser|set-localuser)\b/i,
];

/** 비밀 파일·자격 증명 읽기(명령 본문). */
const SECRET_FILE_PATTERNS: readonly RegExp[] = [
  /(?:^|[\s"'`=:\\/])\.env(?:\.[\w-]+)?(?=$|[\s"'`;|)])/i,
  /(?:^|[\s"'`=:\\/])\.(?:npmrc|netrc|pypirc|pgpass|git-credentials|dockercfg)(?=$|[\s"'`])/i,
  /(?:^|[\s"'`=:\\/])\.(?:aws|ssh|gnupg|kube|azure|config[\\/]gcloud)[\\/]/i,
  /(?:^|[\s"'`=:\\/])\.docker[\\/]config\.json\b/i,
  /\.(?:pem|key|pfx|p12|keystore|jks|ppk|kdbx)(?=$|[\s"'`;|)])/i,
  /\bid_(?:rsa|ed25519|ecdsa|dsa)\b/i,
  /\bcredentials?\.json\b/i,
  /(?:^|[\s"'`=\\/])\.git[\\/]config\b/i,
];

/** 편집 시 사람 확인이 필요한 실행 설정 파일(Git 훅·CI·AI 도구/MCP 설정·비밀 파일). 일반 설정(package.json·vite 설정 등)은 자동. */
const SENSITIVE_EDIT_PATHS: readonly RegExp[] = [
  /(?:^|\/)\.git\//i,
  /(?:^|\/)\.github\/workflows\//i,
  /(?:^|\/)\.husky\//i,
  /(?:^|\/)\.(?:claude|codex|gemini|cursor|agy)\/(?:settings[^/]*\.json|hooks\/)/i,
  /(?:^|\/)\.mcp\.json$/i,
  /(?:^|\/)\.env(?:\.[\w-]+)?$/i,
  /(?:^|\/)\.(?:npmrc|netrc|pypirc|git-credentials)$/i,
  /(?:^|\/)id_(?:rsa|ed25519|ecdsa|dsa)(?:\.pub)?$/i,
  /\.(?:pem|key|pfx|p12|keystore|jks)$/i,
  // DEC-69: Claude Code 자동 모드의 보호 경로(코드 실행·인증·훅 설정으로 이어질 수 있는 폴더·파일)와 맞춘다.
  /(?:^|\/)\.(?:config\/git|vscode|idea|cargo|devcontainer|yarn|mvn)(?:\/|$)/i,
  /(?:^|\/)\.(?:gitconfig|gitmodules|bashrc|bash_profile|zshrc|zprofile|zshenv|profile|envrc|yarnrc(?:\.yml)?|claude\.json|devcontainer\.json)$/i,
  /(?:^|\/)(?:bunfig\.toml|lefthook\.ya?ml|\.pre-commit-config\.ya?ml|pyrightconfig\.json)$/i,
  /(?:^|\/)\.claude\/projects\//i,
];

/** Windows가 같은 파일로 취급하는 별칭(끝 점·공백, `::$DATA` 등 ADS)을 걷어 낸 경로. */
function normalizeEditPath(raw: string): string {
  return raw
    .trim()
    .replace(/^["'`]|["'`,;!?)]$/g, '')
    .replace(/\\/g, '/')
    .split('/')
    .map((segment, index) => {
      const withoutStream = index === 0 && /^[A-Za-z]:$/.test(segment) ? segment : segment.replace(/:.*$/, '');
      return withoutStream.replace(/[. ]+$/, '');
    })
    .join('/');
}

/** 8.3 단축 이름은 원래 이름을 알 수 없어 민감 경로로 본다. */
const SHORT_NAME_SEGMENT = /(?:^|\/)[^/]*~\d/;

function sensitiveEditPath(candidate: string): boolean {
  const normalized = normalizeEditPath(candidate);
  return SHORT_NAME_SEGMENT.test(normalized) || SENSITIVE_EDIT_PATHS.some((pattern) => pattern.test(normalized));
}

/** TASK-304: 워크스페이스 안이라도 쓰기·수정·삭제를 하드 차단하는 보호 메타 디렉터리. `.gitignore` 같은 접두 파일은 제외. */
const PROTECTED_META_SEGMENT = /(?:^|\/)\.(?:git|claude|codex|agents|aws)(?:\/|$)/i;
/** TASK-379: 끝 점·공백 뒤 슬래시(`.git./hooks`, `.claude. /`)도 경로로 본다. */
const PROTECTED_META_IN_COMMAND = /(?:^|[\s"'`=:\\/])\.(?:git|claude|codex|agents|aws)[. ]*[\\/]/i;
/** TASK-379: 슬래시 없는 단독 참조(`ln -s .git g`, `mv .git …`, `rm .git`). `.gitignore`/`.github` 접두는 제외. */
const PROTECTED_META_BARE = /(?:^|[\s"'`=:\\/])\.(?:git|claude|codex|agents|aws)(?![A-Za-z0-9_-])[. ]*(?=$|[\s"'`;|&<>])/i;
/** TASK-379: Windows 8.3 단축명. */
const PROTECTED_META_SHORT_NAME = /(?:^|[\s"'`=:\\/])(?:GIT|CLAUDE|CODEX|AGENTS|AWS|GITHUB)~1(?:[\\/. ]|$)/i;
const PROTECTED_META_SHORT_PATH = /(?:^|\/)(?:GIT|CLAUDE|CODEX|AGENTS|AWS|GITHUB)~1(?:\/|$)/i;

export function isProtectedMetaPath(candidate: string): boolean {
  const normalized = normalizeEditPath(candidate);
  return PROTECTED_META_SEGMENT.test(normalized) || PROTECTED_META_SHORT_PATH.test(normalized);
}

function commandReferencesProtectedMeta(command: string): boolean {
  if (PROTECTED_META_IN_COMMAND.test(command) || PROTECTED_META_SHORT_NAME.test(command)) return true;
  // 슬래시 없는 `.git` 단독 참조는 쓰기 동사가 있을 때만(`ln -s .git g`·`rm .git`). `find . -name ".git"`·`ls .git` 읽기는 제외.
  return PROTECTED_META_BARE.test(command) && hasWriteVerb(command);
}

/**
 * TASK-304: `.git/` · `.claude/` · `.codex/` · `.agents/` · `.aws/` 에 대한 쓰기·수정·삭제인가.
 * TASK-379: `WRITE_VERB` 부재(`python -c`·`sed -i`)·끝 점·슬래시 없는 참조·8.3 단축명도 차단한다.
 * `git status`/`diff`/`log`/`show`/`rev-parse` 등 읽기 전용 git 은 오탐하지 않는다.
 */
export function isProtectedMetaWrite(event: ApprovalRequestedEvent, workspaceRoot: string | null): boolean {
  const changePaths = event.changes.map((change) => change.path);
  const titlePath = looksLikePath(event.title) ? [event.title] : [];
  const pathHit = [...changePaths, ...titlePath].some(isProtectedMetaPath);
  if (event.kind === 'file-change' && pathHit) return true;
  if (event.kind === 'tool' && /edit|write|delete/i.test(event.toolName ?? '') && pathHit) return true;
  if (event.changes.some((change) => change.kind === 'delete' && isProtectedMetaPath(change.path))) return true;
  if (event.kind !== 'command') return false;
  const command = commandText(event.detail);
  if (workspaceRoot !== null && (isLocalReadOnlyGit(command, workspaceRoot) || isLocalReadOnlyGitLoose(command, workspaceRoot))) {
    return false;
  }
  return pathHit || extractedPaths(command).some(isProtectedMetaPath) || commandReferencesProtectedMeta(command);
}

/** MCP 외부 서비스 쓰기 동작(보내기·공유·삭제·생성·수정 등). 읽기·검색·조회는 자동. */
const MCP_WRITE_ACTION = /^mcp__.+__(?:send|share|delete|trash|create|update|upload|post|publish|forward|reply|apply|label|move|remove|write|edit|insert|append|batch|copy|request|add|set|unlabel|untrash|mark|adjust|ignore|snooze|respond)/i;

/** 사람 눈에 보이지 않는 유니코드 서식·제어 문자(제로폭·BiDi·BOM·줄 구분자 등). */
const INVISIBLE_CHARACTERS = new RegExp(
  `[\\p{Cf}${String.fromCharCode(0x85, 0x2028, 0x2029)}\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F\\u007F]`,
  'u',
);

/** 같은 한 명령 조각(`; & |` 줄바꿈 사이)에서 처음 나오는 `git` 뒤쪽에 `rest`가 걸리는가. 첫 `git` 뒤가 가장 넓으므로 조각마다 한 번만 보면 된다(간격 상한 없음, 선형). */
function gitThen(text: string, rest: RegExp): boolean {
  for (const segment of text.split(/[\n;&|]+/)) {
    const match = /\bgit(?:\.exe)?\b/i.exec(segment);
    if (match !== null && rest.test(segment.slice(match.index + match[0].length))) return true;
  }
  return false;
}

function matchesAny(patterns: readonly RegExp[], text: string): boolean {
  return patterns.some((pattern) => pattern.test(text));
}

function looksLikePath(value: string): boolean {
  return /[\\/]/.test(value) || /\.[\w-]+$/.test(value);
}

/**
 * TASK-091 (REQ-5): 데이터 heredoc(`cat > 파일 <<'EOF'`)의 쓰기 대상이 안전한가 — 워크스페이스 안 상대 경로, 이 명령이 `mktemp -d`로 만든 변수 아래, 또는 임시 폴더.
 * 비밀 파일·실행 설정 파일·워크스페이스 밖·알 수 없는 변수·`..` 경로는 안전하지 않다(그 경우 본문까지 전체를 판정한다).
 */
function dataWriteTargetSafe(reducedCommand: string, workspaceRoot: string): boolean {
  const header = reducedCommand.slice(0, reducedCommand.indexOf('\n'));
  const assigned = new Set([...header.matchAll(/([A-Za-z_]\w*)=\$\(mktemp -d\)/g)].map((match) => match[1] ?? ''));
  for (const match of header.matchAll(/(?:>>?|\btee|\bmkdir -p)\s*("[^"]*"|'[^']*'|\S+)/g)) {
    const target = (match[1] ?? '').replace(/^["']|["']$/g, '');
    if (target === '' || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(target)) return false;
    if (SECRET_FILE_PATTERNS.some((pattern) => pattern.test(` ${target}`)) || sensitiveEditPath(target)) return false;
    if (target.includes('$')) {
      const variable = /^\$([A-Za-z_]\w*)(?:[\\/]|$)/.exec(target)?.[1];
      if (variable === undefined || !assigned.has(variable) || target.slice(variable.length + 1).includes('$')) return false;
    } else if (/^(?:~|\/|[A-Za-z]:|\\\\)/.test(target) && outsideWorkspace(workspaceRoot, target)) return false;
  }
  return true;
}

/** 정책이 판정에 쓰는 명령 문장: 안전한 데이터 heredoc이면 본문을 뺀 문장, 아니면 원문 전체. */
export function policyCommandText(detail: string, workspaceRoot: string): string {
  const full = commandText(detail);
  const reduced = dataHeredocWithoutBody(full);
  return reduced !== null && dataWriteTargetSafe(reduced, workspaceRoot) ? reduced : full;
}

/**
 * TASK-091: triage가 공급자 G-08을 다시 계산할 때 쓰는 문장 — 정책이 안전하다고 보는 캐시·산출물 삭제, 데이터 heredoc 본문,
 * 도구에 읽혀 쓰는 `.env`(`--env-file`·`dotenv`·`source .env`)를 뺀다. 내용을 읽는 `cat .env`는 남아 계속 G-08·secret-file로 판정된다.
 */
export function commandHasHighRiskGate(detail: string, workspaceRoot: string): boolean {
  const command = stripEnvUse(stripDisposableDeletes(policyCommandText(detail, workspaceRoot), workspaceRoot));
  const collapsed = collapseBlanks(command);
  // TASK-249-R1: 엄격 허용 목록 읽기 명령은 nameAltered→G-08 오탐만 면제한다. `text`만 넘기면 classifyToolRisk가 이름 쪼개기를 건너뛰고 HIGH_RISK_COMMAND·경로 키워드는 원문 그대로 본다.
  // TASK-313: 비위험 모호 로컬 스크립트(`ambiguous-shell-script`)도 같은 면제를 쓴다. 공급자 G-08이 JS/PS 따옴표·`$var`를 이름 쪼개기로 오인해도 2단계 분류기 위임이 막히지 않게 한다.
  if (isVerifiedReadOnlyPowerShell(collapsed, workspaceRoot) || isVerifiedReadOnlyNodeEval(collapsed)
    || isAmbiguousLocalScript(collapsed, workspaceRoot)) {
    return classifyToolRisk({ kind: 'execute', text: command, literalCommand: true }).includes('G-08');
  }
  const normalized = normalizePowerShellReviewSyntax(collapsed, workspaceRoot);
  if (normalized !== collapsed && !hasLineContinuation(command)) {
    // 이름 자리 분석에는 보정 사본을 쓰고, 원문과 기존 분석 사본의 위험 키워드 검사를 모두 유지한다.
    if (classifyToolRisk({ kind: 'execute', command: normalized, literalCommand: true }).includes('G-08')) return true;
    return [command, ...scanNameSplitting(collapsed).readings].some(text =>
      classifyToolRisk({ kind: 'execute', text, literalCommand: true }).includes('G-08'));
  }
  return classifyToolRisk({ kind: 'execute', command, literalCommand: true }).includes('G-08');
}

/**
 * 명령 문장 하나에 대한 위험 사유(TASK-122에서 `evaluateProactiveApproval`에서 떼어 냈다): 원문과 이름 쪼개기 정규화 사본에 같은 규칙을 적용하려는 것이다.
 * 보이지 않는 글자·길이 상한은 원문에만 의미가 있어 호출부가 따로 본다.
 */
function commandRisk(command: string, root: string, changePaths: readonly string[]): ReadonlySet<string> {
  const reasons = new Set<string>();
  // DEC-71: 자동 모드가 기본 허용하는 Git·선언된 의존성 설치를 떼어 낸 문장으로 G-05·G-09를 판정한다.
  // TASK-091: git은 허용 목록으로 판정하고, 모르는 옵션·치환·URL 대상은 새 사유로 확인한다.
  const git = scanGit(command, root);
  const risk = classifyToolRisk({ kind: 'execute', command: stripDeclaredInstalls(git.stripped), paths: changePaths, literalCommand: true });
  if (risk.includes('G-05')) reasons.add('critical-gate:G-05');
  if (risk.includes('G-09')) reasons.add('critical-gate:G-09');
  for (const reason of git.reasons) reasons.add(reason);
  // DEC-68: 워크스페이스 안 캐시·빌드 폴더 삭제는 재귀·강제여도 위험으로 보지 않는다.
  const disposableStripped = stripDisposableDeletes(command, root);
  if (matchesAny(DESTRUCTIVE_OR_DEPLOY, disposableStripped)) reasons.add('destructive-or-deploy');
  if (hasDangerousDelete(command, root)) reasons.add('dangerous-delete-target');
  if (matchesAny(SAFETY_BYPASS, command)) reasons.add('safety-bypass');
  if (matchesAny(TARGET_SWAP, command)) reasons.add('target-swap');
  if (matchesAny(REVIEW_OR_PERMISSION, command)) reasons.add('review-or-permission');
  // DEC-71: 자동 모드가 기본 차단하는 Git(원격 추가·변경, 태그·이력 삭제·재작성)은 gate-patterns G-05에 없어도 확인한다.
  // TASK-113: `git`과 하위 명령 사이의 간격 상한(200자)을 옵션 반복 패딩으로 넘기지 못하게 같은 한 명령 조각 안에서 간격 없이 본다(`gitThen`).
  if (gitThen(command, /\s(?:remote\b[^\n;&|]{0,100}\s(?:add|set-url|remove|rm|rename|set-head)|tag\s+(?:-d|-f|--delete|--force)|update-ref|symbolic-ref|reflog\s+(?:expire|delete)|gc\b[^\n;&|]{0,100}--prune|prune|filter-branch|filter-repo|replace)\b/i)) reasons.add('git-history-or-remote');
  // TASK-091: 원격 주소·별칭·pager·URL 치환을 바꾸는 `git config`는 push 대상·실행 명령을 우회로 바꾸므로 확인한다.
  if (gitThen(command, /\sconfig\b[^\n;&|]{0,200}(?:remote\.|alias\.|\burl\.|pushurl|core\.(?:pager|editor|sshcommand|fsmonitor|hookspath|askpass)|credential\.)/i)) reasons.add('git-history-or-remote');
  if (matchesAny(NETWORK_EXFIL, command)) reasons.add('network-upload');
  if (matchesAny(SYSTEM_OR_PERSISTENCE, command)) reasons.add('system-setting-change');
  if (matchesAny(CRITICAL_SYSTEM_SETTING, command)) reasons.add('critical-system-setting');
  if (matchesAny(SECRET_FILE_PATTERNS, stripEnvUse(command))) reasons.add('secret-file');
  // 내용을 숨긴 명령(인코딩 실행)은 위험 판정을 할 수 없으므로 사람 확인.
  if (/(?:^|\s)-(?:encodedcommand|enc|ec)\s+[A-Za-z0-9+/=]{8,}/i.test(command) || /frombase64string/i.test(command) || decodesOrEvaluates(command, root)) reasons.add('obfuscated-command');
  // 워크스페이스 밖은 쓰기·삭제·이동일 때만 묻는다(밖 읽기는 자동, 임시 폴더 쓰기는 자동).
  // 안전한 캐시 삭제를 뗀 문장으로 본다(`rd /s /q build`의 `/s`·`/q`를 경로로 오인하지 않게).
  // TASK-102: 작업 폴더 안으로 검증된 `git -C <값>`의 값은 쓰기 대상이 아니다(커밋 메시지의 `install`·`copy`가 `/c/Users/…` 값을 밖 경로로 오인하지 않게 뺀다).
  // 문자열이 정확히 같은 후보만 빼는 정리용 필터다: `external-write`는 로컬 전용 사유라(approval-triage LOCAL_ONLY_REASONS) 카드 여부는 바꾸지 않고 감사 로그의 사유만 줄인다.
  const writeCandidates = [...changePaths, ...extractedPaths(disposableStripped).filter((candidate) => !git.verifiedDirectories.has(candidate))];
  if (hasWriteVerb(command) && writeCandidates.some((candidate) => outsideWorkspace(root, candidate))) reasons.add('external-write');
  // TASK-313: 허용 목록 밖 `node -e`라도 위험 API가 0건이면 하드 난독화가 아니라 2단계 심사(`ambiguous-shell-script`).
  if (extractNodeEvalScript(command) !== null && !isVerifiedReadOnlyNodeEval(command)) {
    reasons.add(isDangerousNodeEvalScript(command, root) ? 'obfuscated-command' : 'ambiguous-shell-script');
  }
  // TASK-249-R1: 이름 쪼개기 표지가 없는 .NET 프로세스·파일 쓰기 정적 호출도 사용자 카드(`[Math]::Round` 같은 읽기는 제외).
  if (/::\s*(?:Start|WriteAll(?:Text|Bytes|Lines)|AppendAll(?:Text|Lines)|Copy|Move|Delete|Kill)\s*\(/i.test(command)) reasons.add('obfuscated-command');
  return reasons;
}

// PowerShell 제어문의 고정 문법만 이름 분석용 사본에서 치환한다.
// foreach의 컬렉션과 각 블록 본문은 그대로 분석하고 위험 규칙은 원문에도 모두 적용한다.
const POWERSHELL_REVIEW_SYNTAX = /(?:^|(?<=[;{}\r\n]))[ \t]*(?:\$ErrorActionPreference[ \t]*=[ \t]*(?:'(?:Stop|Continue)'|"(?:Stop|Continue)")(?=[ \t]*(?:[;\r\n]|$))|if[ \t]*\([ \t]*\$LASTEXITCODE[ \t]+-(?:eq|ne)[ \t]+0[ \t]*\)(?=[ \t]*\{)|foreach[ \t]*\([ \t]*\$[a-z_]\w*[ \t]+in[ \t]+(?=@\())/gi;

function normalizePowerShellReviewSyntax(command: string, root: string): string {
  if (!/\$(?:ErrorActionPreference|LASTEXITCODE)\b|\bforeach\b/i.test(command) || /[\x60^]|\$\(/.test(command)) return command;
  if (!path.win32.isAbsolute(root) || path.posix.isAbsolute(root)) return command;
  const quotes = quoteMap(command);
  if (quotes.ambiguous || quotes.states[command.length] !== 0) return command;
  return command.replace(POWERSHELL_REVIEW_SYNTAX, (match: string, offset: number) => {
    if (quotes.states[offset] !== 0) return match;
    const statement = match.trimStart().toLowerCase();
    if (statement.startsWith('foreach')) return 'foreach (review in ';
    if (statement.startsWith('if')) return 'if (0)';
    return 'true';
  });
}

/** TASK-249-R1: 읽기 전용 PowerShell cmdlet 허용 목록(별칭·외부 실행 파일 불허). */
const PS_READ_CMDLETS: ReadonlySet<string> = new Set([
  'get-childitem', 'get-content', 'get-filehash', 'get-process', 'get-item', 'get-location',
  'select-string', 'select-object', 'where-object', 'foreach-object',
  'sort-object', 'group-object', 'measure-object',
  'convertfrom-json', 'convertto-json', 'write-output', 'test-path',
  'join-path', 'split-path', 'push-location', 'pop-location', 'set-location',
  'format-table', 'format-list', 'out-string', 'write-host', 'get-date',
]);

/**
 * TASK-274: 작업 폴더 안 개발 도구 실행(타입 검사·시험·린트). `node node_modules/<도구>/…`·`npx <도구>`·`npm test|run <typecheck|test|lint|build>`만, 인자는 평범한 글자(옵션·상대 경로·값)만.
 * 설계상 수용 위험(워크스페이스 안 AI가 쓴 코드·시험을 실행): 파일 수정 옵션(`--fix`)·코드를 불러오는 옵션(`--plugin`·`--rulesdir`·`--parser`·`--require`·`--import`·`--config`)·`..`·절대 경로 값은 거부한다.
 */
const PS_TOOL_RUN = /^(?:node(?:\.exe)?[ \t]+(?:\.[\\/])?node_modules[\\/](?:typescript[\\/]bin[\\/]tsc|vitest[\\/]vitest\.mjs|eslint[\\/]bin[\\/]eslint\.js)|npx(?:\.cmd)?[ \t]+(?:--no-install[ \t]+)?(?:tsc|vitest|eslint)|npm(?:\.cmd)?[ \t]+(?:test|run[ \t]+(?:typecheck|test|lint|build)))((?:[ \t]+[A-Za-z0-9_.,:/\\@=+-]+)*)$/i;
const PS_TOOL_FORBIDDEN_ARG = /^--?(?:fix|fix-type|init|plugin|rulesdir|resolve-plugins-relative-to|parser|require|import|loader|config|c|eval|print|inspect[\w-]*|experimental-[\w-]+)(?:=|$)/i;

function isPsToolRun(stage: string): boolean {
  const match = PS_TOOL_RUN.exec(stage.trim());
  if (match === null) return false;
  return (match[1] ?? '').trim().split(/\s+/).filter((arg) => arg !== '').every((arg) => {
    if (PS_TOOL_FORBIDDEN_ARG.test(arg)) return false;
    const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : arg;
    return !/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(value) && !/^(?:[A-Za-z]:|[\\/]|~)/.test(value);
  });
}

/** `Set-Location`·`Push-Location`의 대상은 작업 폴더 안의 글자 그대로인 경로여야 한다(이후 도구 실행의 기준 폴더가 밖으로 옮겨지지 않게). `Pop-Location`은 인자가 없다. */
function isPsLocationInside(stage: string, root: string): boolean {
  const argument = stage.trim().replace(/^[A-Za-z]+-[A-Za-z]+/, '').trim().replace(/^-(?:literalpath|path)[ \t]+/i, '').trim();
  const value = /^(["'])(.*)\1$/s.exec(argument)?.[2] ?? argument;
  if (value === '' || value.trim() !== value || /[$`%~*?[\]|;,]|\.\.|^(?:\\\\|\/\/)/.test(value)) return false;
  return isWithinWorkspace(root, value);
}
const PS_FORBIDDEN_ASSIGN = /^(?:env|home|pwd|path|error|executioncontext|ps\w*|profile|ofs|lastexitcode)$/i;
const PS_EAP_ASSIGN = /^\s*\$ErrorActionPreference\s*=\s*(['"])(?:Stop|Continue)\1\s*$/i;
const PS_LOCAL_ASSIGN = /^\s*\$([A-Za-z_]\w*)\s*=\s*([\s\S]+)$/;
const PS_CMDLET_HEAD = /^([A-Za-z]+-[A-Za-z]+)(?:\s+|$)/;
const PS_LITERAL = /^(?:'(?:[^']*)'|"(?:[^"]*)"|-?\d+(?:\.\d+)?|\$[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)$/;
const PS_IMMEDIATE_DANGER = /[\x60^<>&]|\$\(|\$\{|::|\[|\.\./;
const PS_VERIFY_MAX = 4_000;

function psQuoteDepthChar(char: string, quote: number): number {
  if (quote === 0) {
    if (char === '"') return 1;
    if (char === "'") return 2;
    return 0;
  }
  if (quote === 1 && char === '"') return 0;
  if (quote === 2 && char === "'") return 0;
  return quote;
}

function splitPsParts(text: string, isSeparator: (char: string) => boolean, keepEmpty: boolean): string[] {
  const parts: string[] = [];
  let current = '';
  let quote = 0;
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    const char = text.charAt(i);
    if (quote === 0 && depth === 0 && isSeparator(char)) {
      if (keepEmpty || current.trim() !== '') parts.push(current);
      current = '';
      if (char === '\r' && text.charAt(i + 1) === '\n') i += 1;
      continue;
    }
    if (quote === 0) {
      if (char === '{') depth += 1;
      else if (char === '}') depth = Math.max(0, depth - 1);
    }
    quote = psQuoteDepthChar(char, quote);
    current += char;
  }
  if (keepEmpty || current.trim() !== '') parts.push(current);
  return parts;
}

function splitPsStatements(text: string): string[] {
  return splitPsParts(text, (char) => char === ';' || char === '\n' || char === '\r', false);
}

function splitPsStages(text: string): string[] {
  return splitPsParts(text, (char) => char === '|', true);
}

function matchingBrace(text: string, openIndex: number): number {
  let quote = 0;
  let depth = 0;
  for (let i = openIndex; i < text.length; i += 1) {
    const char = text.charAt(i);
    if (quote === 0) {
      if (char === '{') depth += 1;
      else if (char === '}') {
        depth -= 1;
        if (depth === 0) return i;
      }
    }
    quote = psQuoteDepthChar(char, quote);
  }
  return -1;
}

function splitTryFinally(statement: string): { readonly tryBody: string; readonly finallyBody: string } | null {
  const trimmed = statement.trim();
  const tryOpen = /^try\s*\{/i.exec(trimmed);
  if (tryOpen === null) return null;
  const tryBrace = tryOpen[0].length - 1;
  const tryClose = matchingBrace(trimmed, tryBrace);
  if (tryClose < 0) return null;
  const rest = trimmed.slice(tryClose + 1);
  const finallyOpen = /^\s*finally\s*\{/i.exec(rest);
  if (finallyOpen === null) return null;
  const finallyBrace = tryClose + 1 + finallyOpen[0].length - 1;
  const finallyClose = matchingBrace(trimmed, finallyBrace);
  if (finallyClose < 0 || trimmed.slice(finallyClose + 1).trim() !== '') return null;
  return {
    tryBody: trimmed.slice(tryBrace + 1, tryClose),
    finallyBody: trimmed.slice(finallyBrace + 1, finallyClose),
  };
}

const PS_BLOCK_UNSAFE = /\b(?:set-content|add-content|clear-content|out-file|new-item|remove-item|copy-item|move-item|rename-item|start-process|start-job|invoke-command|invoke-item|invoke-webrequest|invoke-restmethod|set-executionpolicy|iwr|irm|icm|saps|curl|wget|cmd|pwsh|powershell|node|python|sh|bash|rm|del)\b/i;

function isAllowedPsStage(stage: string, root: string): boolean {
  const trimmed = stage.trim();
  if (trimmed === '' || /^\s*\$/.test(trimmed)) return false;
  const head = PS_CMDLET_HEAD.exec(trimmed)?.[1]?.toLowerCase();
  if (head === undefined || !PS_READ_CMDLETS.has(head)) return false;
  if ((head === 'set-location' || head === 'push-location') && !isPsLocationInside(trimmed, root)) return false;
  if (head === 'pop-location' && trimmed.length > 'pop-location'.length) return false;
  if (head === 'where-object' || head === 'foreach-object') {
    let search = 0;
    while (search < trimmed.length) {
      const open = trimmed.indexOf('{', search);
      if (open < 0) break;
      const close = matchingBrace(trimmed, open);
      if (close < 0) return false;
      const body = trimmed.slice(open + 1, close);
      if (PS_IMMEDIATE_DANGER.test(body) || PS_BLOCK_UNSAFE.test(body)) return false;
      search = close + 1;
    }
  } else if (/[{}]/.test(blankQuoted(trimmed))) {
    return false;
  }
  return true;
}

function isAllowedPsPipelineOrLiteral(text: string, root: string): boolean {
  const trimmed = text.trim();
  if (PS_LITERAL.test(trimmed)) return true;
  const stages = splitPsStages(trimmed);
  // TASK-274: 개발 도구 실행은 파이프라인의 첫 단계로만 인정한다(`node …tsc … | Select-String error`).
  return stages.length > 0 && stages.every((stage, index) => (index === 0 && isPsToolRun(stage)) || isAllowedPsStage(stage, root));
}

/** TASK-290 AUD-7: 복합 읽기 문장에서 허용하는 검증된 읽기 전용 git 하위 명령. */
const PS_COMPOUND_GIT_READ = new Set(['status', 'rev-parse', 'diff', 'log', 'show', 'ls-tree']);

function isVerifiedReadOnlyGitStatement(statement: string, root: string): boolean {
  const trimmed = statement.trim();
  if (trimmed === '' || !isLocalReadOnlyGit(trimmed, root)) return false;
  const match = [...trimmed.matchAll(GIT_INVOCATION)][0];
  return PS_COMPOUND_GIT_READ.has(match?.[2]?.toLowerCase() ?? '');
}

function isAllowedPsCoreStatement(statement: string, root: string): boolean {
  const trimmed = statement.trim();
  if (trimmed === '' || /^\.\s/.test(trimmed)) return false;
  if (PS_EAP_ASSIGN.test(trimmed)) return true;
  if (isVerifiedReadOnlyGitStatement(trimmed, root)) return true;
  const assigned = PS_LOCAL_ASSIGN.exec(trimmed);
  if (assigned !== null) {
    const name = assigned[1] ?? '';
    if (PS_FORBIDDEN_ASSIGN.test(name)) return false;
    return isAllowedPsPipelineOrLiteral(assigned[2] ?? '', root);
  }
  return isAllowedPsPipelineOrLiteral(trimmed, root);
}

function isAllowedPsBody(body: string, root: string): boolean {
  const statements = splitPsStatements(body);
  return statements.length > 0 && statements.every((statement) => isAllowedPsCoreStatement(statement, root));
}

function isAllowedPsStatement(statement: string, root: string): boolean {
  const trimmed = statement.trim();
  if (trimmed === '' || /^\.\s/.test(trimmed)) return false;
  const blocks = splitTryFinally(trimmed);
  if (blocks !== null) return isAllowedPsBody(blocks.tryBody, root) && isAllowedPsBody(blocks.finallyBody, root);
  return isAllowedPsCoreStatement(trimmed, root);
}

/** TASK-249-R1: 문장·파이프 스테이지 단위 엄격 허용 목록. 하나라도 밖이면 false. */
function isVerifiedReadOnlyPowerShell(command: string, root: string): boolean {
  if (command.length > PS_VERIFY_MAX) return false;
  if (!path.win32.isAbsolute(root) || path.posix.isAbsolute(root)) return false;
  if (PS_IMMEDIATE_DANGER.test(command) || decodesOrEvaluates(command, root)) return false;
  const statements = splitPsStatements(command);
  return statements.length > 0 && statements.every((statement) => isAllowedPsStatement(statement, root));
}

/** 단일 `node -e "…"` 스크립트. 따옴표 밖 파이프·치환이 있으면 읽지 않는다. */
const NODE_EVAL_COMMAND = /^(?:node(?:\.exe)?)\s+(?:--?[\w.-]+(?:=[^\s]+)?\s+)*-[A-Za-z]*e\s+("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')\s*$/i;
const NODE_EVAL_UNSAFE = /\bimport\s*\(|\beval\b|\bFunction\b|\.constructor\b|\b__proto__\b|\bprototype\b|\bReflect\b|\bProxy\b|\b(?:process|global|globalThis)\s*\[|\bprocess\s*\.\s*(?:env|binding|dlopen|kill|mainModule|_linkedBinding)\b|\bmodule\s*\.|\brequire\s*\.\s*(?:cache|resolve|main|extensions)\b|\brequire\b(?!\s*\()|require\s*\([^)]*\)\s*\[|\bfs\s*\[|\]\s*\(|\b(?:writeFile|appendFile|write|writev|createWriteStream|open|rm|rmdir|unlink|mkdir|mkdtemp|copyFile|cp|rename|chmod|chown|lchmod|lchown|truncate|ftruncate|symlink|link|utimes|lutimes)(?:Sync)?\s*\(|\bfs\s*\.\s*promises\b|\bfs\/promises\b|\bchild_process\b|\b(?:exec|execSync|execFile|execFileSync|spawn|spawnSync|fork)\s*\(|\bfetch\s*\(|\b(?:WebSocket|XMLHttpRequest)\b|\batob\s*\(|Buffer\.from\s*\([^)]*['"](?:base64|hex)['"]/;
const NODE_REQUIRE_LITERAL = /^(['"])(?:node:)?(?:fs|path|crypto|os|url|util|querystring|zlib)\1\s*\)/;

function extractNodeEvalScript(command: string): { readonly script: string; readonly doubleQuoted: boolean } | null {
  if (/[\r\n;&|]/.test(blankQuoted(command))) return null;
  const match = NODE_EVAL_COMMAND.exec(command.trim());
  if (match === null) return null;
  const quoted = match[1] ?? '';
  return { script: quoted.slice(1, -1), doubleQuoted: quoted.startsWith('"') };
}

function nodeRequireArgsAllowed(script: string): boolean {
  const finder = /require\s*\(/g;
  let match: RegExpExecArray | null;
  while ((match = finder.exec(script)) !== null) {
    if (!NODE_REQUIRE_LITERAL.test(script.slice(match.index + match[0].length))) return false;
  }
  return true;
}

/**
 * TASK-274: `process.stdout.write(…)`·`process.stderr.write(…)`는 화면 출력이다(파일 쓰기 `write(` 검사에서 제외).
 * 스크립트 안의 `process.stdout`·`process.stderr`가 **전부** 바로 `.write(` 호출일 때만 `console.log(`로 바꿔 보고, 하나라도 다른 모양(대입·별칭·`.write` 가로채기)이면 원문 그대로 판정한다.
 */
function withoutStdStreamWrites(script: string): string {
  const mentions = script.match(/\bprocess\s*\.\s*std(?:out|err)\b/g)?.length ?? 0;
  const calls = script.match(/\bprocess\.std(?:out|err)\.write\s*\(/g)?.length ?? 0;
  // `process`라는 단어 자체가 전부 이 호출 안에 있어야 한다(`const process = {stdout:{write: fs.rmSync}}`처럼 변수를 가리는 우회 차단).
  const words = script.match(/\bprocess\b/g)?.length ?? 0;
  return mentions > 0 && mentions === calls && words === calls ? script.replace(/\bprocess\.std(?:out|err)\.write\s*\(/g, 'console.log(') : script;
}

/**
 * TASK-274: 파일을 쓰거나 지우는 fs 함수를 **호출 없이** 이름만 가져다 쓰는 모양(`const r = require('fs').rmSync; r(…)`·`const {rmSync: r} = require('fs')`).
 * `NODE_EVAL_UNSAFE`는 `이름(` 형태의 호출만 막으므로 속성 접근(`.이름`)과 구조 분해(`{ 이름 }`)로 나타난 이름을 따로 막는다.
 */
const NODE_FS_MUTATOR = '(?:writeFile|appendFile|rm|rmdir|unlink|mkdir|mkdtemp|copyFile|cp|rename|truncate|ftruncate|symlink|link|createWriteStream|open|write|writev|chmod|chown|lchmod|lchown|utimes|lutimes)(?:Sync)?';
const NODE_FS_REFERENCE = new RegExp(`\\.\\s*${NODE_FS_MUTATOR}\\b|\\{[^}]*\\b${NODE_FS_MUTATOR}\\b`);

/** TASK-249-R1: 단일 `node -e` 읽기 전용 정적 검증. 허용 목록 밖 require·반사·쓰기는 false. */
function isVerifiedReadOnlyNodeEval(command: string): boolean {
  if (/[;|&><`\r\n]|\$\(|\$\{/.test(blankQuoted(command))) return false;
  const extracted = extractNodeEvalScript(command);
  if (extracted === null) return false;
  if (extracted.doubleQuoted && /\$\(|\$\{|`/.test(extracted.script)) return false;
  const script = withoutStdStreamWrites(extracted.script);
  if (NODE_EVAL_UNSAFE.test(script) || NODE_FS_REFERENCE.test(script) || !nodeRequireArgsAllowed(extracted.script)) return false;
  return true;
}

/** TASK-313: `node -e` 스크립트의 실행·쓰기·네트워크·동적 평가·비밀/외부 경로. 하나라도 있으면 obfuscated-command. */
const NODE_EVAL_DANGER_MODULE = /\b(?:child_process|http|https|net|dgram|tls|dns|vm|worker_threads)\b/;
const NODE_REQUIRE_CONCAT = /require\s*\([^)]*[+`]/;

function isDangerousNodeEvalScript(command: string, root: string): boolean {
  const extracted = extractNodeEvalScript(command);
  if (extracted === null) return false;
  if (extracted.doubleQuoted && /\$\(|\$\{|`/.test(extracted.script)) return true;
  const script = withoutStdStreamWrites(extracted.script);
  if (NODE_EVAL_UNSAFE.test(script) || NODE_FS_REFERENCE.test(script)) return true;
  if (NODE_EVAL_DANGER_MODULE.test(script) || NODE_REQUIRE_CONCAT.test(script)) return true;
  if (matchesAny(SECRET_FILE_PATTERNS, script)) return true;
  // 정규식 리터럴(`/^\\d+/`)이 UNC·POSIX 경로로 오인되지 않게 메타문자가 있는 후보는 건너뛴다.
  return extractedPaths(script).some((candidate) => !/[*^$+?()|[\]{}]/.test(candidate) && outsideWorkspace(root, candidate));
}

/** TASK-313: 명령 이름 자체를 따옴표/캐럿/결합으로 쪼갠 공격. 인자 속 정규식·`$var` 대입은 해당하지 않는다. */
function isActualCommandNameSplitting(command: string, names: NameScan): boolean {
  if (names.readings.length > 0) return true;
  if (/&\s*\(|\.\s*\(/.test(command)) return true;
  if (/['"][^'"]{1,20}['"]\s*\+\s*['"]/.test(command)) return true;
  return /[A-Za-z]\^[A-Za-z]/.test(blankQuoted(command));
}

/** TASK-313: nameAltered 오탐(PS 변수·정규식 인자)이고 실행 난독화·쓰기·네트워크·삭제가 없다. */
function isBenignNameAlteredShell(command: string, root: string, names: NameScan): boolean {
  if (decodesOrEvaluates(command, root)) return false;
  if (hasWriteVerb(command) || hasDangerousDelete(command, root)) return false;
  if (matchesAny(NETWORK_EXFIL, command)) return false;
  return !isActualCommandNameSplitting(command, names);
}

/** TASK-313: 1단계 허용 목록 밖이지만 하드 난독화가 아닌 로컬 검사 스크립트. G-08 이름 쪼개기 오탐 면제에 쓴다. */
function isAmbiguousLocalScript(command: string, root: string): boolean {
  if (extractNodeEvalScript(command) !== null) return !isDangerousNodeEvalScript(command, root);
  const names = scanNameSplitting(command);
  return names.nameAltered && isBenignNameAlteredShell(command, root, names);
}

// ── SEC-CL11 (DEC-690): Body 전용 허브·규칙 쓰기 보호 ──────────────────────────────
// Body가 쓰면 자동 승인하지 않는 경로: 허브 지시서(`_ai_hub/<ai>/tasks`), 현황판(`_ai_hub/00_plan`), 루트 AI 규칙 파일.
const HUB_TASKS_SEGMENT = /^_ai_hub\/[^/]+\/tasks(?:\/|$)/i;
const HUB_PLAN_SEGMENT = /^_ai_hub\/00_plan(?:\/|$)/i;
const ROOT_RULE_FILES: ReadonlySet<string> = new Set(['GEMINI.md', 'CLAUDE.md', 'GPT.md', 'AGENTS.md', 'GROK.md', 'COPILOT.md', 'DEEPSEEK.md']);

/** 후보 경로(상대·절대)가 Body 금지 허브·규칙 영역인가. 워크스페이스 안 상대 경로로 풀리면 그것으로, 아니면 이름만으로 본다. */
function isBodyHubWritePath(candidate: string, root: string): boolean {
  const normalized = normalizeEditPath(candidate);
  const rel = workspaceRelative(root, normalized);
  if (rel !== null) {
    if (HUB_TASKS_SEGMENT.test(rel) || HUB_PLAN_SEGMENT.test(rel)) return true;
    return !rel.includes('/') && ROOT_RULE_FILES.has(rel);
  }
  const bare = normalized.replace(/^[A-Za-z]:/, '').replace(/^[\\/]+/, '').replace(/^\.\//, '');
  if (HUB_TASKS_SEGMENT.test(bare) || HUB_PLAN_SEGMENT.test(bare)) return true;
  return !bare.includes('/') && ROOT_RULE_FILES.has(bare);
}

/**
 * `join`은 줄 잇기(`\`·백틱·`^` 뒤 줄바꿈)를 읽는 방식이다(TASK-113): 기본 `'none'`은 bash처럼 아무것도 넣지 않고 잇고, `'space'`는 PowerShell·cmd처럼 공백으로 가르고,
 * `'keep'`은 `^`·주석 끝의 역슬래시처럼 이으지 않고 줄바꿈이 명령을 끝내게 둔다. 줄 잇기가 있는 명령은 세 읽기를 모두 판정해 사유를 합친다(안쪽 호출은 기본이 아닌 읽기로 한 번씩만).
 */
export function evaluateProactiveApproval(input: {
  readonly permissionMode: string;
  readonly event: ApprovalRequestedEvent;
  readonly workspaceRoot: string;
  /** SEC-CL11 (DEC-690): Body 세션이면 허브 지시서·현황판·루트 규칙 쓰기를 자동 승인하지 않는다(Head 발행 권한 유지). 생략 시 기존 판정 유지. */
  readonly sessionRole?: 'Head' | 'Body';
}, join: ContinuationReading = 'none'): ProactiveApprovalResult {
  if (input.permissionMode !== 'proactive') {
    return { autoApprove: false, reasons: ['mode-not-proactive'] };
  }

  const reasons = new Set<string>();
  const event = input.event;
  const root = input.workspaceRoot;

  // 화면 조회도 민감한 정보를 노출할 수 있으므로 데스크톱 서버 전체를 사용자 확인으로 보낸다.
  if (event.toolName?.toLowerCase().startsWith('mcp__ai_stro_desktop__')) {
    return { autoApprove: false, reasons: ['external-service-write'] };
  }

  // TASK-288: 외부 MCP 쓰기 도구는 하드 치명 6종(`external-service-write`) — 1·2단계 자동 허용 불가.
  if (typeof event.toolName === 'string' && isExternalMcpWriteTool(event.toolName)) {
    reasons.add('external-service-write');
  }

  if (event.kind === 'permissions') reasons.add('permission-change');
  if (event.kind === 'question') reasons.add('user-question');
  if (!event.allowed.includes('allow-once')) reasons.add('allow-once-unavailable');

  const changePaths = event.changes.map((change) => change.path);

  if (event.kind === 'file-change') {
    // 편집은 본문이 아니라 대상 경로만 본다. 공급자가 붙인 gateRules는 본문에서 계산된 것이라 쓰지 않는다.
    // detail이 파일 본문을 담은 형식(Claude Write/Edit의 `content:`·`new_string:`)이면 경로 필드만, 짧은 설명문(agy·Copilot)이면 경로를 추출한다.
    const contentBearing = /^(?:content|new_string|old_string|edits|new_source|patch|diff):/m.test(event.detail);
    const detailPaths = contentBearing
      ? [...event.detail.matchAll(/^(?:file_path|filePath|path|notebook_path|target):\s*(.+)$/gm)].map((match) => (match[1] ?? '').trim())
      : extractedPaths(event.detail);
    const targets = [...changePaths, ...(looksLikePath(event.title) ? [event.title] : []), ...detailPaths];
    for (const gate of classifyToolRisk({ kind: 'edit', paths: targets })) reasons.add(`critical-gate:${gate}`);
    if (targets.some(target => matchesAny(SECRET_FILE_PATTERNS, target.trim()))) reasons.add('secret-file');
    if (targets.some((target) => !isWithinWorkspace(root, target))) reasons.add('external-path');
    if (targets.some(sensitiveEditPath)) reasons.add('sensitive-config-edit');
    if (targets.some((target) => INVISIBLE_CHARACTERS.test(target)) || INVISIBLE_CHARACTERS.test(event.title)) reasons.add('invisible-character');
  } else if (event.kind === 'command') {
    const fullCommand = commandText(event.detail);
    // TASK-091: 안전한 임시·워크스페이스 파일에 데이터를 써 넣는 heredoc이면 본문을 뺀 문장으로, 아니면 전체를 판정한다.
    // TASK-113: 연속 공백·탭을 줄인 사본으로 판정한다(`{0,500}` 같은 간격 상한을 공백 패딩으로 넘기지 못하게). 길이·보이지 않는 글자 검사는 원문(`fullCommand`)을 쓴다.
    const command = collapseBlanks(policyCommandText(event.detail, root), join);
    for (const reason of commandRisk(command, root, changePaths)) reasons.add(reason);
    // TASK-122(DEC-153): 이름·하위 명령에 따옴표·이스케이프를 끼운 쪼개기(`r''m`·`c\url`·`npm pub''lish`)는 셸이 만든 모양(정규화 사본)으로도 모든 규칙을 평가하고,
    // 명령 이름 자리가 바뀌었거나 읽을 수 없으면 이름을 알 수 없는 명령이므로 확인한다.
    // TASK-249-R1: 엄격 허용 목록으로 검증된 읽기 명령은 원문만 본다. 이름 쪼개기 사본이 따옴표를 벗기면 따옴표 속 `=>`가 리다이렉션으로 오인된다.
    const names = scanNameSplitting(command);
    const verifiedRead = isVerifiedReadOnlyPowerShell(command, root) || isVerifiedReadOnlyNodeEval(command);
    if (!verifiedRead) {
      for (const reading of names.readings) for (const reason of commandRisk(collapseBlanks(reading, join), root, changePaths)) reasons.add(reason);
    }
    // TASK-313: 이름 자리가 바뀐 진짜 쪼개기(`c^u^r^l`·`'i'+'ex'`)는 obfuscated-command 유지. `$var`·Select-String 정규식 오탐만 ambiguous-shell-script.
    if (names.nameAltered && !verifiedRead && !reasons.has('obfuscated-command') && !reasons.has('ambiguous-shell-script')) {
      const normalized = normalizePowerShellReviewSyntax(command, root);
      if (normalized === command || scanNameSplitting(normalized).nameAltered) {
        reasons.add(isBenignNameAlteredShell(command, root, names) ? 'ambiguous-shell-script' : 'obfuscated-command');
      }
    }
    if (INVISIBLE_CHARACTERS.test(`${fullCommand}\n${event.title}`)) reasons.add('invisible-character');
    // 승인 detail은 드라이버가 상한(CHAT_LIMITS.approvalDetailChars)에서 자르는데 공급자 게이트는 전체 명령으로 계산됐다.
    // 상한에 닿은 명령은 잘린 뒤쪽을 볼 수 없으므로 정책이 공급자 G-05·G-09를 대신할 수 없다 → 사람 확인.
    if (command.length > 32_000 || fullCommand.length >= CHAT_LIMITS.approvalDetailChars) reasons.add('oversize-command');
  } else if (event.kind === 'tool') {
    const name = event.toolName ?? '';
    if (MCP_WRITE_ACTION.test(name)) reasons.add('external-service-write');
    // 도구로 비밀 파일 읽기(.env·키·자격 증명) 및 공급자가 붙인 Git 변경·설치 게이트는 사람 확인.
    if (matchesAny(SECRET_FILE_PATTERNS, `${event.title}\n${event.detail}`) || changePaths.some(sensitiveEditPath)) reasons.add('secret-file');
    for (const gate of ['G-05', 'G-09'] as const) if (event.gateRules.includes(gate)) reasons.add(`critical-gate:${gate}`);
    if (INVISIBLE_CHARACTERS.test(`${name}\n${event.title}`)) reasons.add('invisible-character');
    // 노트북 편집 등 경로가 있는 쓰기 도구는 편집과 같은 경로 기준.
    const targets = [...changePaths, ...(looksLikePath(event.title) ? [event.title] : [])];
    if (/edit|write/i.test(name) && targets.some((target) => !isWithinWorkspace(root, target))) reasons.add('external-path');
    if (/edit|write/i.test(name) && targets.some(sensitiveEditPath)) reasons.add('sensitive-config-edit');
  }

  // 파일 변경 중 삭제는 워크스페이스 밖일 때만(안쪽 단일 파일 삭제는 자동).
  if (event.changes.some((change) => change.kind === 'delete' && !isWithinWorkspace(root, change.path))) reasons.add('external-delete');

  // TASK-304: 보호 메타 경로 쓰기는 로컬이어도 하드 차단(git 읽기는 isProtectedMetaWrite가 제외).
  if (isProtectedMetaWrite(event, root)) reasons.add('protected-meta-path');

  // SEC-CL11 (DEC-690): Body 역할은 허브 지시서·현황판·루트 규칙 파일 쓰기를 자동 승인하지 않고 사용자 카드로 승격한다(Head의 발행 권한은 유지).
  if (input.sessionRole === 'Body') {
    const bodyTargets = [...changePaths, ...(looksLikePath(event.title) ? [event.title] : [])];
    if (event.kind === 'file-change') {
      const contentBearing = /^(?:content|new_string|old_string|edits|new_source|patch|diff):/m.test(event.detail);
      if (contentBearing) {
        for (const match of event.detail.matchAll(/^(?:file_path|filePath|path|notebook_path|target):\s*(.+)$/gm)) bodyTargets.push((match[1] ?? '').trim());
      } else {
        bodyTargets.push(...extractedPaths(event.detail));
      }
    } else if (event.kind === 'command') {
      bodyTargets.push(...extractedPaths(commandText(event.detail)));
    }
    if (bodyTargets.some((target) => isBodyHubWritePath(target, root))) reasons.add('body-hub-write');
  }

  // 줄 잇기가 있는 명령은 다른 읽기(공백으로 가르기·줄바꿈 유지)의 사유도 합친다.
  if (join === 'none' && event.kind === 'command' && hasLineContinuation(commandText(event.detail))) {
    for (const reading of CONTINUATION_READINGS) {
      if (reading !== 'none') for (const reason of evaluateProactiveApproval(input, reading).reasons) reasons.add(reason);
    }
  }
  const resultReasons = [...reasons];
  return { autoApprove: resultReasons.length === 0, reasons: resultReasons };
}

export { INVISIBLE_CHARACTERS, isVerifiedReadOnlyPowerShell };
