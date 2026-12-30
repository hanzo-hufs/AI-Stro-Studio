import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import type { ProjectCreateRequest } from '../../contracts/ipc-channels';
import { createProtocolDriverFactory } from '../../src/main/chat/driver-factory';
import { ClaudeStreamJsonDriver } from '../../src/main/protocol';
import { createSetupSession } from '../../src/main/setup-session';
import { executeApply } from '../../src/main/setup-session/apply';
import { createProjectService } from '../../src/main/setup/bootstrap';
import * as documents from '../../src/main/setup/project-documents';

const project: ProjectCreateRequest = {
  mode: 'new', name: 'Studio', dirPath: process.cwd(), initGit: false, kitVersion: '4.0.0',
  plans: { claude: 'max', codex: 'plus', gemini: 'disabled' },
  orgPreset: 'B', topic: '팀 일정 대시보드. 일정 등록과 검색이 핵심 기능입니다.',
  roles: [
    { rank: 'Head', dept: 'PM', cli: 'claude', model: 'test', effort: 'high' },
    { rank: 'Body', dept: '구현', cli: 'codex', model: 'test', effort: 'medium' },
  ],
};
const filenames = ['task_template.md', 'report_template.md'] as const;
const workspaceOnly = /origin\/v1|GUIDE_02_PRODUCT_MANUAL|AI-Stro-Setup|C-02 ipc-channels|Opus 5\.5/;
const p20 = /P20.*2파일 초과 또는 20줄 초과.*시각 초안.*장기 작업.*_ai_hub\/<ai>\/tasks\/TASK-XXX\.md.*쓰기 서브에이전트.*금지.*자리비움 모드/;
const scratch: string[] = [];

