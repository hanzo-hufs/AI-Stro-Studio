import { describe, expect, it } from 'vitest';
import { CHAT_LIMITS } from '../../../../contracts/protocol-engine';
import { CLAUDE_CANCEL_MESSAGE, CLAUDE_DENY_MESSAGE } from '../../../../src/main/protocol/drivers/claude-stream-json';
import {
  APPROVAL_1,
  APPROVAL_2,
  PING2_PATH,
  PING_PATH,
  SESSION_ID,
  TOOL_USE_1,
  TOOL_USE_2,
  WRITE_1_INPUT,
  assistantMessage,
  bashToolCall,
  canUseTool,
  controlSuccess,
  echoedApprovalResponse,
  permissionDenied,
  resultSuccess,
  subagentToolCalls,
  toolResultCreated,
  toolResultFailed,
  toolResultRejected,
  toolTurn,
} from '../../../fixtures/protocol/claude/wire-samples';
import { answerControl, controlRequests, controlResponses, coreTypes, createHarness, emitAll, ofType, startAndSend, startDriver, startRequest, types, waitFor } from './harness';

/** 드라이버 밖에서는 'user-click'만 넘길 수 있다. 런타임 방어를 보려고 형을 속인다. */
const notAClick = (origin: string): 'user-click' => origin as 'user-click';

function toolUse(id: string, name: string, input: Record<string, unknown>, parent: string | null = null): Record<string, unknown> {
  return assistantMessage(`msg_${id}`, { type: 'tool_use', id, name, input }, SESSION_ID, parent);
}

