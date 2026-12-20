/**
 * agy `acp`(Agent Client Protocol, JSON-RPC 2.0) 와이어 표본.
 *
 * 근거: 설계서 `docs/design/v1/PROTOCOL_SPIKE_AND_ARCHITECTURE.md` §2-1 · §2-3 · §2-4(agy 1.5.29/1.5.30 실측)와
 * `TASK-023-R1` 보고서 REQ-2. 모양은 실측 그대로 두고 값만 바꿨다.
 * - 경로는 가짜 작업 폴더(`C:\work\cwd`)와 가짜 홈(`C:\Users\tester`)이다.
 * - 대화 ID는 가짜 UUID다. 계정 정보(이메일·계정 ID·조직)는 넣지 않았다.
 * - `initialize` 응답의 `_meta.antigravity.tier`는 드라이버가 읽지 않아야 하는 값의 표본이다.
 */

export const AGY_VERSION = '1.5.30';
export const AGY_HOME = 'C:\\Users\\tester';
export const AGY_CWD = 'C:\\work\\cwd';
/** 실측처럼 드라이브 앞에 `/`가 붙은 꼴(`tool_call_update`의 `locations`·`diff.path`). */
export const AGY_CWD_SLASHED = '/C:/work/cwd';

export const SESSION_A = 'aaaaaaaa-1111-4111-8111-000000000001';
export const SESSION_B = 'bbbbbbbb-2222-4222-8222-000000000002';

export type Frame = Record<string, unknown>;

// ── 응답 · 알림 봉투 ─────────────────────────────────────────────────

export function rpcResult(id: number | string, result: unknown): Frame {
  // 실측: 응답의 `id`는 줄 끝에 온다.
  return { jsonrpc: '2.0', result, id };
}

export function rpcError(id: number | string, code: number, message: string): Frame {
  return { jsonrpc: '2.0', error: { code, message }, id };
}

export function sessionUpdate(sessionId: string, update: Frame): Frame {
  return { jsonrpc: '2.0', method: 'session/update', params: { sessionId, update } };
}

// ── 핸드셰이크 · 대화 ────────────────────────────────────────────────

/** `initialize` 결과(1.5.30 실측 모양, 능력 일부 생략). */
export function initializeResult(version = AGY_VERSION, protocolVersion = 1): Frame {
  return {
    protocolVersion,
    agentCapabilities: {
      loadSession: true,
      load_session: true,
      promptCapabilities: { image: true, audio: true, embeddedContext: true },
      sessionCapabilities: { resume: {}, close: {}, load: {}, list: {}, additionalDirectories: {}, fork: {} },
      mcpCapabilities: { http: true },
      _meta: { antigravity: { tier: 'test-tier-marker', turnUsage: true } },
    },
    agentInfo: { name: 'Antigravity ACP Server', version },
    authMethods: [
      { id: 'oauth-personal', name: 'Log in with Google' },
      { id: 'gemini-api-key', name: 'Use Gemini API key' },
    ],
  };
}

export const MODEL_IDS = ['gemini-4-hydrogen-low', 'gemini-4-hydrogen'] as const;

/** `session/new` · `session/load` · `session/resume` 결과(실측 모양). */
export function sessionConfig(sessionId: string, model: string = MODEL_IDS[0], mode = 'default'): Frame {
  const options = (values: readonly string[]): Frame[] => values.map((value) => ({ value, name: value }));
  return {
    sessionId,
    models: { currentModelId: model, availableModels: MODEL_IDS.map((modelId) => ({ modelId, name: modelId })) },
    modes: {
      currentModeId: mode,
      availableModes: ['default', 'accept-edits', 'plan'].map((id) => ({ id, name: id })),
    },
    configOptions: [
      { id: 'model', name: 'Model', type: 'select', currentValue: model, options: options(MODEL_IDS) },
      { id: 'thought_level', name: 'Thought level', type: 'select', currentValue: 'low', options: options(['low', 'high']) },
      { id: 'mode', name: 'Mode', type: 'select', currentValue: mode, options: options(['default', 'accept-edits', 'plan']) },
    ],
  };
}

