/**
 * TASK-425 (`DEC-530` · `Q-349: 1안`): `TASK-424` 실기 평가에서 발견된 UX 버그 2건 회귀 테스트.
 * - REQ-1: 마법사 2단계 `project:create`에서 명시 변경한 요금제(`claude: 'disabled'` 등)를
 *   `settings.planOverrides`에 영속화해 `resolveGlobalPlansFromQuota` + `recommendOrgRoles`에 즉시 반영.
 * - REQ-2: Set-UP 1단계 `applyAnswerToPlan` / `splitFeatures`가 괄호 안 `/`를 자르지 않고,
 *   명시적 라벨 섹션(`목표:` / `대상:` / `핵심 MVP:` / `스택:` / `제외:`)이 2개 이상이면 축별로 분리.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { PersonalPlansConfig } from '../../contracts/ipc-channels';
import { AdapterError, resolveNpmCmdShim, wrapForWindows } from '../../src/main/adapters/common';
import { resolveSpawnTarget } from '../../src/main/protocol/core/process-runner';
import { computeWizardPlanOverrides } from '../../src/main/ipc/app-services';
import { resolveGlobalPlansFromQuota, type GlobalPlanQuota } from '../../src/main/projects/registry';
import { applyAnswerToPlan, emptyAxes, emptyPlanSummary } from '../../src/main/setup-session/interview';
import { recommendOrgRoles } from '../../src/main/setup-session/org';

const APP_SERVICES_PATH = join(__dirname, '..', '..', 'src', 'main', 'ipc', 'app-services.ts');
const USE_GLOBAL_PATH = join(__dirname, '..', '..', 'src', 'renderer', 'data', 'useGlobal.ts');
const APP_TSX_PATH = join(__dirname, '..', '..', 'src', 'renderer', 'App.tsx');

describe('TASK-425 REQ-1: 마법사 2단계 비활성 AI planOverrides 영속화 및 조직도 제외', () => {
  const detectedQuota: GlobalPlanQuota = {
    claude: { installed: true, source: 'cli', detectedPlan: 'max' },
    codex: { installed: true, source: 'cli', detectedPlan: 'plus' },
    agy: { installed: true, source: 'cli', detectedPlan: 'pro' },
    copilot: { installed: true, source: 'cli', detectedPlan: 'pro_student' },
    deepseek: { installed: false, source: 'unavailable', detectedPlan: null },
    grok: { installed: false, source: 'unavailable', detectedPlan: null },
  };
  const fallbackPlans: PersonalPlansConfig = {
    claude: 'pro',
    codex: 'free',
    gemini: 'free',
    copilot: 'disabled',
    deepseek: 'disabled',
    grok: 'disabled',
  };

  it('claude를 disabled로 변경하면 planOverrides.claude === "disabled"가 병합되고 조직도에서 Claude가 제외된다', () => {
    const baseline = resolveGlobalPlansFromQuota(detectedQuota, { fallbackPlans, planOverrides: undefined });
    expect(baseline.claude).toBe('max');

    const requested: PersonalPlansConfig = { ...baseline, claude: 'disabled' };
    const nextOverrides = computeWizardPlanOverrides(requested, baseline, undefined);
    expect(nextOverrides).toEqual({ claude: 'disabled' });

    const resolvedAfter = resolveGlobalPlansFromQuota(detectedQuota, { fallbackPlans, planOverrides: nextOverrides ?? undefined });
    expect(resolvedAfter.claude).toBe('disabled');
    expect(resolvedAfter.codex).toBe('plus');
    expect(resolvedAfter.gemini).toBe('pro');

    const roles = recommendOrgRoles(resolvedAfter, 'recommended');
    expect(roles.length).toBeGreaterThan(0);
    expect(roles.some((role) => role.cli === 'claude')).toBe(false);
    expect(roles.some((role) => role.cli === 'codex')).toBe(true);
  });

  it('기존 planOverrides를 유지하면서 변경된 키만 갱신하고, 변경이 없으면 null을 반환한다', () => {
    const baseline = resolveGlobalPlansFromQuota(detectedQuota, {
      fallbackPlans,
      planOverrides: { codex: 'pro_200' },
    });
    expect(computeWizardPlanOverrides(baseline, baseline, { codex: 'pro_200' })).toBeNull();

    const nextOverrides = computeWizardPlanOverrides(
      { ...baseline, claude: 'disabled' },
      baseline,
      { codex: 'pro_200' },
    );
    expect(nextOverrides).toEqual({ codex: 'pro_200', claude: 'disabled' });
  });

  it('app-services.ts project:create 핸들러가 create 성공 후 refreshRoleSummary 전에 planOverrides를 반영한다', () => {
    const src = readFileSync(APP_SERVICES_PATH, 'utf8');
    const createStart = src.indexOf("'project:create': async (request) => {");
    const openStart = src.indexOf("'project:open': async (request) => {");
    expect(createStart).toBeGreaterThan(-1);
    expect(openStart).toBeGreaterThan(createStart);
    const handler = src.slice(createStart, openStart);

    const createCallIdx = handler.indexOf('const result = await projects.create(request);');
    const overrideCallIdx = handler.indexOf('computeWizardPlanOverrides(request.plans, baselinePlans, currentSettings.planOverrides)');
    const updateCallIdx = handler.indexOf('await settings.update({ patch: { planOverrides: nextOverrides } });');
    const refreshCallIdx = handler.indexOf('await refreshRoleSummary(result.project)');

    expect(createCallIdx).toBeGreaterThan(-1);
    expect(overrideCallIdx).toBeGreaterThan(createCallIdx);
    expect(updateCallIdx).toBeGreaterThan(overrideCallIdx);
    expect(refreshCallIdx).toBeGreaterThan(updateCallIdx);
  });
});

describe('TASK-425 REQ-2: 괄호 내 / 분할 방지 및 라벨 섹션 분리 추출', () => {
  it('괄호 안의 / 구분자를 자르지 않고 괄호 바깥 구분자에서만 핵심 기능을 나눈다', () => {
    const input = '팀 일정 웹 보드입니다. 핵심 기능은 F1 작업 추가, F2 3열 칸반 보드(대기/진행 중/완료), F3 필터(전체/미완료)입니다.';
    const result = applyAnswerToPlan(emptyPlanSummary(), input, emptyAxes());

    expect(result.mvpFeatures).toContain('F1 작업 추가');
    expect(result.mvpFeatures).toContain('F2 3열 칸반 보드(대기/진행 중/완료)');
    expect(result.mvpFeatures).toContain('F3 필터(전체/미완료)입니다');
    expect(result.mvpFeatures.some((item) => item === 'F2 3열 칸반 보드(대기')).toBe(false);
  });

  it('한 문단 내 명시적 라벨 섹션 2개 이상을 축별로 깔끔하게 분리한다', () => {
    const input =
      '목표: 팀 작업 관리 웹 앱 대상: 소규모 개발팀 핵심 MVP: F1 할 일 등록, F2 3열 칸반 보드(대기/진행 중/완료) 스택: HTML/CSS/JS, SQLite 제외: 네이티브 모바일 앱';
    const result = applyAnswerToPlan(emptyPlanSummary(), input, emptyAxes());

    expect(result.goal).toBe('팀 작업 관리 웹 앱');
    expect(result.audience).toBe('소규모 개발팀');
    expect(result.audience).not.toContain('목표:');
    expect(result.audience).not.toContain('HTML/CSS/JS');
    expect(result.mvpFeatures).toEqual(['F1 할 일 등록', 'F2 3열 칸반 보드(대기/진행 중/완료)']);
    expect(result.stackAndConstraints).toBe('HTML/CSS/JS, SQLite');
    expect(result.outOfScope).toBe('네이티브 모바일 앱');
  });

  it('괄호 안 콜론(예: ...)은 라벨 구분자로 오인하지 않는다', () => {
    const input = '목표: 데일리 체크인 앱(예: 오전/오후) 대상: 원격 근무 팀';
    const result = applyAnswerToPlan(emptyPlanSummary(), input, emptyAxes());

    expect(result.goal).toBe('데일리 체크인 앱(예: 오전/오후)');
    expect(result.audience).toBe('원격 근무 팀');
  });
});

describe('TASK-428: 프로젝트 생성 직후 전역 설정 재조회로 planOverrides 즉시 동기화', () => {
  it('useGlobal.ts가 선택적 refreshSettings를 정의·반환하고 오류 시 크래시 없이 무시한다', () => {
    const src = readFileSync(USE_GLOBAL_PATH, 'utf8');
    expect(src).toContain('refreshSettings?(): Promise<void>;');

    const fnStart = src.indexOf('const refreshSettings = useCallback(async (): Promise<void> => {');
    const fnEnd = src.indexOf('const updateSettings = useCallback(', fnStart);
    expect(fnStart).toBeGreaterThan(-1);
    expect(fnEnd).toBeGreaterThan(fnStart);
    const fnBody = src.slice(fnStart, fnEnd);

    expect(fnBody).toContain('if (ipc === null) return;');
    expect(fnBody).toContain("ipc.invoke('settings:global-read', {})");
    expect(fnBody).toContain('setSettings(mergeSettings(DEFAULT_GLOBAL_SETTINGS, r.settings));');
    expect(fnBody).toContain('catch');

    expect(src).toMatch(/return\s*\{[^}]*\brefreshSettings\b[^}]*\};/);
  });

  it('App.tsx onCreated 핸들러가 global.refreshSettings?.()를 호출한다', () => {
    const src = readFileSync(APP_TSX_PATH, 'utf8');
    const start = src.indexOf('const onCreated = (p: ProjectSummary, topic = \'\') => {');
    const end = src.indexOf('const onDiagnosed = useCallback(', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const handler = src.slice(start, end);

    expect(handler).toContain('void global.refreshSettings?.();');
  });
});

describe('TASK-430: Windows npm .cmd 쉼 직접 Node 실행 해소', () => {
  const tempDirs: string[] = [];

  function makeTempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'aistro-task430-'));
    tempDirs.push(dir);
    return dir;
  }

  function createNpmShim(dir: string, cmdName: string, relScriptPath: string): { cmdPath: string; scriptPath: string } {
    const cmdPath = join(dir, cmdName);
    const scriptPath = win32.resolve(dir, relScriptPath);
    mkdirSync(win32.dirname(scriptPath), { recursive: true });
    writeFileSync(scriptPath, 'console.log("ok");\n', 'utf8');
    const shimBody = [
      '@ECHO off',
      'GOTO start',
      ':find_dp0',
      'SET dp0=%~dp0',
      'EXIT /b',
      ':start',
      'SETLOCAL',
      'CALL :find_dp0',
      '',
      'IF EXIST "%dp0%\\node.exe" (',
      '  SET "_prog=%dp0%\\node.exe"',
      ') ELSE (',
      '  SET "_prog=node"',
      '  SET PATHEXT=%PATHEXT:;.JS;=;%',
      ')',
      '',
      `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${relScriptPath}" %*`,
      '',
    ].join('\r\n');
    writeFileSync(cmdPath, shimBody, 'utf8');
    return { cmdPath, scriptPath };
  }

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
    }
  });

  const codexMcpArgs = [
    'app-server',
    '-c',
    'features.computer_use=false',
    '-c',
    'mcp_servers."ai_stro_desktop".command="C:\\Users\\dev\\AppData\\Local\\Programs\\AI-Stro\\AI-Stro.exe"',
    '-c',
    'mcp_servers."ai_stro_desktop".args=["--mcp-desktop"]',
  ];

  it('표준 npm codex.cmd 쉼은 wrapForWindows와 resolveSpawnTarget 모두 cmd.exe 없이 node 직접 실행으로 해소한다', () => {
    const dir = makeTempDir();
    const { cmdPath, scriptPath } = createNpmShim(dir, 'codex.cmd', 'node_modules\\@openai\\codex\\bin\\codex.js');

    expect(wrapForWindows(cmdPath, codexMcpArgs, 'cmd.exe')).toEqual({
      command: 'node',
      args: [scriptPath, ...codexMcpArgs],
    });
    expect(resolveSpawnTarget(cmdPath, codexMcpArgs, 'win32', 'cmd.exe')).toEqual({
      command: 'node',
      args: [scriptPath, ...codexMcpArgs],
    });
  });

  it('같은 디렉터리에 node.exe가 있으면 해당 node.exe 경로로 해소한다', () => {
    const dir = makeTempDir();
    const { cmdPath, scriptPath } = createNpmShim(dir, 'codex.cmd', 'node_modules\\@openai\\codex\\bin\\codex.js');
    const localNode = win32.join(dir, 'node.exe');
    writeFileSync(localNode, '', 'utf8');

    expect(wrapForWindows(cmdPath, codexMcpArgs, 'cmd.exe')).toEqual({
      command: localNode,
      args: [scriptPath, ...codexMcpArgs],
    });
  });

  it('.. 경로 탈출 쉼과 비-npm 일반 .cmd는 null을 반환하고 기존 메타문자 거부를 유지한다', () => {
    const dir = makeTempDir();
    const escapedPath = join(dir, 'escape.cmd');
    const outsideJs = join(dir, 'outside.js');
    writeFileSync(outsideJs, 'console.log("x");\n', 'utf8');
    writeFileSync(
      escapedPath,
      'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\..\\outside.js" %*\r\n',
      'utf8',
    );
    expect(resolveNpmCmdShim(escapedPath, codexMcpArgs)).toBeNull();
    expect(() => wrapForWindows(escapedPath, codexMcpArgs, 'cmd.exe')).toThrow(AdapterError);

    const genericCmd = join(dir, 'plain.cmd');
    writeFileSync(genericCmd, '@echo off\r\necho %*\r\n', 'utf8');
    expect(resolveNpmCmdShim(genericCmd, codexMcpArgs)).toBeNull();
    try {
      wrapForWindows(genericCmd, codexMcpArgs, 'cmd.exe');
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(AdapterError);
      expect((err as AdapterError).code).toBe('UNSAFE_COMMAND');
    }
  });

  it('표준 npm 쉼이어도 인자에 NUL(\\0) 바이트가 포함되면 AdapterError(UNSAFE_COMMAND)를 던진다', () => {
    const dir = makeTempDir();
    const { cmdPath } = createNpmShim(dir, 'codex.cmd', 'node_modules\\@openai\\codex\\bin\\codex.js');

    try {
      wrapForWindows(cmdPath, ['app-server', 'bad\0arg'], 'cmd.exe');
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(AdapterError);
      expect((err as AdapterError).code).toBe('UNSAFE_COMMAND');
    }
  });

  it('존재하지 않는 가짜 경로(C:\\npm\\codex.cmd)는 cmd.exe /d /c 폴백과 메타문자 거부를 유지한다', () => {
    expect(wrapForWindows('C:\\npm\\codex.cmd', ['app-server'], 'cmd.exe')).toEqual({
      command: 'cmd.exe',
      args: ['/d', '/c', 'C:\\npm\\codex.cmd', 'app-server'],
    });
    expect(() => wrapForWindows('C:\\npm\\codex.cmd', codexMcpArgs, 'cmd.exe')).toThrow(AdapterError);
  });
});
