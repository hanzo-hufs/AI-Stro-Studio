import { describe, expect, it } from 'vitest';
import {
  VERSION_EXEC_ENOENT_MARK,
  VERSION_EXEC_TIMEOUT_MARK,
  VERSION_PROBE_GAPS_MS,
  VERSION_PROBE_TIMEOUT_MS,
  VERSION_PROBE_TIMEOUT_SEC,
  runVersionProbeAttempts,
  versionExecResultFromCallback,
  withVersionProbeRetry,
} from '../../../src/main/adapters/base';
import { createClaudeAdapter } from '../../../src/main/adapters/claude';
import { createCopilotAdapter } from '../../../src/main/adapters/copilot';
import {
  checkCliVersion,
  encodeVersionProbeFailure,
  versionGateMessage,
} from '../../../src/main/protocol/core/version-guard';
import { makeDeps } from './fake-deps';

const COPILOT_RANGE = '>=1.0.0 <2.0.0';

function recordingClock(): { sleeps: number[]; sleep: (ms: number) => Promise<void> } {
  const sleeps: number[] = [];
  return {
    sleeps,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  };
}

describe('CLI 버전 확인 재시도(TASK-216)', () => {
  it('① 첫 시도 성공이면 지연이 없다', async () => {
    const clock = recordingClock();
    const deps = makeDeps({
      sleep: clock.sleep,
      runVersion: async () => ({ exitCode: 0, output: 'GitHub Copilot CLI 1.0.128.' }),
    });
    const probed = await createCopilotAdapter(deps).probeVersion();
    expect(probed).toEqual({ version: '1.0.128', exitCode: 0 });
    expect(deps.calls).toHaveLength(1);
    expect(clock.sleeps).toEqual([]);
  });

  it('② 첫 시도 시간 초과 뒤 재시도 성공', async () => {
    const clock = recordingClock();
    const deps = makeDeps({
      sleep: clock.sleep,
      runVersion: async () => {
        if (deps.calls.length === 1) return { exitCode: null, output: VERSION_EXEC_TIMEOUT_MARK };
        return { exitCode: 0, output: 'GitHub Copilot CLI 1.0.128.' };
      },
    });
    const probed = await createCopilotAdapter(deps).probeVersion();
    expect(probed).toEqual({ version: '1.0.128', exitCode: 0 });
    expect(deps.calls).toHaveLength(2);
    expect(clock.sleeps).toEqual([VERSION_PROBE_GAPS_MS[0]]);
  });

  it('③ 3회 모두 실패하면 원인별 문구를 남긴다', async () => {
    const clock = recordingClock();

    const timeoutDeps = makeDeps({
      sleep: clock.sleep,
      runVersion: async () => ({ exitCode: null, output: VERSION_EXEC_TIMEOUT_MARK }),
    });
    const timeoutProbe = await createCopilotAdapter(timeoutDeps).probeVersion();
    const timeoutCheck = checkCliVersion(timeoutProbe.version, COPILOT_RANGE);
    expect(timeoutCheck).toMatchObject({ ok: false, reason: 'unknown-version' });
    if (timeoutCheck.ok) throw new Error('expected failure');
    expect(versionGateMessage(timeoutCheck, 'Copilot', COPILOT_RANGE)).toBe(
      `Copilot 버전을 확인하지 못해 실행하지 않았습니다. 지원 범위: ${COPILOT_RANGE} — 제한 시간 ${VERSION_PROBE_TIMEOUT_SEC}초 안에 응답 없음`,
    );
    expect(timeoutDeps.calls).toHaveLength(3);
    expect(clock.sleeps).toEqual([...VERSION_PROBE_GAPS_MS]);

    clock.sleeps.length = 0;
    const exitDeps = makeDeps({
      sleep: clock.sleep,
      runVersion: async () => ({ exitCode: 1, output: 'boom' }),
    });
    const exitCheck = checkCliVersion((await createCopilotAdapter(exitDeps).probeVersion()).version, COPILOT_RANGE);
    if (exitCheck.ok) throw new Error('expected failure');
    expect(versionGateMessage(exitCheck, 'Copilot', COPILOT_RANGE)).toContain('종료 코드 1으로 비정상 종료');
    expect(exitDeps.calls).toHaveLength(3);

    clock.sleeps.length = 0;
    const noisy = 'not a version\u0007 secret=REDACTED extra padding that must be cut after eighty characters XX';
    const noVerDeps = makeDeps({
      sleep: clock.sleep,
      runVersion: async () => ({ exitCode: 0, output: noisy }),
    });
    const noVerCheck = checkCliVersion((await createCopilotAdapter(noVerDeps).probeVersion()).version, COPILOT_RANGE);
    if (noVerCheck.ok) throw new Error('expected failure');
    const noVerMessage = versionGateMessage(noVerCheck, 'Copilot', COPILOT_RANGE);
    expect(noVerMessage).toContain('출력에서 버전 숫자를 찾지 못함(');
    expect(noVerMessage).not.toContain('\u0007');
    expect(noVerMessage).toContain('지원 범위: >=1.0.0 <2.0.0');
    expect(noVerDeps.calls).toHaveLength(3);
  });

  it('④ 범위 밖 버전은 재시도 없이 즉시 out-of-range', async () => {
    const clock = recordingClock();
    const deps = makeDeps({
      sleep: clock.sleep,
      runVersion: async () => ({ exitCode: 0, output: 'GitHub Copilot CLI 9.9.9.' }),
    });
    const probed = await createCopilotAdapter(deps).probeVersion();
    expect(probed).toEqual({ version: '9.9.9', exitCode: 0 });
    expect(deps.calls).toHaveLength(1);
    expect(clock.sleeps).toEqual([]);
    const check = checkCliVersion(probed.version, COPILOT_RANGE);
    expect(check).toMatchObject({ ok: false, reason: 'out-of-range', version: '9.9.9' });
    if (check.ok) throw new Error('expected failure');
    expect(check.cause).toBeUndefined();
    expect(versionGateMessage(check, 'Copilot', COPILOT_RANGE)).toBe(
      'Copilot 9.9.9 버전은 지원 범위(>=1.0.0 <2.0.0) 밖이라 실행하지 않았습니다.',
    );
  });

  it('⑤ 실행 파일이 없으면 PATH 없음으로 구분하고 재시도하지 않는다', async () => {
    const clock = recordingClock();
    const deps = makeDeps({
      sleep: clock.sleep,
      resolveExecutable: () => null,
    });
    const probed = await createCopilotAdapter(deps).probeVersion();
    expect(probed).toEqual({ version: encodeVersionProbeFailure({ type: 'not-found' }), exitCode: null });
    expect(deps.calls).toHaveLength(0);
    expect(clock.sleeps).toEqual([]);
    const check = checkCliVersion(probed.version, COPILOT_RANGE);
    if (check.ok) throw new Error('expected failure');
    expect(versionGateMessage(check, 'Copilot', COPILOT_RANGE)).toContain('실행 파일을 PATH에서 못 찾음');
  });

  it('Claude 어댑터도 같은 재시도 경로를 쓴다', async () => {
    const clock = recordingClock();
    const deps = makeDeps({
      sleep: clock.sleep,
      runVersion: async () => {
        if (deps.calls.length === 1) return { exitCode: 2, output: '' };
        return { exitCode: 0, output: '2.1.332 (Claude Code)' };
      },
    });
    expect(await createClaudeAdapter(deps).probeVersion()).toEqual({ version: '2.1.332', exitCode: 0 });
    expect(deps.calls).toHaveLength(2);
    expect(clock.sleeps).toEqual([500]);
  });

  it('Grok용 runVersion 래퍼도 첫 성공에는 지연이 없고 시간 초과 뒤 재시도한다', async () => {
    const clock = recordingClock();
    let n = 0;
    const once = async () => {
      n += 1;
      if (n === 1) return { exitCode: null, output: VERSION_EXEC_TIMEOUT_MARK };
      return { exitCode: 0, output: 'grok 2.0.21' };
    };
    const wrapped = withVersionProbeRetry(once, clock.sleep);
    const first = await withVersionProbeRetry(async () => ({ exitCode: 0, output: 'grok 2.0.21' }), clock.sleep)('grok.exe', ['--version']);
    expect(first).toEqual({ exitCode: 0, output: 'grok 2.0.21' });
    expect(clock.sleeps).toEqual([]);
    const second = await wrapped('grok.exe', ['--version']);
    expect(second).toEqual({ exitCode: 0, output: 'grok 2.0.21' });
    expect(clock.sleeps).toEqual([500]);
    expect(n).toBe(2);
  });

  it('시도별 제한 시간은 20초이고 exec 분류가 ENOENT·시간 초과를 가른다', async () => {
    expect(VERSION_PROBE_TIMEOUT_MS).toBe(20_000);
    expect(versionExecResultFromCallback({ code: 'ENOENT' }, '', '')).toEqual({
      exitCode: null,
      output: VERSION_EXEC_ENOENT_MARK,
    });
    expect(versionExecResultFromCallback({ code: 'ETIMEDOUT', killed: true }, '', '')).toEqual({
      exitCode: null,
      output: VERSION_EXEC_TIMEOUT_MARK,
    });
    expect(versionExecResultFromCallback({ code: 1 }, 'err', '')).toEqual({ exitCode: 1, output: 'err' });
    const missing = await runVersionProbeAttempts(async () => ({ exitCode: null, output: VERSION_EXEC_ENOENT_MARK }));
    expect(missing).toMatchObject({ ok: false, retry: false, failure: { type: 'not-found' } });
  });
});