/** `session/set_mode`에 `auto`를 보냈을 때의 실측 오류(§2-4). */
export const AUTO_MODE_ERROR = {
  code: -32602,
  message: 'Auto mode is not available: it needs the OS terminal sandbox and may not be rolled out to you yet',
} as const;

// ── session/update 본문 ─────────────────────────────────────────────

export function messageChunk(text: string, messageId = 'step-1'): Frame {
  return { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text }, messageId };
}

export function thoughtChunk(text: string, messageId = 'step-0'): Frame {
  return { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text }, messageId };
}

export function userChunk(text: string, messageId = 'step-u'): Frame {
  return { sessionUpdate: 'user_message_chunk', content: { type: 'text', text }, messageId };
}

export interface AgyTurnUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedReadTokens: number;
  readonly cachedWriteTokens: number;
  readonly thoughtTokens: number;
  readonly totalTokens: number;
}

/** 실측 1턴(`OK` 답)의 사용량. */
export const TURN_USAGE: AgyTurnUsage = {
  inputTokens: 20613,
  outputTokens: 23,
  cachedReadTokens: 0,
  cachedWriteTokens: 0,
  thoughtTokens: 21,
  totalTokens: 20636,
};

/** 실측 도구 턴의 사용량(캐시 읽기 포함). */
export const TOOL_TURN_USAGE: AgyTurnUsage = {
  inputTokens: 20480,
  outputTokens: 144,
  cachedReadTokens: 15843,
  cachedWriteTokens: 0,
  thoughtTokens: 86,
  totalTokens: 36467,
};

/** 턴 시작 직후의 `used: 0` 알림처럼 `turnUsage`가 없을 수도 있다(실측). */
export function usageUpdate(used: number, size = 1048576, turnUsage: AgyTurnUsage | null = null): Frame {
  return {
    sessionUpdate: 'usage_update',
    used,
    size,
    ...(turnUsage === null ? {} : { _meta: { antigravity: { turnUsage } } }),
  };
}

export function promptResult(stopReason: string, usage: AgyTurnUsage | null = TURN_USAGE): Frame {
  return { stopReason, ...(usage === null ? {} : { usage }) };
}

export const SESSION_INFO_UPDATE: Frame = { sessionUpdate: 'session_info_update', title: 'Test Prompt Response Handling' };

// ── 도구 ────────────────────────────────────────────────────────────

export const WRITE_CALL_ID = 'call_14128225257022410897';
export const RUN_CALL_ID = 'call_16523052260103210066';
export const RUN_CALL_ID_2 = 'call_9063515238616578979';
export const IMAGE_CALL_ID = 'call_304485496513274746';

/** `write_file` 시작(실측: Windows 경로, `in_progress`). */
export function writeFileCall(fileName = 'ping.txt', content = 'pong\n'): Frame {
  const filePath = `${AGY_CWD}\\${fileName}`;
  const args = { Content: content, Path: filePath };
  return {
    sessionUpdate: 'tool_call',
    toolCallId: WRITE_CALL_ID,
    name: 'write_file',
    args,
    status: 'in_progress',
    kind: 'edit',
    title: `File ${fileName}`,
    locations: [{ path: filePath }],
    rawInput: args,
  };
}

/** `write_file` 완료(실측: 경로가 `/C:/…` 꼴, `content[].type: "diff"`). */
export function writeFileCompleted(fileName = 'ping.txt', newText = 'pong\n', oldText?: string | null): Frame {
  const slashed = `${AGY_CWD_SLASHED}/${fileName}`;
  const args = { Content: newText, Path: `${AGY_CWD}\\${fileName}` };
  return {
    sessionUpdate: 'tool_call_update',
    toolCallId: WRITE_CALL_ID,
    name: 'write_file',
    args,
    status: 'completed',
    kind: 'edit',
    title: `File ${slashed}`,
    locations: [{ path: slashed }],
    rawInput: args,
    rawOutput: {},
    content: [{ type: 'diff', path: slashed, newText, ...(oldText === undefined ? {} : { oldText }) }],
  };
}