afterEach(async () => {
  await Promise.all(scratch.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});

async function tempDir() {
  const dir = await mkdtemp(path.join(tmpdir(), 'universal-rules-'));
  scratch.push(dir);
  return dir;
}

it('지시서와 보고서의 표준 머리글, 절, 표, 완료 마커를 제공한다', () => {
  const templates = documents.initialTemplateDocuments();
  expect(Object.keys(templates)).toEqual([...filenames]);
  const [task, report] = filenames.map(name => templates[name]);
  for (const label of ['작업 ID', '지시서 버전', '담당 AI', '작업 크기', '의존 등급', '참조 계약', '선행 작업', '권장 모델 / 추론 수준', '보고서 저장 경로']) {
    expect(task).toContain('**' + label + ':**');
  }
  expect(task).toMatch(/^.*참조 계약:\*\* `없음`$/m);
  expect(task).toMatch(/^.*선행 작업:\*\* `없음`$/m);
  expect(task).not.toContain('ECC 활용 등급');
  for (const label of ['작업 ID', '담당 AI', '권장 모델', '실제 수행 모델', '일치 여부', '전체 결과 상태']) {
    expect(report).toContain(label);
  }
  expect(task?.match(/^## \d+\./gm)).toHaveLength(5);
  expect(report?.match(/^## \d+\./gm)).toHaveLength(6);
  expect(report).toContain('| 요구사항 ID |');
  expect(report).toContain('지시서 REQ 수: N / 보고 REQ 수: N');
  expect(report).toContain('| 상태 | 상대 경로 | 관련 REQ | 변경 요약 |');
  for (const content of Object.values(templates)) {
    expect(content).toContain('<!-- REPORT-COMPLETE: TASK-XXX -->');
    expect(content).not.toMatch(workspaceOnly);
  }
});

it('마법사는 양쪽 템플릿을 생성하고 기존 허브의 사용자 파일을 보존한다', async () => {
  const parent = await tempDir();
  const dirPath = path.join(parent, 'workspace');
  const service = createProjectService({ registryPath: path.join(parent, 'projects.json') });
  const request = { ...project, dirPath };
  expect((await service.create(request)).ok).toBe(true);
  for (const name of filenames) {
    const file = path.join(dirPath, '_ai_hub', 'templates', name);
    expect(await readFile(file, 'utf8')).toBe(documents.initialTemplateDocuments()[name]);
    await writeFile(file, name);
  }
  expect((await service.create(request)).ok).toBe(false);
  expect((await service.create({ ...request, mode: 'open' })).ok).toBe(true);
  for (const name of filenames) {
    expect(await readFile(path.join(dirPath, '_ai_hub', 'templates', name), 'utf8')).toBe(name);
  }
});

it('Set-UP은 새 템플릿을 생성하고 기존 템플릿은 각각 건너뛴다', async () => {
  const dirPath = await tempDir();
  const session = createSetupSession({ projectName: project.name, plans: project.plans, topic: project.topic });
  expect(session.confirmPlan().ok).toBe(true);
  expect(session.acknowledgeNotice().ok).toBe(true);
  const input = { dirPath, projectName: project.name, createSessions: () => {}, isStopped: () => false, transcript: '' };
  const state = session.getState();
  const templateDir = path.join(dirPath, '_ai_hub', 'templates');
  await mkdir(templateDir, { recursive: true });
  const first = await executeApply(state, input);
  expect(first.state.phase).toBe('completed');
  for (const name of filenames) {
    const file = path.join(templateDir, name);
    expect(await readFile(file, 'utf8')).toBe(documents.initialTemplateDocuments()[name]);
    await writeFile(file, name);
  }
  const second = await executeApply(state, input);
  for (const name of filenames) {
    expect(second.skippedExisting).toContain('_ai_hub/templates/' + name);
    expect(await readFile(path.join(templateDir, name), 'utf8')).toBe(name);
  }
  expect(await readFile(path.join(dirPath, '_ai_hub', '00_plan', 'HEAD_PLAYBOOK.md'), 'utf8'))
    .toBe(documents.initialDocuments(project)['HEAD_PLAYBOOK.md']);
});

it('플레이북과 루트 역할 문서에 역할별 협업 규칙을 수록한다', () => {
  const playbook = documents.initialDocuments(project)['HEAD_PLAYBOOK.md'];
  const root = documents.initialRootDocuments(project);
  for (const rule of ['USER-CHOICE', 'PREVIEW', 'FEEDBACK', 'RESUME-TASKS', 'task_template.md', '발행 전', '검수완료', '사전 승인', '직접 위임']) {
    expect(playbook).toContain(rule);
  }
  for (const rule of [
    '- **작업 ID:** `TASK-XXX`',
    '작업 크기',
    '의존 등급',
    '참조 계약',
    '권장 모델 / 추론 수준',
    'image-generator',
    '시각 담당 Body 지시서로 하청',
    '0%',
    '_ai_hub/<ai>/tasks/_cancelled/',
    '대체됨',
    'REPORT-COMPLETE',
  ]) {
    expect(playbook).toContain(rule);
  }
  expect(root['START.md']).toContain('_ai_hub/templates/');
  expect(root['START.md']).toContain('USER-CHOICE');
  expect(root['START.md']).toContain('PREVIEW');
  expect(root['CLAUDE.md']).toContain('PREVIEW');
  expect(root['GPT.md']).toContain('_ai_hub/templates/report_template.md');
  expect(root['GPT.md']).toContain('직접 위임');
  for (const doc of [playbook, root['START.md'], root['CLAUDE.md']]) {
    expect(doc).toMatch(p20);
  }
  expect(root['GPT.md']).not.toMatch(p20);
  const geminiHead = documents.initialRootDocuments({
    ...project, roles: project.roles.map(role => role.rank === 'Head' ? { ...role, cli: 'agy' } : role),
  });
  expect(geminiHead['GEMINI.md']).toMatch(p20);
  for (const doc of [playbook, ...Object.values(root)]) expect(doc).not.toMatch(workspaceOnly);
});

it('플레이북·START.md에 사용자 중심 채팅 출력 규율과 수준 맞춤형 유동 설명을 수록한다', () => {
  const playbook = documents.initialDocuments(project)['HEAD_PLAYBOOK.md'];
  const start = documents.initialRootDocuments(project)['START.md'];
  expect(playbook).toContain('사용자 중심 채팅 출력 규율 · 사용자 수준 맞춤형 유동 설명');
  for (const rule of [
    '파일 충돌', '허용 경로 준수', '내부 장부·규칙 번호', 'Git 커밋 해시', '기계식 테스트·빌드 수치',
    '보고서 자동 검수 체크리스트', 'SHA-256 해시', '코드 파일명', '오류·차단·사용자 요청 시에만',
    '어휘·질문 깊이·피드백', '유동적으로 조절', '화면·기능 중심',
  ]) {
    expect(playbook).toContain(rule);
  }
  // 보편 규칙만 담고 AI-Stro 전용 내부 ID는 넣지 않는다.
  expect(playbook.slice(playbook.indexOf('## 12.'))).not.toMatch(/DEC-\d|TASK-\d/);
  expect(start).toContain('Head 채팅 출력');
  expect(start).toContain('Head 설명 수준 조절');
  expect(start).toContain('유동적으로 조절');
});

it.each([['Head', true], ['Head', false], ['Body', true]] as const)(
  'Claude %s 프롬프트의 역할별 규칙 (Body 편성: %s)', (role, hasBodyRoles) => {
    const factory = createProtocolDriverFactory({
      adapters: new Map([['claude', { executableName: 'claude', probeVersion: async () => ({ version: '2.1.332', exitCode: 0 }) }]]),
      resolveExecutable: () => 'claude', env: {}, homeDir: process.cwd(), platform: process.platform,
    });
    const driver = factory('claude', { role, hasBodyRoles }) as ClaudeStreamJsonDriver;
    const args = driver.launchSpec({
      sessionId: 'test', role, cwd: process.cwd(), selection: null, permissionMode: 'full-access', resume: null,
    }).args;
    const index = args.indexOf('--append-system-prompt');
    if (role === 'Body') {
      expect(index).toBe(-1);
      return;
    }
    expect(index).toBeGreaterThanOrEqual(0);
    const prompt = args[index + 1];
    expect(prompt).toMatch(p20);
    expect(prompt).toContain('<!-- PREVIEW:');
    expect(prompt).toContain('<!-- USER-CHOICE:');
    expect(prompt).toContain('파일 충돌 0%');
    expect(prompt).toContain('사용자 채팅에는 결과와 다음 행동만');
    expect(prompt).toContain('어휘·질문 깊이·피드백에 맞춰 기술 설명 깊이를 유동적으로 조절');
    if (hasBodyRoles) {
      expect(prompt).toContain('_ai_hub/templates/task_template.md');
      expect(prompt).toContain('STATUS.md');
      expect(prompt).toContain('Bash/PowerShell');
      expect(prompt).toContain('- **작업 ID:** `TASK-XXX`');
      expect(prompt).toContain('_cancelled/');
      expect(prompt).toContain('시안·로고 제작도 Body 지시서 하청');
    } else {
      expect(prompt).not.toContain('task_template.md');
      expect(prompt).not.toContain('Bash/PowerShell');
      expect(prompt).not.toContain('_cancelled/');
    }
  },
);