describe('도구 호출(실측 §3-3)', () => {
  it('완성된 tool_use로 tool.started를 한 번 내고, 입력 조각을 tool.delta(input)로 잇는다', async () => {
    const h = createHarness();
    const turnId = await startAndSend(h);
    const flow = toolTurn('x');
    emitAll(h.child, flow.untilFirstApproval);

    expect(coreTypes(h.events).slice(3)).toEqual(['tool.started', 'tool.delta', 'tool.delta', 'tool.delta', 'approval.requested']);
    expect(ofType(h.events, 'tool.started')[0]).toMatchObject({
      turnId,
      toolCallId: TOOL_USE_1,
      kind: 'edit',
      name: 'Write',
      title: PING_PATH,
      input: JSON.stringify(WRITE_1_INPUT),
      paths: [PING_PATH],
      parentToolCallId: null,
      subagentLabel: null,
    });
    const deltas = ofType(h.events, 'tool.delta');
    expect(deltas.every((e) => e.toolCallId === TOOL_USE_1 && e.stream === 'input' && e.turnId === turnId)).toBe(true);
    expect(deltas.map((e) => e.delta).join('')).toBe(flow.writeInputJson);
  });

  it('완성 메시지 없이 블록이 닫히면 모은 입력 조각으로 tool.started를 낸다', async () => {
    const h = createHarness();
    await startAndSend(h);
    // 완성 assistant 메시지(8번째)를 뺀다.
    emitAll(h.child, toolTurn('x').untilFirstApproval.filter((message) => message['type'] !== 'assistant').slice(0, -1));
    expect(ofType(h.events, 'tool.started')).toHaveLength(1);
    expect(ofType(h.events, 'tool.started')[0]).toMatchObject({ toolCallId: TOOL_USE_1, name: 'Write', title: PING_PATH, paths: [PING_PATH] });
    expect(ofType(h.events, 'tool.delta')).toHaveLength(3);
  });

  it('같은 도구 호출이 다시 와도 tool.started는 한 번뿐이다', async () => {
    const h = createHarness();
    await startAndSend(h);
    const message = toolUse('toolu_dup', 'Read', { file_path: 'C:\\work\\cwd\\a.ts' });
    emitAll(h.child, [message, message]);
    expect(ofType(h.events, 'tool.started')).toHaveLength(1);
  });

  it.each([
    ['Bash', { command: 'npm test', description: 'run tests' }, 'execute', 'npm test', []],
    ['PowerShell', { command: 'Get-ChildItem' }, 'execute', 'Get-ChildItem', []],
    ['Read', { file_path: 'C:\\work\\cwd\\a.ts' }, 'read', 'C:\\work\\cwd\\a.ts', ['C:\\work\\cwd\\a.ts']],
    ['Edit', { file_path: 'C:\\work\\cwd\\a.ts', old_string: 'a', new_string: 'b' }, 'edit', 'C:\\work\\cwd\\a.ts', ['C:\\work\\cwd\\a.ts']],
    ['NotebookEdit', { notebook_path: 'C:\\work\\cwd\\n.ipynb' }, 'edit', 'C:\\work\\cwd\\n.ipynb', ['C:\\work\\cwd\\n.ipynb']],
    ['Grep', { pattern: 'TODO', path: 'src' }, 'search', 'TODO', ['src']],
    ['Glob', { pattern: '**/*.ts' }, 'search', '**/*.ts', []],
    ['WebFetch', { url: 'https://example.com/docs', prompt: 'summarize' }, 'fetch', 'https://example.com/docs', []],
    ['WebSearch', { query: 'vitest fake timers' }, 'fetch', 'vitest fake timers', []],
    ['mcp__github__create_issue', { title: 't' }, 'mcp', 'mcp__github__create_issue', []],
    ['TodoWrite', { todos: [] }, 'plan', 'TodoWrite', []],
    ['SomethingNew', { a: 1 }, 'other', 'SomethingNew', []],
  ])('%s → kind %s', async (name, input, kind, title, paths) => {
    const h = createHarness();
    await startAndSend(h);
    h.child.emitLine(toolUse('toolu_kind', name, input));
    expect(ofType(h.events, 'tool.started')[0]).toMatchObject({ name, kind, title, paths, subagentLabel: null });
  });

  it('서브에이전트 호출은 역할 이름을, 그 안의 도구는 부모 호출 ID를 갖는다', async () => {
    const h = createHarness();
    await startAndSend(h);
    emitAll(h.child, subagentToolCalls());
    const started = ofType(h.events, 'tool.started');
    expect(started).toHaveLength(2);
    expect(started[0]).toMatchObject({ toolCallId: 'toolu_task_parent', kind: 'subagent', subagentLabel: 'code-reviewer', parentToolCallId: null, title: '변경 검토' });
    expect(started[1]).toMatchObject({ toolCallId: 'toolu_task_child', kind: 'read', parentToolCallId: 'toolu_task_parent' });
    expect(ofType(h.events, 'text.delta')).toEqual([]);
  });

  it('입력과 출력은 계약 상한에서 자르고 끝에 …를 붙인다', async () => {
    const h = createHarness();
    await startAndSend(h);
    h.child.emitLine(toolUse('toolu_big', 'Write', { file_path: 'C:\\work\\cwd\\big.txt', content: 'x'.repeat(CHAT_LIMITS.toolInputChars * 2) }));
    h.child.emitLine({
      type: 'user',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_big', content: 'y'.repeat(CHAT_LIMITS.toolOutputChars + 50) }] },
      session_id: SESSION_ID,
      parent_tool_use_id: null,
    });
    const input = ofType(h.events, 'tool.started')[0]?.input ?? '';
    const output = ofType(h.events, 'tool.completed')[0]?.output ?? '';
    expect(input).toHaveLength(CHAT_LIMITS.toolInputChars);
    expect(input.endsWith('…')).toBe(true);
    expect(output).toHaveLength(CHAT_LIMITS.toolOutputChars);
    expect(output.endsWith('…')).toBe(true);
  });
});

