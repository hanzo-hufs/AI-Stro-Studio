/**
 * TASK-204 REQ-3·4 (`DEC-293` · `Q-209:1`): 진행 중 작업이 없는 Body 대행 인계.
 * - 작업 정보(activeTaskId·taskSummary·originalReportPath)가 없어도 오류를 던지지 않고
 *   "현재 배정된 작업 없음 + 최근 대화 + 마지막 보고서 위치(있으면)"만 담은 짧은 브리핑을 만든다.
 * - 일부만 있으면 있는 값을 쓰고 없는 값은 "없음"으로 적는다.
 * - 작업이 모두 있는 정상 경로의 출력 구조는 그대로다.
 */
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ChatTranscriptItem } from '../../../contracts/protocol-engine';
import { BRIEF_MAX_KIB, buildReturnBrief, buildTakeoverBrief, HANDOVER_BRIEF_MAX_BYTES, type HandoverBriefInput } from '../../../src/main/failover';

const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))); });
const bytes = (text: string) => Buffer.byteLength(text, 'utf8');

async function project(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aistro-brief-body-'));
  dirs.push(root);
  await mkdir(path.join(root, '_ai_hub', '00_plan'), { recursive: true });
  return root;
}

const AT = '2026-12-18T00:00:00.000Z';
const items: readonly ChatTranscriptItem[] = [
  { kind: 'user', id: 'u1', at: AT, turnId: 't1', text: '이전 작업을 마무리했어요', origin: 'user' },
  { kind: 'assistant', id: 'a1', at: AT, turnId: 't1', markdown: '완료 보고서를 작성했습니다.' },
];

function bodyInput(root: string, over: Partial<HandoverBriefInput> = {}): HandoverBriefInput {
  return {
    scope: 'Body', projectRoot: root, originalCli: 'codex', actingCli: 'deepseek',
    originalRoleKey: 'role-1', actingRoleKey: 'body-acting:role-1:deepseek',
    recentItems: items, ...over,
  };
}

async function writeReport(root: string, relative: string, atMs: number): Promise<void> {
  const file = path.join(root, relative);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, '# 결과 보고서\n', 'utf8');
  await utimes(file, atMs / 1000, atMs / 1000);
}

