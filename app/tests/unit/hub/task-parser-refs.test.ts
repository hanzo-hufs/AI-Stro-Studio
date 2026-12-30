/**
 * TASK-198 (`DEC-289` · `Q-205:1`): 지시서 `참조 계약` 거부 가시화.
 * - REQ-1: 형식 위반 거부 시 경고 detail에 지시서 경로·필드·읽힌 값(앞 80자, 제어문자 제거)·허용 형식 예시를 담는다.
 * - REQ-2: 거부 사실을 감사 로그(`kind: 'dispatch'`, `action: 'task-rejected'`)에 남기고 반복 감시 시 중복 기록을 막는다.
 * - REQ-3: 형식을 고치면 정상 발행·경고 해소, 정식/없음/해당 없음/빈 값 통과·실제 사례 3건 거부·D1 규칙 유지 회귀.
 * 파서 판정 규칙은 기존과 같아야 한다(수용/거부 여부 회귀 단언 포함).
 */
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { HubEvent } from '../../../contracts/hub-events';
import type { ProjectSummary } from '../../../contracts/ipc-channels';
import { createHubObserver, watchHub, type HubWatchOptions } from '../../../src/main/hub-watcher';
import {
  formatTaskRejectionDetail, parseTask, parseTaskResult, previewTaskFieldValue, taskRejectionCodeFromDetail,
} from '../../../src/main/hub-watcher/task-parser';
import { createAppServices, type PushFn } from '../../../src/main/ipc/app-services';
import { createProtocolDriverFactory } from '../../../src/main/chat';
import { sanitizeAuditRecord } from '../../../src/main/ipc/audit-log';
import type { CliId } from '../../../contracts/cli-adapter';
import type { CliQuotaSnapshot } from '../../../src/main/protocol/quota-probe';

vi.mock('../../../src/main/pty/registry-path', () => ({ readRegistryPathDirs: async () => [] }));
vi.mock('../../../src/main/chat', async importOriginal => ({
  ...await importOriginal<typeof import('../../../src/main/chat')>(), createProtocolDriverFactory: vi.fn(),
}));
vi.mock('../../../src/main/hub-watcher', async importOriginal => ({
  ...await importOriginal<typeof import('../../../src/main/hub-watcher')>(), watchHub: vi.fn(),
}));
vi.mock('../../../src/main/protocol/quota-probe', async importOriginal => {
  const sample = (cli: CliId): CliQuotaSnapshot => ({
    cli, detectedAt: new Date().toISOString(), detectedPlan: null, rawPlanLabel: null,
    installed: false, loggedIn: null, fiveHour: null, weekly: null, condition: 'fresh', source: 'unavailable', error: null,
  });
  return {
    ...await importOriginal<typeof import('../../../src/main/protocol/quota-probe')>(),
    probeAllCliQuotas: async () => ({ claude: sample('claude'), codex: sample('codex'), agy: sample('agy'), copilot: sample('copilot') }),
  };
});

const TASK_ID = 'TASK-901';
const sha = createHash('sha256').update('interface Body {}\n').digest('hex');
const statusPath = '_ai_hub/00_plan/STATUS.md';
const openStatus = [
  '- **현황판 리비전:** `rev-1`',
  '| 작업 ID | 담당 AI | 상태 |',
  '| --- | --- | --- |',
  `| \`${TASK_ID}\` | \`codex\` | \`발행됨\` |`,
].join('\n');

function taskText(overrides: Partial<Record<'id' | 'size' | 'dep' | 'refs', string>> = {}): string {
  const lines = ['# 지시서: [TASK-901] 거부 가시화 시험', '', '- **작업 ID:** ' + (overrides.id ?? '`TASK-901`')];
  if (overrides.size !== undefined) lines.push('- **작업 크기:** ' + overrides.size);
  else lines.push('- **작업 크기:** `M`');
  lines.push('- **의존 등급:** ' + (overrides.dep ?? '`D0`'));
  lines.push('- **참조 계약:** ' + (overrides.refs ?? '`없음`'));
  lines.push('- **권장 모델 / 추론 수준:** `GPT-6.2 Sol + medium`', '', '## 1. 배경', '본문');
  return lines.join('\n');
}

const read = (text: string) => Buffer.from(text);

