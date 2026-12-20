/**
 * TASK-069 REQ-2/4 (DEC-80): 대행 Head 브리핑 맨 앞에 Head 고정 규칙 원문을 그대로 주입한다.
 * 기존 브리핑 동작(마스킹·24 KiB 상한·Body 브리핑)은 `core.test.ts`가 계속 검사한다.
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ChatTranscriptItem } from '../../../contracts/protocol-engine';
import { BRIEF_MAX_KIB, buildReturnBrief, buildTakeoverBrief, HANDOVER_BRIEF_MAX_BYTES, type HandoverBriefInput } from '../../../src/main/failover';
import { HEAD_RULES_MISMATCH_WARNING, HEAD_RULES_TEXT } from '../../../src/main/head-rules';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function project(opts: { readonly projectRules?: string; readonly status?: string } = {}): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aistro-headrules-'));
  dirs.push(root);
  const plan = path.join(root, '_ai_hub', '00_plan');
  await mkdir(plan, { recursive: true });
  await Promise.all([
    writeFile(path.join(plan, 'STATUS.md'), opts.status ?? '현재 단계: 진행 중', 'utf8'),
    writeFile(path.join(plan, 'DECISION_LOG.md'), '| DEC-80 | 고정 규칙 |', 'utf8'),
    writeFile(path.join(plan, 'ROSTER.md'), 'Head: Gemini', 'utf8'),
    writeFile(path.join(plan, 'CONTRACTS.md'), '등록부 리비전: rev-1', 'utf8'),
    ...(opts.projectRules === undefined ? [] : [writeFile(path.join(plan, 'HEAD_RULES.md'), opts.projectRules, 'utf8')]),
  ]);
  return root;
}

function turns(count: number, text: (i: number) => string): ChatTranscriptItem[] {
  return Array.from({ length: count }, (_, i) => ({
    kind: 'user' as const, id: `u${i}`, at: '2026-12-15T08:00:00.000Z', turnId: `t${i}`, text: text(i), origin: 'user' as const,
  }));
}

function input(root: string, over: Partial<HandoverBriefInput> = {}): HandoverBriefInput {
  return {
    projectRoot: root, originalCli: 'agy', actingCli: 'claude', originalRoleKey: 'role-0', actingRoleKey: 'head-acting:claude',
    recentItems: turns(2, (i) => `대화 ${i}`), ...over,
  };
}

describe('Head 취임·복귀 브리핑의 고정 규칙 주입', () => {
  it('Head 브리핑은 고정 규칙 원문으로 시작하고 그 아래에 기존 브리핑이 이어진다', async () => {
    const root = await project();
    for (const brief of [await buildTakeoverBrief(input(root)), await buildReturnBrief(input(root))]) {
      expect(brief.startsWith(HEAD_RULES_TEXT)).toBe(true);
      expect(brief.slice(HEAD_RULES_TEXT.length)).toContain('# Head 권한대행');
      expect(brief).toContain('## 프로젝트 운영 정보');
    }
  });

  it('Body 브리핑에는 Head 규칙을 넣지 않는다(Body는 단일 보고 체계)', async () => {
    const root = await project();
    const brief = await buildTakeoverBrief(input(root, {
      scope: 'Body', originalRoleKey: 'role-1', actingRoleKey: 'body-acting:role-1:claude',
      activeTaskId: 'TASK-001', originalReportPath: '_ai_hub/codex/reports/TASK-001_report.md', taskSummary: '요약', gitStatusShort: ' M a.ts',
    }));
    expect(brief).not.toContain('HEAD_RULES');
    expect(brief.startsWith('# Body 권한대행')).toBe(true);
  });

  it('매우 긴 대화·큰 운영 문서에서도 규칙 블록은 온전하고 총 크기는 상한(BRIEF_MAX_KIB)을 넘지 않는다', async () => {
    const root = await project({ status: `상태 ${'가'.repeat(40_000)}` });
    const brief = await buildTakeoverBrief(input(root, { recentItems: turns(40, (i) => `긴 대화 ${i} ${'나'.repeat(20_000)}`), recentTurns: 30 }));
    expect(Buffer.byteLength(brief, 'utf8')).toBeLessThanOrEqual(HANDOVER_BRIEF_MAX_BYTES);
    expect(brief.startsWith(HEAD_RULES_TEXT)).toBe(true);
    expect(brief).toContain(`${BRIEF_MAX_KIB} KiB 상한에 따라 절삭됨`);
    // 규칙 뒤의 브리핑 머리말은 남는다(대화·프로젝트 정보에서만 줄인다).
    expect(brief.slice(HEAD_RULES_TEXT.length)).toContain('# Head 권한대행 취임 브리핑');
  });

  it('불일치 경고가 붙어도 상한에서 규칙 블록과 경고 한 줄은 잘리지 않는다', async () => {
    const root = await project({ projectRules: '바뀐 규칙\n', status: `상태 ${'가'.repeat(40_000)}` });
    const brief = await buildTakeoverBrief(input(root, { recentItems: turns(30, (i) => `긴 대화 ${i} ${'나'.repeat(20_000)}`) }));
    expect(Buffer.byteLength(brief, 'utf8')).toBeLessThanOrEqual(HANDOVER_BRIEF_MAX_BYTES);
    expect(brief.startsWith(`${HEAD_RULES_TEXT}\n${HEAD_RULES_MISMATCH_WARNING}\n`)).toBe(true);
  });

  it('대화의 비밀값은 마스킹돼도 규칙 블록 원문은 바뀌지 않는다', async () => {
    const root = await project();
    const brief = await buildTakeoverBrief(input(root, {
      recentItems: turns(2, (i) => `키 sk-abcdefghijklmnop${i} 와 password=hunter2 그리고 dev@example.com`),
    }));
    expect(brief).toContain('[비밀값 마스킹]');
    expect(brief).not.toContain('sk-abcdefghijklmnop');
    expect(brief.startsWith(HEAD_RULES_TEXT)).toBe(true);
    expect(brief.indexOf('[비밀값 마스킹]')).toBeGreaterThan(HEAD_RULES_TEXT.length);
  });

  it('프로젝트 HEAD_RULES.md가 고정본과 같으면(CRLF 포함) 경고가 없다', async () => {
    for (const content of [HEAD_RULES_TEXT, HEAD_RULES_TEXT.replace(/\n/g, '\r\n')]) {
      const brief = await buildTakeoverBrief(input(await project({ projectRules: content })));
      expect(brief).not.toContain(HEAD_RULES_MISMATCH_WARNING);
      expect(brief.startsWith(`${HEAD_RULES_TEXT}\n# Head`)).toBe(true);
    }
  });

  it('프로젝트 HEAD_RULES.md가 고정본과 다르면 규칙 블록 바로 아래에 경고 한 줄을 더한다', async () => {
    const tampered = HEAD_RULES_TEXT.replace('45% 이상', '46% 이상');
    const brief = await buildTakeoverBrief(input(await project({ projectRules: tampered })));
    expect(brief.startsWith(`${HEAD_RULES_TEXT}\n${HEAD_RULES_MISMATCH_WARNING}\n`)).toBe(true);
    expect(brief.split(HEAD_RULES_MISMATCH_WARNING)).toHaveLength(2);
    // 프로젝트 쪽 변조 내용은 브리핑에 옮기지 않는다(고정본만 따른다).
    expect(brief).not.toContain('46% 이상');
  });

  it('프로젝트에 HEAD_RULES.md가 없으면(이전 프로젝트) 고정본만 넣고 경고하지 않는다', async () => {
    const brief = await buildTakeoverBrief(input(await project()));
    expect(brief).not.toContain(HEAD_RULES_MISMATCH_WARNING);
    expect(brief.startsWith(HEAD_RULES_TEXT)).toBe(true);
  });

  it('프로젝트의 HEAD_RULES.md가 있는데 읽을 수 없으면(폴더로 바뀜 등) 고정본과 같다고 볼 수 없어 경고한다', async () => {
    const root = await project();
    await mkdir(path.join(root, '_ai_hub', '00_plan', 'HEAD_RULES.md'));
    const brief = await buildTakeoverBrief(input(root));
    expect(brief.startsWith(`${HEAD_RULES_TEXT}\n${HEAD_RULES_MISMATCH_WARNING}\n`)).toBe(true);
  });

  it('호출자가 프로젝트 규칙 내용을 직접 넘기면(headRulesContent) 파일을 읽지 않고 그 내용을 대조한다', async () => {
    const root = await project({ projectRules: HEAD_RULES_TEXT });
    const differs = await buildTakeoverBrief(input(root, { headRulesContent: '다른 내용' }));
    expect(differs.startsWith(`${HEAD_RULES_TEXT}\n${HEAD_RULES_MISMATCH_WARNING}\n`)).toBe(true);
    const same = await buildTakeoverBrief(input(root, { headRulesContent: HEAD_RULES_TEXT }));
    expect(same).not.toContain(HEAD_RULES_MISMATCH_WARNING);
  });
});
