import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { ProjectCreateRequest } from '../../../contracts/ipc-channels';
import { diagnoseSetup } from '../../../src/main/setup/diagnose';
import { createSetupInstaller } from '../../../src/main/setup/installer';
import { createProjectService } from '../../../src/main/setup/bootstrap';
import { initialRootDocuments } from '../../../src/main/setup/project-documents';

describe('setup diagnosis and approved installation', () => {
  it.each(['agy', 'codex', 'copilot'] as const)('allows git + free %s when Claude is absent', async (free) => {
    const locate = vi.fn(async (name: string) => name === free ? path.resolve('bin', name) : null);
    const run = vi.fn(async () => ({ exitCode: 0, stdout: 'version 1.2.3' }));
    const result = await diagnoseSetup({ locate, run, bundledGit: path.resolve('vendor', 'git.exe'), now: () => 0 });
    expect(result.readyForFreeStart).toBe(true);
    expect(result.tools.find((tool) => tool.id === 'git')).toMatchObject({ installed: true, bundled: true });
    expect(result.tools.find((tool) => tool.id === 'claude')).toMatchObject({ installed: false, supportsFreePlan: false });
    expect(result.tools.find((tool) => tool.id === free)).toMatchObject({ installed: true, supportsFreePlan: true });
  });
  it('requires Git even when Copilot is installed', async () => {
    const locate = async (name: string) => name === 'copilot' ? path.resolve('bin', name) : null;
    const run = async () => ({ exitCode: 0, stdout: 'version 1.2.3' });
    const result = await diagnoseSetup({ locate, run });
    expect(result.readyForFreeStart).toBe(false);
  });

  it('does not launch a command from an invalid tool id or missing user consent', async () => {
    const run = vi.fn(async () => ({ exitCode: 0, stdout: '' }));
    const api = createSetupInstaller({ run, login: vi.fn(), verify: async () => '1.0.0', onProgress: vi.fn() });
    expect((await api.install('unlisted', true)).ok).toBe(false);
    expect((await api.install('codex', false)).ok).toBe(false);
    expect(run).not.toHaveBeenCalled();
    expect((await api.install('codex', true)).ok).toBe(true);
    expect(run).toHaveBeenCalledWith('npm', ['install', '--global', '@openai/codex']);
  });
  it('publishes verification progress and routes login through an injected handler', async () => {
    const onProgress = vi.fn();
    const login = vi.fn(async () => true);
    const api = createSetupInstaller({ run: async () => ({ exitCode: 0, stdout: '' }), login, verify: async () => '1.0.0', onProgress });
    await api.install('git', true);
    expect(onProgress.mock.calls.map(([evt]) => evt.phase)).toEqual(['starting', 'installing', 'verifying', 'done']);
    expect((await api.openLogin('codex', true)).started).toBe(true);
    expect(login).toHaveBeenCalledWith('codex');
    expect((await api.openLogin('node', true)).started).toBe(false);
  });
});

