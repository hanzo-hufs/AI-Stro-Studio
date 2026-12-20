/**
 * Claude Code `stream-json` 와이어 샘플(claude 2.1.332).
 *
 * 출처: TASK-023 · TASK-023-R1 실측(설계서 `docs/design/v1/PROTOCOL_SPIKE_AND_ARCHITECTURE.md` §3-2, §3-3).
 * - "실측" 표시가 있는 것은 받은 메시지의 필드 구성을 그대로 옮긴 것이다. 작업 폴더 경로만 `C:\work`로 바꿨다.
 * - "합성" 표시가 있는 것은 실측하지 못한 경우(오류 결과, 서브에이전트, Bash 승인)를 같은 봉투 모양으로 만든 것이다.
 * - 실제 계정 정보는 없다. `FIXTURE_ACCOUNT`는 누출 검사용 가짜 값이다.
 */

export const SESSION_ID = '1c4043c7-171a-49af-ba46-e46786572c04';
export const CLAUDE_VERSION = '2.1.332';

/** 누출 검사용 가짜 계정. 어떤 정규화 이벤트에도 나오면 안 된다. */
export const FIXTURE_ACCOUNT = {
  email: 'fixture.user@example.com',
  organization: 'Fixture Org Leak Marker',
  organizationUuid: '0f0f0f0f-aaaa-4bbb-8ccc-121212121212',
} as const;

export const TOOL_USE_1 = 'toolu_01SohSuxaA26ysV2J4SBS3w1';
export const TOOL_USE_2 = 'toolu_01PRBNvkumaSenapBhwFBHxM';
export const APPROVAL_1 = '05a815ef-d4e8-404b-a252-359b17270a0d';
export const APPROVAL_2 = '01a7bf66-1649-4a92-8981-662956b98ce9';
export const MESSAGE_1 = 'msg_011ChzwMtwmYfAd4Ljwtdatf';
export const MESSAGE_2 = 'msg_011ChzwN5GsaCq8vhwtwToDo';
export const PING_PATH = 'C:\\work\\cwd\\ping.txt';
export const PING2_PATH = 'C:\\work\\cwd\\ping2.txt';

type Json = Record<string, unknown>;

const base = (sessionId: string): Json => ({ session_id: sessionId, parent_tool_use_id: null });

/** 실측: `initialize` 응답. 실제 응답은 한 줄 약 23만 자이며 `account`에 이메일·조직이 들어 있다. */
export function initializeResponse(requestId: string, permissionMode = 'default'): Json {
  return {
    type: 'control_response',
    response: {
      subtype: 'success',
      request_id: requestId,
      response: {
        commands: [{ name: 'help', description: 'Show help' }],
        agents: [{ name: 'general-purpose' }],
        models: [
          { value: 'sonnet', displayName: 'Sonnet' },
          { value: 'haiku', displayName: 'Haiku' },
        ],
        account: {
          email: FIXTURE_ACCOUNT.email,
          organization: FIXTURE_ACCOUNT.organization,
          organizationUuid: FIXTURE_ACCOUNT.organizationUuid,
          subscriptionType: 'max',
        },
        claude_code_version: CLAUDE_VERSION,
        current_permission_mode: permissionMode,
        session_state: 'idle',
      },
    },
  };
}

/** 실측: 제어 요청 성공 응답(`set_permission_mode` → `{mode}`, `set_model` → `{model}`, `interrupt` → `{still_queued: []}`). */
export function controlSuccess(requestId: string, response: Json): Json {
  return { type: 'control_response', response: { subtype: 'success', request_id: requestId, response } };
}

/** 실측: 지원하지 않는 제어 요청에 대한 오류 응답. */
export function controlError(requestId: string, error: string): Json {
  return { type: 'control_response', response: { subtype: 'error', request_id: requestId, error, error_code: 'unsupported_request' } };
}

/** 실측: 첫 입력 뒤에 오는 `system/init`. `--permission-mode manual`이면 `permissionMode`는 "default"다. */
export function systemInit(sessionId = SESSION_ID, model = 'claude-haiku-5-5'): Json {
  return {
    type: 'system',
    subtype: 'init',
    cwd: 'C:\\work\\cwd',
    session_id: sessionId,
    tools: ['Read', 'Write', 'Bash'],
    model,
    permissionMode: 'default',
    claude_code_version: CLAUDE_VERSION,
    uuid: '11111111-1111-4111-8111-111111111111',
  };
}