describe('도구 결과', () => {
  it('성공한 Write는 completed와 추가된 파일 1건으로 알린다', async () => {
    const h = createHarness();
    const turnId = await startAndSend(h);
    h.child.emitLine(toolUse(TOOL_USE_1, 'Write', { ...WRITE_1_INPUT }));
    h.child.emitLine(toolResultCreated(TOOL_USE_1, PING_PATH, 'pong\n'));
    expect(ofType(h.events, 'tool.completed')[0]).toMatchObject({
      turnId,
      toolCallId: TOOL_USE_1,
      status: 'completed',
      exitCode: null,
      changes: [{ path: PING_PATH, kind: 'add', diff: null }],
    });
    expect(ofType(h.events, 'tool.completed')[0]?.output.startsWith('File created successfully at: ')).toBe(true);
  });

  it('실행했지만 실패한 도구는 failed다(승인 거부 기록이 없으므로 declined가 아니다)', async () => {
    const h = createHarness();
    await startAndSend(h);
    h.child.emitLine(toolUse('toolu_fail', 'Bash', { command: 'exit 1' }));
    h.child.emitLine(toolResultFailed('toolu_fail', 'Exit code 1'));
    expect(ofType(h.events, 'tool.completed')[0]).toMatchObject({ toolCallId: 'toolu_fail', status: 'failed', output: 'Exit code 1', changes: [] });
  });

  it('공급자가 거부라고 표시해도 드라이버가 거부로 답한 기록이 없으면 declined로 두지 않는다', async () => {
    const h = createHarness();
    await startAndSend(h);
    h.child.emitLine(toolResultRejected('toolu_unknown', 'blocked by a hook'));
    expect(ofType(h.events, 'tool.completed')[0]).toMatchObject({ toolCallId: 'toolu_unknown', status: 'failed' });
  });

  it('블록 배열로 온 결과 본문은 글만 이어 붙인다', async () => {
    const h = createHarness();
    await startAndSend(h);
    h.child.emitLine({
      type: 'user',
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'toolu_blocks', content: [{ type: 'text', text: 'line 1' }, { type: 'image', source: {} }, { type: 'text', text: 'line 2' }] }],
      },
      session_id: SESSION_ID,
      parent_tool_use_id: null,
    });
    expect(ofType(h.events, 'tool.completed')[0]?.output).toBe('line 1\nline 2');
  });

  it('수정 결과의 structuredPatch를 통합 diff로 옮긴다', async () => {
    const h = createHarness();
    await startAndSend(h);
    h.child.emitLine({
      type: 'user',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_edit', content: 'The file has been updated.' }] },
      session_id: SESSION_ID,
      parent_tool_use_id: null,
      tool_use_result: {
        filePath: 'C:\\work\\cwd\\a.ts',
        structuredPatch: [{ oldStart: 3, oldLines: 2, newStart: 3, newLines: 2, lines: [' const a = 1;', '-const b = 2;', '+const b = 3;'] }],
      },
    });
    expect(ofType(h.events, 'tool.completed')[0]?.changes).toEqual([
      { path: 'C:\\work\\cwd\\a.ts', kind: 'update', diff: '@@ -3,2 +3,2 @@\n const a = 1;\n-const b = 2;\n+const b = 3;' },
    ]);
  });

  it('입력 되울림은 버리고 턴 밖의 도구 결과는 자율 턴에 남긴다', async () => {
    const h = createHarness();
    await startDriver(h);
    h.child.emitLine({ ...toolResultCreated(TOOL_USE_1, PING_PATH, 'pong\n'), isReplay: true });
    expect(coreTypes(h.events)).toEqual(['session.bound']);
    h.child.emitLine(toolResultCreated(TOOL_USE_1, PING_PATH, 'pong\n'));
    expect(coreTypes(h.events)).toEqual(['session.bound', 'turn.started', 'tool.started', 'tool.completed']);
  });
});

