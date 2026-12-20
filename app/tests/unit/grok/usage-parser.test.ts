/**
 * TASK-144 REQ-3·REQ-4: `grok usage --json` 방어 파서. TASK-115 실측: 미인증 환경은 종료 코드 1 + stdout 0바이트. 어떤 입력에도 던지지 않는다.
 */
import { describe, expect, it } from 'vitest';
import { GROK_USAGE_ARGS, parseGrokUsageOutput } from '../../../src/main/grok';

const ok = (stdout: string, extra: { stderr?: string | null; exitCode?: number | null } = {}) => parseGrokUsageOutput({ stdout, exitCode: 0, ...extra });

describe('정상 출력', () => {
  it('창 배열(usedPercent·resetsAt·이름)을 읽고 남은 비율을 계산한다', () => {
    const snapshot = ok(JSON.stringify({ windows: [
      { window: '5h', usedPercent: 25.5, resetsAt: '2026-12-17T10:00:00Z' },
      { window: 'weekly', usedPercent: 10, resetsAt: 1_797_000_000 },
    ] }));
    expect(snapshot).toMatchObject({ available: true, reason: null, partialFailure: false });
    expect(snapshot.windows).toHaveLength(2);
    expect(snapshot.windows[0]).toEqual({ label: '5h', usedPercent: 25.5, remainingPct: 74.5, resetsAt: '2026-12-17T10:00:00.000Z' });
    expect(snapshot.windows[1]).toMatchObject({ label: 'weekly', remainingPct: 90 });
    expect(snapshot.windows[1]!.resetsAt).toMatch(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/); // 초 단위 epoch도 ISO로
  });

  it('구조를 가정하지 않는다: 중첩 객체의 키 이름을 창 이름으로 쓰고, partialFailure를 표시한다', () => {
    const snapshot = ok(JSON.stringify({ usage: { fiveHour: { usedPercent: 40 }, weekly: { usedPercent: 5, partialFailure: true, resetsAt: 'not a date' } } }));
    expect(snapshot.available).toBe(true);
    expect(snapshot.partialFailure).toBe(true);
    expect(snapshot.windows.map((window) => [window.label, window.remainingPct, window.resetsAt])).toEqual([['fiveHour', 60, null], ['weekly', 95, null]]);
  });

  it('0%와 100%도 창이고, 범위 밖·숫자가 아닌 값은 버린다', () => {
    const snapshot = ok(JSON.stringify([{ usedPercent: 0 }, { usedPercent: 100 }, { usedPercent: 150 }, { usedPercent: -1 }, { usedPercent: '50' }, { usedPercent: null }]));
    expect(snapshot.windows.map((window) => window.usedPercent)).toEqual([0, 100]);
    expect(snapshot.windows.map((window) => window.remainingPct)).toEqual([100, 0]);
  });

  it('창이 너무 많거나 너무 깊게 중첩돼도 상한 안에서 끝난다', () => {
    const many = ok(JSON.stringify(Array.from({ length: 100 }, (_, index) => ({ usedPercent: index % 100 }))));
    expect(many.windows.length).toBeLessThanOrEqual(16);
    let deep: unknown = { usedPercent: 10 };
    for (let level = 0; level < 200; level += 1) deep = { child: deep };
    expect(ok(JSON.stringify(deep))).toMatchObject({ available: false, reason: 'unknown-structure' }); // 상한(깊이 8) 밖의 창은 보지 않는다
  });

  it('사용량 조회 인자 상수', () => {
    expect([...GROK_USAGE_ARGS]).toEqual(['usage', '--json']);
  });
});

describe('사용할 수 없는 경우(예외 없이 available: false)', () => {
  it('종료 코드 1 + stdout 0바이트(TASK-115 실측)', () => {
    expect(parseGrokUsageOutput({ stdout: '', stderr: '', exitCode: 1 })).toEqual({ available: false, reason: 'nonzero-exit', windows: [], partialFailure: false });
  });

  it('비-0 종료 코드는 stdout에 JSON이 있어도 신뢰하지 않는다', () => {
    expect(parseGrokUsageOutput({ stdout: JSON.stringify({ usedPercent: 10 }), exitCode: 2 })).toMatchObject({ available: false, reason: 'nonzero-exit', windows: [] });
    expect(parseGrokUsageOutput({ stdout: JSON.stringify({ usedPercent: 10 }), exitCode: null })).toMatchObject({ available: false, reason: 'nonzero-exit' });
    expect(parseGrokUsageOutput({ stdout: JSON.stringify({ usedPercent: 10 }) })).toMatchObject({ available: false, reason: 'nonzero-exit' });
  });

  it('미인증 문구는 not-authenticated(종료 코드·빈 출력·JSON 오류 어디서든)', () => {
    expect(parseGrokUsageOutput({ stdout: '', stderr: 'Error: Not authenticated. Run grok login.', exitCode: 1 })).toMatchObject({ available: false, reason: 'not-authenticated' });
    expect(parseGrokUsageOutput({ stdout: 'Please sign in first', exitCode: 0 })).toMatchObject({ reason: 'not-authenticated' });
    expect(parseGrokUsageOutput({ stdout: '', stderr: 'invalid or expired token', exitCode: 0 })).toMatchObject({ reason: 'not-authenticated' });
    expect(ok(JSON.stringify({ error: 'Not logged in' }))).toMatchObject({ available: false, reason: 'not-authenticated' });
  });

  it('빈 출력(0바이트·공백)은 empty-output', () => {
    expect(ok('')).toMatchObject({ available: false, reason: 'empty-output' });
    expect(ok('  \n\t ')).toMatchObject({ available: false, reason: 'empty-output' });
    expect(parseGrokUsageOutput({ stdout: null, stderr: null, exitCode: 0 })).toMatchObject({ reason: 'empty-output' });
  });

  it('손상 JSON은 invalid-json, 알 수 없는 구조는 unknown-structure', () => {
    for (const text of ['{"usedPercent": 10', 'plain text', '{{{', '<html>']) expect(ok(text), text).toMatchObject({ available: false, reason: 'invalid-json' });
    for (const text of ['{}', '[]', '{"hello":"world"}', '123', '"text"', 'null', 'true']) expect(ok(text), text).toMatchObject({ available: false, reason: 'unknown-structure' });
  });

  it('이상한 입력 값(숫자·객체·undefined)에도 던지지 않는다', () => {
    for (const input of [{}, { stdout: 5 }, { stdout: {} }, { stdout: [] }, { exitCode: 0, stdout: undefined }, { stdout: 'x'.repeat(3 * 1024 * 1024), exitCode: 0 }] as unknown[]) {
      expect(() => parseGrokUsageOutput(input as never)).not.toThrow();
      expect(parseGrokUsageOutput(input as never).available).toBe(false);
    }
    expect(() => parseGrokUsageOutput(null as never)).not.toThrow();
  });

  it('출력 원문(토큰·계정 문구)은 결과에 담지 않는다', () => {
    const secret = 'sk-live-ABCDEF0123456789';
    const snapshot = ok(JSON.stringify({ account: secret, windows: [{ window: '5h', usedPercent: 1 }] }));
    expect(JSON.stringify(snapshot)).not.toContain(secret);
    expect(JSON.stringify(parseGrokUsageOutput({ stdout: secret, stderr: secret, exitCode: 1 }))).not.toContain(secret);
  });
});
