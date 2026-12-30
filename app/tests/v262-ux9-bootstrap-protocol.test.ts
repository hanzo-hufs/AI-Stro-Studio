/**
 * TASK-711 (UX-9): 신규 프로젝트 생성 키트 · Set-UP 인계 · 전 Head 역할 주입 · 위임 가드 · 허브 워처 · 선택 카드 가드.
 * 실제 AI CLI와 외부 네트워크는 쓰지 않는다.
 */
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CLI_IDS, type CliId } from '../contracts/cli-adapter';
import type { ProjectCreateRequest, ProjectRoleSpec } from '../contracts/ipc-channels';
import {
  DRIVER_CAPABILITIES, PROTOCOL_ENGINE_BY_CLI, type NormalizedChatEvent, type ProtocolSessionDriver,
} from '../contracts/protocol-engine';
import type { HubEvent } from '../contracts/hub-events';
import { ChatService, type FailoverRestoreInfo } from '../src/main/chat/chat-service';
import { createProtocolDriverFactory, type TurnPreamble } from '../src/main/chat/driver-factory';
import { ChatStore } from '../src/main/chat-store';
import { HEAD_RULES_SHA256, HEAD_RULES_TEXT } from '../src/main/head-rules';
import { createHubObserver } from '../src/main/hub-watcher';
import { parseStatus } from '../src/main/hub-watcher/plan-parser';
import { precheckReport } from '../src/main/hub-watcher/report-precheck';
import { CHOICE_REMINDER_TEXT, needsChoiceMarker } from '../src/main/ipc/choice-marker-guard';
import { createProjectService } from '../src/main/projects/registry';
import { readProjectRules, writeProjectRules } from '../src/main/projects/rules';
import { ChatEventBus } from '../src/main/protocol';
import { CodexAppServerDriver } from '../src/main/protocol/drivers/codex-app-server';
import { buildHeadRoleFramingPrompt, buildShellSafeActingHeadPrompt, headDelegationDenial } from '../src/main/protocol/drivers/head-delegation-guard';
import { choiceQuestionId } from '../src/main/remote-approval/unified-confirm';
import { createSetupSession } from '../src/main/setup-session';
import { syncProjectRosterDocuments } from '../src/main/setup-session/apply';
import { initialAutoloadDocuments, initialDocuments, initialRootDocuments, initialTemplateDocuments } from '../src/main/setup/project-documents';
import { createFakeSpawn, FakeChild } from './unit/protocol/core/fake-child';

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'aistro-ux9-'));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

const head = (cli: CliId): ProjectRoleSpec => ({ rank: 'Head', dept: '지휘실', cli, model: 'test', effort: 'high' });
const body = (cli: CliId, dept = '구현팀'): ProjectRoleSpec => ({ rank: 'Body', dept, cli, model: 'test', effort: 'medium' });
const plans = { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'pro', deepseek: 'pay-as-you-go', grok: 'disabled' } as const;
const project = (roles: readonly ProjectRoleSpec[], over: Partial<ProjectCreateRequest> = {}): ProjectCreateRequest => ({
  mode: 'new', name: 'Studio', dirPath: process.cwd(), initGit: false, kitVersion: 'v1.0', plans, orgPreset: 'D', topic: '일정 대시보드', roles, ...over,
});

