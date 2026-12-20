/**
 * TASK-234 REQ-1·4: 종료 때 빈 작업 ID를 배정 기록으로 보완하고 사이드카를 쓴다.
 */
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DISPATCH_LEDGER_FILE } from '../../../src/main/ipc/dispatch-ledger';
import { loadResumeEvidenceSync } from '../../../src/main/shutdown/resume-evidence';
import { parseResumeSidecar, serializeResumeSidecar, sidecarFromBodies } from '../../../src/main/shutdown/resume-sidecar';
import { EMPTY_RESUME_EVIDENCE, resolveInterruptedTaskId } from '../../../src/main/shutdown/resolve-task';
import type { BodySuspendRecord } from '../../../src/main/shutdown/types';

const cleanup: string[] = [];
afterEach(async () => {
  const { rm } = await import('node:fs/promises');
  await Promise.all(cleanup.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});

const body = (over: Partial<BodySuspendRecord> = {}): BodySuspendRecord => ({
  sessionKey: 's-deepseek', dept: 'UI·프론트엔드 개발팀', ai: 'deepseek', taskId: 'TASK-220',
  position: '턴 진행 중', result: 'suspended', error: null, source: 'dispatch-ledger', reason: 'dispatch-ledger', ...over,
});

describe('resolveInterruptedTaskId', () => {
  it('TASK-220: 세션 작업 ID가 비면 dispatch-ledger에서 같은 AI의 미완료 최신을 채운다', () => {
    const resolved = resolveInterruptedTaskId({
      sessionTaskId: null,
      ai: 'deepseek',
      roleKey: 'role-5',
      evidence: {
        ledger: [
          { taskId: 'TASK-199', ai: 'grok', at: '2026-12-18T08:00:00.000Z' },
          { taskId: 'TASK-220', ai: 'deepseek', at: '2026-12-18T09:00:00.000Z' },
        ],
        auditAccepted: [{ taskId: 'TASK-231', at: '2026-12-18T10:00:00.000Z' }],
        queued: [],
        closed: new Set(),
      },
    });
    expect(resolved).toEqual({ taskId: 'TASK-220', source: 'dispatch-ledger', reason: 'dispatch-ledger' });
  });

  it('세션 CLI agy와 허브 AI gemini를 같은 담당으로 본다', () => {
    const resolved = resolveInterruptedTaskId({
      sessionTaskId: null,
      ai: 'agy',
      evidence: { ...EMPTY_RESUME_EVIDENCE, ledger: [{ taskId: 'TASK-109', ai: 'gemini', at: '2026-12-18T09:00:00.000Z' }] },
    });
    expect(resolved.taskId).toBe('TASK-109');
    expect(resolved.source).toBe('dispatch-ledger');
  });

  it('대기열이 있으면 그 roleKey의 항목을 ledger보다 먼저 쓴다', () => {
    const resolved = resolveInterruptedTaskId({
      sessionTaskId: null,
      ai: 'deepseek',
      roleKey: 'role-5',
      evidence: {
        ledger: [{ taskId: 'TASK-220', ai: 'deepseek', at: '2026-12-18T09:00:00.000Z' }],
        auditAccepted: [],
        queued: [{ taskId: 'TASK-231', roleKey: 'role-5', at: '2026-12-18T10:00:00.000Z' }],
        closed: new Set(),
      },
    });
    expect(resolved).toEqual({ taskId: 'TASK-231', source: 'queue', reason: 'queue' });
  });

  it('닫힌 작업과 증거가 없으면 알 수 없음과 이유를 남긴다', () => {
    expect(resolveInterruptedTaskId({
      sessionTaskId: null, ai: 'deepseek', evidence: EMPTY_RESUME_EVIDENCE,
    })).toEqual({ taskId: null, source: 'unknown', reason: 'no-evidence' });
    expect(resolveInterruptedTaskId({
      sessionTaskId: 'TASK-220', ai: 'deepseek',
      evidence: { ...EMPTY_RESUME_EVIDENCE, ledger: [{ taskId: 'TASK-220', ai: 'deepseek' }], closed: new Set(['TASK-220']) },
    })).toEqual({ taskId: null, source: 'unknown', reason: 'all-closed' });
  });
});

describe('resume sidecar', () => {
  it('중단 Body를 JSON으로 직렬화하고 손상·부재는 null이다', () => {
    const sidecar = sidecarFromBodies({
      runId: 'run-1', writtenAt: '2026-12-18T10:00:00.000Z', shutdownKind: 'normal', bodies: [body(), body({ result: 'idle', taskId: null })],
    });
    expect(sidecar.items).toHaveLength(1);
    expect(sidecar.items[0]).toMatchObject({ taskId: 'TASK-220', ai: 'deepseek', source: 'dispatch-ledger' });
    expect(parseResumeSidecar(serializeResumeSidecar(sidecar))).toEqual(sidecar);
    expect(parseResumeSidecar(null)).toBeNull();
    expect(parseResumeSidecar('{')).toBeNull();
    expect(parseResumeSidecar('{"kind":"nope","version":1}')).toBeNull();
    expect(parseResumeSidecar(JSON.stringify({ ...sidecar, items: [{ taskId: 'TASK-220' }] }))).toBeNull();
  });
});

describe('loadResumeEvidenceSync', () => {
  it('ledger·감사·대기열을 읽고 손상 파일은 빈 증거로 넘어간다', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'aistro-resume-evidence-'));
    cleanup.push(dir);
    await writeFile(path.join(dir, DISPATCH_LEDGER_FILE), JSON.stringify({
      version: 1,
      entries: [{ projectId: 'p1', ai: 'deepseek', taskId: 'TASK-220', at: '2026-12-18T09:00:00.000Z', outcome: 'ok' }],
    }));
    await writeFile(path.join(dir, 'audit.jsonl'), [
      JSON.stringify({ kind: 'dispatch', action: 'auto-dispatch', projectId: 'p1', taskId: 'TASK-220', ok: true, reasons: 'ok', at: '2026-12-18T09:00:00.000Z' }),
      'not-json',
    ].join('\n'));
    await writeFile(path.join(dir, 'dispatch-queue.json'), JSON.stringify([
      { projectId: 'p1', taskId: 'TASK-231', roleKey: 'role-5', cli: 'deepseek', queuedAt: Date.parse('2026-12-18T10:00:00.000Z') },
    ]));
    const evidence = loadResumeEvidenceSync({ userDataDir: dir, projectId: 'p1', closed: new Set() });
    expect(evidence.ledger).toEqual([{ taskId: 'TASK-220', ai: 'deepseek', at: '2026-12-18T09:00:00.000Z' }]);
    expect(evidence.auditAccepted[0]?.taskId).toBe('TASK-220');
    expect(evidence.queued[0]?.taskId).toBe('TASK-231');

    const broken = await mkdtemp(path.join(os.tmpdir(), 'aistro-resume-evidence-bad-'));
    cleanup.push(broken);
    await mkdir(broken, { recursive: true });
    await writeFile(path.join(broken, DISPATCH_LEDGER_FILE), '{');
    expect(loadResumeEvidenceSync({ userDataDir: broken, projectId: 'p1' }).ledger).toEqual([]);
  });
});