/** 실측: 사용자 플러그인의 SessionStart 훅 메시지. 화면에 보이지 않아야 한다. */
export function hookStarted(sessionId = SESSION_ID): Json {
  return { type: 'system', subtype: 'hook_started', hook_name: 'SessionStart:startup', session_id: sessionId, uuid: '22222222-2222-4222-8222-222222222222' };
}

export function systemStatus(sessionId = SESSION_ID): Json {
  return { type: 'system', subtype: 'status', status: 'requesting', session_id: sessionId, uuid: '140ba13c-a19e-4e24-85b1-0e6198ff227c' };
}

/** 실측: `--replay-user-messages`로 되돌아오는 입력 확인. */
export function userReplay(text: string, sessionId = SESSION_ID): Json {
  return {
    type: 'user',
    message: { role: 'user', content: [{ type: 'text', text }] },
    ...base(sessionId),
    uuid: '9ef4c1be-0000-4000-8000-000000000001',
    timestamp: '2026-12-14T02:33:29.129Z',
    isReplay: true,
  };
}

function streamEvent(event: Json, messageId: string, sessionId: string, extra: Json = {}): Json {
  return { type: 'stream_event', event, ...base(sessionId), uuid: '60e60afe-0000-4000-8000-000000000002', api_message_id: messageId, ...extra };
}

const USAGE_START = { input_tokens: 9, cache_creation_input_tokens: 120, cache_read_input_tokens: 20_000, output_tokens: 1 };

/** 실측(§3-2): 도구 없이 "OK" 한 단어로 답한 1턴. 받은 순서 그대로다. */
export function textTurn(prompt: string, sessionId = SESSION_ID): Json[] {
  const messageId = 'msg_011ChzqSr8YLUzCtXwXWA658';
  return [
    systemInit(sessionId),
    systemStatus(sessionId),
    userReplay(prompt, sessionId),
    streamEvent(
      { type: 'message_start', message: { model: 'claude-haiku-5-5', id: messageId, type: 'message', role: 'assistant', content: [], usage: USAGE_START } },
      messageId,
      sessionId,
    ),
    streamEvent({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }, messageId, sessionId),
    streamEvent({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'O' } }, messageId, sessionId),
    streamEvent({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'K' } }, messageId, sessionId),
    {
      type: 'assistant',
      message: { model: 'claude-haiku-5-5', id: messageId, type: 'message', role: 'assistant', content: [{ type: 'text', text: 'OK' }], usage: USAGE_START },
      ...base(sessionId),
      uuid: 'aaaaaaaa-0000-4000-8000-000000000003',
    },
    streamEvent({ type: 'content_block_stop', index: 0 }, messageId, sessionId),
    streamEvent(
      {
        type: 'message_delta',
        delta: { stop_reason: 'end_turn', stop_sequence: null },
        usage: { input_tokens: 9, cache_creation_input_tokens: 120, cache_read_input_tokens: 20_000, output_tokens: 5, output_tokens_details: { thinking_tokens: 0 } },
      },
      messageId,
      sessionId,
    ),
    streamEvent({ type: 'message_stop' }, messageId, sessionId),
    rateLimitEvent('allowed', sessionId),
    resultSuccess('OK', { input_tokens: 9, cache_creation_input_tokens: 120, cache_read_input_tokens: 20_000, output_tokens: 5, output_tokens_details: { thinking_tokens: 0 } }, sessionId),
  ];
}

/** 실측: 5시간·7일 사용률 알림. `status`는 "allowed"만 실측했고 그 밖의 값은 합성이다. */
export function rateLimitEvent(status: string, sessionId = SESSION_ID): Json {
  return {
    type: 'rate_limit_event',
    rate_limit_info: {
      status,
      resetsAt: 1797232200,
      rateLimitType: 'five_hour',
      unifiedWindows: { five_hour: { utilization: 0.1, resetsAt: 1797232200, status }, seven_day: { utilization: 0.38, resetsAt: 1797285600, status: 'allowed' } },
    },
    uuid: 'fa9aee9c-0000-4000-8000-000000000004',
    session_id: sessionId,
  };
}

/** 실측: 턴 종료. */
export function resultSuccess(text: string, usage: Json, sessionId = SESSION_ID, permissionDenials: Json[] = []): Json {
  return {
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: text,
    stop_reason: 'end_turn',
    terminal_reason: 'completed',
    num_turns: 1,
    duration_api_ms: 1233,
    total_cost_usd: 0.006615580000000001,
    usage,
    permission_denials: permissionDenials,
    session_id: sessionId,
    uuid: 'bbbbbbbb-0000-4000-8000-000000000005',
  };
}