describe('REQ-1 거부 경고 문구', () => {
  it.each([
    ['C-02 2.20.0 → 2.21.0', '`C-02 2.20.0 → 2.21.0`'],
    ['C-02 읽기 전용', '`C-02 읽기 전용`'],
  ])('실제 거부 사례 %s: 경로·필드·읽힌 값·허용 형식 예시를 담는다', (label, refs) => {
    const result = parseTaskResult(taskText({ refs }), 'codex', TASK_ID);
    expect(result.task?.contractRefsValid).toBe(false);
    expect(result.rejection).toMatchObject({ code: 'contract-refs-format', field: '참조 계약', value: refs });
    const detail = formatTaskRejectionDetail('_ai_hub/codex/tasks/TASK-901.md', result.rejection!);
    expect(detail).toContain('지시서 필수 필드 또는 계약 참조를 확인할 수 없습니다.');
    expect(detail).toContain('_ai_hub/codex/tasks/TASK-901.md');
    expect(detail).toContain('문제 필드: 참조 계약');
    expect(detail).toContain(`읽힌 값: "${label}"`);
    expect(detail).toContain('허용 형식:');
    expect(detail).toContain('C-02 app/contracts/ipc-channels.ts @ 2.4.0 / SHA-256 <64자 해시>');
    expect(detail).toContain('(사유: contract-refs-format)');
    expect(parseTask(taskText({ refs }), 'codex', TASK_ID)?.contractRefsValid).toBe(false);
  });

  it('작업 ID·크기·의존 등급 누락은 해당 필드 이름을 구분해 알린다', () => {
    for (const [over, name] of [
      [{ size: '' }, '작업 크기'],
      [{ dep: '`D9`' }, '의존 등급'],
      [{ id: '`TASK-999`' }, '작업 ID'],
    ] as const) {
      const result = parseTaskResult(taskText(over), 'codex', TASK_ID);
      expect(result.task).toBeNull();
      expect(result.rejection).toMatchObject({ code: 'missing-required-field', field: name });
      const detail = formatTaskRejectionDetail('_ai_hub/codex/tasks/TASK-901.md', result.rejection!);
      expect(detail).toContain(`문제 필드: ${name}`);
      expect(detail).toContain('(사유: missing-required-field)');
      expect(detail).toContain('작업 크기 "S"·"M"·"L"');
    }
  });

  it('여러 필드가 함께 빠지면 모든 필드 이름을 나열한다', () => {
    const result = parseTaskResult(['# 지시서', '- **작업 ID:** `TASK-901`', '- **의존 등급:** `X`'].join('\n'), 'codex', TASK_ID);
    expect(result.rejection).toMatchObject({ code: 'missing-required-field', field: '작업 크기, 의존 등급' });
    const detail = formatTaskRejectionDetail('_ai_hub/codex/tasks/TASK-901.md', result.rejection!);
    expect(detail).toContain('문제 필드: 작업 크기, 의존 등급');
    expect(detail).toContain('작업 크기=(빈 값)');
  });

  it('D1에 참조 계약이 없으면 contract-refs-required, 같은 경로 중복은 contract-refs-duplicate로 구분한다', () => {
    const required = parseTaskResult(taskText({ dep: '`D1`', refs: '`없음`' }), 'codex', TASK_ID);
    expect(required.task?.contractRefsValid).toBe(false);
    expect(required.rejection).toMatchObject({ code: 'contract-refs-required', field: '참조 계약' });

    const row = '- `C-02` `app/contracts/ipc-channels.ts` @ `2.4.0` / SHA-256 `' + sha + '`';
    const duplicate = parseTaskResult(taskText({ dep: '`D1`', refs: `\n  ${row}\n  ${row}` }), 'codex', TASK_ID);
    expect(duplicate.task?.contractRefsValid).toBe(false);
    expect(duplicate.rejection).toMatchObject({ code: 'contract-refs-duplicate', field: '참조 계약' });
    expect(formatTaskRejectionDetail('_ai_hub/codex/tasks/TASK-901.md', duplicate.rejection!)).toContain('(사유: contract-refs-duplicate)');
  });

  it('읽힌 값은 제어·서식 문자를 지우고 앞 80자만 남긴다', () => {
    const long = '가'.repeat(70) + '\u0007‮' + '나'.repeat(30);
    expect(previewTaskFieldValue(long)).toBe('가'.repeat(70) + '나'.repeat(10));
    expect(previewTaskFieldValue(long)).toHaveLength(80);
    expect(previewTaskFieldValue('C-02\t읽기\r\n전용')).toBe('C-02 읽기 전용');
    const result = parseTaskResult(taskText({ refs: '`' + long + '`' }), 'codex', TASK_ID);
    const detail = formatTaskRejectionDetail('_ai_hub/codex/tasks/TASK-901.md', result.rejection!);
    expect(detail).not.toMatch(/[\u0007‮]/);
    expect(detail).toContain('가'.repeat(70) + '나'.repeat(10));
    expect(detail).not.toContain('나'.repeat(11));
  });

  it('거부 사유 코드 추출은 지시서 거부 경고에서만 동작한다', () => {
    const detail = formatTaskRejectionDetail('_ai_hub/codex/tasks/TASK-901.md', parseTaskResult(taskText({ refs: '`C-02 읽기 전용`' }), 'codex', TASK_ID).rejection!);
    expect(taskRejectionCodeFromDetail(detail)).toBe('contract-refs-format');
    expect(taskRejectionCodeFromDetail('지시서 필수 필드 또는 계약 참조를 확인할 수 없습니다.')).toBeNull();
    expect(taskRejectionCodeFromDetail('파일을 안정적으로 읽지 못했습니다.')).toBeNull();
  });
});

