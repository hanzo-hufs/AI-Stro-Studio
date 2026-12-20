/**
 * TASK-042 REQ-3 (DEC-55): 4-AI 잔여 한도 4중 0토큰 상시 최신화.
 * ① 주기 감지(기본 180초, 60~900초 클램프) ② 턴 종료·한도 오류 15초 디바운스 ③ 방전 resetsAt + 15초 정밀 재감지
 * ④ 열린 모든 프로젝트 QUOTA_STATE.json 동기화 · dispose() 타이머 해제.
 */
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  QUOTA_POLL, QUOTA_RECOVERY_MARGIN_MS, QUOTA_SIGNAL_DEBOUNCE_MS, clampPollIntervalSec, createQuotaService, earliestRecoveryAt,
} from '../../../src/main/ipc/quota-service';
import type { AllCliQuotasResult, CliQuotaSnapshot } from '../../../src/main/protocol/quota-probe';

const START = Date.parse('2026-12-15T09:00:00.000Z');

function snapshot(cli: CliQuotaSnapshot['cli'], over: Partial<CliQuotaSnapshot> = {}): CliQuotaSnapshot {
  return {
    cli, detectedAt: new Date(START).toISOString(), detectedPlan: 'pro', rawPlanLabel: null,
    installed: true, loggedIn: true, fiveHour: null, weekly: null, condition: 'fresh', source: 'cli-plan-only', error: null, ...over,
  };
}

function result(over: Partial<Record<CliQuotaSnapshot['cli'], Partial<CliQuotaSnapshot>>> = {}): AllCliQuotasResult {
  return {
    claude: snapshot('claude', over.claude), codex: snapshot('codex', over.codex),
    agy: snapshot('agy', over.agy), copilot: snapshot('copilot', over.copilot),
  };
}