/** 합성: 오류로 끝난 턴(`is_error: true`는 실측하지 못했다). */
export function resultError(text: string, sessionId = SESSION_ID, subtype = 'error_during_execution'): Json {
  return { type: 'result', subtype, is_error: true, result: text, stop_reason: null, num_turns: 1, usage: {}, permission_denials: [], session_id: sessionId, uuid: 'cccccccc-0000-4000-8000-000000000006' };
}

function toolUseStart(toolUseId: string, name: string, messageId: string, sessionId: string, index = 0, parent: string | null = null): Json {
  return {
    ...streamEvent({ type: 'content_block_start', index, content_block: { type: 'tool_use', id: toolUseId, name, input: {}, caller: { type: 'direct' } } }, messageId, sessionId),
    parent_tool_use_id: parent,
  };
}

function inputJsonDelta(partialJson: string, messageId: string, sessionId: string, index = 0): Json {
  return streamEvent({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: partialJson } }, messageId, sessionId);
}

/** 완성된 `assistant` 메시지(블록 1개). 한 API 응답이 블록마다 1건씩 나뉘어 온다(실측). */
export function assistantMessage(messageId: string, block: Json, sessionId = SESSION_ID, parent: string | null = null): Json {
  return {
    type: 'assistant',
    message: { model: 'claude-haiku-5-5', id: messageId, type: 'message', role: 'assistant', content: [block], usage: USAGE_START },
    parent_tool_use_id: parent,
    session_id: sessionId,
    uuid: 'c64fe0d7-0000-4000-8000-000000000007',
    timestamp: '2026-12-14T03:51:05.365Z',
  };
}

/** 실측: 승인 요청. `request_id`는 CLI가 만든 UUID다. */
export function canUseTool(requestId: string, toolName: string, toolUseId: string | undefined, input: Json, description: string): Json {
  return {
    type: 'control_request',
    request_id: requestId,
    request: {
      subtype: 'can_use_tool',
      tool_name: toolName,
      display_name: toolName,
      input,
      description,
      permission_suggestions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }],
      ...(toolUseId === undefined ? {} : { tool_use_id: toolUseId }),
    },
  };
}

/** 실측: 앱이 보낸 승인 응답이 같은 내용으로 한 번 되돌아온다. */
export function echoedApprovalResponse(requestId: string, response: Json): Json {
  return { type: 'control_response', response: { subtype: 'success', request_id: requestId, response } };
}

/** 실측: 허용돼 실행된 `Write`의 결과. */
export function toolResultCreated(toolUseId: string, filePath: string, content: string, sessionId = SESSION_ID): Json {
  return {
    type: 'user',
    message: {
      role: 'user',
      content: [{ tool_use_id: toolUseId, type: 'tool_result', content: `File created successfully at: ${filePath} (file state is current in your context — no need to Read it back)` }],
    },
    ...base(sessionId),
    uuid: 'bdbaa8b9-0000-4000-8000-000000000008',
    timestamp: '2026-12-14T03:51:05.529Z',
    tool_use_result: { type: 'create', filePath, content, structuredPatch: [], originalFile: null, userModified: false },
    tool_result_meta: [{ id: toolUseId, permission_decision: { decision: 'accept', source: 'user_temporary' } }],
  };
}

/** 실측: 거부된 도구의 결과. 본문은 앱이 보낸 거부 `message`가 그대로 온다. */
export function toolResultRejected(toolUseId: string, message: string, sessionId = SESSION_ID): Json {
  return {
    type: 'user',
    message: { role: 'user', content: [{ type: 'tool_result', content: message, is_error: true, tool_use_id: toolUseId }] },
    ...base(sessionId),
    uuid: 'e5058e14-0000-4000-8000-000000000009',
    timestamp: '2026-12-14T03:51:06.660Z',
    tool_use_result: `Error: ${message}`,
    tool_result_meta: [{ id: toolUseId, non_execution_kind: 'permission-rule', permission_decision: { decision: 'reject', source: 'user_reject' } }],
  };
}

/** 합성: 실행은 됐지만 실패한 도구의 결과. */
export function toolResultFailed(toolUseId: string, message: string, sessionId = SESSION_ID): Json {
  return {
    type: 'user',
    message: { role: 'user', content: [{ type: 'tool_result', content: message, is_error: true, tool_use_id: toolUseId }] },
    ...base(sessionId),
    uuid: 'f0000000-0000-4000-8000-00000000000a',
    tool_use_result: `Error: ${message}`,
  };
}

