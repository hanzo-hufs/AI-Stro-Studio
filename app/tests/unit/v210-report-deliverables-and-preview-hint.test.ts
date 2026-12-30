/**
 * TASK-553 (DEC-605): 보고서 시각 산출물 감지 내결함성 + Head 보고 확인 PREVIEW 힌트.
 * JudgeMent TASK-002(캐릭터 초안 9장) 보고서가 라이브러리·프리뷰에 0건으로 뜬 결함의 회귀 테스트.
 */
import { link, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os, { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HubEvent } from '../../contracts/hub-events';
import { DRIVER_CAPABILITIES, PROTOCOL_ENGINE_BY_CLI, type DriverStartRequest, type ProtocolSessionDriver, type UserInputPart } from '../../contracts/protocol-engine';
import { createProtocolDriverFactory } from '../../src/main/chat';
import { watchHub } from '../../src/main/hub-watcher';
import { detectDeliverables } from '../../src/main/hub-watcher/deliverable-detector';
import { section } from '../../src/main/hub-watcher/markdown';
import { parseReport } from '../../src/main/hub-watcher/report-parser';
import { precheckReport } from '../../src/main/hub-watcher/report-precheck';
import { createAppServices } from '../../src/main/ipc/app-services';
import { hubReplayStorage } from '../../src/main/ipc/hub-replay-cursor';
import { ChatEventBus } from '../../src/main/protocol';

vi.mock('../../src/main/pty/registry-path', () => ({ readRegistryPathDirs: async () => [] }));
vi.mock('../../src/main/chat', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../src/main/chat')>(), createProtocolDriverFactory: vi.fn(),
}));
vi.mock('../../src/main/hub-watcher', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../src/main/hub-watcher')>(), watchHub: vi.fn(),
}));
vi.mock('../../src/main/protocol/quota-probe', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../src/main/protocol/quota-probe')>(), probeAllCliQuotas: async () => ({}),
}));

const TASK = 'TASK-002';
const REPORT_DIR = `_ai_hub/gemini/reports/${TASK}`;

function report(rows: readonly string[], options: { mark?: string; overall?: string | null; marker?: string } = {}): string {
  const { mark = '§', overall = '완료', marker = TASK } = options;
  return [
    `# 결과 보고서: [${TASK}] 캐릭터 초안`,
    `- **작업 ID:** \`${TASK}\``,
    ...(overall === null ? [] : [`- **전체 결과 상태:** \`${overall}\``]),
    `## ${mark}1. 핵심 요약`, 'ok',
    `## ${mark}2. 체크리스트`,
    '| `REQ-1` | 초안 | `완료` | §4 |',
    '- `지시서 REQ 수: 1 / 보고 REQ 수: 1`',
    `## ${mark}3. 변경 파일`,
    ...rows,
    `## ${mark}4. 상세`, 'ok',
    `## ${mark}5. 검증`, 'ok',
    `## ${mark}6. 이슈`, '해당 없음',
    `<!-- REPORT-COMPLETE: ${marker} -->`,
  ].join('\n');
}

const parse = (text: string) => parseReport(text, 'gemini', TASK);

describe('TASK-553 REQ-1 §N 섹션과 §3 표 변형', () => {
  it.each(['## 3. 제목', '## §3 제목', '## §3. 제목', '## § 3. 제목', '## §3'])('%s 를 3번 섹션으로 읽는다', (heading) => {
    expect(section([heading, 'body', '## 4. 다음'], 3)).toEqual(['body']);
  });

  it.each(['## 30. 제목', '## 3.1 하위', '## §31 제목', '### 3. 하위'])('%s 는 3번 섹션이 아니다', (heading) => {
    expect(section([heading, 'body'], 3)).toEqual([]);
  });

  it('[상태 | 경로]와 [경로 | 상태] 양쪽에서 유효 경로만 뽑는다', () => {
    const parsed = parse(report([
      '| 상태 | 경로 |', '| :--- | :--- |',
      '| `생성` | `out/a.png` |',
      '| 신규 생성 | out/b.png |',
      '| `out/my draft.png` | 신규 생성 (복사) |',
      '| `out/d.png` (초안) | 추가 |',
      '| out/e.png | 복사 |',
      '| 생성 | 해당 없음 |',
      '| 생성 없음 | out/none.png |',
      '| out/deleted.png | 삭제 |',
      '| 그림 초안 | 신규 생성 |',
    ]));
    expect(parsed.event.declaredPaths).toEqual(['out/a.png', 'out/b.png', 'out/my draft.png', 'out/d.png', 'out/e.png']);
  });

  it('전체 결과 상태가 없으면 MALFORMED를 유지하면서 마커·§3 경로를 함께 노출한다', () => {
    const parsed = parse(report(['| out/a.png | 신규 생성 |'], { overall: null }));
    expect(parsed.event.state).toBe('MALFORMED');
    expect(parsed.hasExactCompleteMarker).toBe(true);
    expect(parsed.section3Paths).toEqual(['out/a.png']);
  });

  it('마커 작업 ID가 다르면 완료 마커로 인정하지 않는다', () => {
    expect(parse(report([], { marker: 'TASK-003' })).hasExactCompleteMarker).not.toBe(true);
  });
});