describe('REQ-1 신규 프로젝트 생성 키트', () => {
  const request = project([head('claude'), body('codex'), body('copilot', '문서팀'), body('grok', '조사팀')]);
  const hub = initialDocuments(request);
  const root = initialRootDocuments(request);
  const autoload = initialAutoloadDocuments(request);
  const templates = initialTemplateDocuments();

  it('이 저장소 전용 결정 번호가 없고 HEAD_RULES 정본은 그대로다', () => {
    expect(createHash('sha256').update(hub['HEAD_RULES.md']).digest('hex')).toBe(HEAD_RULES_SHA256);
    expect(hub['HEAD_RULES.md']).toBe(HEAD_RULES_TEXT);
    const { 'HEAD_RULES.md': _pinned, ...rest } = hub;
    for (const [name, text] of Object.entries({ ...rest, ...root, ...autoload, ...templates })) expect(text, name).not.toMatch(/DEC-\d+/);
  });

  it('플레이북에 P5 절과 질문 수명주기, 정본 핵심 조항이 있다', () => {
    const playbook = hub['HEAD_PLAYBOOK.md'];
    expect(playbook).toContain('\n## P5. 사용자 결정 카드\n');
    for (const part of ['재사용하지 않는다', '최대 2개', '메시지당 1개', '최대 6개', '의도 카드', '확인 강도 3단계', '인계 대조', '검수 6대 기준', '정체 판단', '예상 비용', '2파일 이하이면서 20줄 이하']) {
      expect(playbook).toContain(part);
    }
  });

  it('현황판은 통일 상태 어휘와 예시 행을 주되 실제 작업으로 읽히지 않는다', () => {
    const status = hub['STATUS.md'];
    for (const state of ['발행됨', '보고수신', '보완필요', '검수완료', '취소됨', '대체됨']) expect(status).toContain('`' + state + '`');
    expect(status).toMatch(/^\| \(예시\) TASK-XXX \|.*\| 발행됨 \|/m);
    const board = parseStatus(status);
    expect(board).toMatchObject({ rev: 1, rows: [] });
    expect(board.dropped ?? []).toEqual([]);
    // 예시 행과 같은 칸 수로 쓴 실제 행은 읽힌다.
    const real = status.split('\n').find((line) => line.startsWith('| (예시)'))!.replaceAll('TASK-XXX', 'TASK-001').replace('(예시) ', '');
    expect(parseStatus(status + real + '\n').rows).toMatchObject([{ id: 'TASK-001', state: '발행됨' }]);
    expect(hub['DECISION_LOG.md']).toContain('| 결정 ID | 내용 | 근거 |\n| :--- | :--- | :--- |');
  });

  it('템플릿은 정본 머리글과 §6 굵은 키를 쓴다', () => {
    for (const key of ['발행일', '우선순위']) expect(templates['task_template.md']).toContain(`- **${key}:**`);
    for (const key of ['참조 지시서 버전', '수행 완료 시각', '원본 지시서 경로', '모호성 질문', '계약 변경', '범위 외 수정']) {
      expect(templates['report_template.md']).toContain(`- **${key}:**`);
    }
  });

  it('START.md는 PLAN.md가 있으면 인터뷰를 되풀이하지 않게 하고 프리셋 D를 설명한다', () => {
    expect(root['START.md']).toMatch(/PLAN\.md.*되풀이하지 않습니다.*3줄로 요약.*첫 작업을 제안/);
    expect(root['START.md']).toContain('**조직도 프리셋:** D (Set-UP 자동 편성)');
    expect(hub['ROSTER.md']).toContain('프리셋 `D`(Set-UP 자동 편성)');
  });

  it('Copilot·Grok 자동 로드 안내는 자기 지침으로 연결하고 AGENTS.md는 AI 중립이다', () => {
    expect(Object.keys(autoload)).toEqual(['.github/copilot-instructions.md', '.grok/rules/aistro.md']);
    expect(autoload['.github/copilot-instructions.md']).toMatch(/`COPILOT\.md`, `START\.md`/);
    expect(autoload['.github/copilot-instructions.md']).toContain('_ai_hub/copilot/tasks/');
    expect(autoload['.grok/rules/aistro.md']).toMatch(/`GROK\.md`, `START\.md`/);
    const agents = root['AGENTS.md'];
    expect(agents).toContain('자기 전용 지침의 역할·규칙을 최우선');
    for (const guide of ['CLAUDE.md', 'GPT.md', 'GEMINI.md', 'COPILOT.md', 'DEEPSEEK.md', 'GROK.md']) expect(agents).toContain('`' + guide + '`');
    expect(agents).toContain('## 3. Codex 요약');
  });

  it('DeepSeek·Grok은 기본 Body이고 권한대행 때만 Head 규칙을 임시로 적용한다', () => {
    for (const name of ['DEEPSEEK.md', 'GROK.md'] as const) {
      expect(root[name]).toMatch(/기본은 실무\(Body\).*권한대행으로 호출된 동안에만.*HEAD_RULES\.md.*HEAD_PLAYBOOK\.md.*임시로 적용/);
    }
  });

  it('Body 지침은 착수부터 자가검증까지의 규율을 담고 Head 단독 지침에는 넣지 않는다', () => {
    const rules = ['대기와 착수', '완료 보고서 보호', '재개 전 재확인', '금지 명령', 'git --no-optional-locks status --short', '저장 후 자가검증'];
    for (const rule of rules) {
      expect(root['GPT.md']).toContain(rule);
      expect(root['CLAUDE.md']).not.toContain(rule);
    }
  });
});