/** 실측(§3-1): 승인 경로가 연결되지 않아 자동 거부됐을 때 오는 알림. */
export function permissionDenied(toolUseId: string, sessionId = SESSION_ID): Json {
  return {
    type: 'system',
    subtype: 'permission_denied',
    tool_name: 'Write',
    tool_use_id: toolUseId,
    message: `Claude requested permissions to write to ${PING_PATH}, but you haven't granted it yet.`,
    uuid: 'cd48eb99-0000-4000-8000-00000000000b',
    session_id: sessionId,
  };
}

export const WRITE_1_INPUT = { file_path: PING_PATH, content: 'pong\n' } as const;
export const WRITE_2_INPUT = { file_path: PING2_PATH, content: 'pong2\n' } as const;

const WRITE_1_JSON = JSON.stringify(WRITE_1_INPUT);

/**
 * 실측(§3-3): 한 턴에 `Write` 2건. 앱의 승인 응답이 필요한 지점에서 끊어 단계로 나눴다.
 * - `untilFirstApproval`: 첫 도구 호출과 첫 승인 요청까지
 * - `afterFirstAllow`: 허용 응답의 되울림, 첫 도구 결과, 둘째 도구 호출과 둘째 승인 요청
 * - `afterSecondDeny`: 거부 응답의 되울림, 둘째 도구 결과, 사고 과정, 마지막 답과 턴 종료
 */
