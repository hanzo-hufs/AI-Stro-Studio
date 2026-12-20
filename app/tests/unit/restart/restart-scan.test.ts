import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { collectRestartScan, INITIAL_SCAN_SKIPS_FILE } from '../../../src/main/restart/collect';
import { parseReport } from '../../../src/main/hub-watcher/report-parser';
import { formatRestartCheck } from '../../../src/main/restart/report';
import { scanRestart, type RestartScanInput } from '../../../src/main/restart/scan';

const ai = 'codex' as const;
const now = Date.parse('2026-12-15T00:10:00Z');
const task = (id: string, parsed = true) => ({ id, ai, parsed });
const empty: RestartScanInput = { statusRows: [], tasks: [], reports: new Map(), dispatch: [], sessions: [], queued: [], drift: new Set(), now };

it('헤더가 파싱되지 않아도 파일 끝의 정확한 완료 마커로 재시작 오탐을 막는다', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'restart-completed-'));
  const taskId = 'TASK-107';
  const reportsDir = path.join(root, '_ai_hub/codex/reports');
  const report = '# 결과 보고서\n헤더 누락\n<!-- REPORT-COMPLETE: TASK-107 -->\n';
  const options = { root, userDataDir: root, projectId: 'project-id', startedAt: now, now, roles: [],
    statusRows: [{ id: taskId, state: '진행중' }], issued: [], queued: [], warnings: [] };
  try {
    await mkdir(reportsDir, { recursive: true });
    await writeFile(path.join(reportsDir, 'TASK-107_report.md'), report);
    expect(parseReport(report, ai, taskId, now).event.state).toBe('MALFORMED');
    const scan = await collectRestartScan(options);
    expect(scan.reports.get(taskId)).toBe('COMPLETE');
    const input = { ...scan, tasks: [task(taskId, false)], dispatch: [{ taskId, status: 'accepted' as const }],
      queued: [{ taskId, role: 'role-1', queuedAt: now - 120_000, state: 'BUSY' as const }] };
    expect(scanRestart(input)).toEqual([]);
    await writeFile(path.join(reportsDir, 'TASK-107_report.md'), report + '추가 줄\n');
    const reopened = await collectRestartScan(options);
    expect(reopened.reports.get(taskId)).not.toBe('COMPLETE');
    expect(scanRestart({ ...input, tasks: [task(taskId)], queued: [], reports: reopened.reports }))
      .toContainEqual({ type: 'unfinishedReport', status: 'missing-complete-marker', taskId });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

describe('재시작 스캔 분류', () => {
  it('일곱 가지 상태를 진단하며 보류·완료·최근 항목을 제외한다', () => {
    const input: RestartScanInput = { ...empty,
      tasks: [task('TASK-010'), task('TASK-011'), task('TASK-012', false), task('TASK-013', false), task('TASK-014'), task('TASK-015')],
      statusRows: [{ id: 'TASK-011', state: '발행됨' }, { id: 'TASK-013', state: '취소됨' }, { id: 'TASK-014', state: '발행됨' },
        { id: 'TASK-015', state: '발행됨' }], reports: new Map([['TASK-010', 'STALE'], ['TASK-014', 'COMPLETE']]),
      sessions: [{ role: 'role-1', lastInput: { taskId: 'TASK-010', ended: false }, dispatchedTasks: ['TASK-010'], resumed: false },
        { role: 'role-3', dispatchedTasks: [], lastInput: { ended: true }, resumed: true }],
      queued: [{ taskId: 'TASK-015', role: 'role-1', queuedAt: now - 120_000, state: 'BUSY' },
        { taskId: 'TASK-016', role: 'role-3', queuedAt: now - 119_999, state: 'IDLE_PROMPT' }],
      drift: new Set(['STATUS']),
    };
    expect(scanRestart(input)).toEqual([
      { type: 'contextLost', status: 'not-resumed', role: 'role-1' },
      { type: 'interruptedTurn', status: 'transcript-unconfirmed', taskId: 'TASK-010', role: 'role-1' },
      { type: 'parserRejected', status: 'READ_FAILED', taskId: 'TASK-012' },
      { type: 'revDrift', status: 'REV_DRIFT:STATUS' },
      { type: 'stalledQueue', status: 'BUSY', taskId: 'TASK-015', role: 'role-1' },
      { type: 'unassignedTask', status: 'no-attempt', taskId: 'TASK-011' },
      { type: 'unfinishedReport', status: 'missing-complete-marker', taskId: 'TASK-010', role: 'role-1' },
    ]);
  });

  it.each([
    [[], 'no-attempt'], [['skip'], 'initial-scan-skipped'], [['preflight'], 'preflight-unconfirmed'],
    [['preflight', 'preflight', 'preflight', 'preflight', 'skip'], 'preflight-exhausted'],
    [['preflight', 'rejected', 'skip'], 'rejected'],
  ] as const)('미배정 %j → %s', (statuses, expected) => {
    const taskId = 'TASK-020';
    expect(scanRestart({ ...empty, tasks: [task(taskId)], statusRows: [{ id: taskId, state: '발행됨' }],
      dispatch: statuses.map(status => ({ taskId, status })),
    })).toEqual([{ taskId, status: expected, type: 'unassignedTask' }]);
  });

  it('보고서 생성은 빈 결과를 제외하고 정해진 식별자만 노출한다', () => {
    expect(formatRestartCheck(scanRestart(empty))).toBeNull();
    const items = scanRestart({ ...empty, sessions: [{ role: 'role-0', lastInput: { taskId: 'secret: C:\\private', ended: false }, dispatchedTasks: [] }] });
    const report = formatRestartCheck(items)!;
    expect(report.text).toContain('role-0');
    expect(report.text).not.toContain('private');
    expect(report.count).toBe(1);
  });
});

it('읽기 전용 수집은 과거 승인·명령·본문·경고 경로를 결과와 보고에서 제거한다', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'restart-collect-'));
  const project = path.join(root, 'project');
  const userDataDir = path.join(root, 'data');
  const projectId = 'test-project';
  const storageKey = 'role-stable';
  const hash = createHash('sha256').update(JSON.stringify([projectId, storageKey])).digest('hex').slice(0, 16);
  const history = `h-${hash}.jsonl`;
  const at = '2026-12-15T00:00:00Z';
  let before: string;
  try {
    await Promise.all(['_ai_hub/codex/tasks', '_ai_hub/codex/reports'].map(dir => mkdir(path.join(project, dir), { recursive: true })));
    await mkdir(path.join(userDataDir, 'chat'), { recursive: true });
    await writeFile(path.join(project, '_ai_hub/codex/tasks/TASK-010.md'), '- **작업 ID:** `TASK-010`\n- **작업 크기:** `S`\n- **의존 등급:** `D0`');
    await writeFile(path.join(project, '_ai_hub/codex/tasks/TASK-011.md'), '계약 참조 손상');
    await writeFile(path.join(project, '_ai_hub/codex/reports/TASK-010_report.md'), '<!-- IN-PROGRESS: TASK-010 / 소유자:PRIVATE / 시작 2026-12-15 09:00 / 갱신 09:00 / 진척 REQ 1/3 -->\n문서 원문');
    const indexPath = path.join(userDataDir, 'chat/index.json');
    await writeFile(indexPath, JSON.stringify({ schemaVersion: 1, sessions: [{ projectId, roleKey: storageKey, cli: 'codex', engine: 'codex-app-server',
      providerSessionId: null, model: null, effort: null, kickoffSent: true, historyFile: history, itemCount: 3, createdAt: at, updatedAt: at,
    }] }));
    await writeFile(path.join(userDataDir, 'chat', history), [
      { kind: 'user', at, origin: 'chain', turnId: 'private-turn', text: 'TASK-010 진행해' },
      { kind: 'approval', at, turnId: 'private-turn', id: 'previous-approval-id', title: 'sensitive-command' },
      { kind: 'tool', at, turnId: 'private-turn', input: 'C:\\PRIVATE\\secret.txt' },
    ].map(row => JSON.stringify(row)).join('\n'));
    await writeFile(path.join(userDataDir, 'audit.jsonl'), JSON.stringify({ kind: 'dispatch', action: 'auto-dispatch', projectId, taskId: 'TASK-010', ok: true, reasons: 'ok' }));
    const options = { root: project, userDataDir, projectId, startedAt: now, now,
      roles: [{ role: 'role-1', storageKey, resumed: false }], statusRows: [{ id: 'TASK-010', state: '발행됨' }], issued: [], queued: [],
      warnings: [{ code: 'REV_DRIFT', path: '_ai_hub/00_plan/CONTRACTS.md' }] as const };
    before = await readFile(indexPath, 'utf8');
    const result = scanRestart(await collectRestartScan(options));
    expect(result).toContainEqual({ type: 'interruptedTurn', taskId: 'TASK-010', role: 'role-1', status: 'transcript-unconfirmed' });
    expect(result).toContainEqual({ type: 'unfinishedReport', taskId: 'TASK-010', role: 'role-1', status: 'missing-complete-marker' });
    expect(result).toContainEqual({ type: 'parserRejected', taskId: 'TASK-011', status: 'READ_FAILED' });
    expect(JSON.stringify(result) + formatRestartCheck(result)?.text).not.toMatch(/PRIVATE|sensitive-command|previous-approval-id|private-turn|문서 원문|_ai_hub\//);
    expect(await readFile(indexPath, 'utf8')).toBe(before);
    await writeFile(indexPath, '손상');
    await collectRestartScan(options);
    expect(await readFile(indexPath, 'utf8')).toBe('손상');
    expect((await readdir(path.join(userDataDir, 'chat'))).sort()).toEqual([history, 'index.json'].sort());
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('시작 스캔 요약 줄+사이드카는 작업별 skip-initial-scan과 같은 재시작 점검 결과를 낸다', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'restart-skip-summary-'));
  const ids = Array.from({ length: 12 }, (_, index) => `TASK-${String(30 + index).padStart(3, '0')}`);
  try {
    const project = path.join(root, 'project');
    const userDataDir = path.join(root, 'data');
    await mkdir(path.join(project, '_ai_hub/codex/tasks'), { recursive: true });
    await mkdir(path.join(project, '_ai_hub/codex/reports'), { recursive: true });
    await mkdir(path.join(userDataDir, 'chat'), { recursive: true });
    for (const id of ids) {
      await writeFile(path.join(project, `_ai_hub/codex/tasks/${id}.md`), `- **작업 ID:** \`${id}\`\n- **작업 크기:** \`S\`\n- **의존 등급:** \`D0\``);
    }
    const options = {
      root: project, userDataDir, projectId: 'test-project', startedAt: now, now, roles: [],
      statusRows: ids.map(id => ({ id, state: '발행됨' })), issued: [], queued: [], warnings: [] as const,
    };
    await writeFile(path.join(userDataDir, 'audit.jsonl'), ids.map(id => JSON.stringify({
      kind: 'dispatch', action: 'skip-initial-scan', projectId: 'test-project', taskId: id,
    })).join('\n'));
    const perTask = scanRestart(await collectRestartScan(options));
    expect(perTask).toEqual(ids.map(taskId => ({ type: 'unassignedTask', status: 'initial-scan-skipped', taskId })));

    await writeFile(path.join(userDataDir, 'audit.jsonl'), JSON.stringify({
      kind: 'dispatch', action: 'skip-initial-scan', projectId: 'test-project', taskId: ids[0],
      count: ids.length, reasons: ids.slice(0, 10).join(','),
    }));
    await writeFile(path.join(userDataDir, INITIAL_SCAN_SKIPS_FILE), JSON.stringify({ version: 1, byProject: { 'test-project': ids } }));
    const summarized = scanRestart(await collectRestartScan(options));
    expect(summarized).toEqual(perTask);
    expect(summarized).toHaveLength(12);
  } finally { await rm(root, { recursive: true, force: true }); }
});