describe('TASK-553 REQ-1 detectDeliverables', () => {
  let folder: string;
  let root: string;
  beforeEach(async () => {
    folder = await realpath(await mkdtemp(path.join(tmpdir(), 'ai-stro-553-')));
    root = path.join(folder, 'JudgeMent');
    await mkdir(path.join(root, REPORT_DIR), { recursive: true });
  });
  afterEach(() => rm(folder, { recursive: true, force: true }));

  const names = Array.from({ length: 9 }, (_, i) => `judge_${i + 1}.jpg`);
  const writeImages = () => Promise.all(names.map((name) => writeFile(path.join(root, REPORT_DIR, name), 'data')));
  const expected = names.map((name) => `${REPORT_DIR}/${name}`);

  it('실측 재현: §제목 + 절대경로 [경로 | 상태] 표에서 9장을 상대 경로 image로 중복 없이 감지한다', async () => {
    await writeImages();
    const rows = names.map((name) => `| \`${path.join(root, REPORT_DIR, name)}\` | 신규 생성 (복사) |`);
    const events = await detectDeliverables(root, parse(report(rows)));
    expect(events.map((e) => e.path)).toEqual(expected);
    expect(events.every((e) => e.kind === 'image' && e.sourceTaskId === TASK && e.sizeBytes === 4)).toBe(true);
  });

  it.runIf(process.platform === 'win32')('보고서 하위 폴더 밖의 절대 경로도 슬래시 방향과 무관하게 상대화한다', async () => {
    await mkdir(path.join(root, 'art'));
    await writeFile(path.join(root, 'art', 'a.png'), 'data');
    await writeFile(path.join(root, 'art', 'b.png'), 'data');
    const events = await detectDeliverables(root, parse(report([
      `| \`${path.join(root, 'art', 'a.png')}\` | 신규 생성 |`,
      `| 생성 | \`${path.join(root, 'art', 'b.png').replace(/\\/g, '/')}\` |`,
    ])));
    expect(events.map((e) => e.path)).toEqual(['art/a.png', 'art/b.png']);
  });

  it.each(['완료', null])('표에 폴더만 적혀도 하위 폴더를 스캔한다(전체 결과 상태: %s)', async (overall) => {
    await writeImages();
    const events = await detectDeliverables(root, parse(report([`| ${REPORT_DIR}/ | 신규 생성 |`], { overall })));
    expect(events.map((e) => e.path)).toEqual(expected);
  });

  it('완료 마커가 없으면 하위 폴더를 스캔하지 않는다', async () => {
    await writeImages();
    expect(await detectDeliverables(root, parse(report([]).replace(/<!--.*-->/, '')))).toEqual([]);
  });

  it('하위 폴더는 직계·지원 형식 파일만 최대 24개 스캔한다', async () => {
    const dir = path.join(root, REPORT_DIR);
    await mkdir(path.join(dir, 'nested'));
    await writeFile(path.join(dir, 'nested', 'deep.png'), 'data');
    await writeFile(path.join(dir, '0.exe'), 'data');
    await Promise.all(Array.from({ length: 30 }, (_, i) => writeFile(path.join(dir, `p${i + 10}.png`), 'data')));
    const events = await detectDeliverables(root, parse(report([])));
    expect(events).toHaveLength(24);
    expect(events.every((e) => /\/p\d+\.png$/.test(e.path))).toBe(true);
  });

  it('보안 경계: 워크스페이스 바깥 절대 경로·상위 탈출은 0건이다', async () => {
    await writeFile(path.join(folder, 'outside.png'), 'data');
    await mkdir(`${root}-evil`);
    await writeFile(path.join(`${root}-evil`, 'a.png'), 'data');
    const candidates = [
      'C:\\Windows\\System32\\SecurityAndMaintenance.png',
      '../outside.png',
      path.join(folder, 'outside.png'),
      `${root}${path.sep}..${path.sep}outside.png`,
      path.join(`${root}-evil`, 'a.png'),
      '\\\\server\\share\\a.png',
    ];
    const events = await detectDeliverables(root, parse(report(candidates.map((c) => `| \`${c}\` | 신규 생성 |`))));
    expect(events).toEqual([]);
  });

  it('보안 경계: 바깥을 가리키는 정션과 하드링크는 절대 경로·하위 폴더 스캔 모두 차단한다', async () => {
    const outside = path.join(folder, 'outside');
    await mkdir(outside);
    await writeFile(path.join(outside, 'a.png'), 'data');
    await writeFile(path.join(outside, 'b.png'), 'data');
    await symlink(outside, path.join(root, 'linked'), 'junction');
    await link(path.join(outside, 'a.png'), path.join(root, REPORT_DIR, 'hard.png'));
    const rows = [`| \`${path.join(root, 'linked', 'b.png')}\` | 신규 생성 |`];
    expect(await detectDeliverables(root, parse(report(rows)))).toEqual([]);

    // 하드링크 수(nlink)와 무관하게 폴더 정션 자체가 차단되는지 본다.
    await rm(path.join(root, REPORT_DIR), { recursive: true });
    await symlink(outside, path.join(root, REPORT_DIR), 'junction');
    expect(await detectDeliverables(root, parse(report([])))).toEqual([]);
  });
});

