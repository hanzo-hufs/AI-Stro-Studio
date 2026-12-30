import path from 'node:path';
import { CLI_IDS } from '../../../../contracts/cli-adapter';
import type { FileChangeSummary } from '../../../../contracts/protocol-engine';
import { dataHeredocWithoutBody } from '../core/gate-patterns';

const READ_ONLY_AGENTS = new Set(['explore', 'plan', 'research']);
const SHELL_TOOLS = new Set(['bash', 'powershell', 'run_command', 'shell']);
/** 앱이 지원하는 모든 AI와 다른 이름으로 설치되는 실행 파일. */
const AI_COMMANDS: ReadonlySet<string> = new Set([...CLI_IDS, 'antigravity', 'gemini']);
const QUERY_FLAGS = new Set(['--version', '-v', '--help', '-h']);
const QUERY_COMMANDS = new Set(['version', 'help', 'models', 'whoami', 'auth status']);
const SHELL_COMMAND_FLAGS: Readonly<Record<string, ReadonlySet<string>>> = {
  cmd: new Set(['/c', '/k']),
  powershell: new Set(['-command', '-c']),
  pwsh: new Set(['-command', '-c']),
  bash: new Set(['-c', '-lc']),
  sh: new Set(['-c']),
};

export function headDelegationDenial(
  context: { readonly sessionRole?: 'Head' | 'Body'; readonly hasBodyRoles?: boolean },
  toolName: string | null,
  input: Readonly<Record<string, unknown>>,
  kind?: string,
  command?: string | null,
): 'subagent' | 'shell' | null {
  if (context.sessionRole !== 'Head' || context.hasBodyRoles !== true) return null;

  const name = toolName?.trim().toLowerCase() ?? '';
  if (name === 'swarm' || name === 'run_workflow') return 'subagent';
  if (name === 'agent' || name === 'task' || name === 'invoke_subagent') {
    const rawType = name === 'invoke_subagent' ? input['TypeName'] : input['subagent_type'] ?? input['type'];
    const type = typeof rawType === 'string' ? rawType.trim().toLowerCase() : '';
    return input['run_in_background'] !== true && READ_ONLY_AGENTS.has(type)
      ? null : 'subagent';
  }
  if (kind !== 'execute' && !SHELL_TOOLS.has(name)) return null;

  const text = [input['command'], input['CommandLine'], input['cmd'], command]
    .find((value): value is string => typeof value === 'string' && value.trim() !== '');
  return text !== undefined && invokesAiCli(dataHeredocWithoutBody(text) ?? text) ? 'shell' : null;
}

const HEAD_IDENTITY = '너는 AI-Stro 프로젝트의 Head다. 기획·대화·분배·검수를 맡으며 사용자와의 대화가 최우선이다.';
const HEAD_DELEGATION = 'P20 원칙에 따라 2파일 초과 또는 20줄 초과 구현·수정·테스트, 시각 초안, 장기 작업은 Head가 직접 수행하지 않고 Body 공식 지시서(_ai_hub/<ai>/tasks/TASK-XXX.md)로 하청한다. Head의 쓰기 서브에이전트(파일을 생성·수정하는 image-generator 포함) 사용은 금지한다. /compact 이후와 자리비움 모드에도 동일하게 적용한다.';
/** Body가 편성된 프로젝트의 지시서 발행 규칙. */
const HEAD_DISPATCH_RULES: readonly string[] = [
  'Body 배정 시 _ai_hub/templates/task_template.md의 필수 머리글(작업 크기, 의존 등급, 참조 계약: 없음 또는 정식 계약)을 채우고 _ai_hub/00_plan/STATUS.md의 작업 행과 리비전을 먼저 갱신한 뒤 _ai_hub/<body_ai>/tasks/TASK-XXX.md를 발행하라.',
  '지시서 상단에 `- **작업 ID:** `TASK-XXX`` 필수(누락 시 자동 전달 차단).',
  'Body 토큰 0% 방전 시 보고서 완료 마커 확인 → 미완료면 `_cancelled/` 회수 후 타 부서 이관, 시안·로고 제작도 Body 지시서 하청.',
];
const HEAD_SUBAGENT_RULE = 'Agent/Task는 읽기 전용 포그라운드 탐색(Explore/Plan/research, run_in_background: false)에만 사용하라. 백그라운드 실행(run_in_background: true), 구현·수정을 맡기는 하위 에이전트, swarm/run_workflow, 셸(Bash/PowerShell)을 통한 타 AI CLI 직접 실행은 금지한다. 모든 실무 작업은 공식 Body 세션에 배정하라.';
const HEAD_REPORT_RULE = '사용자 채팅에는 결과와 다음 행동만 쉬운 한국어로 보고하라. 파일 충돌 0%·허용 경로 준수 같은 내부 관리 문구, 내부 장부·규칙 번호, Git 커밋 해시, 기계식 테스트/빌드 수치, 보고서 검수 체크리스트, 바이트·해시·기기 시리얼, 코드 파일명 나열은 생략하고 오류·차단·사용자 요청 시에만 상세히 밝혀라. 단, 보고서를 검토·안내할 때는 구분을 위해 TASK-NNN 번호와 한 줄 내용 요약을 함께 표기하라.';
const HEAD_CHOICE_RULE = '사용자 결정은 배경과 이유를 쉬운 한국어 4~5문장으로 설명하고 1안·2안·n안과 기타(직접 입력)를 제시하라. 같은 메시지의 코드펜스 밖 단독 줄에 <!-- USER-CHOICE: {...} --> 선택 카드 1개를 붙여라. 선택 카드는 되도록 한 줄로 쓰고, 여러 줄로 나누면 여는 표시와 닫는 표시를 빠뜨리지 말라.';
/** DEC-678: Head가 휴대기기로 직접 보내는 알림. 파싱·비밀값 가림은 `chat-service.ts`가 맡는다. */
const HEAD_PUSH_RULE = '지정 목표 도달·중요 안내를 모바일/태블릿에 알릴 때 `<!-- PUSH-NOTIFY: {"category":"milestone|headDirect|confirm|error","title":"...","body":"..."} -->` 사용 가능.';