describe('전달 후 보고 없이 끊긴 작업 (TASK-232)', () => {
  const deliveredAbsent = (overrides: Partial<RestartScanInput> = {}): RestartScanInput => ({
    ...empty,
    tasks: [{ id: 'TASK-220', ai: 'deepseek', parsed: true, role: 'role-2' }],
    statusRows: [{ id: 'TASK-220', state: '발행됨' }],
    dispatch: [{ taskId: 'TASK-220', status: 'accepted' }],
    sessions: [{
      role: 'role-2',
      lastInput: { taskId: 'TASK-220', ended: true },
      dispatchedTasks: ['TASK-220'],
      resumed: true,
    }],
    ...overrides,
  });

  it('auto-dispatch 후 발행됨·보고 없음·턴 종료면 unfinishedReport(delivered-no-progress)로 잡는다', () => {
    expect(scanRestart(deliveredAbsent())).toEqual([
      { type: 'unfinishedReport', status: 'delivered-no-progress', taskId: 'TASK-220', role: 'role-2' },
    ]);
  });

  it('막 전달된 작업(120초 미만)은 재개 항목으로 잡지 않는다', () => {
    expect(scanRestart(deliveredAbsent({
      dispatch: [{ taskId: 'TASK-220', status: 'accepted', at: now - 119_999 }],
    }))).toEqual([]);
  });

  it('전달 후 120초가 지났으면 재개 항목으로 잡는다', () => {
    expect(scanRestart(deliveredAbsent({
      dispatch: [{ taskId: 'TASK-220', status: 'accepted', at: now - 120_000 }],
    }))).toEqual([
      { type: 'unfinishedReport', status: 'delivered-no-progress', taskId: 'TASK-220', role: 'role-2' },
    ]);
  });

  it('이미 완료된 보고서는 제외한다', () => {
    expect(scanRestart(deliveredAbsent({
      reports: new Map([['TASK-220', 'COMPLETE']]),
    }))).toEqual([]);
  });

  it('대체된 작업은 제외한다', () => {
    expect(scanRestart(deliveredAbsent({
      statusRows: [{ id: 'TASK-220', state: '대체됨' }],
    }))).toEqual([]);
  });

  it('검수완료·취소됨도 제외한다', () => {
    expect(scanRestart(deliveredAbsent({
      statusRows: [{ id: 'TASK-220', state: '검수완료' }],
    }))).toEqual([]);
    expect(scanRestart(deliveredAbsent({
      statusRows: [{ id: 'TASK-220', state: '취소됨' }],
    }))).toEqual([]);
  });

  it('이번 세션 대기열에 있으면 전달 끊김으로 중복 표시하지 않는다', () => {
    expect(scanRestart(deliveredAbsent({
      queued: [{ taskId: 'TASK-220', role: 'role-2', queuedAt: now - 1_000, state: 'BUSY' }],
    }))).toEqual([]);
  });

  it('skip-initial-scan과 함께 있어도 전달된 미완료 작업은 unassigned가 아니라 unfinishedReport다', () => {
    expect(scanRestart(deliveredAbsent({
      dispatch: [
        { taskId: 'TASK-220', status: 'skip' },
        { taskId: 'TASK-220', status: 'accepted', at: now - 1_200_000 },
      ],
    }))).toEqual([
      { type: 'unfinishedReport', status: 'delivered-no-progress', taskId: 'TASK-220', role: 'role-2' },
    ]);
  });

  it('기존 missing-complete-marker 항목·문구는 그대로다', () => {
    expect(scanRestart(deliveredAbsent({
      statusRows: [{ id: 'TASK-220', state: '진행중' }],
      reports: new Map([['TASK-220', 'STALE']]),
    }))).toEqual([
      { type: 'unfinishedReport', status: 'missing-complete-marker', taskId: 'TASK-220', role: 'role-2' },
    ]);
  });

  it('재시작 요약에 delivered-no-progress가 기존 unfinishedReport 문구로 나타난다', () => {
    const report = formatRestartCheck(scanRestart(deliveredAbsent()));
    expect(report).not.toBeNull();
    expect(report!.text).toContain('미완결 보고서');
    expect(report!.text).toContain('TASK-220');
    expect(report!.text).toContain('delivered-no-progress');
    expect(report!.text).toContain('작성 진행과 보고서 완결 마커를 점검');
    expect(report!.text).toContain('재개 요청·자동 재배정·이전 승인 재전송 없이 확인만 진행해 주세요');
  });
});