describe('project bootstrap', () => {
  const example = (dirPath: string): ProjectCreateRequest => ({
    mode: 'new', name: 'Example', dirPath, initGit: false, kitVersion: '4.0.0',
    plans: { claude: 'disabled', codex: 'free', gemini: 'free' }, orgPreset: 'D', topic: 'Research notes',
    roles: [{ rank: 'Head', dept: '연구', cli: 'codex', model: 'gpt-6.2-sol', effort: 'medium' },
      { rank: 'Body', dept: '문서', cli: 'agy', model: 'standard', effort: 'low' }],
  });

  it('creates a revisioned hub, records custom organisation, and reloads the registry', async () => {
    const tmp = await mkdtemp(path.join(tmpdir(), 'ai-stro-setup-'));
    try {
      const registryPath = path.join(tmp, 'projects.json');
      const git = vi.fn(async (cwd: string) => { await mkdir(path.join(cwd, '.git')); });
      const service = createProjectService({ registryPath, initGit: git, now: () => 0 });
      const folder = path.join(tmp, 'workspace');
      const created = await service.create({ ...example(folder), initGit: true });
      expect(created.project).toMatchObject({ orgPreset: 'D', hasHub: true, hasGit: true });
      const plan = path.join(folder, '_ai_hub', '00_plan');
      expect(await readFile(path.join(plan, 'STATUS.md'), 'utf8')).toContain('현황판 리비전:');
      const roster = await readFile(path.join(plan, 'ROSTER.md'), 'utf8');
      expect(roster).toContain('연구');
      expect(roster).toContain('free');
      expect((await createProjectService({ registryPath }).list()).projects).toHaveLength(1);
    } finally { await rm(tmp, { recursive: true, force: true }); }
  });
  it('opens an existing hub without overwriting it and rejects relative/parent paths', async () => {
    const tmp = await mkdtemp(path.join(tmpdir(), 'ai-stro-setup-'));
    try {
      const folder = path.join(tmp, 'existing');
      const plan = path.join(folder, '_ai_hub', '00_plan');
      await mkdir(plan, { recursive: true });
      const status = path.join(plan, 'STATUS.md');
      await writeFile(status, 'original');
      const service = createProjectService({ registryPath: path.join(tmp, 'projects.json') });
      expect((await service.create({ ...example(folder), mode: 'open' })).ok).toBe(true);
      expect((await service.open(folder)).ok).toBe(true);
      expect((await service.create(example(folder))).ok).toBe(false);
      expect((await service.create(example(folder + path.sep + '..' + path.sep + 'escape'))).ok).toBe(false);
      expect((await service.create(example('relative'))).ok).toBe(false);
      expect(await readFile(status, 'utf8')).toBe('original');
    } finally { await rm(tmp, { recursive: true, force: true }); }
  });
  it('keeps the registry consistent during failed and concurrent project creation', async () => {
    const tmp = await mkdtemp(path.join(tmpdir(), 'ai-stro-setup-'));
    try {
      const registryPath = path.join(tmp, 'projects.json');
      const first = createProjectService({ registryPath, initGit: async () => { throw new Error('mock failure'); } });
      const second = createProjectService({ registryPath });
      expect((await first.create({ ...example(path.join(tmp, 'failed')), initGit: true })).ok).toBe(false);
      expect((await first.list()).projects).toEqual([]);
      const results = await Promise.all([first.create(example(path.join(tmp, 'one'))), second.create(example(path.join(tmp, 'two')))]);
      expect(results.every((item) => item.ok)).toBe(true);
      expect((await first.list()).projects).toHaveLength(2);
    } finally { await rm(tmp, { recursive: true, force: true }); }
  });
  it('allows mode=new inside an existing empty/non-hub folder and auto-creates missing parent folders', async () => {
    const tmp = await mkdtemp(path.join(tmpdir(), 'ai-stro-setup-'));
    try {
      const registryPath = path.join(tmp, 'projects.json');
      const git = vi.fn(async (cwd: string) => { await mkdir(path.join(cwd, '.git')); });
      const service = createProjectService({ registryPath, initGit: git, now: () => 0 });
      // Case 1: Windows 폴더 선택기에서 미리 만든 빈 폴더(또는 _ai_hub가 없는 기존 폴더)
      const picked = path.join(tmp, 'picked-empty');
      await mkdir(picked);
      await writeFile(path.join(picked, 'keep.txt'), 'keep');
      const res1 = await service.create({ ...example(picked), initGit: true });
      expect(res1.ok).toBe(true);
      expect(res1.project).toMatchObject({ hasHub: true, hasGit: true });
      expect(await readFile(path.join(picked, 'keep.txt'), 'utf8')).toBe('keep');
      // 이미 _ai_hub가 생긴 뒤 다시 mode=new로 시도하면 안전하게 거부
      const dup = await service.create(example(picked));
      expect(dup.ok).toBe(false);
      // Case 2: 상위 폴더(nested)가 아직 없는 경로도 자동 생성
      const nested = path.join(tmp, 'missing-parent', 'brand-new');
      const res2 = await service.create(example(nested));
      expect(res2.ok).toBe(true);
      expect(res2.project).toMatchObject({ hasHub: true, hasGit: false });
      // Case 3: 상위 폴더(예: C:\)가 쓰기 금지(EPERM)여도 기존 대상 폴더(예: C:\proj) 내부에서 스테이징해 성공
      const underRestrictedParent = path.join(tmp, 'proj-under-root');
      await mkdir(underRestrictedParent);
      const fsMod = await import('node:fs/promises');
      const onError = vi.fn();
      const guardedService = createProjectService({
        registryPath,
        onError,
        fs: {
          ...fsMod,
          mkdtemp: (async (prefix: string) => {
            if (path.dirname(prefix).toLowerCase() === tmp.toLowerCase()) {
              const err = new Error('operation not permitted') as NodeJS.ErrnoException;
              err.code = 'EPERM';
              throw err;
            }
            return fsMod.mkdtemp(prefix);
          }) as typeof fsMod.mkdtemp,
        },
      });
      const res3 = await guardedService.create(example(underRestrictedParent));
      expect(res3.ok).toBe(true);
      expect(onError).not.toHaveBeenCalled();
    } finally { await rm(tmp, { recursive: true, force: true }); }
  });
});

