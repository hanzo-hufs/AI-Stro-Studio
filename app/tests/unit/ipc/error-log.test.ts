import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createErrorLog } from '../../../src/main/ipc/error-log';

describe('createErrorLog', () => {
  it('실패 발생 시 logs/error.log에 시각·범위·오류 코드·메시지·메타를 JSONL로 남긴다', async () => {
    const tmp = await mkdtemp(path.join(tmpdir(), 'ai-stro-errlog-'));
    try {
      const filePath = path.join(tmp, 'logs', 'error.log');
      const log = createErrorLog({ filePath, now: () => Date.UTC(2026, 11, 11, 3, 36, 0) });
      const err = Object.assign(new Error('operation not permitted'), { code: 'EPERM' });
      await log.record('project.create', err, { dirPath: 'C:\\proj', initialized: false });
      const raw = await readFile(filePath, 'utf8');
      const entry = JSON.parse(raw.trim()) as Record<string, unknown>;
      expect(entry['at']).toBe('2026-12-11T03:36:00.000Z');
      expect(entry['scope']).toBe('project.create');
      expect(entry['code']).toBe('EPERM');
      expect(entry['message']).toBe('operation not permitted');
      expect(entry['meta']).toEqual({ dirPath: 'C:\\proj', initialized: false });
      expect(typeof entry['stack']).toBe('string');
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });
});
