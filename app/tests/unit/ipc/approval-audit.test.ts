import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createAuditLog, sanitizeAuditRecord } from '../../../src/main/ipc/audit-log';

const meta = {
  kind: 'chat', at: '2026-12-15T01:23:45.678Z', sessionId: '00000000-0000-4000-8000-000000000007', approvalId: '0',
  cli: 'claude', rank: 'Body', mode: 'proactive', approvalKind: 'tool',
};

describe('승인 라우팅 감사', () => {
  it.each([
    ['approval-requested', 'user', 'secret-file'], ['proactive-auto-approve', 'auto', ''],
    ['approval-delegated', 'delegate', 'non-lock-review'], ['approval-head-decided', 'delegate', 'non-lock-review'],
    ['approval-delegate-escalated', 'user', 'non-lock-review,timeout'],
  ])('%s의 라우팅 메타데이터만 보존한다', (action, route, reasons) => {
    expect(sanitizeAuditRecord({ ...meta, action, route, reasons, delayMs: 1_234,
      command: '명령 원문', detail: '도구 입력', path: 'C:\\sensitive', email: 'nobody@example.test', args: 'API_KEY=abc',
    })).toEqual({ ...meta, action, route, reasons, delayMs: 1_234 });
  });

  it('등록되지 않은 값·승인 ID 원문·메일·파일 경로가 실제 JSONL에 남지 않는다', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'approval-audit-'));
    const filePath = path.join(dir, 'audit.jsonl');
    const audit = createAuditLog({ filePath });
    const secret = 'sk-audit-example';
    try {
      await audit.write({ ...meta, action: 'approval-requested', route: secret, approvalKind: secret, decidedBy: secret,
        mode: secret, rank: secret, cli: secret, decision: secret, delayMs: -1, reason: secret,
        reasons: `secret-file,${secret},secret-file`, approvalId: `external:${secret}@example.test`,
        projectId: 'C:\\private-fixture', title: '본문', detail: secret });
      const linked = { ...meta, approvalId: `external:${secret}@example.test`, command: secret, prompt: secret };
      await audit.write({ ...linked, action: 'approval-head-decided', decision: 'deny', route: 'delegate', decidedBy: 'head-delegate' });
      await audit.write({ ...linked, action: 'approval-delegate-escalated', route: 'user', reason: 'timeout', reasons: 'non-lock-review,timeout' });
      await audit.write({ ...linked, action: 'approval-decide', decision: 'deny', route: 'user', ok: true, decidedBy: 'user-click' });
      const raw = await readFile(filePath, 'utf8');
      const [requested, delegated, fallback, decided] = raw.trim().split('\n').map(line => JSON.parse(line));
      expect(raw).not.toMatch(/sk-audit-example|example\.test|private-fixture|본문/);
      expect(requested).toMatchObject({ approvalKind: 'unknown', reasons: 'secret-file', approvalId: expect.stringMatching(/^sha256:[0-9a-f]{64}$/) });
      for (const key of ['mode', 'rank', 'cli', 'route', 'delayMs', 'reason', 'decision', 'decidedBy']) expect(requested).not.toHaveProperty(key);
      expect(delegated).toMatchObject({ approvalId: requested.approvalId, route: 'delegate', decidedBy: 'head-delegate' });
      expect(fallback).toMatchObject({ approvalId: requested.approvalId, route: 'user', reason: 'timeout', reasons: 'non-lock-review,timeout' });
      expect(fallback).not.toHaveProperty('decidedBy');
      expect(decided.approvalId).toBe(requested.approvalId);
      expect(decided).toMatchObject({ route: 'user', decidedBy: 'user-click' });
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
});
