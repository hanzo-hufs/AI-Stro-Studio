import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ProjectCreateRequest } from '../../contracts/ipc-channels';
import { parseProjectDiscussions } from '../../src/main/hub-watcher/discussions-parser';
import { precheckReport } from '../../src/main/hub-watcher/report-precheck';
import { runRollingArchive, splitDecisionsForArchive, splitStatusForArchive } from '../../src/main/hub-watcher/rolling-archive';
import { initialDocuments, initialRootDocuments } from '../../src/main/setup/project-documents';

const PLAN_DIR = path.resolve(__dirname, '../../../_ai_hub/00_plan');
const readPlan = (name: string): string | null =>
  existsSync(path.join(PLAN_DIR, name)) ? readFileSync(path.join(PLAN_DIR, name), 'utf8') : null;

describe('TASK-402 discussions-parser 오탐 근본 수정', () => {
  it('예약 메시지/전송/칩/큐 및 검수완료/미결 0건 오탐을 배제하고 명시적 최신 논의 예약만 남긴다', () => {
    const decisionLog = [
      '| ID | 제목 | 내용 | 이유 |',
      '| :--- | :--- | :--- | :--- |',
      '| `DEC-100` | **`1.4.0` 예약 메시지 강제 송신 수정** | 예약 전송 칩과 예약 큐 개선 | 버그 |',
      '| `DEC-101` | **`1.4.0` 재시작 후 논의 예약 — 구 안건** | 옛 버전 논의 | 메모 |',
      '| `DEC-102` | **`1.10.0` `Q-900` 확정 — `미결 0건` 완료** | 확정 완료 | 이유 |',
      '| `DEC-103` | **`1.10.0` 검수완료 — 착수 예약 반영** | 이미 마감됨 | 이유 |',
      '| `DEC-104` | **`1.10.0` 추후 논의 예약 — 신규 아키텍처** | 다음 마일스톤에서 검토 | 이유 |',
      '| `DEC-105` | **`1.10.0` 시각 초안 선행 예약 — 대시보드** | 시안 확인 후 구현 | 이유 |',
    ].join('\n');

    const parsed = parseProjectDiscussions({ decisionLog });
    expect(parsed.upcoming.map((item) => item.id)).toEqual(['DEC-104', 'DEC-105']);
    expect(parsed.upcoming[0]?.kind).toBe('reserved-discussion');
    expect(parsed.upcoming[1]?.kind).toBe('draft-pending');
  });

  it('실데이터 _ai_hub/00_plan/*에서 과거 14건 오탐(기능명 8건+구 예약 6건+미결 0건)이 모두 해소된다', () => {
    const parsed = parseProjectDiscussions({
      decisionLog: readPlan('DECISION_LOG.md'),
      decisionArchive: readPlan('DECISION_ARCHIVE.md'),
      headState: readPlan('HEAD_STATE.md'),
      statusText: readPlan('STATUS.md'),
    });
    const ids = new Set(parsed.upcoming.map((item) => item.id));
    for (const falsePositive of [
      'DEC-338', 'DEC-339', 'DEC-342', 'DEC-348', 'DEC-374',
      'DEC-415', 'DEC-418', 'DEC-419', 'DEC-427', 'DEC-428',
      'DEC-432', 'DEC-433', 'DEC-440', 'DEC-442', 'DEC-465',
    ]) {
      expect(ids.has(falsePositive), `${falsePositive}가 upcoming에 남으면 안 된다`).toBe(false);
    }
  });
});

describe('TASK-402 report-precheck 0토큰 사전검증', () => {
  const sampleTask = [
    '# 지시서: TASK-900',
    '### 생성·수정 허용',
    '- `app/src/main/foo.ts`',
    '- `app/tests/unit/**`',
    '## 3. REQ',
    '- `REQ-1`: 구현',
    '- `REQ-2`: 테스트',
  ].join('\n');

  it('모든 조건을 통과하면 통과 1줄 요약을 반환한다', () => {
    const report = [
      '- **전체 결과 상태:** `완료`',
      '## 1. 요약', 'ok',
      '## 2. REQ',
      '| `REQ-1` | 구현 | `완료` | `foo.ts:1` |',
      '| `REQ-2` | 테스트 | `완료` | `foo.test.ts:1` |',
      '- **REQ 개수 자기검증:** `지시서 REQ 수: 2 / 보고 REQ 수: 2`',
      '## 3. 변경 파일',
      '| `수정` | `app/src/main/foo.ts` | REQ-1 | 변경 |',
      '| `생성` | `app/tests/unit/foo.test.ts` | REQ-2 | 추가 |',
      '## 4. 상세', 'ok',
      '## 5. 검증', 'ok',
      '## 6. 이슈', '해당 없음',
      '<!-- REPORT-COMPLETE: TASK-900 -->',
    ].join('\n');

    const result = precheckReport({ taskId: 'TASK-900', reportText: report, taskText: sampleTask });
    expect(result.ok).toBe(true);
    expect(result.summaryLine).toBe('[사전검증 통과 · REQ 2/2 · 6섹션]');
  });

  it('마커 불일치·섹션 누락·REQ 불일치·상태 불일치·허용 외 경로를 모두 감지한다', () => {
    const report = [
      '- **전체 결과 상태:** `완료`',
      '## 1. 요약', 'ok',
      '## 2. REQ',
      '| `REQ-1` | 구현 | `부분완료` | `foo.ts:1` |',
      '- **REQ 개수 자기검증:** `지시서 REQ 수: 2 / 보고 REQ 수: 1`',
      '## 3. 변경 파일',
      '| `수정` | `app/src/renderer/bad.ts` | REQ-1 | 금지 |',
      '## 4. 상세', 'ok',
      '## 5. 검증', 'ok',
    ].join('\n');

    const result = precheckReport({ taskId: 'TASK-900', reportText: report, taskText: sampleTask });
    expect(result.ok).toBe(false);
    expect(result.summaryLine).toContain('마커 불일치');
    expect(result.summaryLine).toContain('섹션 5/6');
    expect(result.summaryLine).toContain('REQ 1/2');
    expect(result.summaryLine).toContain('상태 불일치');
    expect(result.summaryLine).toContain('허용 외 경로 1건');
  });
});

