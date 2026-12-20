/**
 * TASK-320 REQ-3 / TASK-359: C-02 3.7.0 108채널 · 신규 4채널 Zod · full-access 전역 기본값 금지 · ComputerUseSettings 5-AI.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { IPC, IPC_CONTRACT_VERSION } from '../../../contracts/ipc-channels';
import { PROTOCOL_ENGINE_CONTRACT_VERSION } from '../../../contracts/protocol-engine';
import { ALL_CHANNELS, EVENT_CHANNELS, INVOKE_CHANNELS, SEND_CHANNELS } from '../../../src/main/ipc/channels';
import { GLOBAL_SETTINGS_SCHEMA, INVOKE_SCHEMAS } from '../../../src/main/ipc/schemas';

describe('C-02 3.10.0 118채널', () => {
  it('버전과 채널 수가 3.10.0 / invoke 86 · send 7 · event 25 = 118이다', () => {
    expect(IPC_CONTRACT_VERSION).toBe('3.10.0');
    expect(PROTOCOL_ENGINE_CONTRACT_VERSION).toBe('1.9.0');
    expect(INVOKE_CHANNELS).toHaveLength(86);
    expect(SEND_CHANNELS).toHaveLength(7);
    expect(EVENT_CHANNELS).toHaveLength(25);
    expect(ALL_CHANNELS).toHaveLength(118);
    expect(new Set(ALL_CHANNELS).size).toBe(118);
  });

  it('신규 4채널이 허용 목록에 있다', () => {
    expect(INVOKE_CHANNELS).toEqual(expect.arrayContaining(['chat:compact', 'chat:commands', 'computer-use:grant']));
    expect(EVENT_CHANNELS).toContain('computer-use:state');
    expect(IPC.chatCompact).toBe('chat:compact');
    expect(IPC.chatCommands).toBe('chat:commands');
    expect(IPC.computerUseGrant).toBe('computer-use:grant');
    expect(IPC.computerUseState).toBe('computer-use:state');
  });
});

describe('신규 Invoke Zod', () => {
  it('chat:compact · chat:commands · computer-use:grant strict 스키마', () => {
    expect(INVOKE_SCHEMAS['chat:compact'].safeParse({ sessionId: 's1' }).success).toBe(true);
    expect(INVOKE_SCHEMAS['chat:compact'].safeParse({ sessionId: 's1', instructions: '짧게' }).success).toBe(true);
    expect(INVOKE_SCHEMAS['chat:compact'].safeParse({ sessionId: 's1', extra: true }).success).toBe(false);
    expect(INVOKE_SCHEMAS['chat:commands'].safeParse({ sessionId: 's1' }).success).toBe(true);
    expect(INVOKE_SCHEMAS['chat:commands'].safeParse({}).success).toBe(false);
    expect(INVOKE_SCHEMAS['computer-use:grant'].safeParse({ sessionId: 's1', action: 'grant' }).success).toBe(true);
    expect(INVOKE_SCHEMAS['computer-use:grant'].safeParse({ sessionId: 's1', action: 'revoke', taskId: null }).success).toBe(true);
    expect(INVOKE_SCHEMAS['computer-use:grant'].safeParse({ sessionId: 's1', action: 'lock' }).success).toBe(false);
  });

  it('세션 권한 모드는 full-access를 허용하고 전역 기본값은 거부한다', () => {
    expect(INVOKE_SCHEMAS['chat:set-permission-mode'].safeParse({ sessionId: 's1', mode: 'full-access' }).success).toBe(true);
    expect(INVOKE_SCHEMAS['chat:set-permission-mode'].safeParse({ sessionId: 's1', mode: 'proactive' }).success).toBe(true);
    const global = INVOKE_SCHEMAS['settings:global-update'];
    expect(global.safeParse({ patch: { defaultPermissionMode: 'proactive' } }).success).toBe(true);
    expect(global.safeParse({ patch: { defaultPermissionMode: 'full-access' } }).success).toBe(false);
  });

  it('ComputerUseSettings에 grok·agy·copilot 선택 필드가 있다', () => {
    const parsed = GLOBAL_SETTINGS_SCHEMA.safeParse({
      theme: 'nocturne', defaultStartView: 'office', officeTimeMode: 'auto', officeAnimation: '2fps',
      quotaTiredMaxPct: 30, quotaOverheatedMaxPct: 15, allowAutoRecommendHighCost: false,
      fallbackPlans: { claude: 'pro', codex: 'free', gemini: 'free', copilot: 'disabled' },
      notifications: { onApproval: true, onReportComplete: true, onQuotaAlert: true },
      defaultProjectsDir: '', terminalFontSize: 14,
      computerUse: { claude: true, grok: true, agy: false, copilot: true },
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.computerUse).toEqual({ claude: true, grok: true, agy: false, copilot: true });
    expect(INVOKE_SCHEMAS['settings:global-update'].safeParse({
      patch: { computerUse: { claude: true, grok: 1 } },
    }).success).toBe(false);
  });
});

describe('app-services 4채널 배선', () => {
  it('chat:compact · chat:commands · computer-use:grant 핸들러와 E-STOP 거부가 있다', () => {
    const source = readFileSync(path.resolve(__dirname, '../../../src/main/ipc/app-services.ts'), 'utf8');
    expect(source).toContain("'chat:compact': request => chat.compactSession");
    expect(source).toContain("'chat:commands': async request => chat.getSessionCommands");
    expect(source).toContain("'computer-use:grant':");
    expect(source).toContain("error: 'estop'");
    expect(source).toContain("error: 'locked'");
    expect(source).toContain("options.push('computer-use:state'");
    expect(source).toContain('computerUseMcpServer');
  });
});

describe('TASK-324 TASK-319 모듈 배선', () => {
  const source = readFileSync(path.resolve(__dirname, '../../../src/main/ipc/app-services.ts'), 'utf8');
  const settingsSrc = readFileSync(path.resolve(__dirname, '../../../src/main/projects/global-settings.ts'), 'utf8');
  const schemaSrc = readFileSync(path.resolve(__dirname, '../../../src/main/ipc/schemas.ts'), 'utf8');

  it('control-guard · Discord REST · Discord 알림이 앱 실행 경로에 있다', () => {
    expect(source).toContain('createComputerUseControlGuard');
    expect(source).toContain('cuGuard.onEstopActivated');
    expect(source).toContain('cuGuard.grantOnce');
    expect(source).toContain('extractDiscordNotices');
    expect(source).toContain('remoteApproval.sendNotice');
    expect(source).toContain('postNotice');
    expect(source).toContain('createDiscordRest');
    expect(settingsSrc).toContain('sanitizeDefaultGlobalPermissionMode');
    expect(schemaSrc).toContain('coerceStoredGlobalPermissionMode');
  });

  it('파일 스키마는 full-access 전역값을 proactive로 되돌리고 IPC 갱신은 거부한다', () => {
    const parsed = GLOBAL_SETTINGS_SCHEMA.safeParse({
      theme: 'nocturne', defaultStartView: 'office', officeTimeMode: 'auto', officeAnimation: '2fps',
      quotaTiredMaxPct: 30, quotaOverheatedMaxPct: 15, allowAutoRecommendHighCost: false,
      fallbackPlans: { claude: 'pro', codex: 'free', gemini: 'free', copilot: 'disabled' },
      notifications: { onApproval: true, onReportComplete: true, onQuotaAlert: true },
      defaultProjectsDir: '', terminalFontSize: 14,
      defaultPermissionMode: 'full-access',
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.defaultPermissionMode).toBe('proactive');
    expect(INVOKE_SCHEMAS['settings:global-update'].safeParse({ patch: { defaultPermissionMode: 'full-access' } }).success).toBe(false);
  });
});

describe('TASK-324 resume-rejected 롤백·재시도', () => {
  it('applyHeadResumeMarker가 already.delete와 3초·8초 재시도를 쓴다', () => {
    const source = readFileSync(path.resolve(__dirname, '../../../src/main/ipc/app-services.ts'), 'utf8');
    expect(source).toContain('runResumeDispatchSubmissions');
    expect(source).toContain('재개 배정 실패');
    const helper = readFileSync(path.resolve(__dirname, '../../../src/main/chat/resume-dispatch.ts'), 'utf8');
    expect(helper).toContain('RESUME_RETRY_DELAYS_MS = [3_000, 8_000]');
    expect(helper).toContain('already.delete(job.taskId)');
  });
});

describe('TASK-328 version-brief Head handover 배선', () => {
  const source = readFileSync(path.resolve(__dirname, '../../../src/main/ipc/app-services.ts'), 'utf8');

  it('version-brief 순수 모듈과 last-briefed-version.json을 restart-check에 연결한다', () => {
    expect(source).toContain("from '../restart/version-brief'");
    expect(source).toContain('checkAppVersionUpgrade');
    expect(source).toContain('extractVersionPatchNotes');
    expect(source).toContain('formatVersionUpgradeHandover');
    expect(source).toContain('markVersionBriefed');
    expect(source).toContain("last-briefed-version.json");
    expect(source).toContain('guide-product-manual.md');
    expect(source).toContain('takeVersionUpgradeHandover');
    expect(source).toContain('combineRestartHandover(takeVersionUpgradeHandover(), restartReport)');
  });

  it('첫 설치는 브리핑 없이 기준 버전만 저장하고, 업그레이드는 handover에 합친다', () => {
    expect(source).toContain('hasExistingProjects: existingProjectsAtBoot');
    expect(source).toContain('if (checked.previousVersion === null) markVersionBriefed(versionBriefStateFile, currentVersion)');
    expect(source).toContain('app.getVersion()');
    expect(source).toContain("options.updater?.currentVersion");
    expect(source).toContain("path.resolve(__dirname, '../../../package.json')");
  });
});