export function runCommandArgs(command: string): Frame {
  return { CommandLine: command, WaitMsBeforeAsync: 5000, toolSummary: `Run ${command}` };
}

/** `run_command` 상태(전체 상태를 다시 보낸다, 실측). */
export function runCommandState(
  sessionUpdateType: 'tool_call' | 'tool_call_update',
  status: string,
  command = 'Write-Output pong2',
  toolCallId = RUN_CALL_ID,
  extra: Frame = {},
): Frame {
  const args = runCommandArgs(command);
  return {
    sessionUpdate: sessionUpdateType,
    toolCallId,
    name: 'run_command',
    args,
    status,
    kind: 'execute',
    title: command,
    rawInput: args,
    ...extra,
  };
}

export function runCommandCompleted(command = 'Write-Output pong2', toolCallId = RUN_CALL_ID): Frame {
  const output = `Command exited with code 0.\n\nCommand output:\n${command.replace(/^Write-Output /, '')}\r\n`;
  return runCommandState('tool_call_update', 'completed', command, toolCallId, {
    rawOutput: { output, exit_code: 0 },
    content: [{ type: 'content', content: { type: 'text', text: output } }],
  });
}

export function runCommandDenied(command = 'Write-Output pong3', toolCallId = RUN_CALL_ID_2): Frame {
  const text = `permission check failed for unsandboxed "${command}": user denied permission to run command:\n${command}\nDo not attempt to circumvent this denial.`;
  return runCommandState('tool_call_update', 'failed', command, toolCallId, {
    rawOutput: text,
    content: [{ type: 'content', content: { type: 'text', text } }],
  });
}

export const ALLOW_REJECT_OPTIONS = [
  { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
  { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
] as const;

/** 승인 요청(실측: `id`는 문자열 "1", "2"…). */
export function requestPermission(
  id: string | number,
  sessionId: string,
  command = 'Write-Output pong2',
  toolCallId = RUN_CALL_ID,
  options: readonly Frame[] = ALLOW_REJECT_OPTIONS,
): Frame {
  const toolCall = { ...runCommandState('tool_call', 'pending', command, toolCallId) };
  return { jsonrpc: '2.0', method: 'session/request_permission', params: { sessionId, toolCall, options }, id };
}

/** NanoBanana 이미지 도구(재생 실측 모양). */
export function imageToolCall(status = 'completed'): Frame {
  const args = { Prompt: 'Generate a crisp, sunlit macro photograph of fresh white daisies', Role: 'Image Generator', TypeName: 'image-generator' };
  return {
    sessionUpdate: 'tool_call',
    toolCallId: IMAGE_CALL_ID,
    name: 'invoke_subagent',
    args,
    status,
    kind: 'other',
    title: 'Run invoke_subagent',
    rawInput: args,
  };
}

/** 생성 이미지 경로(`brain/<sessionId>/`, 실측 꼴). */
export function brainImageUri(sessionId: string, name = 'sunlit_white_daisies_macro_1796983830634.jpg', home = 'C:/Users/tester'): string {
  return `file:///${home}/.gemini/antigravity-cli/brain/${sessionId}/${name}`;
}

export function brainImagePath(sessionId: string, name = 'sunlit_white_daisies_macro_1796983830634.jpg'): string {
  return `${AGY_HOME}\\.gemini\\antigravity-cli\\brain\\${sessionId}\\${name}`;
}

export function imageLinkText(sessionId: string, name = 'sunlit_white_daisies_macro_1796983830634.jpg'): string {
  return `\n\n[${name}](${brainImageUri(sessionId, name)})\n\nExact path:\n…`;
}