describe('REQ-3 정상 통과·회귀 보존', () => {
  it.each([
    ['빈 값', ''],
    ['없음', '`없음`'],
    ['해당 없음', '`해당 없음`'],
    ['없음 부연', '`없음` *(신규 모듈)*'],
    ['없음 괄호', '`없음 (읽기 전용)`'],
  ])('%s 참조 계약은 계속 통과한다', (_label, refs) => {
    const parsed = parseTask(taskText({ refs }), 'codex', TASK_ID);
    expect(parsed?.contractRefsValid).toBe(true);
    expect(parseTaskResult(taskText({ refs }), 'codex', TASK_ID).rejection).toBeNull();
  });

  it('정식 형식(D0)은 계약 참조를 읽어 통과하고, D1 계약 참조 요구 규칙도 그대로다', () => {
    const row = '- `C-02` `app/contracts/ipc-channels.ts` @ `2.4.0` / SHA-256 `' + sha + '`';
    const d0 = parseTask(taskText({ refs: `\n  ${row}` }), 'codex', TASK_ID);
    expect(d0?.contractRefsValid).toBe(true);
    expect(d0?.event.contracts).toEqual([{ id: 'C-02', path: 'app/contracts/ipc-channels.ts', version: '2.4.0', sha256: sha }]);
    const d1 = parseTask(taskText({ dep: '`D1`', refs: `\n  ${row}` }), 'codex', TASK_ID);
    expect(d1?.contractRefsValid).toBe(true);
    expect(parseTask(taskText({ dep: '`D1`', refs: '`없음`' }), 'codex', TASK_ID)?.contractRefsValid).toBe(false);
    // 해시 형식이 어긋난 행도 기존처럼 거부된다.
    expect(parseTask(taskText({ refs: `\n  ${row.replace(sha, 'abc123')}` }), 'codex', TASK_ID)?.contractRefsValid).toBe(false);
  });

  it('허브 관찰자: 거부 시 경고 detail에 사유가 담기고, 형식을 고쳐 저장하면 정상 발행되며 경고가 해소된다', async () => {
    const file = '_ai_hub/codex/tasks/TASK-901.md';
    const events: HubEvent[] = [];
    let text = taskText({ refs: '`C-02 2.20.0 → 2.21.0`' });
    const observer = createHubObserver({
      root: process.cwd(),
      read: async (filename) => read(filename.endsWith('STATUS.md') ? openStatus : text),
      onEvent: (event) => events.push(event),
    });
    try {
      await observer.refresh(statusPath);
      await observer.refresh(file);
      expect(events.filter((event) => event.type === 'task.issued')).toHaveLength(0);
      expect(events.filter((event) => event.type === 'hub.warning')).toEqual([expect.objectContaining({
        code: 'READ_FAILED', path: file,
        detail: expect.stringContaining('_ai_hub/codex/tasks/TASK-901.md · 문제 필드: 참조 계약 · 읽힌 값: "C-02 2.20.0 → 2.21.0"'),
      })]);
      await expect(observer.checkContracts(file)).resolves.toBeUndefined();

      // 형식을 고쳐 다시 저장하면 기존처럼 정상 발행되고 새 경고가 나오지 않는다.
      events.length = 0;
      text = taskText({ refs: '`없음`' });
      await observer.refresh(file);
      expect(events.filter((event) => event.type === 'hub.warning')).toHaveLength(0);
      expect(events.filter((event) => event.type === 'task.issued')).toEqual([
        expect.objectContaining({ type: 'task.issued', ai: 'codex', taskId: TASK_ID, contracts: [] }),
      ]);
      expect(observer.snapshot().tasks).toHaveLength(1);

      // 다시 잘못된 값으로 저장하면 다시 경고하고, 같은 값으로 반복 감시해도 경고는 한 번뿐이다.
      events.length = 0;
      text = taskText({ refs: '`C-02 읽기 전용`' });
      await observer.refresh(file);
      await observer.refresh(file);
      expect(events.filter((event) => event.type === 'hub.warning')).toHaveLength(1);
      expect(events.filter((event) => event.type === 'task.issued')).toHaveLength(0);
      expect(observer.snapshot().tasks).toHaveLength(0);
    } finally {
      observer.close();
    }
  });

  it('허브 관찰자: 필수 필드 누락 경고는 실제로 거부된 필드 이름을 담는다', async () => {
    const events: HubEvent[] = [];
    const observer = createHubObserver({
      root: process.cwd(),
      read: async (filename) => read(filename.endsWith('STATUS.md') ? openStatus : taskText({ size: '' })),
      onEvent: (event) => events.push(event),
    });
    try {
      await observer.refresh(statusPath);
      await observer.refresh('_ai_hub/codex/tasks/TASK-901.md');
      expect(events.filter((event) => event.type === 'hub.warning')).toEqual([expect.objectContaining({
        code: 'READ_FAILED', detail: expect.stringContaining('문제 필드: 작업 크기'),
      })]);
    } finally {
      observer.close();
    }
  });
});

