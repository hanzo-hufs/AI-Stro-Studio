import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_DEEPSEEK_INACTIVITY_MS,
  DEFAULT_DEEPSEEK_MAX_DUPLICATE_TOOLS,
  DEFAULT_DEEPSEEK_MAX_READ_ONLY_TOOLS,
  DEFAULT_DEEPSEEK_MAX_TURN_MS,
  parseToolInputJson,
} from '../../src/main/protocol/drivers/claude-stream-json';
import { answerControl, createHarness, ofType, startDriver, startRequest, tick } from './protocol/claude/harness';

function deepSeekPrepareLaunch() {
  return async () => ({
    env: { ANTHROPIC_MODEL: 'deepseek-flash' },
    model: 'deepseek-flash',
    dispose: async () => undefined,
  });
}

function emitToolUse(
  child: ReturnType<typeof createHarness>['child'],
  toolUseId: string,
  name: string,
  input: Record<string, unknown>,
): void {
  child.emitLine({
    type: 'assistant',
    parent_tool_use_id: null,
    message: {
      id: `msg_${toolUseId}`,
      content: [{ type: 'tool_use', id: toolUseId, name, input }],
    },
  });
}

describe('TASK-516: DeepSeek 데드락·무한 헛돌기 3중 차단 패치 (DEC-569)', () => {
  it('REQ-1: DeepSeek 기본 워치독 및 브레이커 상수가 설계값과 일치한다', () => {
    expect(DEFAULT_DEEPSEEK_INACTIVITY_MS).toBe(180_000);
    expect(DEFAULT_DEEPSEEK_MAX_TURN_MS).toBe(15 * 60_000);
    expect(DEFAULT_DEEPSEEK_MAX_DUPLICATE_TOOLS).toBe(4);
    expect(DEFAULT_DEEPSEEK_MAX_READ_ONLY_TOOLS).toBe(24);
  });

  describe('REQ-2: parseToolInputJson 이중 연결 스트림 도구 JSON 안전 파싱', () => {
    it('정상 JSON 및 중첩 객체 JSON을 그대로 파싱한다', () => {
      expect(parseToolInputJson('{"command":"ls -la"}')).toEqual({ command: 'ls -la' });
      expect(parseToolInputJson('{"a":{"b":{"c":1}},"list":[1,2,3]}')).toEqual({
        a: { b: { c: 1 } },
        list: [1, 2, 3],
      });
    });

    it('이중 연결 중복 JSON({"a":1}{"a": 1})에서 첫 번째 완전 객체를 안전하게 추출한다', () => {
      expect(parseToolInputJson('{"a":1}{"a": 1}')).toEqual({ a: 1 });
      expect(parseToolInputJson('{"command":"ls"}{"command": "ls"}')).toEqual({ command: 'ls' });
      expect(parseToolInputJson('{"file_path":"a.ts"}{"file_path":"a.ts"}')).toEqual({ file_path: 'a.ts' });
    });

    it('문자열 리터럴 안의 중괄호(})와 이스케이프 따옴표(\\")를 오판하지 않는다', () => {
      const raw = '{"code":"function f() { return \\"}\\" }"}{"code":"dup"}';
      expect(parseToolInputJson(raw)).toEqual({ code: 'function f() { return "}" }' });
    });

    it('손상된 문자열·빈 문자열·객체가 아닌 입력은 null을 반환한다', () => {
      expect(parseToolInputJson('')).toBeNull();
      expect(parseToolInputJson('   ')).toBeNull();
      expect(parseToolInputJson('{"a": 1')).toBeNull();
      expect(parseToolInputJson('not json at all')).toBeNull();
      expect(parseToolInputJson('[1, 2, 3]')).toBeNull();
    });

    it('스트림 input_json_delta 중복 연결 수신 시 tool.started에 정규화된 입력을 반영한다', async () => {
      const h = createHarness({ prepareLaunch: deepSeekPrepareLaunch() });
      await startDriver(h, startRequest({ selection: { model: 'deepseek-flash', effort: null } }));
      await h.driver.sendTurn([{ type: 'text', text: '스트림 테스트' }], 'user');

      h.child.emitLine({
        type: 'stream_event',
        parent_tool_use_id: null,
        event: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'tu-dup-json', name: 'Bash' } },
      });
      h.child.emitLine({
        type: 'stream_event',
        parent_tool_use_id: null,
        event: { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"command":"echo hi"}' } },
      });
      h.child.emitLine({
        type: 'stream_event',
        parent_tool_use_id: null,
        event: { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"command": "echo hi"}' } },
      });
      h.child.emitLine({
        type: 'stream_event',
        parent_tool_use_id: null,
        event: { type: 'content_block_stop', index: 0 },
      });

      const started = ofType(h.events, 'tool.started');
      expect(started).toHaveLength(1);
      expect(started[0]?.title).toBe('echo hi');
      expect(started[0]?.input).toContain('echo hi');
      await h.driver.close('user-closed');
    });
  });

  describe('REQ-1: DeepSeek 3중 루프/데드락 자동 브레이커', () => {
    it('DeepSeek 세션에서 연속 동일 도구 4회 호출 시 브레이커가 발동하고 중단 확인 후 새 턴을 수락한다', async () => {
      const h = createHarness({
        prepareLaunch: deepSeekPrepareLaunch(),
        timeouts: {
          handshakeMs: 300, controlMs: 300, closeGraceMs: 40, killWaitMs: 40,
          maxConsecutiveDuplicateTools: DEFAULT_DEEPSEEK_MAX_DUPLICATE_TOOLS,
        },
      });
      await startDriver(h, startRequest({ selection: { model: 'deepseek-flash', effort: null } }));
      const first = await h.driver.sendTurn([{ type: 'text', text: '루프 테스트' }], 'user');
      expect(first.accepted).toBe(true);

      // 키 순서가 달라도 동일 도구+동일 입력으로 인식
      emitToolUse(h.child, 'tu-1', 'Read', { file_path: 'a.ts', offset: 1 });
      emitToolUse(h.child, 'tu-2', 'Read', { offset: 1, file_path: 'a.ts' });
      emitToolUse(h.child, 'tu-3', 'Read', { file_path: 'a.ts', offset: 1 });
      expect(ofType(h.events, 'turn.error')).toHaveLength(0);

      // 4회차에서 자동 브레이커 발동
      emitToolUse(h.child, 'tu-4', 'Read', { file_path: 'a.ts', offset: 1 });

      const errors = ofType(h.events, 'turn.error');
      expect(errors).toHaveLength(1);
      expect(errors[0]?.code).toBe('stall-breaker');
      expect(errors[0]?.retryable).toBe(true);
      expect(errors[0]?.message).toContain('DeepSeek 반복 조사·데드락이 감지되어');

      await answerControl(h.child, 'interrupt', {});
      await tick();
      expect(h.killed).toHaveLength(0);
      const next = await h.driver.sendTurn([{ type: 'text', text: '새 턴 재시도' }], 'user');
      expect(next.accepted).toBe(true);
      await h.driver.close('user-closed');
    });

    it('DeepSeek 세션에서 파일 쓰기 없이 연속 조회 도구 상한 초과 시 자동 해방하고, Edit/Write 호출 시 카운터를 리셋한다', async () => {
      const h = createHarness({
        prepareLaunch: deepSeekPrepareLaunch(),
        timeouts: {
          handshakeMs: 300,
          controlMs: 200,
          closeGraceMs: 40,
          killWaitMs: 40,
          maxConsecutiveDuplicateTools: 10,
          maxConsecutiveReadOnlyTools: 3,
        },
      });
      await startDriver(h, startRequest({ selection: { model: 'deepseek-flash', effort: null } }));
      await h.driver.sendTurn([{ type: 'text', text: '헛돌기 테스트' }], 'user');

      // 조회 2회 → Write로 리셋 → 다시 조회 2회 → Edit로 리셋 → 아직 발동 안 함
      emitToolUse(h.child, 'r-1', 'Read', { file_path: 'f1.ts' });
      emitToolUse(h.child, 'r-2', 'Grep', { pattern: 'foo' });
      emitToolUse(h.child, 'w-1', 'Write', { file_path: 'out.ts', content: 'ok' });
      emitToolUse(h.child, 'r-3', 'Read', { file_path: 'f2.ts' });
      emitToolUse(h.child, 'r-4', 'Bash', { command: 'ls' });
      emitToolUse(h.child, 'e-1', 'Edit', { file_path: 'out.ts' });
      expect(ofType(h.events, 'turn.error')).toHaveLength(0);

      // 이후 파일 쓰기 없이 조회/실행 3회 누적 → 브레이커 발동
      emitToolUse(h.child, 'r-5', 'Read', { file_path: 'f3.ts' });
      emitToolUse(h.child, 'r-6', 'Glob', { pattern: '*.ts' });
      expect(ofType(h.events, 'turn.error')).toHaveLength(0);
      emitToolUse(h.child, 'r-7', 'Bash', { command: 'pwd' });

      const errors = ofType(h.events, 'turn.error');
      expect(errors).toHaveLength(1);
      expect(errors[0]?.code).toBe('stall-breaker');
      expect(errors[0]?.retryable).toBe(true);

      await answerControl(h.child, 'interrupt', {});
      await tick();
      const next = await h.driver.sendTurn([{ type: 'text', text: '복구 확인' }], 'user');
      expect(next.accepted).toBe(true);
      await h.driver.close('user-closed');
    });

    it('DeepSeek 단일 턴 총 시간 상한(maxTurnMs) 초과 시 자동 해방하되, 승인 대기 중 시간은 차감하지 않는다', async () => {
      const h = createHarness({
        prepareLaunch: deepSeekPrepareLaunch(),
        timeouts: {
          handshakeMs: 300,
          controlMs: 200,
          closeGraceMs: 40,
          killWaitMs: 40,
          inactivityMs: 5_000,
          maxTurnMs: 90,
        },
      });
      await startDriver(h, startRequest({ selection: { model: 'deepseek-flash', effort: null } }));
      await h.driver.sendTurn([{ type: 'text', text: '상한 테스트' }], 'user');

      // 즉시 승인 대기 상태로 진입 → maxTurnMs(90ms)를 넘겨 150ms 대기해도 차단되지 않는다
      h.child.emitLine({
        type: 'control_request',
        request_id: 'apr-max-turn',
        request: { subtype: 'can_use_tool', tool_name: 'Bash', tool_use_id: 'tu-apr', input: { command: 'echo ok' } },
      });
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(ofType(h.events, 'turn.error')).toHaveLength(0);

      // 승인 해제 후 남은 maxTurnMs가 지나면 stall-breaker 발동
      await expect(h.driver.decideApproval('apr-max-turn', 'allow-once', 'user-click')).resolves.toBe(true);
      await vi.waitFor(() => {
        const errors = ofType(h.events, 'turn.error');
        expect(errors).toHaveLength(1);
        expect(errors[0]?.code).toBe('stall-breaker');
        expect(errors[0]?.retryable).toBe(true);
      }, { timeout: 500 });

      await h.driver.close('user-closed');
    });

    it('일반 Claude 세션(prepareLaunch 없음 · model claude-sonnet-5-5)에서는 DeepSeek 루프 브레이커가 비활성 유지된다', async () => {
      const h = createHarness({
        timeouts: {
          handshakeMs: 300,
          controlMs: 200,
          closeGraceMs: 40,
          killWaitMs: 40,
          maxTurnMs: 40,
          maxConsecutiveDuplicateTools: 2,
          maxConsecutiveReadOnlyTools: 2,
        },
      });
      await startDriver(h, startRequest({ selection: { model: 'claude-sonnet-5-5', effort: null } }));
      await h.driver.sendTurn([{ type: 'text', text: '일반 Claude 작업' }], 'user');

      // 동일 도구 5회 연속 호출 + maxTurnMs 경과해도 브레이커 미발동
      for (let i = 1; i <= 5; i += 1) {
        emitToolUse(h.child, `c-tu-${i}`, 'Read', { file_path: 'same.ts' });
      }
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(ofType(h.events, 'turn.error')).toHaveLength(0);

      // 턴이 여전히 정상 진행 중
      const busy = await h.driver.sendTurn([{ type: 'text', text: '중복 전송' }], 'user');
      expect(busy).toEqual({ accepted: false, reason: 'busy' });
      await h.driver.close('user-closed');
    });
  });
});