describe('REQ-1 편성 변경 동기화와 Set-UP 인계', () => {
  it('프로젝트를 만들면 자동 로드 안내까지 쓰고, 이미 있는 사용자 파일은 보존한다', async () => {
    const dir = await tempDir();
    const registry = createProjectService({ registryPath: path.join(dir, 'projects.json') });
    const dirPath = path.join(dir, 'studio');
    await mkdir(path.join(dirPath, '.github'), { recursive: true });
    await writeFile(path.join(dirPath, '.github', 'copilot-instructions.md'), '내 규칙\n');
    await writeFile(path.join(dirPath, '.grok'), '폴더가 아닌 사용자 파일');
    const created = await registry.create(project([head('claude'), body('codex')], { dirPath }));
    expect(created, JSON.stringify(created)).toMatchObject({ ok: true });
    expect(await readFile(path.join(dirPath, '.github', 'copilot-instructions.md'), 'utf8')).toBe('내 규칙\n');
    expect(await readFile(path.join(dirPath, '.grok'), 'utf8')).toBe('폴더가 아닌 사용자 파일');

    const fresh = path.join(dir, 'fresh');
    expect(await registry.create(project([head('claude'), body('codex')], { dirPath: fresh }))).toMatchObject({ ok: true });
    expect(await readFile(path.join(fresh, '.github', 'copilot-instructions.md'), 'utf8')).toContain('COPILOT.md');
    expect(await readFile(path.join(fresh, '.grok', 'rules', 'aistro.md'), 'utf8')).toContain('GROK.md');
  });

  it('Set-UP에서 역할을 저장하면 첫 킥오프 대상이 되고, 이후 역할 변경은 값을 바꾸지 않는다', async () => {
    const dir = await tempDir();
    const registry = createProjectService({ registryPath: path.join(dir, 'projects.json') });
    const created = await registry.create(project([], { dirPath: path.join(dir, 'studio') }));
    const id = created.project!.id;
    expect(await registry.find(id)).not.toHaveProperty('kickoffEligible');
    expect(await registry.updateRoles(id, [head('claude'), body('codex')])).toMatchObject({ ok: true });
    expect(await registry.find(id)).toMatchObject({ kickoffEligible: true, setupPending: false });

    const openDir = path.join(dir, 'opened');
    await mkdir(path.join(openDir, '_ai_hub', '00_plan'), { recursive: true });
    await writeFile(path.join(openDir, '_ai_hub', '00_plan', 'ROSTER.md'), initialDocuments(project([head('claude')]))['ROSTER.md']);
    const opened = await registry.create(project([head('claude')], { mode: 'open', dirPath: openDir }));
    expect(await registry.updateRoles(opened.project!.id, [head('codex')])).toMatchObject({ ok: true });
    expect(await registry.find(opened.project!.id)).not.toHaveProperty('kickoffEligible');
  });

  it('편성이 바뀌면 지침의 역할 블록만 바꾸고 사용자가 쓴 글과 줄바꿈은 그대로 둔다', async () => {
    const dir = await tempDir();
    const before = project([head('claude'), body('codex')], { dirPath: dir });
    await mkdir(path.join(dir, '_ai_hub', '00_plan'), { recursive: true });
    for (const [name, text] of Object.entries({ ...initialRootDocuments(before), ...initialAutoloadDocuments(before) })) {
      await mkdir(path.dirname(path.join(dir, name)), { recursive: true });
      await writeFile(path.join(dir, name), text + '\n내가 덧붙인 규칙\n');
    }
    await writeFile(path.join(dir, 'GPT.md'), (await readFile(path.join(dir, 'GPT.md'), 'utf8')).replaceAll('\n', '\r\n'));
    await writeFile(path.join(dir, 'COPILOT.md'), '사용자가 직접 쓴 지침\n');
    await writeFile(path.join(dir, 'GROK.md'), Buffer.from([0xb0, 0xa1, 0xff]));

    const after = project([head('codex'), body('claude', '검증팀')], { dirPath: dir });
    const written = await syncProjectRosterDocuments(after);
    expect(written).toEqual(expect.arrayContaining(['_ai_hub/00_plan/ROSTER.md', 'START.md', 'CLAUDE.md', 'GPT.md', 'AGENTS.md', '.github/copilot-instructions.md']));
    const claude = await readFile(path.join(dir, 'CLAUDE.md'), 'utf8');
    expect(claude).toContain('| [ Studio : Claude / Body ] | Body | 검증팀 |');
    expect(claude).not.toContain('Head 작업 분배');
    expect(claude).toContain('내가 덧붙인 규칙');
    const gpt = await readFile(path.join(dir, 'GPT.md'), 'utf8');
    expect(gpt).toContain('Head 작업 분배');
    expect(gpt.replaceAll('\r\n', '')).not.toContain('\n');
    expect(await readFile(path.join(dir, 'COPILOT.md'), 'utf8')).toBe('사용자가 직접 쓴 지침\n');
    expect(await readFile(path.join(dir, 'GROK.md'))).toEqual(Buffer.from([0xb0, 0xa1, 0xff]));
    expect(await syncProjectRosterDocuments(after)).toEqual([]);
  });

  it('Set-UP은 앱 버전을 키트 버전으로 적고, 건너뛴 지침 목록을 결과에 남긴다', async () => {
    const dir = await tempDir();
    await writeFile(path.join(dir, 'CLAUDE.md'), '기존 지침\n');
    const session = createSetupSession({ projectName: 'Studio', plans, topic: '팀 사용자가 쓰는 웹 대시보드. 로그인과 알림이 핵심 기능. 네이티브 앱은 제외.' });
    expect(session.confirmPlan().ok).toBe(true);
    expect(session.acknowledgeNotice().ok).toBe(true);
    const result = await session.runApply({ dirPath: dir, isStopped: () => false, createSessions: () => undefined, transcript: '' });
    expect(result.state.phase).toBe('completed');
    expect(result.skippedRootFiles).toEqual(['CLAUDE.md']);
    expect(result.skippedExisting).toContain('CLAUDE.md');
    expect(await readFile(path.join(dir, 'CLAUDE.md'), 'utf8')).toBe('기존 지침\n');
    const { version } = JSON.parse(await readFile(path.join(__dirname, '..', 'package.json'), 'utf8')) as { version: string };
    expect(await readFile(path.join(dir, 'START.md'), 'utf8')).toContain('**적용 키트 버전:** v' + version);
    expect(result.written).toEqual(expect.arrayContaining(['.github/copilot-instructions.md', '.grok/rules/aistro.md']));
    for (const name of result.written.filter((file) => !file.endsWith('HEAD_RULES.md'))) {
      expect(await readFile(path.join(dir, name), 'utf8'), name).not.toMatch(/DEC-\d+/);
    }
  });
});