describe('TASK-402 rolling-archive 자동 롤링 아카이브', () => {
  it('STATUS.md는 진행 중 행을 100% 보존하고 최근 30개 초과 종결 행만 아카이브로 이관한다', () => {
    const rows = [
      '| `TASK-001` | `codex` | `발행됨` |',
      ...Array.from({ length: 35 }, (_, i) => `| \`TASK-${String(i + 2).padStart(3, '0')}\` | \`claude\` | \`검수완료\` |`),
    ];
    const statusText = ['| 작업 ID | AI | 상태 |', '| :--- | :--- | :--- |', ...rows].join('\n');
    const split = splitStatusForArchive(statusText, '', 30);
    expect(split.changed).toBe(true);
    expect(split.movedCount).toBe(5);
    expect(split.activeText).toContain('TASK-001');
    expect(split.archiveText).toContain('TASK-002');
    expect(split.archiveText).toContain('TASK-006');
    expect(split.activeText).toContain('TASK-007');
    expect(split.activeText).toContain('TASK-036');
  });

  it('DECISION_LOG.md는 최근 50건 초과 오래된 결정만 아카이브로 이관한다', () => {
    const rows = Array.from({ length: 55 }, (_, i) => `| \`DEC-${String(i + 1).padStart(3, '0')}\` | 제목 ${i + 1} | 내용 | 이유 |`);
    const text = ['| ID | 제목 | 내용 | 이유 |', '| :--- | :--- | :--- | :--- |', ...rows].join('\n');
    const split = splitDecisionsForArchive(text, '', 50);
    expect(split.changed).toBe(true);
    expect(split.movedCount).toBe(5);
    expect(split.archiveText).toContain('DEC-001');
    expect(split.archiveText).toContain('DEC-005');
    expect(split.activeText).not.toContain('DEC-001');
    expect(split.activeText).toContain('DEC-055');
  });

  it('Head가 유휴가 아니면 아무 파일도 쓰지 않고 건너뛴다', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'aistro-rolling-'));
    try {
      const planDir = path.join(root, '_ai_hub', '00_plan');
      await mkdir(planDir, { recursive: true });
      const rows = Array.from({ length: 35 }, (_, i) => `| \`TASK-${String(i + 1).padStart(3, '0')}\` | \`claude\` | \`검수완료\` |`);
      await writeFile(path.join(planDir, 'STATUS.md'), ['| 작업 ID | AI | 상태 |', '| :--- | :--- | :--- |', ...rows].join('\n'));

      const skipped = await runRollingArchive({ projectDir: root, isHeadIdle: false });
      expect(skipped.skipped).toBe(true);
      expect(existsSync(path.join(planDir, 'STATUS_ARCHIVE.md'))).toBe(false);

      const ran = await runRollingArchive({ projectDir: root, isHeadIdle: true });
      expect(ran.skipped).toBe(false);
      expect(ran.statusMoved).toBe(5);
      const archive = await readFile(path.join(planDir, 'STATUS_ARCHIVE.md'), 'utf8');
      expect(archive).toContain('TASK-001');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('TASK-402 project-documents 템플릿 제품화', () => {
  const project: ProjectCreateRequest = {
    name: 'TestProject',
    dirPath: 'C:/tmp/test',
    topic: '테스트 주제',
    kitVersion: 'v2.1',
    orgPreset: 'B', mode: 'new', initGit: false,
    plans: { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'disabled', deepseek: 'disabled', grok: 'disabled' },
    roles: [
      { cli: 'agy', rank: 'Head', dept: '기획', model: 'gemini-helium', effort: 'medium' },
      { cli: 'claude', rank: 'Body', dept: '백엔드', model: 'opus', effort: 'high' },
    ],
  };

  it('HEAD_PLAYBOOK.md와 역할 지침 문서에 P14·API 종량 과금 보호·보안 감사 틀·재편집 루프 금지 규율이 포함된다', () => {
    const docs = initialDocuments(project);
    expect(docs['HEAD_PLAYBOOK.md']).toContain('P14');
    expect(docs['HEAD_PLAYBOOK.md']).toContain('API 종량 과금');
    expect(docs['HEAD_PLAYBOOK.md']).toContain('THREAT-MODEL');
    expect(docs['HEAD_PLAYBOOK.md']).toContain('SECURITY_LEDGER');
    expect(docs['HEAD_PLAYBOOK.md']).toContain('재편집 루프');

    const rootDocs = initialRootDocuments(project);
    expect(rootDocs['GEMINI.md']).toContain('P14');
    expect(rootDocs['GEMINI.md']).toContain('API 종량 과금');
    expect(rootDocs['CLAUDE.md']).toContain('재편집하는 루프를 금지');
    expect(rootDocs['AGENTS.md']).toContain('THREAT-MODEL');
  });
});