it('감사 기록의 auto-dispatch ok + skip-initial-scan은 전달된 미완료 작업을 재시작 점검에 남긴다', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'restart-delivered-gap-'));
  const project = path.join(root, 'project');
  const userDataDir = path.join(root, 'data');
  const projectId = 'test-project';
  const storageKey = 'role-deepseek';
  const hash = createHash('sha256').update(JSON.stringify([projectId, storageKey])).digest('hex').slice(0, 16);
  const history = `h-${hash}.jsonl`;
  const startedAt = Date.parse('2026-12-18T08:36:23Z');
  try {
    await mkdir(path.join(project, '_ai_hub/deepseek/tasks'), { recursive: true });
    await mkdir(path.join(project, '_ai_hub/deepseek/reports'), { recursive: true });
    await mkdir(path.join(userDataDir, 'chat'), { recursive: true });
    await writeFile(path.join(project, '_ai_hub/deepseek/tasks/TASK-220.md'),
      '- **작업 ID:** `TASK-220`\n- **작업 크기:** `M`\n- **의존 등급:** `D0`');
    await writeFile(path.join(userDataDir, 'chat/index.json'), JSON.stringify({
      schemaVersion: 1, sessions: [{
        projectId, roleKey: storageKey, cli: 'deepseek', engine: 'deepseek-acp',
        providerSessionId: null, model: null, effort: null, kickoffSent: true, historyFile: history,
        itemCount: 2, createdAt: '2026-12-18T08:16:28.000Z', updatedAt: '2026-12-18T08:29:49.000Z',
      }],
    }));
    await writeFile(path.join(userDataDir, 'chat', history), [
      { kind: 'user', at: '2026-12-18T08:16:29.000Z', origin: 'chain', turnId: 't-220', text: 'TASK-220 진행해' },
      { kind: 'turn-end', at: '2026-12-18T08:29:49.000Z', turnId: 't-220' },
    ].map(row => JSON.stringify(row)).join('\n'));
    await writeFile(path.join(userDataDir, 'audit.jsonl'), [
      { kind: 'dispatch', at: '2026-12-18T08:16:28.000Z', action: 'auto-dispatch', projectId, taskId: 'TASK-220', ok: true, reasons: 'ok' },
      { kind: 'dispatch', at: '2026-12-18T08:36:23.000Z', action: 'skip-initial-scan', projectId, taskId: 'TASK-220' },
    ].map(row => JSON.stringify(row)).join('\n'));
    const scan = await collectRestartScan({
      root: project, userDataDir, projectId, startedAt, now: startedAt,
      roles: [{ role: 'role-2', storageKey, resumed: true, taskOwner: 'deepseek' }],
      statusRows: [{ id: 'TASK-220', state: '발행됨' }], issued: [], queued: [], warnings: [] as const,
    });
    expect(scan.dispatch).toEqual(expect.arrayContaining([
      { taskId: 'TASK-220', status: 'accepted', at: Date.parse('2026-12-18T08:16:28.000Z') },
      { taskId: 'TASK-220', status: 'skip' },
    ]));
    const items = scanRestart(scan);
    expect(items).toContainEqual({
      type: 'unfinishedReport', status: 'delivered-no-progress', taskId: 'TASK-220', role: 'role-2',
    });
    expect(items.some(item => item.type === 'unassignedTask' && item.taskId === 'TASK-220')).toBe(false);
    const report = formatRestartCheck(items);
    expect(report?.text).toContain('delivered-no-progress');
    expect(report?.text).toContain('TASK-220');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
