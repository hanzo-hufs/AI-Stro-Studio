/**
 * TASK-097 코드 리뷰(HIGH) 반영: 부서 폴백(`dept-not-found`)은 `reasons` 문자열에 섞지 않고 별도 감사 줄로 남긴다.
 * 재시작 점검(restart/collect.ts `pickDispatch`)은 `reasons`가 정확히 `preflight`·`queued`·`rejected`일 때만 증거로 읽기 때문이다.
 * 대상: app/src/main/ipc/auto-dispatch.ts `AUTO_DISPATCH_DEPT_FALLBACK_ACTION`, app/src/main/ipc/audit-log.ts `sanitizeAuditRecord`(수정 없음), restart/collect.ts(수정 없음).
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { sanitizeAuditRecord } from '../../../src/main/ipc/audit-log';
import { AUTO_DISPATCH_DEPT_FALLBACK_ACTION } from '../../../src/main/ipc/auto-dispatch';
import { collectRestartScan } from '../../../src/main/restart/collect';
import { scanRestart } from '../../../src/main/restart/scan';

const projectId = 'test-project';
const now = Date.parse('2026-12-15T00:10:00Z');

describe('부서 폴백 감사 줄', () => {
  it('감사 로그 정화를 그대로 통과하고 본문 키가 없다', () => {
    const line = { kind: 'dispatch', at: '2026-12-15T00:00:00Z', action: AUTO_DISPATCH_DEPT_FALLBACK_ACTION, projectId, taskId: 'TASK-097', ok: true, deptName: '비밀 부서 이름' };
    expect(sanitizeAuditRecord(line)).toEqual({ kind: 'dispatch', at: '2026-12-15T00:00:00Z', action: AUTO_DISPATCH_DEPT_FALLBACK_ACTION, projectId, taskId: 'TASK-097', ok: true });
  });

  it('재시작 점검의 배정 증거는 폴백 줄이 있어도 없을 때와 같다', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'dept-fallback-audit-'));
    try {
      const project = path.join(root, 'project');
      const userDataDir = path.join(root, 'data');
      await mkdir(path.join(project, '_ai_hub/claude/tasks'), { recursive: true });
      await mkdir(path.join(project, '_ai_hub/claude/reports'), { recursive: true });
      await mkdir(path.join(userDataDir, 'chat'), { recursive: true });
      await writeFile(path.join(project, '_ai_hub/claude/tasks/TASK-097.md'), '- **작업 ID:** `TASK-097`\n- **작업 크기:** `M`\n- **의존 등급:** `D0`\n- **담당 부서:** `없는 부서`');
      const options = { root: project, userDataDir, projectId, startedAt: now, now, roles: [], statusRows: [{ id: 'TASK-097', state: '발행됨' }], issued: [], queued: [], warnings: [] as const };
      const fallback = JSON.stringify({ kind: 'dispatch', action: AUTO_DISPATCH_DEPT_FALLBACK_ACTION, projectId, taskId: 'TASK-097', ok: true });
      for (const rows of [
        [{ kind: 'dispatch', action: 'auto-dispatch-skip', projectId, taskId: 'TASK-097', reasons: 'preflight' }],
        [{ kind: 'dispatch', action: 'auto-dispatch', projectId, taskId: 'TASK-097', ok: true, reasons: 'queued' }],
        [{ kind: 'dispatch', action: 'auto-dispatch', projectId, taskId: 'TASK-097', ok: true, reasons: 'ok' }],
        [{ kind: 'dispatch', action: 'auto-dispatch', projectId, taskId: 'TASK-097', ok: false, reasons: 'rejected' }],
        [],
      ]) {
        const plain = rows.map(row => JSON.stringify(row));
        await writeFile(path.join(userDataDir, 'audit.jsonl'), plain.join('\n'));
        const without = scanRestart(await collectRestartScan(options));
        await writeFile(path.join(userDataDir, 'audit.jsonl'), [fallback, ...plain, fallback].join('\n'));
        const withFallback = scanRestart(await collectRestartScan(options));
        expect(withFallback, JSON.stringify(rows)).toEqual(without);
      }
      // 대조: 예전 방식(reasons에 섞기)이면 증거가 사라진다 → 이 시험이 회귀를 잡는다.
      await writeFile(path.join(userDataDir, 'audit.jsonl'), JSON.stringify({ kind: 'dispatch', action: 'auto-dispatch-skip', projectId, taskId: 'TASK-097', reasons: 'preflight' }));
      const base = scanRestart(await collectRestartScan(options));
      await writeFile(path.join(userDataDir, 'audit.jsonl'), JSON.stringify({ kind: 'dispatch', action: 'auto-dispatch-skip', projectId, taskId: 'TASK-097', reasons: 'preflight,dept-not-found' }));
      const mixed = scanRestart(await collectRestartScan(options));
      expect(mixed).not.toEqual(base);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
