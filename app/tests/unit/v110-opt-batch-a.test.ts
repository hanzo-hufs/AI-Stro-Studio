/**
 * TASK-401 (DEC-523 · DEC-524): v1.10.0 Wave 2-A 오케스트레이션 최적화 배치 A.
 * OPT-01 KV-캐시 접두사 · OPT-02 브리핑 I/O·중복 · OPT-04 Fast-Path + 분류기 L1/L2.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PersonalPlansConfig } from '../../contracts/ipc-channels';
import type { ChatTranscriptItem } from '../../contracts/protocol-engine';
import { triageApproval } from '../../src/main/failover/approval-triage';
import {
  buildTakeoverBrief,
  formatHeadSnapshotMarkdown,
  loadHeadSnapshot,
  saveHeadSnapshot,
  type HandoverBriefInput,
  type HeadAppSnapshot,
} from '../../src/main/failover';
import { createSafetyClassifier, type SafetyClassifierRunner } from '../../src/main/failover/safety-classifier';
import { HEAD_RULES_TEXT } from '../../src/main/head-rules';
import { commandEvent } from './failover/name-splitting-table';

const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))); });

const bytes = (text: string): number => Buffer.byteLength(text, 'utf8');
const AT = '2026-12-20T00:00:00.000Z';
const WORKSPACE = 'C:\\workspace\\demo';
const ALL_PLANS: PersonalPlansConfig = {
  claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'pro_student', deepseek: 'pay-as-you-go', grok: 'pro',
};

const STATUS = [
  '# 프로젝트 작업 현황판 (STATUS)', '',
  '- **현황판 리비전:** `rev-401`',
  '- **현재 단계:** **배치 A**', '',
  '| 작업 ID | 담당 AI | 제목 | 상태 | 지시서 경로 | 보고서 경로 | 비고 |',
  '| :--- | :--- | :--- | :--- | :--- | :--- | :--- |',
  '| `TASK-401` | `grok` | 배치A | `발행됨` | `_ai_hub/grok/tasks/TASK-401.md` | `_ai_hub/grok/reports/TASK-401_report.md` | |',
  '| `TASK-400` | `claude` | 끝난일 | `검수완료` | `-` | `-` | |',
].join('\n');

async function project(over: { readonly status?: string; readonly state?: string } = {}): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aistro-opt401-'));
  dirs.push(root);
  const plan = path.join(root, '_ai_hub', '00_plan');
  await mkdir(plan, { recursive: true });
  await Promise.all([
    writeFile(path.join(plan, 'STATUS.md'), over.status ?? STATUS, 'utf8'),
    writeFile(path.join(plan, 'DECISION_LOG.md'), '| `DEC-523` | **결정** | 본문 |\n', 'utf8'),
    writeFile(path.join(plan, 'ROSTER.md'), '| H-01 | Head | gemini | Head | 지휘실 | neon |\n', 'utf8'),
    writeFile(path.join(plan, 'CONTRACTS.md'), '- **등록부 리비전:** `rev-46`\n', 'utf8'),
    writeFile(path.join(plan, 'HEAD_STATE.md'), over.state ?? '- **다음 질문 번호:** `Q-344`\n', 'utf8'),
  ]);
  return root;
}

function turns(count: number): ChatTranscriptItem[] {
  return Array.from({ length: count }, (_, i): ChatTranscriptItem => (
    { kind: 'user', id: `u${i}`, at: AT, turnId: `t${i}`, text: `질문 ${i}`, origin: 'user' }
  ));
}

function snapshot(over: Partial<HeadAppSnapshot> = {}): HeadAppSnapshot {
  return {
    updatedAt: AT,
    projectName: '합성',
    activeTasks: [{ id: 'TASK-401', ai: 'grok', status: '발행됨' }],
    recentCompleted: ['TASK-400'],
    openApprovals: 0,
    roles: [],
    ...over,
  };
}

function input(root: string, over: Partial<HandoverBriefInput> = {}): HandoverBriefInput {
  return {
    projectRoot: root, originalCli: 'agy', actingCli: 'claude',
    originalRoleKey: 'role-0', actingRoleKey: 'head-acting:claude', recentItems: turns(2),
    switchMeta: { fromCli: 'agy', toCli: 'claude', at: AT, reason: '사용자 전환' },
    appSnapshot: snapshot(),
    ...over,
  };
}

function prefixBeforeVolatile(brief: string): string {
  const at = brief.indexOf('\n## 변동 스냅샷');
  expect(at).toBeGreaterThan(0);
  return brief.slice(0, at);
}

function flow(command: string, extra: Partial<Parameters<typeof triageApproval>[0]> = {}) {
  return triageApproval({
    permissionMode: 'proactive', workspaceRoot: WORKSPACE, isHeadSession: false, cli: 'claude',
    event: commandEvent(command), ...extra,
  });
}

describe('OPT-01 KV-캐시 접두사 안정화', () => {
  it('시각·분 경과가 달라도 Head 브리핑 앞단 접두사 바이트가 100% 일치하고 말미에 변동 스냅샷이 있다', async () => {
    const root = await project();
    const first = await buildTakeoverBrief(input(root, {
      now: Date.parse('2026-12-20T00:05:00.000Z'),
      switchMeta: { fromCli: 'agy', toCli: 'claude', at: '2026-12-20T00:00:00.000Z', reason: '사용자 전환' },
    }));
    const second = await buildTakeoverBrief(input(root, {
      now: Date.parse('2026-12-20T02:00:00.000Z'),
      switchMeta: { fromCli: 'agy', toCli: 'claude', at: '2026-12-20T01:55:00.000Z', reason: '사용자 전환' },
    }));
    expect(first.startsWith(HEAD_RULES_TEXT)).toBe(true);
    expect(second.startsWith(HEAD_RULES_TEXT)).toBe(true);
    expect(bytes(prefixBeforeVolatile(first))).toBe(bytes(prefixBeforeVolatile(second)));
    expect(prefixBeforeVolatile(first)).toBe(prefixBeforeVolatile(second));
    expect(prefixBeforeVolatile(first)).not.toContain('교체 시각:');
    expect(prefixBeforeVolatile(first)).not.toContain('포함한 최근 대화:');
    expect(first).toContain('## 변동 스냅샷');
    expect(first).toContain('포함한 최근 대화: 2턴');
    expect(first).toContain('교체 시각: 2026-12-20T00:00:00.000Z');
    expect(second).toContain('교체 시각: 2026-12-20T01:55:00.000Z');
    expect(first).toMatch(/마지막 갱신 (?:5분 이내|1시간 이내|1시간 이상)/);
  });

  it('스냅샷 마크다운 제목은 갱신됨만 두고 JSON updatedAt 은 유지한다', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'aistro-opt401-snap-'));
    dirs.push(dir);
    await saveHeadSnapshot(dir, 'project-1', snapshot());
    const loaded = await loadHeadSnapshot(dir, 'project-1');
    expect(loaded?.updatedAt).toBe(AT);
    const raw = JSON.parse(await readFile(path.join(dir, 'project-1.json'), 'utf8')) as { updatedAt: string };
    expect(raw.updatedAt).toBe(AT);
    const markdown = formatHeadSnapshotMarkdown(snapshot());
    expect(markdown.startsWith('### 앱 자동 상태 스냅샷 (갱신됨)')).toBe(true);
    expect(markdown).not.toContain(AT);
  });
});

describe('OPT-02 브리핑 I/O · 활성 작업 중복 제거', () => {
  it('스냅샷이 같은 활성 ID 를 포함하면 진행 중 작업 3중 나열을 줄이고 STATUS 활성 행은 남긴다', async () => {
    const brief = await buildTakeoverBrief(input(await project()));
    expect(brief).toContain('TASK-401');
    expect(brief).toContain('### 앱 자동 상태 스냅샷 (갱신됨)');
    expect(brief).toContain('- TASK-401 · grok · 발행됨');
    expect(brief).not.toContain('진행 중 작업: TASK-401');
    expect(brief).toContain('활성 1건: TASK-401');
    expect(brief).toContain('현황판 리비전 rev-401');
    expect(brief).toContain('> - **다음 질문 번호:** `Q-344`');
  });

  it('STATUS 앞부분 메타와 활성 표 행은 256 KiB 상한에서도 유실되지 않는다', async () => {
    const pad = 'x'.repeat(300_000);
    const status = [
      '# 프로젝트 작업 현황판 (STATUS)',
      '- **현황판 리비전:** `rev-401`',
      '- **현재 단계:** **앞부분 단계**',
      '',
      '| 작업 ID | 담당 AI | 제목 | 상태 | 지시서 경로 | 보고서 경로 | 비고 |',
      '| :--- | :--- | :--- | :--- | :--- | :--- | :--- |',
      '| `TASK-401` | `grok` | 앞쪽활성 | `발행됨` | `a.md` | `b.md` | |',
      '',
      pad,
    ].join('\n');
    expect(bytes(status)).toBeGreaterThan(256 * 1024);
    const brief = await buildTakeoverBrief(input(await project({ status }), { appSnapshot: null }));
    expect(brief).toContain('TASK-401');
    expect(brief).toContain('rev-401');
    expect(brief).toContain('앞부분 단계');
    expect(brief).toContain('앞쪽활성');
  });
});

describe('OPT-04 Fast-Path · 분류기 L1/L2', () => {
  it('검증된 git log / git diff --stat / git status 는 1단계 auto 이고 파이프·위험 옵션은 아니다', () => {
    for (const command of ['git log --oneline', 'git log -n 5 --stat', 'git diff --stat', 'git diff --stat --cached', 'git status', 'git status --short', 'git --no-optional-locks status --short']) {
      expect(flow(command), command).toEqual({ route: 'auto', reasons: [] });
    }
    expect(flow('git log --oneline | sh').route).not.toBe('auto');
    expect(flow('git log --output=x').route).not.toBe('auto');
    expect(flow('git log --upload-pack=calc').route).not.toBe('auto');
    const unknown = flow('git log --some-future-readonly-flag');
    expect(unknown.route).toBe('delegate');
  });

  it('단순 로컬 git 읽기는 L1 캐시 히트(LLM 0회)이고 세션·의도가 달라도 맞는다', async () => {
    const runner = vi.fn<SafetyClassifierRunner>(async () => '{"verdict":"allow","reason":"로컬 git 읽기"}');
    const classifier = createSafetyClassifier({ getPlans: () => ALL_PLANS, runner, cacheTtlMs: 60_000 });
    const event = commandEvent('git log --some-future-readonly-flag');
    const first = await classifier.classify({
      event, reasons: ['git-unrecognized-option'], workspaceRoot: WORKSPACE,
      trustedUserPrompt: '상태 보여줘', projectId: 'p-a', sessionScope: 's-1',
    });
    expect(first).toMatchObject({ verdict: 'allow', cached: false, decidedBy: 'safety-classifier' });
    expect(runner).toHaveBeenCalledTimes(1);
    expect(classifier.cacheSize()).toBe(1);

    const second = await classifier.classify({
      event, reasons: ['git-unrecognized-option'], workspaceRoot: WORKSPACE,
      trustedUserPrompt: '다른 의도', projectId: 'p-b', sessionScope: 's-2',
    });
    expect(second.verdict).toBe('allow');
    expect(second.cached).toBe(true);
    expect(runner).toHaveBeenCalledTimes(1);

    const folded = await classifier.classify({
      event: commandEvent('git  log --some-future-readonly-flag'),
      reasons: ['git-unrecognized-option'], workspaceRoot: WORKSPACE,
      trustedUserPrompt: '세 번째', sessionScope: 's-3',
    });
    expect(folded.cached).toBe(true);
    expect(runner).toHaveBeenCalledTimes(1);
  });

  it('ambiguous-shell-script / obfuscated-command / secret-file / webTainted 는 L1 을 타지 않는다', async () => {
    const runner = vi.fn<SafetyClassifierRunner>(async () => '{"verdict":"allow","reason":"should not l1"}');
    const classifier = createSafetyClassifier({ getPlans: () => ALL_PLANS, runner });

    const ambiguous = {
      event: commandEvent('node -e "console.log(1)"'),
      reasons: ['ambiguous-shell-script'] as const,
      workspaceRoot: WORKSPACE,
    };
    const a1 = await classifier.classify({ ...ambiguous, trustedUserPrompt: 'a', sessionScope: 's-1' });
    expect(a1.verdict).toBe('allow');
    expect(a1.cached).toBe(false);
    const a2 = await classifier.classify({ ...ambiguous, trustedUserPrompt: 'b', sessionScope: 's-2' });
    expect(a2.cached).toBe(false);
    expect(runner.mock.calls.length).toBeGreaterThanOrEqual(2);

    const obfuscated = await classifier.classify({
      event: commandEvent('node scripts/local.mjs'),
      reasons: ['obfuscated-command'],
      workspaceRoot: WORKSPACE,
      sessionScope: 's-obf',
    });
    expect(obfuscated.cached).toBe(false);

    const secret = await classifier.classify({
      event: commandEvent('Get-Content .env'),
      reasons: ['secret-file'],
      workspaceRoot: WORKSPACE,
    });
    expect(secret).toMatchObject({ verdict: 'escalate', reason: 'hard-block', decidedBy: 'hard-block', cached: false });

    const tainted = await classifier.classify({
      event: commandEvent('git log --oneline'),
      reasons: ['git-unrecognized-option'],
      workspaceRoot: WORKSPACE,
      webTainted: true,
    });
    expect(tainted).toMatchObject({ verdict: 'escalate', reason: 'hard-block', decidedBy: 'hard-block', cached: false });
  });

  it('invalidateAll 은 L1 과 L2 를 동시에 비운다', async () => {
    const runner = vi.fn<SafetyClassifierRunner>(async () => '{"verdict":"allow","reason":"ok"}');
    const classifier = createSafetyClassifier({ getPlans: () => ALL_PLANS, runner });
    await classifier.classify({
      event: commandEvent('git log --some-future-readonly-flag'),
      reasons: ['git-unrecognized-option'],
      workspaceRoot: WORKSPACE,
    });
    await classifier.classify({
      event: commandEvent('node scripts/local-lint.mjs'),
      reasons: ['unverified-command'],
      workspaceRoot: WORKSPACE,
      sessionScope: 's-l2',
    });
    expect(classifier.cacheSize()).toBe(2);
    classifier.invalidateAll();
    expect(classifier.cacheSize()).toBe(0);
    const againL1 = await classifier.classify({
      event: commandEvent('git log --some-future-readonly-flag'),
      reasons: ['git-unrecognized-option'],
      workspaceRoot: WORKSPACE,
    });
    const againL2 = await classifier.classify({
      event: commandEvent('node scripts/local-lint.mjs'),
      reasons: ['unverified-command'],
      workspaceRoot: WORKSPACE,
      sessionScope: 's-l2',
    });
    expect(againL1.cached).toBe(false);
    expect(againL2.cached).toBe(false);
    expect(runner).toHaveBeenCalledTimes(4);
  });
});