describe('TASK-553 REQ-2 precheckReport', () => {
  const code = ['| `수정` | `app/src/foo.ts` | REQ-1 | 변경 |'];
  const plain = '[사전검증 통과 · REQ 1/1 · 6섹션]';
  const check = (rows: readonly string[], extra: { mark?: string; taskText?: string; visualDeliverables?: readonly string[] } = {}) =>
    precheckReport({ taskId: TASK, reportText: report(rows, { mark: extra.mark }), taskText: extra.taskText, visualDeliverables: extra.visualDeliverables });

  it.each(['', '§', '§ '])('"%s" 제목 보고서의 6섹션을 인식하고 코드 전용 요약은 그대로다', (mark) => {
    const result = check(code, { mark });
    expect(result.sectionsFound).toBe(6);
    expect(result.summaryLine).toBe(plain);
    expect(check(code, { mark, visualDeliverables: [] }).summaryLine).toBe(plain);
  });

  it('하위 번호 제목(## 2.1)은 섹션으로 세지 않는다', () => {
    const reportText = report(code).replace('## §2. 체크리스트', '## 2.1 하위');
    expect(precheckReport({ taskId: TASK, reportText }).sectionsFound).toBe(5);
  });

  it('시각 산출물이 전달되면 기존 요약 뒤 별도 1줄로 최대 3개 경로와 PREVIEW 힌트를 붙인다', () => {
    const paths = Array.from({ length: 9 }, (_, i) => `${REPORT_DIR}/judge_${i + 1}.jpg`);
    const lines = check(code, { visualDeliverables: paths }).summaryLine.split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe(plain);
    expect(lines[1]).toContain('시각 초안 9건');
    expect(lines[1]).toContain('<!-- PREVIEW: 상대경로 -->');
    expect(lines[1]).toContain(`${paths[2]} 외 6건`);
    expect(lines[1]).not.toContain(paths[3]);
  });

  it('목록이 전달되지 않으면 §3의 시각 파일로 대신 감지하되 삭제·바깥 경로는 뺀다', () => {
    const { summaryLine } = check([
      '| `out/my draft.png` | 신규 생성 (복사) |', '| 삭제 | out/old.png |', '| 생성 | ../x.png |', ...code,
    ]);
    expect(summaryLine).toContain('시각 초안 1건: out/my draft.png —');
  });

  it('[경로 | 상태] 행도 허용 경로 검사에 포함한다', () => {
    const taskText = '### 생성·수정 허용\n- `app/src/foo.ts`\n';
    expect(check(['| `app/src/foo.ts` | 신규 생성 |'], { taskText }).issues).toEqual([]);
    expect(check(['| `app/src/bad.ts` | 신규 생성 |'], { taskText }).issues).toEqual(['허용 외 경로 1건(app/src/bad.ts)']);
  });
});