function harness(opts: { poll?: number | undefined; probe?: () => Promise<AllCliQuotasResult>; roots?: () => readonly string[] } = {}) {
  const probe = vi.fn(opts.probe ?? (async () => result()));
  const push = vi.fn();
  const onUpdated = vi.fn();
  const service = createQuotaService({
    probe, push, onWriteError: vi.fn(), onUpdated,
    settings: async () => ({ quotaTiredMaxPct: 30, quotaOverheatedMaxPct: 15 }),
    pollIntervalSec: async () => opts.poll,
    ...(opts.roots ? { projectRoots: opts.roots } : {}),
  });
  return { service, probe, push, onUpdated };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('DEC-55 ① 주기적 0토큰 백그라운드 감지', () => {
  it('주기 클램프: 기본 180초, 60~900초, 숫자가 아니면 기본값', () => {
    expect(QUOTA_POLL).toEqual({ defaultSec: 180, minSec: 60, maxSec: 900 });
    expect(clampPollIntervalSec(undefined)).toBe(180);
    expect(clampPollIntervalSec(Number.NaN)).toBe(180);
    expect(clampPollIntervalSec(10)).toBe(60);
    expect(clampPollIntervalSec(5000)).toBe(900);
    expect(clampPollIntervalSec(240.4)).toBe(240);
  });

  it('start() 후 기본 180초마다 감지하고, 중복 start는 무시하며, dispose() 뒤에는 더 감지하지 않는다', async () => {
    vi.useFakeTimers({ now: START });
    const { service, probe } = harness();
    service.start();
    service.start();
    await vi.advanceTimersByTimeAsync(179_000);
    expect(probe).toHaveBeenCalledTimes(0);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(probe).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(180_000);
    expect(probe).toHaveBeenCalledTimes(2);
    service.dispose();
    await vi.advanceTimersByTimeAsync(900_000);
    expect(probe).toHaveBeenCalledTimes(2);
  });

  it('설정 주기를 클램프해 적용한다(30초 → 60초)', async () => {
    vi.useFakeTimers({ now: START });
    const { service, probe } = harness({ poll: 30 });
    service.start();
    await vi.advanceTimersByTimeAsync(59_000);
    expect(probe).toHaveBeenCalledTimes(0);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(probe).toHaveBeenCalledTimes(1);
    service.dispose();
  });

  it('감지가 이미 진행 중이면 새로 띄우지 않고 합류한다(single-flight)', async () => {
    let release!: (value: AllCliQuotasResult) => void;
    const { service, probe } = harness({ probe: () => new Promise((resolve) => { release = resolve; }) });
    const first = service.read(true, undefined);
    const second = service.refresh();
    release(result());
    await Promise.all([first, second]);
    expect(probe).toHaveBeenCalledTimes(1);
  });
});

describe('DEC-55 ② 턴 종료 · 한도 오류 15초 디바운스', () => {
  it('15초 안에 신호가 여러 번 와도 마지막 신호 15초 뒤 한 번만 감지한다', async () => {
    vi.useFakeTimers({ now: START });
    const { service, probe } = harness();
    expect(QUOTA_SIGNAL_DEBOUNCE_MS).toBe(15_000);
    service.signal();
    await vi.advanceTimersByTimeAsync(10_000);
    service.signal();
    await vi.advanceTimersByTimeAsync(10_000);
    service.signal();
    await vi.advanceTimersByTimeAsync(14_999);
    expect(probe).toHaveBeenCalledTimes(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(probe).toHaveBeenCalledTimes(1);
    service.dispose();
    service.signal();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(probe).toHaveBeenCalledTimes(1);
  });
});

describe('DEC-55 ③ 방전 resetsAt + 15초 정밀 복구 타이머', () => {
  it('earliestRecoveryAt: 방전 AI의 소진된 창 중 늦은 reset, 여러 AI면 가장 이른 시각', () => {
    const at = START;
    const reset1 = new Date(at + 60_000).toISOString();
    const reset2 = new Date(at + 120_000).toISOString();
    const snaps = result({
      claude: { condition: 'exhausted', fiveHour: { windowLabel: '5h', remainingPct: 0, usedPct: 100, resetsAt: reset2 } },
      codex: { condition: 'exhausted', fiveHour: { windowLabel: '5h', remainingPct: 0, usedPct: 100, resetsAt: reset1 } },
      agy: { condition: 'exhausted', fiveHour: null },
    });
    expect(earliestRecoveryAt(snaps, at)).toBe(at + 60_000);
    expect(earliestRecoveryAt(result(), at)).toBeNull();
  });

  it('방전 스냅샷을 받으면 resetsAt + 15초에 1회 재감지하고 onUpdated로 복구를 알린다', async () => {
    vi.useFakeTimers({ now: START });
    const reset = new Date(START + 60_000).toISOString();
    let exhausted = true;
    const { service, probe, onUpdated } = harness({
      probe: async () => exhausted
        ? result({ claude: { condition: 'exhausted', fiveHour: { windowLabel: '5h', remainingPct: 0, usedPct: 100, resetsAt: reset } } })
        : result({ claude: { fiveHour: { windowLabel: '5h', remainingPct: 100, usedPct: 0, resetsAt: null } } }),
    });
    await service.read(true, undefined);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(onUpdated.mock.calls[0]?.[0].claude.condition).toBe('exhausted');
    exhausted = false;
    await vi.advanceTimersByTimeAsync(60_000 + QUOTA_RECOVERY_MARGIN_MS - 1);
    expect(probe).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(probe).toHaveBeenCalledTimes(2);
    expect(onUpdated.mock.calls.at(-1)?.[0].claude.condition).toBe('fresh');
    // 복구된 뒤에는 더 예약하지 않는다.
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(probe).toHaveBeenCalledTimes(2);
    service.dispose();
  });

  it('dispose()는 예약된 복구 타이머도 해제한다', async () => {
    vi.useFakeTimers({ now: START });
    const reset = new Date(START + 60_000).toISOString();
    const { service, probe } = harness({
      probe: async () => result({ codex: { condition: 'exhausted', fiveHour: { windowLabel: '5h', remainingPct: 0, usedPct: 100, resetsAt: reset } } }),
    });
    await service.read(true, undefined);
    service.dispose();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(probe).toHaveBeenCalledTimes(1);
  });
});

describe('DEC-55 ④ 열린 모든 프로젝트 QUOTA_STATE.json 동기화', () => {
  it('활성 루트와 백그라운드 루트를 모두 원자 갱신하고, 같은 폴더는 한 번만 쓴다', async () => {
    const roots = await Promise.all([0, 1].map(() => mkdtemp(path.join(os.tmpdir(), 'aistro-quota-roots-'))));
    try {
      for (const root of roots) await mkdir(path.join(root, '_ai_hub', '00_plan'), { recursive: true });
      const { service } = harness({ roots: () => [roots[0]!, roots[1]!, roots[0]!] });
      await service.read(true, roots[0]);
      for (const root of roots) {
        const saved = JSON.parse(await readFile(path.join(root, '_ai_hub', '00_plan', 'QUOTA_STATE.json'), 'utf8')) as { snapshots: Record<string, unknown> };
        expect(Object.keys(saved.snapshots).sort()).toEqual(['agy', 'claude', 'codex', 'copilot']);
      }
    } finally {
      await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
    }
  });
});
