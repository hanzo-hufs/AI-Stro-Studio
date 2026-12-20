import { access, open, readdir, stat } from 'node:fs/promises';
import type { AdapterFs } from './types';

/** 실제 파일 시스템 구현(읽기 전용). 오류는 "없음"으로 처리한다. */
export const nodeAdapterFs: AdapterFs = {
  async readdir(dir) {
    try {
      return await readdir(dir);
    } catch {
      return [];
    }
  },
  async mtimeMs(path) {
    try {
      return (await stat(path)).mtimeMs;
    } catch {
      return null;
    }
  },
  async exists(path) {
    try {
      await access(path);
      return true;
    } catch {
      return false;
    }
  },
  async readFirstLine(path, maxBytes) {
    if (!Number.isFinite(maxBytes) || maxBytes <= 0) return null;
    const limit = Math.floor(maxBytes);
    let handle;
    try {
      handle = await open(path, 'r');
      const buffer = Buffer.alloc(limit);
      const { bytesRead } = await handle.read(buffer, 0, limit, 0);
      const text = buffer.subarray(0, bytesRead).toString('utf8');
      return text.split('\n')[0]?.replace(/\r$/, '') ?? null;
    } catch {
      return null;
    } finally {
      // 닫기 실패가 읽기 결과·오류를 덮어쓰거나 미처리 거부로 남지 않게 한다.
      await handle?.close().catch(() => undefined);
    }
  },
};