describe('REQ-1 공통 규칙 읽기·쓰기', () => {
  it('없는 파일과 읽지 못한 파일을 구분하고, 읽지 못한 파일은 덮어쓰지 않는다', async () => {
    const dir = await tempDir();
    await writeFile(path.join(dir, 'START.md'), '# 시작\n');
    await writeFile(path.join(dir, 'AGENTS.md'), '# 공통\n');
    await writeFile(path.join(dir, 'COPILOT.md'), Buffer.from([0xb0, 0xa1, 0xff]));
    const broken = Buffer.from([0xc7, 0xd1, 0xff]);
    await writeFile(path.join(dir, 'CLAUDE.md'), broken);
    const rules = await readProjectRules(dir);
    expect(rules.unreadable).toEqual(['CLAUDE.md', 'COPILOT.md']);
    expect(rules.missing).toEqual(['GEMINI.md', 'GPT.md', 'DEEPSEEK.md', 'GROK.md']);
    expect(rules.files['CLAUDE.md']).toBeNull();

    await expect(writeProjectRules(dir, { projectId: 'p', mode: 'single', fileName: 'CLAUDE.md', content: '새 내용' })).rejects.toThrow('읽지 못한');
    expect(await readFile(path.join(dir, 'CLAUDE.md'))).toEqual(broken);

    // 원인이 풀리면 다시 연 뒤 저장할 수 있다.
    await writeFile(path.join(dir, 'CLAUDE.md'), '# 복구\n');
    await expect(writeProjectRules(dir, { projectId: 'p', mode: 'single', fileName: 'CLAUDE.md', content: '새 내용' })).rejects.toThrow('다시 열어');
    expect((await readProjectRules(dir)).unreadable).toEqual(['COPILOT.md']);
    await expect(writeProjectRules(dir, { projectId: 'p', mode: 'single', fileName: 'CLAUDE.md', content: '새 내용' })).resolves.toEqual(['CLAUDE.md']);
  });

  it('공통 규칙을 AGENTS.md와 COPILOT.md에도 넣고 없는 파일은 만들지 않는다', async () => {
    const dir = await tempDir();
    for (const name of ['START.md', 'AGENTS.md', 'COPILOT.md']) await writeFile(path.join(dir, name), `# ${name}\n`);
    expect(await writeProjectRules(dir, { projectId: 'p', mode: 'common', commonRules: '공유 규칙' })).toEqual(['START.md']);
    for (const name of ['START.md', 'AGENTS.md', 'COPILOT.md']) expect(await readFile(path.join(dir, name), 'utf8')).toContain('공유 규칙');
    expect((await readProjectRules(dir)).missing).toContain('GPT.md');
  });
});

