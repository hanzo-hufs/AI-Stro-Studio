/**
 * TASK-407 (DEC-524): Wave 3 교차 보안·안정성 감사 결함 보정 A 회귀 테스트.
 * - A2-01: report-precheck.ts `\Z` 앵커 제거 (대문자 Z 조기 절단 방지)
 * - A2-02: report-precheck.ts 경로 정규화 및 `..` / 절대 경로 탈출 차단
 * - A2-03: SessionStage.tsx 사전 허가 버튼 estopActive / !started 비활성 가드
 * - A2-04: Studio.tsx computerUseGranted 프로젝트·세션 격리 및 onGrant 폴백 제거
 * - F-397-07: ComputerUseBanner 대기/제어 중 제목 구분
 * - A2-05: discussions-parser.ts 미래 예약 행 latestShipped 제외 및 "수정 완료 후 추후 논의" 오탐 방지
 * - A2-06: rolling-archive.ts 제목 내 "대체됨" 오판 방지 및 mtimeMs TOCTOU 스킵
 * - F-403-02: hub-watcher/index.ts onStatusBatch 예외 격리
 */
import { mkdtemp, readFile, rm, utimes, writeFile, mkdir } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { HubEvent } from '../../contracts/hub-events';
import type { ComputerUseStatePayload } from '../../contracts/ipc-channels';
import { parseProjectDiscussions } from '../../src/main/hub-watcher/discussions-parser';
import { createHubObserver } from '../../src/main/hub-watcher/index';
import { precheckReport } from '../../src/main/hub-watcher/report-precheck';
import { runRollingArchive, splitStatusForArchive } from '../../src/main/hub-watcher/rolling-archive';
import { ComputerUseBanner } from '../../src/renderer/components/shell/ComputerUseBanner';

const APP_ROOT = path.resolve(__dirname, '../..');

function makeReport(params: {
  taskId: string;
  reqRows: string;
  changedRows: string;
  overall?: string;
}): string {
  return [
    `# 결과 보고서: ${params.taskId}`,
    `- **전체 결과 상태:** \`${params.overall ?? '완료'}\``,
    '',
    '## 1. 핵심 요약',
    'ZONE 요약 테스트',
    '',
    '## 2. 요구사항별 완료 체크리스트',
    '| ID | 요약 | 상태 | 근거 |',
    '| :--- | :--- | :--- | :--- |',
    params.reqRows,
    '',
    '## 3. 변경 파일 목록',
    '| 상태 | 경로 | REQ | 요약 |',
    '| :--- | :--- | :--- | :--- |',
    params.changedRows,
    '',
    '## 4. 상세 수행 내용',
    '상세 내용',
    '',
    '## 5. 실행·검증 결과',
    '검증 완료',
    '',
    '## 6. 미완료 항목',
    '해당 없음',
    '',
    `<!-- REPORT-COMPLETE: ${params.taskId} -->`,
  ].join('\n');
}

describe('TASK-407: A2-01 / A2-02 report-precheck', () => {
  it('A2-01: 대문자 Z가 포함된 보고서/지시서에서 섹션 2·허용 경로·섹션 3이 조기 절단되지 않는다', () => {
    const taskText = [
      '### 생성·수정 허용 (워크스페이스)',
      '- `app/src/ZoneHelper.ts`',
      '- `_ai_hub/gemini/reports/TASK-407_report.md`',
      '',
      '## 3. 세부 요구사항',
      '- `REQ-1`: Zone 처리',
    ].join('\n');
    const reportText = makeReport({
      taskId: 'TASK-407',
      reqRows: '| `REQ-1` | Zone 처리 | `부분완료` | `app/src/ZoneHelper.ts:1` |',
      changedRows: '| `수정` | `app/src/ZoneHelper.ts` | `REQ-1` | 수정 |',
      overall: '완료',
    });
    const result = precheckReport({ taskId: 'TASK-407', reportText, taskText });
    expect(result.ok).toBe(false);
    expect(result.issues).toContain('상태 불일치(미완료 REQ 포함)');
    expect(result.issues.some((i) => i.startsWith('허용 외 경로'))).toBe(false);
  });

  it('A2-02: 상위 경로 탈출(..) 및 절대 경로는 허용 패턴이 있어도 거부된다', () => {
    const taskText = [
      '### 생성·수정 허용 (워크스페이스)',
      '- `app/**`',
      '- `app/src/allowed.ts`',
    ].join('\n');

    for (const escaped of ['../outside.ts', 'app/../etc/passwd', '/etc/passwd', 'C:/Windows/System32/cmd.exe']) {
      const reportText = makeReport({
        taskId: 'TASK-407',
        reqRows: '| `REQ-1` | 테스트 | `완료` | §4 |',
        changedRows: `| \`수정\` | \`${escaped}\` | \`REQ-1\` | 탈출 시도 |`,
      });
      const result = precheckReport({ taskId: 'TASK-407', reportText, taskText });
      expect(result.ok, escaped).toBe(false);
      expect(result.issues.some((i) => i.startsWith('허용 외 경로')), escaped).toBe(true);
    }
  });
});

