/**
 * TASK-144 REQ-1 (DEC-191·DEC-194): Grok Build `PreToolUse` 훅 페이로드를 앱의 표준 승인 요청(`ApprovalRequestedEvent`)으로 정규화한다.
 * 이렇게 만든 이벤트를 기존 `triageApproval`/`evaluateProactiveApproval`에 그대로 넣어 다른 AI와 똑같은 정책으로 판정한다(정책 코드는 건드리지 않는다).
 *
 * 원칙(TASK-141·`proactive-policy.ts`와 같다): 파일 편집은 본문이 아니라 대상 경로로만 게이트를 붙인다(문서·주석에 적힌 명령 문구 오탐 방지).
 * 이 파일은 순수 함수만 둔다(파일·네트워크 접근 없음). 알 수 없는 모양은 `null`을 돌려주고, 호출자(브리지)는 `null`을 차단으로 처리한다(failClosed).
 *
 * 한계: Grok의 훅 페이로드 정확한 필드 이름은 실측하지 못했다(TASK-115 §4: 등록·실행 미검증). 그래서 Claude 훅 형식(`tool_name`·`tool_input`)을 기본으로 하고
 * 흔한 변형(`toolName`·`input`·`arguments`)도 받는다. 실제 모양은 라이브 확인 뒤 이 파일의 이름 목록만 고치면 된다.
 */
import type { ApprovalRequestedEvent, FileChangeSummary, ToolKind } from '../../../contracts/protocol-engine';
import { approvalGateRules } from '../protocol/core/gate-patterns';
import { limitApprovalDetail, stringifyForDisplay, truncateChars } from '../protocol/core/truncate';

export interface GrokHookNormalizeContext {
  readonly approvalId: string;
  readonly now: () => Date;
}

const MAX_PATHS = 50;
const MAX_PATH_CHARS = 4_096;
const MAX_TOOL_NAME_CHARS = 200;
const MAX_ID_CHARS = 128;
const TITLE_CHARS = 200;

const PATH_KEYS = [
  'file_path', 'filePath', 'path', 'notebook_path', 'notebookPath', 'target', 'target_file', 'targetFile', 'file', 'filename',
  'old_path', 'new_path', 'source_path', 'destination_path', 'directory', 'dir',
] as const;
const PATH_LIST_KEYS = ['paths', 'files', 'edits'] as const;
const COMMAND_KEYS = ['command', 'cmd', 'CommandLine', 'command_line', 'commandLine', 'script'] as const;

type Json = Record<string, unknown>;

function rec(value: unknown): Json | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : null;
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function firstString(source: Json, keys: readonly string[]): string | null {
  for (const key of keys) {
    const value = str(source[key]);
    if (value !== null) return value;
  }
  return null;
}

function oneLine(text: string): string {
  return truncateChars(text.replace(/\s+/g, ' ').trim(), TITLE_CHARS);
}

/** 도구 입력(`tool_input` 등)을 객체로. 문자열 JSON이면 풀어 본다. 못 읽으면 빈 객체. */
function inputOf(payload: Json): Json {
  const raw = payload['tool_input'] ?? payload['toolInput'] ?? payload['input'] ?? payload['arguments'] ?? payload['args'];
  if (typeof raw === 'string') {
    try {
      return rec(JSON.parse(raw)) ?? {};
    } catch {
      return {};
    }
  }
  return rec(raw) ?? {};
}

function collectPaths(input: Json): string[] {
  const found: string[] = [];
  const add = (value: unknown) => {
    const text = str(value);
    if (text !== null && text.length <= MAX_PATH_CHARS && found.length < MAX_PATHS && !found.includes(text)) found.push(text);
  };
  for (const key of PATH_KEYS) add(input[key]);
  for (const key of PATH_LIST_KEYS) {
    const list = input[key];
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (typeof item === 'string') add(item);
      else {
        const entry = rec(item);
        if (entry !== null) for (const pathKey of PATH_KEYS) add(entry[pathKey]);
      }
    }
  }
  return found;
}

