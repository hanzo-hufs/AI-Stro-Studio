import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import { classifyRestart, openRestartState } from '../../../src/main/restart/state';

describe('DEC-85 실행 표식', () => {
  it.each([
    [null, 'first-run', null], ['{깨진 표식', 'corrupt', null],
    [JSON.stringify({ startedAt: 1, lastAliveAt: 10, clean: true }), 'clean', 20],
    [JSON.stringify({ startedAt: 1, lastAliveAt: 25, clean: false }), 'unclean', 5],
    [JSON.stringify({ startedAt: 10, lastAliveAt: 1, clean: true }), 'corrupt', null],
  ])('%s 판정', (raw, classification, downtimeMs) => {
    expect(classifyRestart(raw as string | null, 30)).toEqual({ classification, downtimeMs });
  });

  it('30초 간격으로 생존 시각을 쓰고 종료 표시를 마지막에 저장한다', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'restart-state-'));
    const writes: Array<{ startedAt: number; lastAliveAt: number; clean: boolean }> = [];
    const file = path.join(dir, 'restart-state.json');
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    try {
      const state = await openRestartState(dir, Date.now, async (target, data) => {
        writes.push(JSON.parse(String(data)));
        await writeFile(target, data);
      });
      expect(state.detection.classification).toBe('first-run');
      await vi.advanceTimersByTimeAsync(30_000);
      const closing = state.close();
      expect(state.close()).toBe(closing);
      await closing;
      expect(writes).toEqual([
        { startedAt: 1_000, lastAliveAt: 1_000, clean: false },
        { startedAt: 1_000, lastAliveAt: 31_000, clean: false },
        { startedAt: 1_000, lastAliveAt: 31_000, clean: true },
      ]);
      expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(writes.at(-1));
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); await rm(dir, { recursive: true, force: true }); }
  });

  it('표식을 쓰지 못해도 시작과 종료를 막지 않는다', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'restart-write-'));
    try {
      const failing = vi.fn(async () => { throw new Error('EACCES'); });
      const state = await openRestartState(dir, Date.now, failing);
      await expect(state.close()).resolves.toBeUndefined();
      expect(failing).toHaveBeenCalledTimes(2);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
});