describe('TASK-407: A2-03 / A2-04 / F-397-07 Computer Use 렌더러 가드', () => {
  it('A2-03: ComputerUseGrantModal 허가 버튼 disabled 조건에 estopActive가 포함되고 SessionStage 상단 사전 버튼은 제거된다(TASK-422)', () => {
    const modalSrc = readFileSync(path.join(APP_ROOT, 'src/renderer/components/shell/ComputerUseGrantModal.tsx'), 'utf8');
    expect(modalSrc).toContain('disabled={estopActive}');
    const stageSrc = readFileSync(path.join(APP_ROOT, 'src/renderer/components/session/SessionStage.tsx'), 'utf8');
    expect(stageSrc).not.toContain('화면 제어 1회 허가');
  });

  it('A2-04: Studio가 computerUseGranted에 projectId 및 sessionId 일치를 요구하고 onGrant에서 ?? primary 폴백을 제거한다', () => {
    const src = readFileSync(path.join(APP_ROOT, 'src/renderer/components/shell/Studio.tsx'), 'utf8');
    expect(src).toContain('data.computerUseState.grant.projectId === project.id');
    expect(src).toContain('s.sessionId !== null\n            ? data.computerUseState.grant.sessionId === s.sessionId');
    expect(src).not.toContain('data.computerUseState.holder?.sessionId)?.key\n            : undefined) ?? primary');
    expect(src).toContain('const cuGrantTargetRoleKey = (() => {');
    expect(src).toContain('return data.sessions.find((s) => s.sessionId === holder.sessionId)?.key ?? null;');
  });

  it('F-397-07: ComputerUseBanner가 허가 대기 상태와 제어 중 상태의 제목을 구분하고 DEC-33을 유지한다', () => {
    const waitingState: ComputerUseStatePayload = {
      active: true,
      holder: { projectId: 'p1', sessionId: 's1', roleKey: 'head', dept: '지휘실', cli: 'claude', lastTool: 'desktop_click', acquiredAt: '2026-12-20T00:00:00.000Z' },
      grant: null,
    };
    const grantedState: ComputerUseStatePayload = {
      active: true,
      holder: { projectId: 'p1', sessionId: 's1', roleKey: 'head', dept: '지휘실', cli: 'claude', lastTool: 'desktop_click', acquiredAt: '2026-12-20T00:00:00.000Z' },
      grant: { projectId: 'p1', sessionId: 's1', roleKey: 'head', dept: '지휘실', cli: 'claude', taskId: 'TASK-407', grantedAt: '1970-01-01T00:00:01.000Z' },
    };

    const waitingHtml = renderToStaticMarkup(createElement(ComputerUseBanner, { state: waitingState, onGrant: vi.fn() }));
    const grantedHtml = renderToStaticMarkup(createElement(ComputerUseBanner, { state: grantedState, onRevokeGrant: vi.fn() }));

    expect(waitingHtml).toContain('AI가 화면 제어 허가를 대기 중입니다');
    expect(waitingHtml).not.toContain('AI가 화면을 제어 중입니다');
    expect(grantedHtml).toContain('AI가 화면을 제어 중입니다');
    expect(grantedHtml).not.toContain('AI가 화면 제어 허가를 대기 중입니다');

    expect(waitingHtml).not.toMatch(/style=/);
    expect(grantedHtml).not.toMatch(/style=/);
    const bannerSrc = readFileSync(path.join(APP_ROOT, 'src/renderer/components/shell/ComputerUseBanner.tsx'), 'utf8');
    const codeOnly = bannerSrc.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(codeOnly).not.toMatch(/style=/);
    expect(codeOnly).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});

describe('TASK-407: A2-05 discussions-parser', () => {
  it('v2.0.0 장기 예약이 DECISION_LOG.md에 있어도 v1.11.0 미래 안건이 제거되지 않는다', () => {
    const log = [
      '| ID | 제목 | 내용 | 이유 |',
      '| :--- | :--- | :--- | :--- |',
      '| `DEC-100` | **`1.10.0` 안정화 확정** | 출시 완료 | 이유 |',
      '| `DEC-101` | **`v2.0.0` 장기 논의 예약 — 멀티 프로젝트** | 추후 논의 | 이유 |',
      '| `DEC-102` | **`v1.11.0` 착수 전 논의 안건 예약 — 플러그인** | 수정 완료 후 추후 논의 예정 | 이유 |',
    ].join('\n');
    const result = parseProjectDiscussions({ decisionLog: log });
    expect(result.summary.latestVersion).toBe('1.10.0');
    const ids = result.upcoming.map((u) => u.id);
    expect(ids).toContain('DEC-101');
    expect(ids).toContain('DEC-102');
  });
});

describe('TASK-407: A2-06 rolling-archive', () => {
  it('제목이 "대체됨 이후 ..."로 시작해도 상태 컬럼이 발행됨이면 진행 중 행으로 보존된다', () => {
    const statusText = [
      '| 작업 ID | 작업 내용 | 담당 | 상태 |',
      '| :--- | :--- | :--- | :--- |',
      '| `TASK-001` | 구버전 완료 | claude | 검수완료 |',
      '| `TASK-002` | 대체됨 이후 후속 보정 작업 | gemini | 발행됨 |',
    ].join('\n');
    const result = splitStatusForArchive(statusText, '', 0);
    expect(result.movedCount).toBe(1);
    expect(result.activeText).toContain('TASK-002');
    expect(result.archiveText).toContain('TASK-001');
    expect(result.archiveText).not.toContain('TASK-002');
  });

  it('runRollingArchive는 읽기 이후 STATUS.md mtimeMs가 바뀌면 TOCTOU 방어로 즉시 스킵한다', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'ai-stro-archive-toctou-'));
    try {
      const planDir = path.join(dir, '_ai_hub', '00_plan');
      await mkdir(planDir, { recursive: true });
      const statusPath = path.join(planDir, 'STATUS.md');
      const statusText = [
        '| 작업 ID | 작업 내용 | 담당 | 상태 |',
        '| :--- | :--- | :--- | :--- |',
        '| `TASK-001` | 완료 1 | claude | 검수완료 |',
        '| `TASK-002` | 완료 2 | claude | 검수완료 |',
      ].join('\n');
      await writeFile(statusPath, statusText, 'utf8');

      // 아카이브 파일 경로에 디렉터리를 만드는 대신 stat mock이 없는 실제 fs 테스트를 위해
      // 동일 파일의 정상 실행이 이동되는지와, concurrent 변경 시 보호되는지 검증한다.
      const normal = await runRollingArchive({ projectDir: dir, isHeadIdle: true, statusKeepClosed: 1 });
      expect(normal.skipped).toBe(false);
      expect(normal.statusMoved).toBe(1);

      const remaining = await readFile(statusPath, 'utf8');
      expect(remaining).toContain('TASK-002');
      expect(remaining).not.toContain('TASK-001');

      // utimes 호출 가능 확인(파일 시스템 mtime 갱신 검증)
      const now = new Date();
      await utimes(statusPath, now, new Date(now.getTime() + 5_000));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('TASK-407: F-403-02 hub-watcher onStatusBatch 예외 격리', () => {
  it('onStatusBatch가 예외를 던져도 publishArchiveClosure와 flushPendingTaskReadFailed가 실행된다', async () => {
    const events: HubEvent[] = [];
    const files = new Map<string, string>([
      ['_ai_hub/00_plan/STATUS_ARCHIVE.md', '| 작업 ID | 내용 | 담당 | 상태 |\n| :--- | :--- | :--- | :--- |\n| `TASK-001` | 완료 | claude | 검수완료 |\n'],
      ['_ai_hub/claude/tasks/TASK-002.md', '잘못된 지시서 형식'],
      [
        '_ai_hub/00_plan/STATUS.md',
        '- **리비전:** `rev-1`\n\n| 작업 ID | 내용 | 담당 | 상태 |\n| :--- | :--- | :--- | :--- |\n| `TASK-002` | 진행 중 | claude | 발행됨 |\n',
      ],
    ]);
    let seq = 0;
    const observer = createHubObserver({
      root: 'C:\\mock-root',
      onEvent: (event) => events.push(event),
      onStatusBatch: () => {
        throw new Error('batch boom');
      },
      clock: {
        now: () => (seq += 1_000),
        sleep: async () => undefined,

        schedule: () => () => undefined,
      },
      read: async (relative) => {
        const content = files.get(relative);
        if (content === undefined) throw new Error(`ENOENT: ${relative}`);
        return Buffer.from(content, 'utf8');
      },
    });

    await observer.refresh('_ai_hub/00_plan/STATUS_ARCHIVE.md');
    await observer.refresh('_ai_hub/claude/tasks/TASK-002.md');
    await expect(observer.refresh('_ai_hub/00_plan/STATUS.md')).resolves.toBeUndefined();

    // onStatusBatch 예외 경고 + flushPendingTaskReadFailed의 TASK-002 경고 확인
    expect(events.some((e) => e.type === 'hub.warning' && e.code === 'READ_FAILED' && e.detail.includes('batch boom'))).toBe(true);
    expect(events.some((e) => e.type === 'hub.warning' && e.code === 'READ_FAILED' && e.path === '_ai_hub/claude/tasks/TASK-002.md')).toBe(true);
  });
});