/** 실제 프로세스 없이 `ChatService`가 드라이버에 넘기는 턴 입력만 기록한다. */
function fakeDriver(cli: CliId) {
  const engine = PROTOCOL_ENGINE_BY_CLI[cli];
  const listeners = new Set<(event: NormalizedChatEvent) => void>();
  const sent: string[] = [];
  let bus: ChatEventBus;
  let turn = 0;
  let preamble: TurnPreamble | null = null;
  const driver = {
    cli, engine, capabilities: DRIVER_CAPABILITIES[engine], supportedVersions: '*',
    start: async (request: Parameters<ProtocolSessionDriver['start']>[0]) => {
      bus = new ChatEventBus({ sessionId: request.sessionId });
      bus.on((event) => { for (const listen of listeners) listen(event); });
      const result = { providerSessionId: request.resume, resumed: request.resume !== null, model: null, effort: null };
      bus.emit({ type: 'session.bound', ...result, cli, engine, cliVersion: null, permissionMode: request.permissionMode });
      return result;
    },
    setTurnPreamble: (next: TurnPreamble) => { preamble = next; },
    sendTurn: async (parts: Parameters<ProtocolSessionDriver['sendTurn']>[0], origin: Parameters<ProtocolSessionDriver['sendTurn']>[1]) => {
      const turnId = `turn-${++turn}`;
      const texts = parts.flatMap((part) => part.type === 'text' ? [part.text] : []);
      sent.push([preamble?.(parts, origin) ?? null, ...texts].filter((text) => text !== null).join('\n'));
      bus.emit({ type: 'user.message', turnId, origin, attachments: [], text: texts.join('\n') });
      bus.emit({ type: 'turn.started', turnId, origin });
      return { accepted: true, turnId };
    },
    close: async () => { bus.emit({ type: 'session.exited', reason: 'user-closed', exitCode: 0, signal: null }); },
    onEvent: (listen: (event: NormalizedChatEvent) => void) => { listeners.add(listen); return () => { listeners.delete(listen); }; },
    launchSpec: () => { throw new Error('실행하지 않는다'); },
    loadHistory: async () => [], interrupt: async () => undefined, decideApproval: async () => true,
    setModel: async () => true, setPermissionMode: async () => true,
    compactContext: async () => { bus.emit({ type: 'context.compacted', trigger: 'manual', preTokens: 80, postTokens: 10 }); return { ok: true }; },
  } as unknown as ProtocolSessionDriver;
  return { driver, sent, complete: () => bus.emit({ type: 'turn.completed', turnId: `turn-${turn}`, stopReason: 'end_turn', usage: null }) };
}

async function chatHarness(roles: readonly ProjectRoleSpec[], restore: FailoverRestoreInfo | null = null) {
  const root = await tempDir();
  const drivers: ReturnType<typeof fakeDriver>[] = [];
  const service = new ChatService({
    importedHandoverUserDataDir: root, store: new ChatStore(root), homeDir: root,
    getProject: async () => ({ dirPath: root, isNew: false, roles, roleKeys: roles.map((_, index) => `slot-${index}`) }),
    createDriver: (cli) => { const made = fakeDriver(cli); drivers.push(made); return made.driver; },
    terminal: { create: vi.fn(), kill: vi.fn(async () => undefined), get: () => undefined },
    push: () => undefined, failoverRestore: async (_projectId, roleKey) => roleKey === 'role-0' ? restore : null,
  });
  cleanup.push(() => service.dispose());
  const open = (index: number) => service.open({
    projectId: 'project', roleKey: `role-${index}`, role: roles[index]!.rank, cli: roles[index]!.cli, selection: null, resumeMode: 'auto', start: true,
  });
  return { service, drivers, open };
}