describe('REQ-3 작업 없는 Body 인계', () => {
  it('작업 정보가 모두 없어도 오류 없이 "작업 없음" 브리핑을 만든다(취임·원대복귀)', async () => {
    const root = await project();
    for (const build of [buildTakeoverBrief, buildReturnBrief]) {
      const brief = await build(bodyInput(root));
      expect(brief).toMatch(/^# Body 권한대행 (취임|원대복귀) 브리핑/);
      expect(brief).toContain('## 현재 배정된 작업 없음');
      expect(brief).toContain('현재 배정된 진행 중 작업이 없습니다');
      expect(brief).toContain('마지막 보고서 위치: 없음');
      expect(brief).toContain('## 최근 대화');
      expect(brief).toContain('[사용자] 이전 작업을 마무리했어요');
      expect(brief).toContain('완료 보고서를 작성했습니다.');
      expect(brief).not.toContain('## 중단된 Body 작업 이어서 수행');
      expect(brief).not.toContain('HEAD_RULES');
      expect(bytes(brief)).toBeLessThanOrEqual(HANDOVER_BRIEF_MAX_BYTES);
    }
  });

  it('마지막 보고서 위치가 있으면 가장 최근 보고서 경로를 싣는다', async () => {
    const root = await project();
    const older = Date.parse('2026-12-17T10:00:00.000Z');
    const newer = Date.parse('2026-12-18T01:00:00.000Z');
    await writeReport(root, '_ai_hub/codex/reports/TASK-010_report.md', older);
    await writeReport(root, '_ai_hub/deepseek/reports/TASK-020_report.md', newer);
    await writeReport(root, '_ai_hub/codex/reports/notes.md', newer + 1_000); // 보고서 형식이 아니면 무시
    const brief = await buildTakeoverBrief(bodyInput(root));
    expect(brief).toContain('마지막 보고서 위치: _ai_hub/deepseek/reports/TASK-020_report.md');
    expect(brief).not.toContain('notes.md');
  });

  it('작업 정보가 일부만 있으면 있는 값을 쓰고 없는 값은 "없음"으로 적는다', async () => {
    const root = await project();
    const onlyId = await buildTakeoverBrief(bodyInput(root, { activeTaskId: 'TASK-198' }));
    expect(onlyId).toContain('## 중단된 Body 작업 이어서 수행');
    expect(onlyId).toContain('진행 중 지시서: TASK-198');
    expect(onlyId).toContain('원래 담당 보고서 경로: 없음');
    expect(onlyId).toContain('작업 요약: 없음');
    expect(onlyId).not.toContain('## 현재 배정된 작업 없음');

    const onlyReport = await buildTakeoverBrief(bodyInput(root, { originalReportPath: '_ai_hub/codex/reports/TASK-198_report.md' }));
    expect(onlyReport).toContain('진행 중 지시서: 없음');
    expect(onlyReport).toContain('원래 담당 보고서 경로: _ai_hub/codex/reports/TASK-198_report.md');
    expect(onlyReport).toContain('작업 요약: 없음');

    const onlySummary = await buildReturnBrief(bodyInput(root, { taskSummary: '요약만 전달' }));
    expect(onlySummary).toContain('진행 중 지시서: 없음');
    expect(onlySummary).toContain('작업 요약: 요약만 전달');
    expect(onlySummary).toContain('원래 담당 보고서 경로: 없음');
  });

  it('공백만 있는 값은 없는 값으로 본다', async () => {
    const root = await project();
    const brief = await buildTakeoverBrief(bodyInput(root, { activeTaskId: '   ', taskSummary: '', originalReportPath: '\n' }));
    expect(brief).toContain('## 현재 배정된 작업 없음');
  });

  it('작업이 모두 있는 정상 경로의 출력 구조는 그대로다', async () => {
    const root = await project();
    const brief = await buildTakeoverBrief(bodyInput(root, {
      activeTaskId: 'TASK-039-H1',
      originalReportPath: '_ai_hub/codex/reports/TASK-039_report.md',
      taskSummary: '중단된 작업을 안전하게 마무리합니다.',
      gitStatusShort: ' M app/src/main/failover/brief-builder.ts',
    }));
    expect(brief.startsWith([
      '# Body 권한대행 취임 브리핑',
      '원래 담당: codex · 대행 담당: deepseek',
      '역할: Body / role-1 → body-acting:role-1:deepseek',
      '포함한 최근 대화: 1턴 (요청값 10턴)',
      '',
      '## 중단된 Body 작업 이어서 수행',
      '진행 중 지시서: TASK-039-H1',
      '원래 담당 보고서 경로: _ai_hub/codex/reports/TASK-039_report.md',
      '작업 요약: 중단된 작업을 안전하게 마무리합니다.',
      '원래 담당 보고서 경로와 작업 상태를 유지하고, 완료 결과를 원래 Head에 보고합니다. 대행 AI: deepseek',
      '### git status 요약',
      ' M app/src/main/failover/brief-builder.ts',
      '',
      '## 최근 대화',
      '[사용자] 이전 작업을 마무리했어요',
      '',
      '[AI] 완료 보고서를 작성했습니다.',
    ].join('\n'))).toBe(true);
    expect(brief).not.toContain('없음');
    expect(bytes(brief)).toBeLessThanOrEqual(HANDOVER_BRIEF_MAX_BYTES);
  });

  it('작업 없는 Body도 최근 대화가 크면 상한(BRIEF_MAX_KIB) 표시와 함께 상한 이내로 자른다', async () => {
    const root = await project();
    const big = Array.from({ length: 40 }, (_, i): ChatTranscriptItem => ({
      kind: 'user', id: `u${i}`, at: AT, turnId: `t${i}`, text: `긴 요청 ${i} ${'가'.repeat(1_000)}`, origin: 'user',
    }));
    const brief = await buildTakeoverBrief(bodyInput(root, { recentItems: big, recentTurns: 30 }));
    expect(bytes(brief)).toBeLessThanOrEqual(HANDOVER_BRIEF_MAX_BYTES);
    expect(brief).toContain(`${BRIEF_MAX_KIB} KiB 상한에 따라 절삭됨`);
  });
});