/**
 * TASK-021 REQ-1(DEC-35): 새 프로젝트를 만들면 루트에 START.md 와 AI별 역할 지침 3종을 자동으로 만든다.
 * 기존 폴더에 같은 이름의 파일이 있으면 절대 덮어쓰지 않고, 기존 프로젝트 열기(mode=open)에서는 아무것도 쓰지 않는다.
 */
describe('project root documents', () => {
  const ROOT_DOCS = ['START.md', 'GEMINI.md', 'CLAUDE.md', 'GPT.md', 'COPILOT.md', 'DEEPSEEK.md', 'GROK.md', 'AGENTS.md'] as const; // TASK-308: COPILOT.md · AGENTS.md 추가
  const request = (dirPath: string): ProjectCreateRequest => ({
    mode: 'new', name: 'Budget Board', dirPath, initGit: false, kitVersion: '4.0.0',
    plans: { claude: 'max', codex: 'plus', gemini: 'disabled' }, orgPreset: 'B',
    topic: '팀별 예산과 월별 손익을 보는 대시보드\n2차: 엑셀 내보내기',
    roles: [
      { rank: 'Head', dept: 'PM·아키텍처 지휘실', cli: 'claude', model: 'Opus 5.5', effort: 'high' },
      { rank: 'Body', dept: '프론트엔드 | UI', cli: 'claude', model: 'Fable 5.2', effort: 'medium' },
      { rank: 'Body', dept: '백엔드·인프라', cli: 'codex', model: 'GPT-6.2 Sol', effort: 'high' },
    ],
  });
  const exists = async (file: string) => readFile(file, 'utf8').then(() => true, () => false);

  it('START.md 는 프로젝트명·키트 버전·주제·2축 조직도와 Head 80% 인터뷰 프로토콜을 담는다', () => {
    const docs = initialRootDocuments(request('C:\\work\\budget'));
    expect(Object.keys(docs).sort()).toEqual([...ROOT_DOCS].sort());
    const start = docs['START.md'];
    expect(start).toContain('Budget Board');
    expect(start).toContain('4.0.0');
    // 주제는 여러 줄이어도 원문 그대로 인용 블록에 남는다.
    expect(start).toContain('> 팀별 예산과 월별 손익을 보는 대시보드\n> 2차: 엑셀 내보내기');
    // 2축 조직도: 프리셋 + 직책·부서·모델 표
    expect(start).toContain('조직도 프리셋:** B');
    expect(start).toContain('| H-01 | [ Budget Board : Claude / Head ] | claude | Head | PM·아키텍처 지휘실 | Opus 5.5 + high |');
    expect(start).toContain('| B-03 | [ Budget Board : Codex / Body ] | codex | Body | 백엔드·인프라 | GPT-6.2 Sol + high |');
    // 표를 깨는 문자는 이스케이프한다.
    expect(start).toContain('프론트엔드 &#124; UI');
    // Head 초기 인터뷰 프로토콜
    expect(start).toContain('80%');
    expect(start).toContain('3~5');
    // 질문 형식은 Head 고정 규칙 R4(TASK-069, DEC-80): 논안 + 1안·2안(+ 필요하면 추천안과 이유). 자세한 검사는 head-rules-docs.test.ts.
    for (const part of ['**논안**', '**1안**', '**2안**', '추천안과 이유']) expect(start).toContain(part);
    expect(start).toContain('한국어');
    expect(start).toContain('_ai_hub/00_plan/DECISION_LOG.md');
    expect(start).toContain('_ai_hub/00_plan/ROSTER.md');
    expect(start).toMatch(/병렬 지시서/);
  });

  it('AI별 역할 지침은 그 AI의 직책·부서·권장 모델, _ai_hub 경로, 보고서 6대 항목 규약을 담는다', () => {
    const docs = initialRootDocuments(request('C:\\work\\budget'));
    const claude = docs['CLAUDE.md'];
    // 같은 AI가 Head 와 Body 를 함께 맡으면 두 세션을 모두 적는다.
    expect(claude).toContain('| [ Budget Board : Claude / Head ] | Head | PM·아키텍처 지휘실 | Opus 5.5 + high |');
    expect(claude).toContain('| [ Budget Board : Claude / Body ] | Body | 프론트엔드 &#124; UI | Fable 5.2 + medium |');
    expect(claude).toContain('_ai_hub/claude/tasks/');
    expect(claude).toContain('_ai_hub/claude/reports/');
    expect(claude).not.toContain('GPT-6.2 Sol');
    // 겸임이면 자기 폴더에도 Head 세션이 지시서를 쓰고 보고서를 읽는다(리뷰 반영).
    expect(claude).toContain('| `_ai_hub/claude/tasks/` | Head 세션: 쓰기 (지시서 발행) / Body 세션: 읽기 전용 |');
    expect(claude).toContain('| `_ai_hub/claude/reports/` | Head 세션: 읽기 (검수) / Body 세션: 쓰기 (결과 보고서) |');
    const gpt = docs['GPT.md'];
    expect(gpt).toContain('| [ Budget Board : Codex / Body ] | Body | 백엔드·인프라 | GPT-6.2 Sol + high |');
    expect(gpt).toContain('_ai_hub/codex/tasks/');
    expect(gpt).toContain('_ai_hub/codex/reports/');
    expect(gpt).not.toContain('Opus 5.5');
    expect(gpt).toContain('| `_ai_hub/codex/tasks/` | 읽기 전용 (Head가 발행) |');
    expect(gpt).toContain('| `_ai_hub/codex/reports/` | 쓰기 (결과 보고서) |');
    // 역할이 없는 AI의 지침도 만들되, 배정이 없음을 분명히 적는다.
    const gemini = docs['GEMINI.md'];
    expect(gemini).toContain('배정된 세션이 없습니다');
    expect(gemini).toContain('_ai_hub/gemini/reports/');
    for (const doc of [claude, gpt, gemini]) {
      expect(doc).toContain('START.md');
      expect(doc).toContain('보고서 6대 항목');
      for (const section of ['§1 핵심 요약', '§2 요구사항별 완료 체크리스트', '§3 변경 파일 목록', '§4 상세 수행 내용', '§5 실행·검증 결과', '§6 미완료 항목']) {
        expect(doc).toContain(section);
      }
      expect(doc).toContain('<!-- REPORT-COMPLETE: <작업ID> -->');
    }
    // Head 지침에만 인터뷰·지시서 발행 책임이 들어간다.
    expect(claude).toContain('START.md §3');
    expect(gpt).not.toContain('START.md §3');
  });

  it('새 프로젝트를 만들면 루트 문서 5종이 허브와 함께 디스크에 생긴다', async () => {
    const tmp = await mkdtemp(path.join(tmpdir(), 'ai-stro-setup-'));
    try {
      const folder = path.join(tmp, 'fresh');
      const service = createProjectService({ registryPath: path.join(tmp, 'projects.json'), now: () => 0 });
      const created = await service.create(request(folder));
      expect(created.ok).toBe(true);
      const expected = initialRootDocuments(request(folder));
      for (const name of ROOT_DOCS) expect(await readFile(path.join(folder, name), 'utf8')).toBe(expected[name]);
      expect(await exists(path.join(folder, '_ai_hub', '00_plan', 'ROSTER.md'))).toBe(true);
      // 임시 스테이징 폴더는 남지 않는다.
      expect((await readdir(folder)).filter((entry) => entry.startsWith('.ai-stro-project-'))).toEqual([]);
      expect((await readdir(tmp)).filter((entry) => entry.startsWith('.ai-stro-project-'))).toEqual([]);
    } finally { await rm(tmp, { recursive: true, force: true }); }
  });

  it('기존 폴더에 같은 이름의 파일이 있으면 덮어쓰지 않고 없는 것만 만든다', async () => {
    const tmp = await mkdtemp(path.join(tmpdir(), 'ai-stro-setup-'));
    try {
      const folder = path.join(tmp, 'picked');
      await mkdir(folder);
      await writeFile(path.join(folder, 'CLAUDE.md'), '내 Claude 지침 원본');
      await writeFile(path.join(folder, 'START.md'), '내 START 원본');
      const service = createProjectService({ registryPath: path.join(tmp, 'projects.json'), now: () => 0 });
      expect((await service.create(request(folder))).ok).toBe(true);
      expect(await readFile(path.join(folder, 'CLAUDE.md'), 'utf8')).toBe('내 Claude 지침 원본');
      expect(await readFile(path.join(folder, 'START.md'), 'utf8')).toBe('내 START 원본');
      const expected = initialRootDocuments(request(folder));
      expect(await readFile(path.join(folder, 'GEMINI.md'), 'utf8')).toBe(expected['GEMINI.md']);
      expect(await readFile(path.join(folder, 'GPT.md'), 'utf8')).toBe(expected['GPT.md']);
      expect((await readdir(folder)).sort()).toEqual(['AGENTS.md', 'CLAUDE.md', 'COPILOT.md', 'DEEPSEEK.md', 'GEMINI.md', 'GPT.md', 'GROK.md', 'START.md', '_ai_hub'].sort());
    } finally { await rm(tmp, { recursive: true, force: true }); }
  });

  it('같은 이름이 폴더여도 건드리지 않고, 확인과 쓰기 사이에 끼어든 파일도 덮어쓰지 않는다', async () => {
    const tmp = await mkdtemp(path.join(tmpdir(), 'ai-stro-setup-'));
    try {
      const fsMod = await import('node:fs/promises');
      const folder = path.join(tmp, 'picked');
      await mkdir(path.join(folder, 'GPT.md'), { recursive: true });
      await writeFile(path.join(folder, 'GPT.md', 'inner.txt'), 'inner');
      // 존재 확인(stat/lstat)은 "없음"으로 답하게 해, 확인 뒤에 다른 프로그램이 파일을 만든 상황을 재현한다.
      const hidden = path.join(folder, 'START.md').toLowerCase();
      const enoent = () => Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      const service = createProjectService({
        registryPath: path.join(tmp, 'projects.json'),
        fs: {
          ...fsMod,
          stat: (async (target: string) => { if (String(target).toLowerCase() === hidden) throw enoent(); return fsMod.stat(target); }) as typeof fsMod.stat,
          lstat: (async (target: string) => { if (String(target).toLowerCase() === hidden) throw enoent(); return fsMod.lstat(target); }) as typeof fsMod.lstat,
        },
      });
      await writeFile(path.join(folder, 'START.md'), '끼어든 파일');
      expect((await service.create(request(folder))).ok).toBe(true);
      expect(await readFile(path.join(folder, 'START.md'), 'utf8')).toBe('끼어든 파일');
      expect(await readdir(path.join(folder, 'GPT.md'))).toEqual(['inner.txt']);
      expect(await exists(path.join(folder, 'CLAUDE.md'))).toBe(true);
    } finally { await rm(tmp, { recursive: true, force: true }); }
  });

  it('기존 프로젝트 열기(mode=open)는 루트 문서를 하나도 쓰지 않는다', async () => {
    const tmp = await mkdtemp(path.join(tmpdir(), 'ai-stro-setup-'));
    try {
      const withHub = path.join(tmp, 'with-hub');
      await mkdir(path.join(withHub, '_ai_hub', '00_plan'), { recursive: true });
      const bare = path.join(tmp, 'bare');
      await mkdir(bare);
      await writeFile(path.join(bare, 'GPT.md'), '원본');
      const service = createProjectService({ registryPath: path.join(tmp, 'projects.json'), now: () => 0 });
      expect((await service.create({ ...request(withHub), mode: 'open' })).ok).toBe(true);
      expect((await service.create({ ...request(bare), mode: 'open' })).ok).toBe(true);
      expect((await service.open(withHub)).ok).toBe(true);
      expect(await readdir(withHub)).toEqual(['_ai_hub']);
      expect(await readdir(bare)).toEqual(['GPT.md']);
      expect(await readFile(path.join(bare, 'GPT.md'), 'utf8')).toBe('원본');
    } finally { await rm(tmp, { recursive: true, force: true }); }
  });

  it('생성이 중간에 실패하면 이번에 만든 루트 문서만 되돌리고 기존 파일은 그대로 둔다', async () => {
    const tmp = await mkdtemp(path.join(tmpdir(), 'ai-stro-setup-'));
    try {
      const fsMod = await import('node:fs/promises');
      const onError = vi.fn();
      // 마지막 단계(허브 폴더 게시)에서 실패하도록 주입한다.
      const service = createProjectService({
        registryPath: path.join(tmp, 'projects.json'),
        onError,
        fs: {
          ...fsMod,
          rename: (async (from: string, to: string) => {
            if (path.basename(to) === '_ai_hub') throw new Error('mock publish failure');
            return fsMod.rename(from, to);
          }) as typeof fsMod.rename,
        },
      });
      const picked = path.join(tmp, 'picked');
      await mkdir(picked);
      await writeFile(path.join(picked, 'GPT.md'), '원본');
      expect((await service.create(request(picked))).ok).toBe(false);
      expect(await readdir(picked)).toEqual(['GPT.md']);
      expect(await readFile(path.join(picked, 'GPT.md'), 'utf8')).toBe('원본');
      // 새로 만들던 폴더는 통째로 사라진다.
      const fresh = path.join(tmp, 'fresh');
      expect((await service.create(request(fresh))).ok).toBe(false);
      expect((await readdir(tmp)).sort()).toEqual(['picked']);
      expect((await service.list()).projects).toEqual([]);
      expect(onError).toHaveBeenCalledTimes(2);
    } finally { await rm(tmp, { recursive: true, force: true }); }
  });
});