const text = (value: string) => [{ type: 'text', text: value }] as const;

describe('REQ-2 역할 주입', () => {
  const framing = buildHeadRoleFramingPrompt({ hasBodyRoles: true });

  it.each(['claude', 'codex', 'agy', 'copilot'] as const)('%s Head는 첫 턴과 압축 뒤 체인 턴에 공통 역할 안내를 받는다', async (cli) => {
    const { service, drivers, open } = await chatHarness([head(cli), body('claude')]);
    const { sessionId } = await open(0);
    await service.send(sessionId!, text('안녕'));
    const driver = drivers[0]!;
    expect(driver.sent.at(-1)).toBe(framing + '\n안녕');
    driver.complete();
    await service.sendInternal(sessionId!, text('보고 도착'), 'chain');
    expect(driver.sent.at(-1)).toBe('보고 도착');
    driver.complete();
    expect(await service.compactSession(sessionId!)).toMatchObject({ compacted: true });
    await service.sendInternal(sessionId!, text('보고 도착'), 'chain');
    expect(driver.sent.at(-1)).toBe(framing + '\n보고 도착');
    driver.complete();
    await service.sendInternal(sessionId!, text('다음 보고'), 'chain');
    expect(driver.sent.at(-1)).toBe('다음 보고');
  });

  it('DeepSeek 대행 Head도 같은 규칙을 셸에 안전한 형태로 받는다', () => {
    const acting = buildShellSafeActingHeadPrompt();
    for (const rule of ['사용자와의 대화가 최우선', '2파일 초과', '쓰기 서브에이전트', 'STATUS.md', '작업 크기', 'USER-CHOICE', '권한대행', 'HEAD_PLAYBOOK.md']) {
      expect(acting).toContain(rule);
    }
    expect(acting).not.toMatch(/["&|<>^%()\r\n\0]/);
  });

  it('재시작 뒤 대행 Head가 이전 대행 세션을 이어받으면 첫 턴에 역할 안내와 취임 요약을 한 번만 붙인다', async () => {
    const { service, drivers, open } = await chatHarness([head('claude'), body('claude')], {
      status: 'acting', actingCli: 'codex', actingModel: null as never, actingSessionKey: 'head-acting:codex',
      actingProviderSessionId: '00000000-0000-4000-8000-000000000009', buildBrief: async () => '',
    });
    const { sessionId, error } = await open(0);
    expect(error).toBeNull();
    const acting = drivers.at(-1)!;
    expect(acting.driver.cli).toBe('codex');
    await service.send(sessionId!, text('이어서'));
    const acted = buildHeadRoleFramingPrompt({ hasBodyRoles: true, acting: true });
    expect(acting.sent[0]!.startsWith(acted)).toBe(true);
    expect(acting.sent[0]!.slice(acted.length)).toMatch(/^\n원래 Head는 .*대행한다.*\n이어서$/);
    acting.complete();
    await service.send(sessionId!, text('다음'));
    expect(acting.sent.at(-1)).toBe('다음');
  });

  it('Body는 첫 턴과 지시서 착수 턴에만 역할·부서·보고서 경로 3줄을 받는다', async () => {
    const { service, drivers, open } = await chatHarness([head('claude'), body('codex', '구현팀')]);
    const { sessionId } = await open(1);
    await service.send(sessionId!, text('안녕'));
    const driver = drivers[0]!;
    const lines = driver.sent[0]!.split('\n');
    expect(lines).toHaveLength(4);
    expect(lines[0]).toContain('Body');
    expect(lines[1]).toBe('담당 부서: 구현팀');
    expect(lines[2]).toContain('_ai_hub/codex/reports/');
    driver.complete();
    await service.send(sessionId!, text('이어서 해 줘'));
    expect(driver.sent.at(-1)).toBe('이어서 해 줘');
    driver.complete();
    await service.send(sessionId!, text('TASK-001 진행해'));
    expect(driver.sent.at(-1)).toContain('담당 부서: 구현팀');
  });
});

describe('REQ-2 위임 가드', () => {
  const context = { sessionRole: 'Head', hasBodyRoles: true } as const;

  it('Head가 셸로 다른 AI CLI를 실행하면 deepseek을 포함해 모두 막는다', () => {
    for (const cli of CLI_IDS) expect(headDelegationDenial(context, 'Bash', { command: `${cli} -p "작업해"` }), cli).toBe('shell');
    expect(headDelegationDenial(context, 'Bash', { command: 'git --version' })).toBeNull();
    expect(headDelegationDenial({ sessionRole: 'Body', hasBodyRoles: true }, 'Bash', { command: 'deepseek -p x' })).toBeNull();
  });

  it('팩토리는 Codex와 Grok 드라이버에도 세션 역할을 넘긴다', async () => {
    const dir = await tempDir();
    const factory = createProtocolDriverFactory({
      adapters: new Map([['codex', { executableName: 'codex.exe' }]]) as never,
      resolveExecutable: (name) => path.join(dir, name), env: {}, platform: process.platform, homeDir: dir, grokProfileDir: path.join(dir, 'grok'),
    });
    for (const cli of ['codex', 'grok'] as const) {
      const driver = factory(cli, { role: 'Head', hasBodyRoles: true }) as unknown as { deps: object };
      expect(driver.deps, cli).toMatchObject(context);
    }
  });

  it('Codex Head의 위임 명령은 승인 카드 없이 거절하고 안내한다. Body의 명령은 카드로 올린다', async () => {
    for (const sessionRole of ['Head', 'Body'] as const) {
      const child = new FakeChild();
      const driver = new CodexAppServerDriver({
        command: process.execPath, platform: 'linux', spawn: createFakeSpawn(child).spawn, probeVersion: async () => 'codex-cli 0.172.0',
        sessionRole, hasBodyRoles: true,
      });
      const events: NormalizedChatEvent[] = [];
      driver.onEvent((event) => events.push(event));
      const frame = async (method: string) => {
        await vi.waitFor(() => expect(child.sentMessages().some((item) => item['method'] === method)).toBe(true));
        return child.sentMessages().find((item) => item['method'] === method)!;
      };
      try {
        const starting = driver.start({ sessionId: 's', role: sessionRole, cwd: process.cwd(), selection: null, permissionMode: 'ask', resume: null });
        child.emitLine({ id: (await frame('initialize'))['id'], result: {} });
        child.emitLine({ id: (await frame('thread/start'))['id'], result: { thread: { id: '00000000-0000-4000-8000-000000000001' }, model: 'gpt-6.2-sol' } });
        await starting;
        const sending = driver.sendTurn(text('작업'), 'user');
        child.emitLine({ id: (await frame('turn/start'))['id'], result: { turn: { id: 'turn-1' } } });
        await sending;
        child.emitLine({ id: 77, method: 'item/commandExecution/requestApproval', params: { itemId: 'item-1', command: 'deepseek -p "구현해"', cwd: process.cwd() } });
        if (sessionRole === 'Head') {
          await vi.waitFor(() => expect(child.sentMessages()).toContainEqual(expect.objectContaining({ id: 77, result: { decision: 'decline' } })));
          expect(events.some((event) => event.type === 'approval.requested')).toBe(false);
          expect(events).toContainEqual(expect.objectContaining({ type: 'session.notice', level: 'warning' }));
        } else {
          await vi.waitFor(() => expect(events.some((event) => event.type === 'approval.requested')).toBe(true));
        }
      } finally {
        child.exit(0);
        await driver.close('user-closed');
      }
    }
  });
});

describe('REQ-3 허브 워처와 사전검증', () => {
  const board = (rows: readonly string[]) => ['- **현황판 리비전:** `rev-1`', '', '| 작업 ID | 담당 AI | 상태 |', '| :--- | :--- | :--- |', ...rows, ''].join('\n');

  it('리비전이 같아도 새 발행됨 행을 알리고 경고는 유지하며, 버려진 행을 경고에 담는다', async () => {
    const events: HubEvent[] = [];
    let current = board(['| TASK-001 | codex | 검수완료 |']);
    const observer = createHubObserver({ root: process.cwd(), read: async () => Buffer.from(current), onEvent: (event) => events.push(event) });
    try {
      await observer.refresh('_ai_hub/00_plan/STATUS.md');
      events.length = 0;
      current = board(['| TASK-001 | codex | 검수완료 |', '| TASK-002 | codex | 발행됨 |', '| TASK-003 | codex | 화면 | 발행됨 |']);
      await observer.refresh('_ai_hub/00_plan/STATUS.md');
      const changes = events.filter((event) => event.type === 'status.changed');
      expect(changes).toHaveLength(1);
      expect(changes[0]).toMatchObject({ taskId: 'TASK-002', to: '발행됨' });
      const warning = events.filter((event) => event.type === 'hub.warning');
      expect(warning).toContainEqual(expect.objectContaining({ code: 'REV_DRIFT' }));
      expect(JSON.stringify(warning)).toContain('TASK-003');
    } finally {
      observer.close();
    }
  });

  it('불릿형 허용 경로와 하위 불릿을 읽어 범위 밖 변경만 지적한다', () => {
    const taskText = ['## 2. 경로 권한', '- **읽기 전용:** `docs/a.md`', '- **생성·수정 허용:** `src/one.ts`', '  - `src/ui/`', '  - `tests/*rules*`', '- **접근 금지:** `src/secret.ts`', '- **REQ-1.** 구현'].join('\n');
    const check = (file: string) => precheckReport({
      taskId: 'TASK-001', taskText,
      reportText: [
        '- **작업 ID:** `TASK-001`', '- **전체 결과 상태:** `완료`', '## 1. 핵심 요약', 'ok', '## 2. 체크리스트',
        '| 요구사항 ID | 요약 | 상태 | 근거 |', '| --- | --- | --- | --- |', '| `REQ-1` | 구현 | `완료` | §4 |', '- 지시서 REQ 수: 1 / 보고 REQ 수: 1',
        '## 3. 변경 파일', '| 상태 | 상대 경로 | 관련 REQ | 변경 요약 |', '| --- | --- | --- | --- |', `| 수정 | \`${file}\` | REQ-1 | 변경 |`,
        '## 4. 상세', 'ok', '## 5. 검증', 'ok', '## 6. 미완료', '해당 없음', '<!-- REPORT-COMPLETE: TASK-001 -->',
      ].join('\n'),
    }).issues.filter((issue) => issue.startsWith('허용 외 경로'));
    for (const allowed of ['src/one.ts', 'src/ui/button.ts', 'tests/project-rules.test.ts']) expect(check(allowed), allowed).toEqual([]);
    for (const denied of ['src/two.ts', 'src/secret.ts', 'docs/a.md']) expect(check(denied), denied).toHaveLength(1);
  });
});

describe('REQ-3 선택 카드 가드', () => {
  const marker = '<!-- USER-CHOICE: {"title":"Q-1. 색","options":[{"id":"1","label":"1안: 파랑","value":"Q-1: 1안"},{"id":"2","label":"2안: 초록","value":"Q-1: 2안"}]} -->';

  it('논안이라는 말이 없어도 안이 둘이면 누락을 찾고, 여러 줄 카드는 유효하게 본다', () => {
    const question = 'Q-1. 어떤 색으로 할까요?\n\n1안: 파랑\n2안: 초록\n';
    expect(needsChoiceMarker(question)).toBe(true);
    expect(needsChoiceMarker(question + marker)).toBe(false);
    expect(needsChoiceMarker(question + marker.replace(/,/g, ',\n'))).toBe(false);
    expect(needsChoiceMarker(question + '```\n' + marker + '\n```')).toBe(true);
    expect(needsChoiceMarker('작업을 마쳤습니다.\n1. 화면을 고쳤습니다.\n2. 검증했습니다.')).toBe(false);
    expect(CHOICE_REMINDER_TEXT).not.toMatch(/HEAD_PLAYBOOK|P5|USER-CHOICE/);
  });

  it('콜론이 없는 Q-3 1안에서도 질문 번호를 읽는다', () => {
    const choice = (value: string) => ({ title: '질문', options: [{ id: '1', label: '1안', value }] });
    expect(choiceQuestionId(choice('Q-3 1안'))).toBe('Q-3');
    expect(choiceQuestionId(choice('Q-3: 1안'))).toBe('Q-3');
    expect(choiceQuestionId(choice('1안'))).toBeUndefined();
  });
});
