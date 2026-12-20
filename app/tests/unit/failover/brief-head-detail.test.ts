/**
 * TASK-241 REQ-3·4: Head 브리핑 교체 메타·직전 일·활성 작업 경로·문서 리비전·대화 최소 예산.
 * Body 브리핑에는 Head 전용 섹션이 들어가지 않는다.
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ChatTranscriptItem } from '../../../contracts/protocol-engine';
import {
  BRIEF_MAX_BYTES,
  BRIEF_MAX_KIB,
  CONVERSATION_MIN_BYTES,
  buildReturnBrief,
  buildTakeoverBrief,
  type HandoverBriefInput,
} from '../../../src/main/failover';
import { HEAD_RULES_TEXT } from '../../../src/main/head-rules';

const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))); });
const bytes = (text: string) => Buffer.byteLength(text, 'utf8');
const AT = '2026-12-18T15:00:00.000Z';

async function project(over: { readonly status?: string; readonly log?: string; readonly state?: string } = {}): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aistro-brief241-'));
  dirs.push(root);
  const plan = path.join(root, '_ai_hub', '00_plan');
  await mkdir(plan, { recursive: true });
  await Promise.all([
    writeFile(path.join(plan, 'STATUS.md'), over.status ?? [
      '# STATUS', '- **현황판 리비전:** `rev-9`', '',
      '| 작업 ID | 담당 AI | 제목 | 상태 | 지시서 경로 | 보고서 경로 | 비고 |',
      '| :--- | :--- | :--- | :--- | :--- | :--- | :--- |',
      '| `TASK-901` | `claude` | 활성발행 | `발행됨` | `_ai_hub/claude/tasks/TASK-901.md` | `_ai_hub/claude/reports/TASK-901_report.md` | |',
      '| `TASK-902` | `codex` | 활성보고 | `보고수신` | `_ai_hub/codex/tasks/TASK-902.md` | `_ai_hub/codex/reports/TASK-902_report.md` | |',
    ].join('\n'), 'utf8'),
    writeFile(path.join(plan, 'DECISION_LOG.md'), over.log ?? '| `DEC-10` | **결정** | 본문 |\n', 'utf8'),
    writeFile(path.join(plan, 'ROSTER.md'), '| H-01 | Head | gemini | Head | 지휘실 | neon |\n', 'utf8'),
    writeFile(path.join(plan, 'CONTRACTS.md'), '- **등록부 리비전:** `rev-3`\n', 'utf8'),
    writeFile(path.join(plan, 'HEAD_STATE.md'), over.state ?? '- **다음 질문 번호:** `Q-42`\n', 'utf8'),
  ]);
  return root;
}

function choiceMarkdown(): string {
  return [
    '선택해 주세요.',
    '<!-- USER-CHOICE: {"title":"Q-42 다음 단계","options":[{"id":"a","label":"1안","value":"Q-42: 1안"},{"id":"b","label":"2안","value":"Q-42: 2안"}]} -->',
  ].join('\n');
}

function items(): ChatTranscriptItem[] {
  return [
    { kind: 'user', id: 'u1', at: AT, turnId: 't1', text: '마지막 사용자 요청 본문', origin: 'user' },
    { kind: 'assistant', id: 'a1', at: AT, turnId: 't1', markdown: choiceMarkdown() },
  ];
}

function input(root: string, over: Partial<HandoverBriefInput> = {}): HandoverBriefInput {
  return {
    projectRoot: root, originalCli: 'agy', actingCli: 'claude',
    originalRoleKey: 'role-0', actingRoleKey: 'head-acting:claude', recentItems: items(),
    switchMeta: {
      fromCli: 'agy', fromModel: 'gemini-4-neon', fromEffort: 'high',
      toCli: 'claude', toModel: 'Opus 5.5', toEffort: 'high',
      at: AT, reason: '사용자 전환', originalResetsAt: '2026-12-19T00:00:00.000Z',
    },
    appSnapshot: {
      updatedAt: AT, projectName: '합성', activeTasks: [{ id: 'TASK-901', ai: 'claude', status: '발행됨' }],
      recentCompleted: [], openApprovals: 2, roles: [],
    },
    ...over,
  };
}

describe('REQ-3 Head 브리핑 상세', () => {
  it('교체 메타·직전 일·활성 경로·리비전·다음 질문이 들어간다', async () => {
    const brief = await buildTakeoverBrief(input(await project()));
    expect(brief.startsWith(HEAD_RULES_TEXT)).toBe(true);
    expect(brief).toContain('## 교체 메타');
    expect(brief).toContain('교체 전: agy · gemini-4-neon · high');
    expect(brief).toContain('교체 후: claude · Opus 5.5 · high');
    expect(brief).toContain(`교체 시각: ${AT}`);
    expect(brief).toContain('교체 사유: 사용자 전환');
    expect(brief).toContain('원래 AI 한도 복구 예정: 2026-12-19T00:00:00.000Z');
    expect(brief).toContain('## 직전 AI가 하던 일');
    expect(brief).toContain('마지막 사용자 요청: 마지막 사용자 요청 본문');
    expect(brief).toContain('미응답 선택 카드: Q-42 다음 단계');
    expect(brief).toContain('열린 질문: Q-42');
    expect(brief).toContain('열린 승인: 2건');
    expect(brief).toContain('## 변동 스냅샷');
    expect(brief).not.toContain('진행 중 작업: TASK-901');
    expect(brief).toContain('지시서 _ai_hub/claude/tasks/TASK-901.md');
    expect(brief).toContain('보고서 _ai_hub/claude/reports/TASK-901_report.md');
    expect(brief).toContain('## 문서 리비전·다음 번호');
    expect(brief).toContain('STATUS: rev-9');
    expect(brief).toContain('CONTRACTS: rev-3');
    expect(brief).toContain('다음 질문 번호: Q-42');
    expect(bytes(brief)).toBeLessThanOrEqual(BRIEF_MAX_BYTES);
  });

  it('없는 정보는 만들지 않고 해당 줄을 생략한다', async () => {
    const brief = await buildTakeoverBrief(input(await project({ state: '메모만' }), {
      switchMeta: { fromCli: 'agy', toCli: 'claude' },
      appSnapshot: null,
      recentItems: [],
    }));
    expect(brief).toContain('## 교체 메타');
    expect(brief).not.toContain('교체 사유:');
    expect(brief).not.toContain('원래 AI 한도 복구 예정:');
    expect(brief).not.toContain('열린 승인:');
    expect(brief).not.toContain('미응답 선택 카드:');
    expect(brief).not.toContain('다음 질문 번호:');
  });

  it('상한을 넘으면 규칙·교체 메타·직전 일은 남고 총 크기는 40 KiB 이하다', async () => {
    const longTalk: ChatTranscriptItem[] = Array.from({ length: 30 }, (_, i) => ({
      kind: 'user' as const, id: `u${i}`, at: AT, turnId: `t${i}`,
      text: `요청 ${i} ${'나'.repeat(8_000)}`, origin: 'user' as const,
    }));
    const brief = await buildTakeoverBrief(input(await project(), { recentItems: longTalk, recentTurns: 30 }));
    expect(bytes(brief)).toBeLessThanOrEqual(BRIEF_MAX_BYTES);
    expect(brief.startsWith(HEAD_RULES_TEXT)).toBe(true);
    expect(brief).toContain('## 교체 메타');
    expect(brief).toContain('사용자 전환');
    expect(brief).toContain(`${BRIEF_MAX_KIB} KiB 상한에 따라 절삭됨`);
    expect(brief).not.toMatch(/\uFFFD/);
  });
});

describe('REQ-4 Body 브리핑 호환', () => {
  it('Body 브리핑에 Head 전용 섹션이 없다', async () => {
    const brief = await buildTakeoverBrief(input(await project(), {
      scope: 'Body', originalRoleKey: 'role-1', actingRoleKey: 'body-acting:role-1:claude',
      activeTaskId: 'TASK-901', originalReportPath: '_ai_hub/claude/reports/TASK-901_report.md',
      taskSummary: '요약', gitStatusShort: ' M a.ts',
    }));
    expect(brief).not.toContain('HEAD_RULES');
    expect(brief).not.toContain('## 교체 메타');
    expect(brief).not.toContain('## 직전 AI가 하던 일');
    expect(brief).not.toContain('## 문서 리비전·다음 번호');
    expect(brief.startsWith('# Body 권한대행')).toBe(true);
  });
});

describe('대화 최소 예산', () => {
  it('CONVERSATION_MIN_BYTES 는 12 KiB 이다', () => {
    expect(CONVERSATION_MIN_BYTES).toBe(12 * 1024);
  });
});