describe('REQ-2 감사 로그 기록', () => {
  it('감사 정화는 task-rejected의 메타데이터(사유 코드 포함)를 통과시키고 본문 키는 버린다', () => {
    expect(sanitizeAuditRecord({
      kind: 'dispatch', at: '2026-12-18T00:00:00.000Z', action: 'task-rejected', projectId: 'p1', taskId: 'TASK-901',
      ok: false, reasons: 'contract-refs-format', detail: '지시서 본문 비밀', body: '토큰',
    })).toEqual({
      kind: 'dispatch', at: '2026-12-18T00:00:00.000Z', action: 'task-rejected', projectId: 'p1', taskId: 'TASK-901',
      ok: false, reasons: 'contract-refs-format',
    });
  });

  it('거부될 때마다 한 줄만 남기며 같은 값 반복 감시로는 늘지 않고, 값이 바뀌거나 고쳐 발행된 뒤 다시 거부되면 새로 남긴다', async () => {
    const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'aistro-task-rejected-')));
    const home = vi.spyOn(os, 'homedir').mockReturnValue(path.join(root, 'home'));
    let emit: HubWatchOptions['onEvent'] = () => undefined;
    vi.mocked(watchHub).mockImplementation(({ onEvent }) => {
      emit = onEvent;
      return { close: async () => undefined, snapshot: () => ({ archiveClosedRows: [], tasks: [] }), checkContracts: async () => undefined };
    });
    vi.mocked(createProtocolDriverFactory).mockReturnValue(() => { throw new Error('이 시험은 CLI 세션을 시작하지 않습니다.'); });
    try {
      const dirPath = path.join(root, 'project');
      await mkdir(path.join(dirPath, '_ai_hub', '00_plan'), { recursive: true });
      const project: ProjectSummary = {
        id: 'p-198', name: 'p-198', initials: 'p', dirPath, kitVersion: 'v1', orgPreset: 'A',
        plans: { claude: 'pro', codex: 'plus', gemini: 'pro' },
        roles: [{ rank: 'Head', cli: 'agy', dept: '지휘실', model: 'gemini-4-neon', effort: 'high' }],
        hasHub: true, hasGit: false, lastOpenedAt: '2026-12-18T00:00:00.000Z',
      };
      const userDataDir = path.join(root, 'profile');
      await mkdir(userDataDir);
      await writeFile(path.join(userDataDir, 'projects.json'), JSON.stringify([project]));
      const push = vi.fn<PushFn>();
      const services = await createAppServices({
        userDataDir, resourcesPath: root, push, showNotification: vi.fn(), getPreviewHost: () => null,
        pickDirectory: async () => ({ canceled: true, dirPath: null }),
        openExternalUrl: async () => undefined, openPath: async () => '', trashItem: async () => undefined,
      });
      const auditFile = path.join(userDataDir, 'audit.jsonl');
      const rejectedLines = async () => (await readFile(auditFile, 'utf8').catch(() => ''))
        .split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>)
        .filter((row) => row['kind'] === 'dispatch' && row['action'] === 'task-rejected');
      const warning = (pathKey: string, detail: string): HubEvent => ({ type: 'hub.warning', code: 'READ_FAILED', path: pathKey, detail });
      const rejectedDetail = (value: string) => formatTaskRejectionDetail('_ai_hub/codex/tasks/TASK-901.md', { code: 'contract-refs-format', field: '참조 계약', value });
      try {
        expect(await services.handlers.invoke['project:open']({ dirPath })).toMatchObject({ ok: true });
        emit(warning('_ai_hub/codex/tasks/TASK-901.md', rejectedDetail('C-02 2.20.0 → 2.21.0')));
        await vi.waitFor(async () => expect(await rejectedLines()).toHaveLength(1));
        expect(await rejectedLines()).toEqual([expect.objectContaining({
          kind: 'dispatch', action: 'task-rejected', projectId: 'p-198', taskId: 'TASK-901', ok: false, reasons: 'contract-refs-format',
        })]);
        const line = (await rejectedLines())[0]!;
        expect(Object.keys(line).sort()).toEqual(['action', 'at', 'kind', 'ok', 'projectId', 'reasons', 'taskId']);
        expect(JSON.stringify(line)).not.toContain('C-02 2.20.0'); // 읽힌 값·본문은 감사 로그에 남기지 않는다

        // 같은 값으로 반복 감시되어도 줄이 쌓이지 않는다.
        emit(warning('_ai_hub/codex/tasks/TASK-901.md', rejectedDetail('C-02 2.20.0 → 2.21.0')));
        emit(warning('_ai_hub/codex/tasks/TASK-901.md', rejectedDetail('C-02 2.20.0 → 2.21.0')));
        // 다른 필드 거부 경고(지시서 거부가 아닌 경고)는 남기지 않는다.
        emit(warning('_ai_hub/00_plan/STATUS.md', '계획 문서의 리비전을 확인할 수 없거나 변경과 리비전이 일치하지 않습니다.'));
        emit(warning('_ai_hub/codex/tasks/TASK-901.md', '파일을 안정적으로 읽지 못했습니다.'));
        await new Promise((resolve) => setTimeout(resolve, 250));
        expect(await rejectedLines()).toHaveLength(1);

        // 값이 바뀌면 새 줄을 남긴다(사유 코드도 구분).
        emit(warning('_ai_hub/codex/tasks/TASK-901.md', rejectedDetail('C-02 읽기 전용')));
        await vi.waitFor(async () => expect(await rejectedLines()).toHaveLength(2));
        expect((await rejectedLines())[1]).toMatchObject({ taskId: 'TASK-901', reasons: 'contract-refs-format' });

        const missing = formatTaskRejectionDetail('_ai_hub/codex/tasks/TASK-902.md', { code: 'missing-required-field', field: '작업 크기', value: '' });
        emit(warning('_ai_hub/codex/tasks/TASK-902.md', missing));
        await vi.waitFor(async () => expect(await rejectedLines()).toHaveLength(3));
        expect((await rejectedLines())[2]).toMatchObject({ taskId: 'TASK-902', reasons: 'missing-required-field' });

        // 고쳐서 정상 발행되면 기억을 지우므로, 뒤에 다시 거부되면 새 줄을 남긴다.
        emit({ type: 'task.issued', ai: 'codex', taskId: 'TASK-901', size: 'M', dep: 'D0', recommendedModel: null, contracts: [] });
        await new Promise((resolve) => setTimeout(resolve, 50));
        emit(warning('_ai_hub/codex/tasks/TASK-901.md', rejectedDetail('C-02 읽기 전용')));
        await vi.waitFor(async () => expect(await rejectedLines()).toHaveLength(4));
      } finally {
        await services.dispose();
      }
    } finally {
      vi.mocked(watchHub).mockReset();
      vi.mocked(createProtocolDriverFactory).mockReset();
      home.mockRestore();
      await rm(root, { recursive: true, force: true, maxRetries: 4 });
    }
  }, 15_000);
});