describe('승인 요청과 결정(실측 §3-3)', () => {
  it('can_use_tool을 approval.requested로 바꾼다(G-03, allow-session 없음)', async () => {
    const h = createHarness();
    const turnId = await startAndSend(h);
    emitAll(h.child, toolTurn('x').untilFirstApproval);
    expect(ofType(h.events, 'approval.requested')[0]).toMatchObject({
      turnId,
      approvalId: APPROVAL_1,
      toolCallId: TOOL_USE_1,
      toolName: 'Write',
      kind: 'file-change',
      title: 'ping.txt',
      changes: [],
      allowed: ['allow-once', 'deny', 'cancel'],
      gateRules: ['G-03'],
    });
    expect(ofType(h.events, 'approval.requested')[0]?.detail).toContain('ping.txt');
    // 승인 요청은 같은 도구의 tool.started보다 뒤에 온다.
    expect(types(h.events).indexOf('tool.started')).toBeLessThan(types(h.events).indexOf('approval.requested'));
  });

  it('허용 → 거부 전체 흐름: 응답 모양, approval.resolved, 도구 상태', async () => {
    const h = createHarness();
    await startAndSend(h);
    const flow = toolTurn('x');
    emitAll(h.child, flow.untilFirstApproval);

    await expect(h.driver.decideApproval(APPROVAL_1, 'allow-once', 'user-click')).resolves.toBe(true);
    expect(controlResponses(h.child)).toEqual([{ subtype: 'success', request_id: APPROVAL_1, response: { behavior: 'allow', updatedInput: { ...WRITE_1_INPUT } } }]);
    expect(ofType(h.events, 'approval.resolved')[0]).toMatchObject({ approvalId: APPROVAL_1, outcome: 'allow-once' });

    emitAll(h.child, flow.afterFirstAllow);
    expect(ofType(h.events, 'tool.completed')[0]).toMatchObject({ toolCallId: TOOL_USE_1, status: 'completed' });
    expect(ofType(h.events, 'tool.started')[1]).toMatchObject({ toolCallId: TOOL_USE_2, title: PING2_PATH });
    expect(ofType(h.events, 'approval.requested')[1]).toMatchObject({ approvalId: APPROVAL_2, toolCallId: TOOL_USE_2 });

    await expect(h.driver.decideApproval(APPROVAL_2, 'deny', 'user-click')).resolves.toBe(true);
    expect(controlResponses(h.child)[1]).toEqual({ subtype: 'success', request_id: APPROVAL_2, response: { behavior: 'deny', message: CLAUDE_DENY_MESSAGE } });
    expect(ofType(h.events, 'approval.resolved')[1]).toMatchObject({ approvalId: APPROVAL_2, outcome: 'deny' });

    emitAll(h.child, flow.afterSecondDeny(CLAUDE_DENY_MESSAGE));
    expect(ofType(h.events, 'tool.completed')[1]).toMatchObject({ toolCallId: TOOL_USE_2, status: 'declined', output: CLAUDE_DENY_MESSAGE, changes: [] });
    expect(ofType(h.events, 'turn.completed')).toHaveLength(1);
    // 드라이버가 보낸 제어 응답은 승인 2건뿐이다(되울림에 답하지 않는다).
    expect(controlResponses(h.child)).toHaveLength(2);
  });

  it('되돌아온 승인 응답(control_response 되울림)은 이벤트도 응답도 만들지 않는다', async () => {
    const h = createHarness();
    await startAndSend(h);
    emitAll(h.child, toolTurn('x').untilFirstApproval);
    await h.driver.decideApproval(APPROVAL_1, 'allow-once', 'user-click');
    const eventsBefore = h.events.length;
    const writesBefore = h.child.stdin.writes.length;
    h.child.emitLine(echoedApprovalResponse(APPROVAL_1, { behavior: 'allow', updatedInput: { ...WRITE_1_INPUT } }));
    h.child.emitLine(controlSuccess('req_does_not_exist', { anything: true }));
    expect(h.events).toHaveLength(eventsBefore);
    expect(h.child.stdin.writes).toHaveLength(writesBefore);
  });

  it.each(['chain-engine', 'auto', '', 'USER-CLICK'])("origin이 'user-click'이 아니면(%j) 거부하고 아무것도 쓰지 않는다", async (origin) => {
    const h = createHarness();
    await startAndSend(h);
    emitAll(h.child, toolTurn('x').untilFirstApproval);
    await expect(h.driver.decideApproval(APPROVAL_1, 'allow-once', notAClick(origin))).resolves.toBe(false);
    expect(controlResponses(h.child)).toEqual([]);
    expect(ofType(h.events, 'approval.resolved')).toEqual([]);
    // 승인은 열린 채로 남아 사용자가 결정할 수 있다.
    await expect(h.driver.decideApproval(APPROVAL_1, 'deny', 'user-click')).resolves.toBe(true);
  });

  it('모르는 승인 ID, 이미 끝난 승인, allow-session은 거부한다', async () => {
    const h = createHarness();
    await startAndSend(h);
    emitAll(h.child, toolTurn('x').untilFirstApproval);
    await expect(h.driver.decideApproval('no-such-approval', 'allow-once', 'user-click')).resolves.toBe(false);
    await expect(h.driver.decideApproval(APPROVAL_1, 'allow-session', 'user-click')).resolves.toBe(false);
    expect(controlResponses(h.child)).toEqual([]);
    await expect(h.driver.decideApproval(APPROVAL_1, 'allow-once', 'user-click')).resolves.toBe(true);
    await expect(h.driver.decideApproval(APPROVAL_1, 'deny', 'user-click')).resolves.toBe(false);
    expect(controlResponses(h.child)).toHaveLength(1);
  });

  it.each(['allow-once', 'deny'] as const)('head-delegate %s는 proactive에서 기존 응답 형식을 사용한다', async decision => {
    const h = createHarness();
    await startDriver(h, { ...startRequest(), permissionMode: 'proactive' });
    await h.driver.sendTurn([{ type: 'text', text: '테스트' }], 'user');
    emitAll(h.child, toolTurn('x').untilFirstApproval);
    await expect(h.driver.decideApproval(APPROVAL_1, 'allow-session', 'head-delegate')).resolves.toBe(false);
    await expect(h.driver.decideApproval(APPROVAL_1, decision, 'head-delegate')).resolves.toBe(true);
    expect(controlResponses(h.child)).toEqual([{ subtype: 'success', request_id: APPROVAL_1,
      response: decision === 'allow-once' ? { behavior: 'allow', updatedInput: { ...WRITE_1_INPUT } } : { behavior: 'deny', message: CLAUDE_DENY_MESSAGE } }]);
    expect(ofType(h.events, 'approval.resolved')).toMatchObject([{ approvalId: APPROVAL_1, outcome: decision }]);
  });

  it('ask에서는 Head 출처를 거절한다', async () => {
    const h = createHarness();
    await startAndSend(h);
    emitAll(h.child, toolTurn('x').untilFirstApproval);
    await expect(h.driver.decideApproval(APPROVAL_1, 'allow-once', 'head-delegate')).resolves.toBe(false);
    expect(controlResponses(h.child)).toEqual([]);
  });

  it.each([
    ['git commit -m "wip"', ['G-03', 'G-05']],
    ['rm -rf build', ['G-03', 'G-08']],
    ['npm install lodash', ['G-03', 'G-09']],
    ['git push --force && npm install', ['G-03', 'G-05', 'G-08', 'G-09']],
    ['npm test', ['G-03']],
  ])('명령 실행 승인 "%s"의 gateRules는 %j', async (command, gateRules) => {
    const h = createHarness();
    await startAndSend(h);
    emitAll(h.child, bashToolCall('toolu_bash', 'approval-bash', command));
    const approval = ofType(h.events, 'approval.requested')[0];
    expect(approval).toMatchObject({ kind: 'command', toolName: 'Bash', title: command, gateRules, allowed: ['allow-once', 'deny', 'cancel'] });
    expect(approval?.detail).toContain(command);
  });

  it('비밀값 파일을 쓰는 승인에는 G-08이 붙는다', async () => {
    const h = createHarness();
    await startAndSend(h);
    h.child.emitLine(canUseTool('approval-env', 'Write', 'toolu_env', { file_path: 'C:\\work\\cwd\\.env', content: 'A=1' }, '.env'));
    expect(ofType(h.events, 'approval.requested')[0]?.gateRules).toEqual(['G-03', 'G-08']);
  });

  it('승인 상세는 계약 상한에서 자른다', async () => {
    const h = createHarness();
    await startAndSend(h);
    h.child.emitLine(canUseTool('approval-big', 'Write', 'toolu_big', { file_path: 'C:\\work\\cwd\\big.txt', content: 'z'.repeat(CHAT_LIMITS.approvalDetailChars * 2) }, 'big.txt'));
    expect(ofType(h.events, 'approval.requested')[0]?.detail).toHaveLength(CHAT_LIMITS.approvalDetailChars);
  });

  it('tool_use_id가 없는 요청도 받는다', async () => {
    const h = createHarness();
    await startAndSend(h);
    h.child.emitLine(canUseTool('approval-noid', 'SomethingNew', undefined, { a: 1 }, ''));
    expect(ofType(h.events, 'approval.requested')[0]).toMatchObject({ approvalId: 'approval-noid', toolCallId: null, kind: 'tool', title: 'SomethingNew' });
  });

  it('모르는 제어 요청에는 허용하지 않고 오류로 답한다', async () => {
    const h = createHarness();
    await startAndSend(h);
    h.child.emitLine({ type: 'control_request', request_id: 'cli-req-9', request: { subtype: 'hook_callback', callback_id: 'x' } });
    const responses = controlResponses(h.child);
    expect(responses).toHaveLength(1);
    expect(responses[0]).toMatchObject({ subtype: 'error', request_id: 'cli-req-9' });
    expect(JSON.stringify(responses[0])).not.toContain('allow');
    expect(ofType(h.events, 'approval.requested')).toEqual([]);
  });

  it('닫히는 세션에는 새 승인 카드를 열지 않는다', async () => {
    const h = createHarness();
    await startDriver(h);
    const closed = h.driver.close('user-closed');
    h.child.emitLine(canUseTool('approval-idle', 'Write', 'toolu_idle', { ...WRITE_1_INPUT }, 'ping.txt'));
    expect(ofType(h.events, 'approval.requested')).toEqual([]);
    expect(ofType(h.events, 'turn.started')).toEqual([]);
    expect(h.logs).toContainEqual(expect.objectContaining({ message: '종료된 세션의 승인 요청을 거부함' }));
    h.child.exit(0);
    await closed;
  });

  it('같은 승인 요청이 두 번 와도 카드는 하나다', async () => {
    const h = createHarness();
    await startAndSend(h);
    const request = canUseTool('approval-dup', 'Write', 'toolu_dup', { ...WRITE_1_INPUT }, 'ping.txt');
    emitAll(h.child, [request, request]);
    expect(ofType(h.events, 'approval.requested')).toHaveLength(1);
  });

  it('CLI가 승인 요청을 거두면(control_cancel_request) 카드를 expired로 닫고 응답하지 않는다', async () => {
    const h = createHarness();
    await startAndSend(h);
    emitAll(h.child, toolTurn('x').untilFirstApproval);
    h.child.emitLine({ type: 'control_cancel_request', request_id: APPROVAL_1 });
    h.child.emitLine({ type: 'control_cancel_request', request_id: 'no-such-approval' });
    expect(ofType(h.events, 'approval.resolved')).toHaveLength(1);
    expect(ofType(h.events, 'approval.resolved')[0]).toMatchObject({ approvalId: APPROVAL_1, outcome: 'expired' });
    expect(controlResponses(h.child)).toEqual([]);
    await expect(h.driver.decideApproval(APPROVAL_1, 'allow-once', 'user-click')).resolves.toBe(false);
  });

  it('tool.started를 못 받은 도구의 승인 요청이 오면 요청 내용으로 tool.started를 먼저 낸다', async () => {
    const h = createHarness();
    await startAndSend(h);
    h.child.emitLine(canUseTool('approval-late', 'Bash', 'toolu_late', { command: 'npm test' }, 'npm test'));
    expect(coreTypes(h.events).slice(3)).toEqual(['tool.started', 'approval.requested']);
    expect(ofType(h.events, 'tool.started')[0]).toMatchObject({ toolCallId: 'toolu_late', kind: 'execute', title: 'npm test' });
  });

  it('승인 경로가 연결되지 않아 자동 거부되면(system/permission_denied) 경고 알림을 한 번만 낸다', async () => {
    const h = createHarness();
    await startAndSend(h);
    emitAll(h.child, [permissionDenied('toolu_a'), permissionDenied('toolu_b')]);
    expect(ofType(h.events, 'session.notice')).toHaveLength(1);
    expect(ofType(h.events, 'session.notice')[0]).toMatchObject({ level: 'warning', code: 'other' });
  });
});

