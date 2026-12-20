/**
 * TASK-259 REQ-3: 이미 종결된 옛 지시서의 `READ_FAILED`(contract-refs-format 등) 재시작 경고 억제.
 * 열린 작업·상태표에 없는 신규 지시서의 형식 오류는 기존대로 즉시 경고한다.
 */
import { describe, expect, it } from 'vitest';
import type { HubEvent } from '../../../contracts/hub-events';
import { CLOSED_TASK_STATUSES } from '../../../src/main/hub-watcher/plan-parser';
import { createHubObserver, OPEN_TASK_STATUSES } from '../../../src/main/hub-watcher';

const statusPath = '_ai_hub/00_plan/STATUS.md';
const archivePath = '_ai_hub/00_plan/STATUS_ARCHIVE.md';
const taskPath = (id: string) => `_ai_hub/claude/tasks/${id}.md`;

function board(rows: readonly (readonly [string, string])[], rev = 1): string {
  return [
    `- **현황판 리비전:** \`rev-${rev}\``,
    '| 작업 ID | 담당 AI | 상태 |',
    '| --- | --- | --- |',
    ...rows.map(([id, state]) => `| \`${id}\` | \`claude\` | \`${state}\` |`),
  ].join('\n');
}

function badTask(id: string): string {
  return [
    `# 지시서: [${id}] 옛 형식`,
    `- **작업 ID:** \`${id}\``,
    '- **작업 크기:** `M`',
    '- **의존 등급:** `D0`',
    '- **참조 계약:** `C-02 2.20.0 → 2.21.0`',
    '- **권장 모델 / 추론 수준:** `Sonnet 5.5 + high`',
    '## 1. 배경',
    '본문',
  ].join('\n');
}

function files(map: Record<string, string>) {
  return async (relative: string) => {
    const text = map[relative];
    if (text === undefined) throw Object.assign(new Error('파일 없음'), { code: 'ENOENT' });
    return Buffer.from(text);
  };
}

function warnings(events: readonly HubEvent[]) {
  return events.filter((event) => event.type === 'hub.warning' && event.code === 'READ_FAILED');
}

describe('TASK-259 종결 지시서 READ_FAILED 억제', () => {
  it('OPEN/CLOSED 상태 집합이 지시서와 같다', () => {
    expect([...CLOSED_TASK_STATUSES].sort()).toEqual(['검수완료', '대체됨', '취소됨']);
    expect([...OPEN_TASK_STATUSES].sort()).toEqual(['발행됨', '보고수신', '보완필요']);
  });

  it.each(['검수완료', '취소됨', '대체됨'] as const)('순서 A: 상태표 %s 뒤에 옛 지시서를 읽으면 READ_FAILED가 0건이다', async (state) => {
    const events: HubEvent[] = [];
    const observer = createHubObserver({
      root: process.cwd(),
      read: files({ [statusPath]: board([['TASK-196', state]]), [taskPath('TASK-196')]: badTask('TASK-196') }),
      onEvent: (event) => events.push(event),
    });
    try {
      await observer.refresh(statusPath);
      await observer.refresh(taskPath('TASK-196'));
      expect(warnings(events)).toHaveLength(0);
    } finally { observer.close(); }
  });

  it('순서 B: 옛 지시서를 먼저 읽어도 상태표가 종결이면 경고를 올리지 않는다', async () => {
    const events: HubEvent[] = [];
    const observer = createHubObserver({
      root: process.cwd(),
      read: files({ [statusPath]: board([['TASK-196', '검수완료']]), [taskPath('TASK-196')]: badTask('TASK-196') }),
      onEvent: (event) => events.push(event),
    });
    try {
      await observer.refresh(taskPath('TASK-196'));
      expect(warnings(events)).toHaveLength(0);
      await observer.refresh(statusPath);
      expect(warnings(events)).toHaveLength(0);
    } finally { observer.close(); }
  });

  it('아카이브에만 검수완료인 옛 지시서도 경고하지 않는다', async () => {
    const events: HubEvent[] = [];
    const observer = createHubObserver({
      root: process.cwd(),
      read: files({
        [statusPath]: board([['TASK-259', '발행됨']]),
        [archivePath]: board([['TASK-102', '검수완료']], 0),
        [taskPath('TASK-102')]: badTask('TASK-102'),
      }),
      onEvent: (event) => events.push(event),
    });
    try {
      await observer.refresh(archivePath);
      await observer.refresh(statusPath);
      await observer.refresh(taskPath('TASK-102'));
      expect(warnings(events)).toHaveLength(0);
    } finally { observer.close(); }
  });

  it.each(['발행됨', '보완필요', '보고수신'] as const)('열린 작업 %s 의 형식 오류는 즉시 READ_FAILED를 낸다', async (state) => {
    const events: HubEvent[] = [];
    const observer = createHubObserver({
      root: process.cwd(),
      read: files({ [statusPath]: board([['TASK-259', state]]), [taskPath('TASK-259')]: badTask('TASK-259') }),
      onEvent: (event) => events.push(event),
    });
    try {
      await observer.refresh(statusPath);
      await observer.refresh(taskPath('TASK-259'));
      expect(warnings(events)).toEqual([expect.objectContaining({
        code: 'READ_FAILED', path: taskPath('TASK-259'), detail: expect.stringContaining('contract-refs-format'),
      })]);
    } finally { observer.close(); }
  });

  it('상태표에 없는 신규 지시서의 형식 오류는 기존대로 경고한다', async () => {
    const events: HubEvent[] = [];
    const observer = createHubObserver({
      root: process.cwd(),
      read: files({ [statusPath]: board([['TASK-001', '발행됨']]), [taskPath('TASK-900')]: badTask('TASK-900') }),
      onEvent: (event) => events.push(event),
    });
    try {
      await observer.refresh(statusPath);
      await observer.refresh(taskPath('TASK-900'));
      expect(warnings(events)).toEqual([expect.objectContaining({
        code: 'READ_FAILED', path: taskPath('TASK-900'),
      })]);
    } finally { observer.close(); }
  });

  it('순서 B에서 열린 작업은 상태표를 읽은 뒤에 경고한다', async () => {
    const events: HubEvent[] = [];
    const observer = createHubObserver({
      root: process.cwd(),
      read: files({ [statusPath]: board([['TASK-259', '발행됨']]), [taskPath('TASK-259')]: badTask('TASK-259') }),
      onEvent: (event) => events.push(event),
    });
    try {
      await observer.refresh(taskPath('TASK-259'));
      expect(warnings(events)).toHaveLength(0);
      await observer.refresh(statusPath);
      expect(warnings(events)).toHaveLength(1);
    } finally { observer.close(); }
  });
});