export function toolTurn(prompt: string, sessionId = SESSION_ID) {
  const untilFirstApproval: Json[] = [
    systemInit(sessionId),
    userReplay(prompt, sessionId),
    streamEvent(
      { type: 'message_start', message: { model: 'claude-haiku-5-5', id: MESSAGE_1, type: 'message', role: 'assistant', content: [], usage: USAGE_START } },
      MESSAGE_1,
      sessionId,
    ),
    toolUseStart(TOOL_USE_1, 'Write', MESSAGE_1, sessionId),
    inputJsonDelta(WRITE_1_JSON.slice(0, 20), MESSAGE_1, sessionId),
    inputJsonDelta(WRITE_1_JSON.slice(20, 45), MESSAGE_1, sessionId),
    inputJsonDelta(WRITE_1_JSON.slice(45), MESSAGE_1, sessionId),
    assistantMessage(MESSAGE_1, { type: 'tool_use', id: TOOL_USE_1, name: 'Write', input: WRITE_1_INPUT, caller: { type: 'direct' } }, sessionId),
    streamEvent({ type: 'content_block_stop', index: 0 }, MESSAGE_1, sessionId),
    canUseTool(APPROVAL_1, 'Write', TOOL_USE_1, { ...WRITE_1_INPUT }, 'ping.txt'),
  ];
  const afterFirstAllow: Json[] = [
    streamEvent(
      {
        type: 'message_delta',
        delta: { stop_reason: 'tool_use', stop_sequence: null },
        usage: { input_tokens: 9, cache_creation_input_tokens: 120, cache_read_input_tokens: 20_000, output_tokens: 112, output_tokens_details: { thinking_tokens: 0 } },
      },
      MESSAGE_1,
      sessionId,
    ),
    streamEvent({ type: 'message_stop' }, MESSAGE_1, sessionId),
    echoedApprovalResponse(APPROVAL_1, { behavior: 'allow', updatedInput: { ...WRITE_1_INPUT } }),
    toolResultCreated(TOOL_USE_1, PING_PATH, 'pong\n', sessionId),
    // 둘째 도구 호출. 실측에서는 조각 이벤트 뒤에 완성 메시지가 왔다. 여기서는 완성 메시지만 두어 "조각 없이 완성 메시지만 온 경우"도 함께 확인한다.
    assistantMessage(MESSAGE_1, { type: 'tool_use', id: TOOL_USE_2, name: 'Write', input: WRITE_2_INPUT, caller: { type: 'direct' } }, sessionId),
    canUseTool(APPROVAL_2, 'Write', TOOL_USE_2, { ...WRITE_2_INPUT }, 'ping2.txt'),
  ];
  const afterSecondDeny = (denyMessage: string): Json[] => [
    echoedApprovalResponse(APPROVAL_2, { behavior: 'deny', message: denyMessage }),
    toolResultRejected(TOOL_USE_2, denyMessage, sessionId),
    streamEvent(
      { type: 'message_start', message: { model: 'claude-haiku-5-5', id: MESSAGE_2, type: 'message', role: 'assistant', content: [], usage: { ...USAGE_START, input_tokens: 30 } } },
      MESSAGE_2,
      sessionId,
    ),
    streamEvent({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } }, MESSAGE_2, sessionId, { thinking_display: 'updates' }),
    { type: 'system', subtype: 'thinking_tokens', estimated_tokens: 50, estimated_tokens_delta: 50, session_id: sessionId, uuid: '3ca8d905-0000-4000-8000-00000000000c' },
    streamEvent({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '', estimated_tokens: 50 } }, MESSAGE_2, sessionId, { thinking_display: 'updates' }),
    streamEvent({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '', estimated_tokens: null } }, MESSAGE_2, sessionId, { thinking_display: 'updates' }),
    { type: 'system', subtype: 'thinking_tokens', estimated_tokens: 337, estimated_tokens_delta: 287, session_id: sessionId, uuid: 'c9cfdcb9-0000-4000-8000-00000000000d' },
    streamEvent({ type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'c2lnbmF0dXJl' } }, MESSAGE_2, sessionId),
    assistantMessage(MESSAGE_2, { type: 'thinking', thinking: '', signature: 'c2lnbmF0dXJl' }, sessionId),
    streamEvent({ type: 'content_block_stop', index: 0 }, MESSAGE_2, sessionId),
    streamEvent({ type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } }, MESSAGE_2, sessionId),
    streamEvent({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'The first file, ping.txt, was created. ' } }, MESSAGE_2, sessionId),
    streamEvent({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'The write of ping2.txt was denied, so I did not retry it.' } }, MESSAGE_2, sessionId),
    assistantMessage(MESSAGE_2, { type: 'text', text: 'The first file, ping.txt, was created. The write of ping2.txt was denied, so I did not retry it.' }, sessionId),
    streamEvent({ type: 'content_block_stop', index: 1 }, MESSAGE_2, sessionId),
    streamEvent(
      {
        type: 'message_delta',
        delta: { stop_reason: 'end_turn', stop_sequence: null },
        usage: { input_tokens: 30, cache_creation_input_tokens: 120, cache_read_input_tokens: 20_000, output_tokens: 407, output_tokens_details: { thinking_tokens: 257 } },
      },
      MESSAGE_2,
      sessionId,
    ),
    streamEvent({ type: 'message_stop' }, MESSAGE_2, sessionId),
    resultSuccess(
      'The first file, ping.txt, was created. The write of ping2.txt was denied, so I did not retry it.',
      { input_tokens: 39, cache_creation_input_tokens: 240, cache_read_input_tokens: 40_000, output_tokens: 519, output_tokens_details: { thinking_tokens: 257 } },
      sessionId,
      [{ tool_name: 'Write', tool_use_id: TOOL_USE_2, tool_input: { ...WRITE_2_INPUT } }],
    ),
  ];
  return { untilFirstApproval, afterFirstAllow, afterSecondDeny, writeInputJson: WRITE_1_JSON };
}

/** 합성: 명령 실행 도구(`Bash`)의 호출과 승인 요청. `Write`만 실측했다. */
export function bashToolCall(toolUseId: string, approvalId: string, command: string, sessionId = SESSION_ID): Json[] {
  const input = { command, description: 'run a command' };
  return [
    assistantMessage('msg_bash_0001', { type: 'tool_use', id: toolUseId, name: 'Bash', input, caller: { type: 'direct' } }, sessionId),
    canUseTool(approvalId, 'Bash', toolUseId, input, command),
  ];
}

/** 합성: 서브에이전트(`Task`) 호출과 그 안에서 부른 도구. `parent_tool_use_id`가 채워지는 경우는 실측하지 못했다. */
export function subagentToolCalls(sessionId = SESSION_ID): Json[] {
  return [
    assistantMessage(
      'msg_task_0001',
      { type: 'tool_use', id: 'toolu_task_parent', name: 'Task', input: { subagent_type: 'code-reviewer', description: '변경 검토', prompt: 'review the diff' } },
      sessionId,
    ),
    assistantMessage('msg_task_0002', { type: 'tool_use', id: 'toolu_task_child', name: 'Read', input: { file_path: 'C:\\work\\cwd\\a.ts' } }, sessionId, 'toolu_task_parent'),
    assistantMessage('msg_task_0002', { type: 'text', text: 'sub-agent internal note' }, sessionId, 'toolu_task_parent'),
  ];
}