/** 도구 이름 → 종류. 모르는 이름은 `other`(입력 전체를 명령 패턴으로 본다 = 더 엄격한 쪽). */
function toolKindOf(name: string, hasCommand: boolean): ToolKind {
  const lower = name.toLowerCase();
  if (/^mcp[_:\-.]/.test(lower)) return 'mcp';
  if (hasCommand && /(^|[_\-.])(bash|shell|powershell|pwsh|cmd|terminal|exec|execute|command|run)([_\-.]|$)|run_?(command|terminal|shell)/.test(lower)) return 'execute';
  if (/(write|edit|patch|replace|create_?file|apply|delete|remove|notebook_?edit|multi_?edit|str_?replace|rename|move)/.test(lower)) return 'edit';
  if (/(web|fetch|http|browse|url|download)/.test(lower)) return 'fetch';
  if (/(grep|glob|search|find|list|^ls$|tree)/.test(lower)) return 'search';
  if (/(read|view|cat|open_?file|get_?file)/.test(lower)) return 'read';
  return 'other';
}

function changeKindOf(name: string): FileChangeSummary['kind'] {
  const lower = name.toLowerCase();
  if (/(delete|remove)/.test(lower)) return 'delete';
  if (/(create|new)/.test(lower)) return 'add';
  return 'update';
}

function detailOf(command: string | null, input: Json): string {
  if (command !== null) return command;
  return Object.entries(input).map(([key, value]) => `${key}: ${stringifyForDisplay(value)}`).join('\n');
}

/**
 * Grok `PreToolUse` 훅 페이로드 → 표준 승인 요청. 훅 이벤트 이름이 있는데 `PreToolUse`가 아니거나, 도구 이름을 읽을 수 없으면 `null`.
 * 반환 이벤트의 `gateRules`는 드라이버와 같은 `approvalGateRules`로 계산한다(편집·읽기·실행은 본문이 아니라 경로·명령으로만).
 */
export function normalizeGrokHookPayload(raw: unknown, context: GrokHookNormalizeContext): ApprovalRequestedEvent | null {
  const payload = rec(raw);
  if (payload === null) return null;
  const hookName = str(payload['hook_event_name']) ?? str(payload['hookEventName']) ?? str(payload['event']);
  if (hookName !== null && !/^pre_?tool_?use$/i.test(hookName)) return null;
  const toolName = firstString(payload, ['tool_name', 'toolName', 'name']);
  if (toolName === null || toolName.length > MAX_TOOL_NAME_CHARS) return null;

  const input = inputOf(payload);
  const command = firstString(input, COMMAND_KEYS);
  const paths = collectPaths(input);
  const toolKind = toolKindOf(toolName, command !== null);
  const approvalKind = toolKind === 'execute' ? 'command' : toolKind === 'edit' ? 'file-change' : 'tool';

  const title = oneLine(
    toolKind === 'execute' ? (command ?? toolName)
      : toolKind === 'edit' || toolKind === 'read' ? (paths[0] ?? toolName)
        : toolKind === 'search' ? (firstString(input, ['pattern', 'query', 'glob']) ?? paths[0] ?? toolName)
          : toolKind === 'fetch' ? (firstString(input, ['url', 'query']) ?? toolName)
            : toolName,
  );
  const changes: FileChangeSummary[] = toolKind === 'edit'
    ? paths.map((filePath) => ({ path: filePath, kind: changeKindOf(toolName), diff: null }))
    : [];
  // 파일 읽기·수정은 대상 경로로만 판정한다(본문에 명령 예시가 든 문서 수정까지 걸리지 않게). 그 밖의 도구는 입력 전체를 명령 패턴으로 본다.
  const text = toolKind === 'execute' || toolKind === 'edit' || toolKind === 'read' ? null : stringifyForDisplay(input);
  const gateRules = approvalGateRules({ kind: toolKind, command: toolKind === 'execute' ? command : null, paths, text });

  return {
    type: 'approval.requested',
    sessionId: truncateChars(firstString(payload, ['session_id', 'sessionId']) ?? 'grok-hook', MAX_ID_CHARS),
    seq: 0,
    at: context.now().toISOString(),
    turnId: truncateChars(firstString(payload, ['turn_id', 'turnId']) ?? 'grok-hook-turn', MAX_ID_CHARS),
    approvalId: context.approvalId,
    toolCallId: firstString(payload, ['tool_use_id', 'toolUseId', 'tool_call_id', 'toolCallId']),
    toolName,
    kind: approvalKind,
    title,
    detail: limitApprovalDetail(detailOf(toolKind === 'execute' ? command : null, input)),
    changes,
    allowed: ['allow-once', 'deny', 'cancel'],
    gateRules,
  };
}