describe('TASK-553 REQ-2 app-services 배선', () => {
  it('보고서 직후 도착한 산출물 이벤트까지 반영해 Head 메시지에 힌트를 붙인다(COMPLETE·MALFORMED·코드 전용)', async () => {
    const root = await realpath(await mkdtemp(path.join(tmpdir(), 'ai-stro-553-app-')));
    const home = vi.spyOn(os, 'homedir').mockReturnValue(path.join(root, 'home'));
    let emit!: (event: HubEvent) => void;
    vi.mocked(watchHub).mockImplementation(({ onEvent }) => {
      emit = onEvent;
      return { close: async () => undefined, snapshot: () => ({ archiveClosedRows: [], tasks: [] }), checkContracts: async () => undefined };
    });
    const engine = PROTOCOL_ENGINE_BY_CLI.codex;
    const listeners = new Set<Parameters<ProtocolSessionDriver['onEvent']>[0]>();
    let bus: ChatEventBus;
    let turn = 0;
    const sent: string[] = [];
    vi.mocked(createProtocolDriverFactory).mockReturnValue(() => ({
      cli: 'codex', engine, capabilities: DRIVER_CAPABILITIES[engine], supportedVersions: '*',
      launchSpec(): never { throw new Error('테스트는 CLI 프로세스를 시작하지 않습니다.'); },
      async start(request: DriverStartRequest) {
        bus = new ChatEventBus({ sessionId: request.sessionId });
        bus.on((event) => { for (const listener of listeners) listener(event); });
        const result = { providerSessionId: '00000000-0000-4000-8000-000000000001', resumed: false, model: 'demo', effort: null };
        bus.emit({ type: 'session.bound', ...result, cli: 'codex', engine, cliVersion: null, permissionMode: request.permissionMode });
        return result;
      },
      onEvent(listener: Parameters<ProtocolSessionDriver['onEvent']>[0]) {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
      loadHistory: async () => [],
      async sendTurn(parts: readonly UserInputPart[]) {
        sent.push(parts.map((part) => (part.type === 'text' ? part.text : '')).join(''));
        const turnId = `turn-${turn += 1}`;
        bus.emit({ type: 'turn.started', turnId, origin: 'chain' });
        bus.emit({ type: 'turn.completed', turnId, stopReason: 'end_turn', usage: null });
        return { accepted: true, turnId } as const;
      },
      interrupt: async () => undefined, decideApproval: async () => true, setModel: async () => true,
      setPermissionMode: async () => true, close: async () => undefined,
    } satisfies ProtocolSessionDriver));

    const dirPath = path.join(root, 'project');
    const reports = path.join(dirPath, '_ai_hub', 'gemini', 'reports');
    await mkdir(reports, { recursive: true });
    const userDataDir = path.join(root, 'profile');
    await mkdir(userDataDir);
    await writeFile(path.join(userDataDir, 'projects.json'), JSON.stringify([{
      id: 'p1', name: 'p1', initials: 'P', dirPath, kitVersion: 'v1', orgPreset: 'A',
      plans: { claude: 'pro', codex: 'plus', gemini: 'pro' },
      roles: [{ rank: 'Head', cli: 'codex', dept: '기획', model: 'demo', effort: 'high' }],
      hasHub: true, hasGit: false, lastOpenedAt: '2026-12-14T00:00:00.000Z',
    }]));
    // 이전 실행 기록이 있어야 시작 스캔 중 도착한 보고서를 재생한다(첫 보고서=재생, 이후=실시간 경로).
    await hubReplayStorage(userDataDir, 'p1').write(1);
    const services = await createAppServices({ userDataDir, resourcesPath: root, push: () => undefined,
      pickDirectory: async () => ({ canceled: true, dirPath: null }), openExternalUrl: async () => undefined,
      openPath: async () => '', trashItem: async () => undefined });
    try {
      const invoke = services.handlers.invoke;
      expect(await invoke['project:open']({ dirPath })).toMatchObject({ ok: true });
      expect(await invoke['chat:open']({ projectId: 'p1', roleKey: 'role-0', cli: 'codex', role: 'Head', selection: null, resumeMode: 'auto', start: true }))
        .toMatchObject({ state: 'IDLE_PROMPT' });
      const deliver = async (taskId: string, state: 'COMPLETE' | 'MALFORMED', images: number) => {
        await writeFile(path.join(reports, `${taskId}_report.md`), report([], { marker: taskId }).replaceAll(TASK, taskId));
        emit({ type: 'report.state', ai: 'gemini', taskId, state, ...(state === 'COMPLETE' ? { overall: '완료' as const } : {}) });
        for (let i = 1; i <= images; i += 1) {
          emit({ type: 'deliverable.detected', kind: 'image', path: `art/${taskId}_${i}.png`, sizeBytes: 4, sourceTaskId: taskId,
            origin: 'report-section3', detectedAt: '2026-12-24T00:00:00.000Z' });
        }
        return vi.waitFor(() => {
          const text = sent.find((item) => item.includes(`${taskId} 보고 확인해`));
          expect(text).toBeDefined();
          return text!;
        }, { timeout: 15_000 });
      };
      const complete = await deliver('TASK-011', 'COMPLETE', 9);
      expect(complete).toContain('6섹션]\n[시각 초안 9건: art/TASK-011_1.png, art/TASK-011_2.png, art/TASK-011_3.png 외 6건 —');
      const malformed = await deliver('TASK-012', 'MALFORMED', 1);
      expect(malformed).toContain('[시각 초안 1건: art/TASK-012_1.png —');
      expect(malformed).not.toContain('사전검증');
      const codeOnly = await deliver('TASK-013', 'COMPLETE', 0);
      expect(codeOnly).toMatch(/\[사전검증 통과 · REQ 1\/1 · 6섹션\]$/);
    } finally {
      await services.dispose();
      home.mockRestore();
      await rm(root, { recursive: true, force: true });
    }
  }, 40_000);
});
