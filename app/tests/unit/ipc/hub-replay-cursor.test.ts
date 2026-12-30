import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { hubReplayStorage, openHubReplayCursor } from '../../../src/main/ipc/hub-replay-cursor';

describe('프로젝트별 초기 스캔 처리 시각', () => {
  it('재시작 전 처리분은 무시하고 종료 중 수정된 문서는 한 번 재생한다', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'aistro-replay-'));
    const onError = vi.fn();
    try {
      const storage = () => hubReplayStorage(dir, 'project-1');
      const first = await openHubReplayCursor(storage(), 100, onError);
      expect(first.shouldReplay(99)).toBe(false);
      await first.advance(150);

      const restarted = await openHubReplayCursor(storage(), 300, onError);
      expect(restarted.shouldReplay(150)).toBe(false);
      expect(restarted.shouldReplay(250)).toBe(true);
      await restarted.advance(250);
      // 한 스캔 안의 탐색 순서는 수정 순서와 별개다.
      expect(restarted.shouldReplay(200)).toBe(true);
      await restarted.advance(200);

      const next = await openHubReplayCursor(storage(), 400, onError);
      expect(next.shouldReplay(250)).toBe(false);
      expect(next.shouldReplay(260)).toBe(true);
      const otherProject = await openHubReplayCursor(hubReplayStorage(dir, 'project-2'), 400, onError);
      expect(otherProject.shouldReplay(260)).toBe(false);
      expect(onError).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('저장 커서가 없는 최초 오픈은 openedAt 이후 파일을 재생한다', async () => {
    const onError = vi.fn();
    const cursor = await openHubReplayCursor({ read: async () => null, write: async () => undefined }, 1_000, onError);
    expect(cursor.shouldReplay(999)).toBe(false);
    expect(cursor.shouldReplay(1_000)).toBe(false);
    expect(cursor.shouldReplay(1_001)).toBe(true);
    expect(cursor.isBeforePreviousCursor(1_001)).toBe(false);
    expect(onError).not.toHaveBeenCalled();
  });

  it('처리 시각 저장 실패 후 초기 스캔 자동 처리를 중단한다', async () => {
    const failure = new Error('저장 실패');
    const write = vi.fn(async () => { throw failure; });
    const onError = vi.fn();
    const cursor = await openHubReplayCursor({ read: async () => 100, write }, 300, onError);
    expect(cursor.shouldReplay(150)).toBe(false);
    await cursor.advance(150);
    expect(cursor.shouldReplay(200)).toBe(false);
    await cursor.advance(200);
    expect(write).toHaveBeenCalledExactlyOnceWith(100);
    expect(onError).toHaveBeenCalledExactlyOnceWith(failure);
  });
});
