import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createAuditLog } from '../../../src/main/ipc/audit-log';

function hashAuditId(value: string): string {
  return `sha256:${createHash('sha256').update(value, 'utf8').digest('hex')}`;
}

describe('자동 컨펌 감사 로그 경계', () => {
  it('감사 JSONL에는 메타데이터만 기록한다', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'aistro-audit-metadata-'));
    try {
      const filePath = path.join(directory, 'audit.jsonl');
      const record = { kind: 'chat', at: '2026-12-15T00:00:00Z', action: 'proactive-auto-approve',
        projectId: 'audit-project', sessionId: 'audit-session', approvalId: 'audit-approval', cli: 'claude',
        approvalKind: 'command', ok: true };
      const log = createAuditLog({ filePath });
      await log.write({ ...record, command: '명령-샘플', path: '경로-샘플', text: '대화-샘플', detail: '요청-샘플',
        changes: [{ path: '변경-샘플' }], prompt: '입력-샘플' });
      const bytes = await readFile(filePath);
      expect(JSON.parse(bytes.toString('utf8'))).toEqual({
        ...record,
        projectId: hashAuditId(record.projectId),
        sessionId: hashAuditId(record.sessionId),
        approvalId: hashAuditId(record.approvalId),
      });
      for (const id of [record.projectId, record.sessionId, record.approvalId]) {
        expect(bytes.includes(Buffer.from(id))).toBe(false);
      }
      expect(bytes.includes(Buffer.from('샘플'))).toBe(false);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