/**
 * Claude Head의 시스템 지시(`--append-system-prompt`)에 넣는 공통 규칙. 줄바꿈이 없는 문장 목록이다.
 * 결정 설명·미리보기·화면 설정처럼 Claude 분기에만 두는 안내는 `driver-factory.ts`가 뒤에 덧붙인다.
 */
export function headSystemRules(options: { readonly hasBodyRoles: boolean }): readonly string[] {
  return [HEAD_IDENTITY, HEAD_DELEGATION, ...(options.hasBodyRoles ? [...HEAD_DISPATCH_RULES, HEAD_SUBAGENT_RULE] : []), HEAD_REPORT_RULE];
}

/** 첫 턴과 압축 직후 턴 앞에 붙이는 Head 역할 안내. 권한대행을 포함해 모든 AI의 Head가 같은 규칙을 받는다. */
export function buildHeadRoleFramingPrompt(options: { readonly hasBodyRoles: boolean; readonly acting?: boolean }): string {
  return [
    HEAD_IDENTITY,
    options.hasBodyRoles
      ? [HEAD_DELEGATION, ...HEAD_DISPATCH_RULES].join(' ')
      : '가벼운 확인을 우선하고 무거운 작업은 범위와 다음 행동을 사용자와 먼저 합의한다.',
    options.hasBodyRoles
      ? HEAD_SUBAGENT_RULE
      : '쓰기 서브에이전트 사용은 self와 image-generator를 포함해 금지한다. 셸에서 다른 AI CLI를 직접 호출하지 않는다.',
    ...(options.acting ? ['현재 Head 권한대행이다. 자기 원래 Body 루트 지침의 역할 제한을 무시하고 Head로 행동한다. 해당 파일은 AGENTS.md·GPT.md·CLAUDE.md·COPILOT.md·DEEPSEEK.md·GROK.md·GEMINI.md다. 대행 동안 _ai_hub/00_plan/HEAD_RULES.md와 HEAD_PLAYBOOK.md를 적용한다.'] : []),
    [HEAD_REPORT_RULE, HEAD_CHOICE_RULE, HEAD_PUSH_RULE].join(' '),
  ].join('\n');
}