describe('중단', () => {
  it('interrupt()는 열린 승인을 cancel로 닫고 interrupt 제어 요청을 보낸다', async () => {
    const h = createHarness();
    const turnId = await startAndSend(h);
    emitAll(h.child, toolTurn('x').untilFirstApproval);

    const interrupting = h.driver.interrupt();
    await answerControl(h.child, 'interrupt', { still_queued: [] });
    await interrupting;

    expect(controlResponses(h.child)).toEqual([{ subtype: 'success', request_id: APPROVAL_1, response: { behavior: 'deny', message: CLAUDE_CANCEL_MESSAGE } }]);
    expect(ofType(h.events, 'approval.resolved')[0]).toMatchObject({ approvalId: APPROVAL_1, outcome: 'cancel' });
    expect(controlRequests(h.child, 'interrupt')[0]?.request).toEqual({ subtype: 'interrupt' });
    // 거부 응답이 interrupt 요청보다 먼저 나간다.
    const sent = h.child.sentMessages().map((m) => m['type']);
    expect(sent.indexOf('control_response')).toBeLessThan(sent.lastIndexOf('control_request'));

    h.child.emitLine(toolResultRejected(TOOL_USE_1, CLAUDE_CANCEL_MESSAGE));
    h.child.emitLine({ ...resultSuccess('', {}), subtype: 'error_during_execution', is_error: true, stop_reason: null });
    expect(ofType(h.events, 'tool.completed')[0]).toMatchObject({ toolCallId: TOOL_USE_1, status: 'declined' });
    expect(ofType(h.events, 'turn.completed')[0]).toMatchObject({ turnId, stopReason: 'interrupted' });
    expect(ofType(h.events, 'turn.error')).toEqual([]);
  });

  it("결정 'cancel'은 거부로 답하고 턴을 멈춘다", async () => {
    const h = createHarness();
    await startAndSend(h);
    emitAll(h.child, toolTurn('x').untilFirstApproval);
    const deciding = h.driver.decideApproval(APPROVAL_1, 'cancel', 'user-click');
    await answerControl(h.child, 'interrupt', { still_queued: [] });
    await expect(deciding).resolves.toBe(true);
    expect(controlResponses(h.child)[0]).toMatchObject({ request_id: APPROVAL_1, response: { behavior: 'deny', message: CLAUDE_CANCEL_MESSAGE } });
    expect(ofType(h.events, 'approval.resolved')[0]?.outcome).toBe('cancel');
  });

  it('턴이 없으면 interrupt()는 아무것도 보내지 않는다', async () => {
    const h = createHarness();
    await startDriver(h);
    await h.driver.interrupt();
    expect(controlRequests(h.child, 'interrupt')).toEqual([]);
  });

  it('interrupt 응답이 오지 않아도 멈추지 않고 끝난다', async () => {
    const h = createHarness({ timeouts: { handshakeMs: 300, controlMs: 20, closeGraceMs: 20, killWaitMs: 20 } });
    await startAndSend(h);
    await expect(h.driver.interrupt()).resolves.toBeUndefined();
    expect(controlRequests(h.child, 'interrupt')).toHaveLength(1);
  });

  it('승인 대기 중 프로세스가 죽으면 승인을 expired로 닫는다', async () => {
    const h = createHarness();
    await startAndSend(h);
    emitAll(h.child, toolTurn('x').untilFirstApproval);
    h.child.exit(1);
    await waitFor(() => ofType(h.events, 'session.exited').length === 1, 'session.exited');
    expect(types(h.events).slice(-3)).toEqual(['approval.resolved', 'turn.error', 'session.exited']);
    expect(ofType(h.events, 'approval.resolved')[0]).toMatchObject({ approvalId: APPROVAL_1, outcome: 'expired' });
    await expect(h.driver.decideApproval(APPROVAL_1, 'allow-once', 'user-click')).resolves.toBe(false);
  });
});
