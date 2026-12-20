import { describe, expect, it } from 'vitest';
import schema from '../../../contracts/chain-policy.schema.json';
import { GATE_LABELS, LOCKED_GATES, isLockedGate } from '../../../src/renderer/logic/policy';
import { isNanoBanana503, needsSwitchApproval } from '../../../src/renderer/logic/readable';
import type { ModelSwitchStatePayload } from '../../../contracts/ipc-channels';

describe('체이닝 정책 — 잠금 게이트 6종', () => {
  it('잠금 게이트 목록이 chain-policy.schema.json lockedGates와 같다', () => {
    expect([...LOCKED_GATES]).toEqual(schema.properties.lockedGates.const);
    expect(isLockedGate('G-19')).toBe(true);
    expect(isLockedGate('G-01')).toBe(false);
  });

  it('G-01~G-19 라벨이 스키마의 게이트 열거와 일치한다', () => {
    expect(Object.keys(GATE_LABELS)).toEqual(schema.$defs.gateId.enum);
  });
});

describe('가독성 뷰 — 503 NanoBanana 혼잡 감지 · G-19 승인 판정', () => {
  const at = '2026-12-11T00:00:00Z';

  const tool = (status: 'completed' | 'failed', output: string) =>
    ({ kind: 'tool', id: 't', at, turnId: 'x', toolCallId: 't', toolKind: 'image', name: 'nanobanana.generate', title: '', input: '', inputDeltaChars: 0, output, status, exitCode: null, changes: [], parentToolCallId: null, subagentLabel: null }) as const;

  it('오류 알림·실패한 도구 출력의 503 + NanoBanana(이미지 생성)를 감지한다', () => {
    expect(isNanoBanana503({ kind: 'notice', id: 'n', at, level: 'error', text: '503 Service Unavailable: NanoBanana is overloaded' })).toBe(true);
    expect(isNanoBanana503(tool('failed', 'nano-banana image generation failed (HTTP 503)'))).toBe(true);
  });

  it('답변 본문 언급, 다른 상태 코드, 성공한 도구 결과는 감지하지 않는다', () => {
    expect(isNanoBanana503({ kind: 'assistant', id: 'a', at, turnId: 'x', markdown: 'NanoBanana가 503을 줄 수 있습니다', streaming: false })).toBe(false);
    expect(isNanoBanana503({ kind: 'notice', id: 'n', at, level: 'error', text: 'NanoBanana 404 not found' })).toBe(false);
    expect(isNanoBanana503(tool('completed', 'nanobanana 503 retried ok'))).toBe(false);
  });

  it('awaiting-approval 상태만 사용자 승인 대상이다', () => {
    const base: ModelSwitchStatePayload = {
      switchId: 'sw1',
      sessionId: 's1',
      from: { model: 'opus', effort: 'high' },
      to: { model: 'opus', effort: 'xhigh' },
      status: 'awaiting-approval',
      highCostUpgrade: true,
      detail: null,
    };
    expect(needsSwitchApproval(base)).toBe(true);
    expect(needsSwitchApproval({ ...base, status: 'restarting' })).toBe(false);
  });
});

describe('정책 JSON 요약(설정 화면용)', () => {
  it('dryRun · A-1/A-2 · 게이트 19종과 잠금 여부를 꺼낸다', async () => {
    const { summarizePolicy } = await import('../../../src/renderer/logic/policy');
    const gates = schema.$defs.gateId.enum.map((id) => ({ id, enabled: id !== 'G-08' }));
    const s = summarizePolicy(JSON.stringify({ enabled: true, dryRun: false, autoRules: { 'A-1': { enabled: true }, 'A-2': { enabled: true }, 'A-3': { enabled: true, action: 'notify-only' } }, gates }));
    expect(s).not.toBeNull();
    expect(s?.dryRun).toBe(false);
    expect(s?.a2).toBe(true);
    expect(s?.gates).toHaveLength(19);
    expect(s?.gates.find((g) => g.id === 'G-19')).toEqual({ id: 'G-19', enabled: true, locked: true, label: GATE_LABELS['G-19'] });
    expect(s?.gates.find((g) => g.id === 'G-08')?.enabled).toBe(false);
  });

  it('깨진 JSON·형식 오류는 null(안전한 기본값: 화면은 dry-run 보호 표시)', async () => {
    const { summarizePolicy } = await import('../../../src/renderer/logic/policy');
    expect(summarizePolicy('{not json')).toBeNull();
    expect(summarizePolicy('[]')).toBeNull();
  });

  it('잠금 게이트는 정책 파일이 꺼짐이라 해도 켜짐으로 표시한다', async () => {
    const { summarizePolicy } = await import('../../../src/renderer/logic/policy');
    const s = summarizePolicy(JSON.stringify({ enabled: true, dryRun: true, autoRules: {}, gates: [{ id: 'G-02', enabled: false }] }));
    expect(s?.gates.find((g) => g.id === 'G-02')?.enabled).toBe(true);
    expect(s?.a2).toBe(false);
  });
});

describe('승인함 표시 문구 정화(보안 리뷰 L3)', () => {
  it('BiDi 제어·기타 제어 문자를 보이는 기호로 바꾸고 길이를 제한한다', async () => {
    const { sanitizeDisplayText } = await import('../../../src/renderer/logic/readable');
    expect(sanitizeDisplayText('rm \u202Egpj.exe', 100)).toBe('rm �gpj.exe');
    expect(sanitizeDisplayText('a\u2066b\u0007c\u200Fd', 100)).toBe('a�b�c�d');
    expect(sanitizeDisplayText('줄1\n\t줄2', 100)).toBe('줄1\n\t줄2');
    const long = sanitizeDisplayText('x'.repeat(50), 10);
    expect(long).toBe('x'.repeat(10) + '… (40자 생략)');
  });
});