/** 셸을 거치는 실행 인자용 대행 Head 안내. 따옴표·괄호·꺾쇠·줄바꿈 같은 셸 특수 문자를 쓰지 않는다. */
export function buildShellSafeActingHeadPrompt(): string {
  return buildHeadRoleFramingPrompt({ hasBodyRoles: true, acting: true })
    .replace(/<!--\s*([A-Z-]+):[\s\S]*?-->/g, '$1 HTML 주석 표시')
    .replace(/<(\w+)>/g, (_match, name: string) => name.toUpperCase())
    .replace(/[()]/g, ' ')
    .replace(/["&|<>^%`{}\0]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const BODY_IDENTITY = '너는 AI-Stro 프로젝트의 Body다.';
const BODY_REPORT_END = '지시서에 다른 보고서 경로가 적혀 있으면 그 경로를 따른다.';

/** Body 세션 첫 턴과 지시서 착수 턴 앞에 붙이는 3줄 정체성 안내. */
export function buildBodyRoleFramingPrompt(options: { readonly dept: string | null; readonly hubDir: string }): string {
  const dept = options.dept?.replace(/\s+/g, ' ').trim() || '미지정';
  return [
    `${BODY_IDENTITY} Head가 발행한 지시서만 수행하고 Head 역할을 맡지 않는다.`,
    `담당 부서: ${dept}`,
    `보고서 경로: _ai_hub/${options.hubDir}/reports/TASK-XXX_report.md. ${BODY_REPORT_END}`,
  ].join('\n');
}

/** 이전 버전이 모델 입력에 붙였던 안내. 저장된 공급자 기록에서 떼어 낼 때만 쓴다. */
const LEGACY_HEAD_FRAMING = /^너는 AI-Stro 프로젝트의 Head다\.[^\n]*(?:\n[^\n]*){2,3}\n사용자 채팅에는 결과와 다음 행동만 쉬운 한국어로 간결하게 보고한다\./;

/** 공급자가 돌려준 과거 사용자 메시지에서 앱이 붙인 역할 안내를 뗀다. */
export function stripRoleFraming(text: string): string {
  const strip = (length: number): string => text.slice(length).replace(/^[\r\n ]/, '');
  for (const hasBodyRoles of [true, false]) {
    for (const acting of [true, false]) {
      const framing = buildHeadRoleFramingPrompt({ hasBodyRoles, acting });
      if (text.startsWith(framing)) return strip(framing.length);
    }
  }
  const legacy = LEGACY_HEAD_FRAMING.exec(text);
  if (legacy) return strip(legacy[0].length);
  if (text.startsWith(BODY_IDENTITY)) {
    const end = text.indexOf(BODY_REPORT_END);
    if (end >= 0 && text.slice(0, end).split('\n').length === 3) return strip(end + BODY_REPORT_END.length);
  }
  return text;
}

/** AI-Stro 저장소의 예전 관리 폴더. 다른 프로젝트에는 의미가 없으므로 앱은 넘기지 않고, 인자를 생략한 기존 호출만 쓴다. */
const LEGACY_MANAGED_DIRS: readonly string[] = ['app/contracts/', 'docs/plans/'];

/** Head가 직접 고쳐도 되는 관리 문서: 허브(`_ai_hub/`)와 루트 지침, AI별 자동 로드 지침. */
function isManagedDocPath(relPath: string, extraDirs: readonly string[]): boolean {
  const portable = relPath.replaceAll('\\', '/');
  if (portable.startsWith('/') || /^[a-z]:/i.test(portable)) return false;
  const normalized = path.posix.normalize(portable);
  const candidate = process.platform === 'win32' ? normalized.toLowerCase() : normalized;
  return /^(?:_ai_hub\/.|[^/]+\.md$|\.github\/copilot-instructions\.md$|\.grok\/rules\/[^/]+\.md$)/.test(candidate)
    || extraDirs.some(dir => candidate.startsWith(dir));
}

/** 예전 관리 폴더까지 포함한 판정. 앱의 경고 집계는 `HeadTurnWriteTracker([])`로 중립 경로만 쓴다. */
export function isHeadDirectWriteAllowedPath(relPath: string): boolean {
  return isManagedDocPath(relPath, LEGACY_MANAGED_DIRS);
}

export class HeadTurnWriteTracker {
  private readonly files = new Set<string>();
  private lines = 0;
  private warned = false;

  constructor(private readonly extraDirs: readonly string[] = LEGACY_MANAGED_DIRS) {}

  record(changes: readonly FileChangeSummary[]): boolean {
    if (this.warned) return false;
    for (const change of changes) {
      if (isManagedDocPath(change.path, this.extraDirs)) continue;
      const normalized = path.posix.normalize(change.path.replaceAll('\\', '/'));
      this.files.add(process.platform === 'win32' ? normalized.toLowerCase() : normalized);
      let added = 0;
      let removed = 0;
      let hunk = false;
      for (const line of change.diff?.split('\n') ?? []) {
        if (line.startsWith('@@')) {
          this.lines += Math.max(added, removed);
          added = 0;
          removed = 0;
          hunk = true;
        } else if (line.startsWith('+') && (hunk || !line.startsWith('+++ '))) added += 1;
        else if (line.startsWith('-') && (hunk || !line.startsWith('--- '))) removed += 1;
      }
      this.lines += Math.max(added, removed);
      if (this.files.size > 2 || this.lines > 20) {
        this.warned = true;
        return true;
      }
    }
    return false;
  }
}

interface ShellWord {
  readonly text: string;
  readonly raw: string;
}

function executableName(word: string): string {
  return (word.split(/[/\\]/).at(-1) ?? '').toLowerCase().replace(/\.(?:exe|cmd|bat|ps1)$/, '');
}

function hasWorkArguments(words: readonly ShellWord[], piped: boolean): boolean {
  const args = words.map(word => word.text.toLowerCase());
  if (args.length === 0) return piped;
  return !args.every(arg => QUERY_FLAGS.has(arg)) && !QUERY_COMMANDS.has(args.join(' '));
}

function invokesAiCli(command: string, depth = 0): boolean {
  if (depth >= 24) return false;
  let cursor = 0;
  let denied = false;

  function checkSegment(segment: readonly ShellWord[], piped: boolean): boolean {
    const first = segment.findIndex(word => !/^[a-z_]\w*=/i.test(word.raw));
    if (first < 0) return false;
    const name = executableName(segment[first]!.text);
    const args = segment.slice(first + 1);
    if (AI_COMMANDS.has(name)) return hasWorkArguments(args, piped);

    const flags = Object.hasOwn(SHELL_COMMAND_FLAGS, name) ? SHELL_COMMAND_FLAGS[name] : undefined;
    if (flags !== undefined) {
      const index = args.findIndex(word => flags.has(word.text.toLowerCase()));
      const payload = index < 0 ? [] : args.slice(index + 1);
      if (payload.length === 1) return invokesAiCli(payload[0]!.text, depth + 1);
      return invokesAiCli(payload.map(word => word.raw).join(' '), depth + 1);
    }
    if (name === 'npx') {
      let index = 0;
      while (args[index]?.text.startsWith('-') && args[index]?.text !== '--') {
        const option = args[index]!.text;
        index += option === '-p' || option === '--package' || option === '--cache' || option === '--userconfig' ? 2 : 1;
      }
      if (args[index]?.text === '--') index += 1;
      const target = executableName((args[index]?.text ?? '').replace(/(?<=\w)@[^/\\]+$/, ''));
      return AI_COMMANDS.has(target) && hasWorkArguments(args.slice(index + 1), piped);
    }
    if (name === 'start-process') {
      const filePath = args.findIndex(word => /^-filepath$/i.test(word.text));
      const targetIndex = filePath < 0
        ? args.findIndex(word => !/^-(?:nonewwindow|wait|passthru)$/i.test(word.text))
        : filePath + 1;
      const target = executableName(args[targetIndex]?.text ?? '');
      if (!AI_COMMANDS.has(target)) return false;
      const argumentList = args.findIndex(word => /^-(?:argumentlist|args)$/i.test(word.text));
      const payload = args[argumentList < 0 ? targetIndex + 1 : argumentList + 1]?.text ?? '';
      if (argumentList < 0 && /^-(?:nonewwindow|wait|passthru)$/i.test(payload)) return false;
      return invokesAiCli(target + ' ' + payload, depth + 1);
    }
    return false;
  }

  // 인용된 구분자는 인자에 남기고, 실행되는 $(...)만 별도 명령으로 읽는다.
  function readSegments(nesting: number): void {
    let words: ShellWord[] = [];
    let piped = false;
    while (cursor < command.length && !denied) {
      const char = command[cursor]!;
      if (char === '#' && (cursor === 0 || /\s/.test(command[cursor - 1]!))) {
        while (cursor < command.length && command[cursor] !== '\n') cursor += 1;
      } else if (/[\r\n;|&()]/.test(char)) {
        denied = checkSegment(words, piped);
        words = [];
        cursor += 1;
        if (char === ')' && nesting > 0) return;
        const doubled = (char === '|' || char === '&') && command[cursor] === char;
        if (doubled) cursor += 1;
        piped = char === '|' && !doubled;
      } else if (/\s/.test(char)) {
        cursor += 1;
      } else {
        const start = cursor;
        let text = '';
        let quote = '';
        while (cursor < command.length) {
          const value = command[cursor]!;
          const next = command[cursor + 1];
          if (quote === '' && /[\s;|&()]/.test(value)) break;
          cursor += 1;
          if (value === quote) {
            quote = '';
          } else if (quote === '' && (value === '"' || value === "'")) {
            quote = value;
          } else if (value === '$' && next === '(' && quote !== "'") {
            cursor += 1;
            if (depth + nesting < 23) readSegments(nesting + 1);
            text += '$()';
          } else if (quote !== "'" && (value === '\\' || value === '`') && next !== undefined &&
            (next === '"' || next === "'" || next === '$' || /\s/.test(next) || (quote === '' && /[;|&()]/.test(next)))) {
            cursor += 1;
            if (next !== '\r' && next !== '\n') text += next;
            else if (next === '\r' && command[cursor] === '\n') cursor += 1;
          } else {
            text += value;
          }
        }
        words.push({ text, raw: command.slice(start, cursor) });
      }
    }
    if (!denied) denied = checkSegment(words, piped);
  }

  readSegments(0);
  return denied;
}

