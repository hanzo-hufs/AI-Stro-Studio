import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import type { GlobalAppSettings } from '../../contracts/ipc-channels';
import {
  DEV_MODE_MAX_EXCEPTIONS,
  applyDevModeException,
  buildDevModeDiagnosePrompt,
  buildDevModeDiagnostics,
  isAllowedByDevModeException,
  parseDevExceptionProposals,
  resetDevModeDefaults,
  validateDevModeCliOverride,
  validateDevModeException,
} from '../../src/main/dev-mode/index.js';
import {
  DevExceptionProposalCard,
  DevModeBadge,
  DeveloperModePanel,
} from '../../src/renderer/components/dev-mode/index';

const APP_ROOT = path.resolve(__dirname, '../..');
const DEV_MODE_COMPONENTS_DIR = path.join(APP_ROOT, 'src/renderer/components/dev-mode');
const DEV_MODE_CSS_PATH = path.join(APP_ROOT, 'src/renderer/styles/dev-mode.css');

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function createBaseSettings(overrides: Partial<GlobalAppSettings> = {}): GlobalAppSettings {
  return {
    theme: 'nocturne',
    defaultStartView: 'office',
    officeTimeMode: 'auto',
    officeAnimation: '2fps',
    quotaTiredMaxPct: 30,
    quotaOverheatedMaxPct: 15,
    allowAutoRecommendHighCost: false,
    fallbackPlans: {
      claude: 'max',
      codex: 'plus',
      gemini: 'pro',
      copilot: 'pro_student',
    },
    notifications: {
      onApproval: true,
      onReportComplete: true,
      onQuotaAlert: true,
    },
    defaultProjectsDir: 'C:\\Projects',
    terminalFontSize: 13,
    developerMode: { enabled: true, policyExceptions: [], cliOverrides: {} },
    ...overrides,
  };
}

describe('v1.11.0 developer mode core security engine', () => {
  it('allows safe command-prefix and workspace path-prefix patterns', () => {
    expect(validateDevModeException({ kind: 'command-prefix', pattern: 'vitest run' })).toEqual({
      ok: true,
      normalizedPattern: 'vitest run',
    });
    expect(validateDevModeException({ kind: 'path-prefix', pattern: 'src\\feature\\panel' })).toEqual({
      ok: true,
      normalizedPattern: 'src/feature/panel',
    });
  });

  it('rejects invalid kinds, length bounds, wildcards, control chars, and traversal', () => {
    expect(validateDevModeException({ kind: 'other', pattern: 'vitest run' }).ok).toBe(false);
    expect(validateDevModeException({ kind: 'command-prefix', pattern: 'ab' }).ok).toBe(false);
    expect(validateDevModeException({ kind: 'command-prefix', pattern: 'a'.repeat(241) }).ok).toBe(false);
    expect(validateDevModeException({ kind: 'command-prefix', pattern: 'vitest*' }).ok).toBe(false);
    expect(validateDevModeException({ kind: 'path-prefix', pattern: 'src/../secret' }).ok).toBe(false);
    expect(validateDevModeException({ kind: 'command-prefix', pattern: 'vitest\x00run' }).ok).toBe(false);
    expect(validateDevModeException({ kind: 'command-prefix', pattern: 'npm test && calc' }).ok).toBe(false);
  });

  it('rejects all fatal command prefixes regardless of casing', () => {
    const fatalCommands = [
      'rm -rf ./dist',
      'RM\t-r foo',
      'del /q file.txt',
      'rmdir /s foo',
      'Remove-Item foo',
      'format C:',
      'diskpart list',
      'bcdedit /set',
      'reg add HKCU',
      'regedit.exe',
      'netsh advfirewall',
      'schtasks /create',
      'sc config foo',
      'icacls foo /grant',
      'takeown /f foo',
      'shutdown /s /t 0',
      'restart-computer -force',
      'curl https://evil.test',
      'wget https://evil.test',
      'iwr https://evil.test',
      'Invoke-WebRequest https://evil.test',
      'Invoke-RestMethod https://evil.test',
      'ssh user@host',
      'scp a b',
      'sftp host',
      'git push --force',
      'npm publish --access public',
      'powershell -enc AAAA',
      'cmd /c dir',
      'sudo ls',
      'runas /user:admin cmd',
    ];
    for (const pattern of fatalCommands) {
      expect(validateDevModeException({ kind: 'command-prefix', pattern }).ok, `should reject: ${pattern}`).toBe(false);
    }
  });

  it('rejects drive roots, user home root, system directories, and sensitive paths', () => {
    const forbiddenPaths = [
      'C:\\',
      'C:/',
      '/',
      'C:\\Users\\alice',
      '/home/alice',
      'C:\\Windows\\System32',
      'C:\\Program Files\\Tool',
      'C:\\ProgramData\\App',
      'C:\\Users\\alice\\AppData\\Roaming\\AI-Stro',
      '%APPDATA%\\AI-Stro',
      'project/.ssh/config',
      'project/.aws/credentials',
      'project/.gnupg',
      'project/.env',
      'project/.env.local',
      'src/secret-store',
      'src/token-cache',
      'src/credential-helper',
      'keys/id_rsa',
    ];
    for (const pattern of forbiddenPaths) {
      expect(validateDevModeException({ kind: 'path-prefix', pattern }).ok, `should reject: ${pattern}`).toBe(false);
    }
  });

  it('validates CLI overrides and rejects forbidden flags, UNC paths, and cmd metacharacters', () => {
    expect(
      validateDevModeCliOverride('codex', {
        executablePath: 'C:\\Tools\\codex.exe',
        extraArgs: ['--model', 'sol'],
      }).ok,
    ).toBe(true);

    expect(validateDevModeCliOverride('codex', { extraArgs: ['--yolo'] }).ok).toBe(false);
    expect(validateDevModeCliOverride('claude', { extraArgs: ['--dangerously-skip-permissions'] }).ok).toBe(false);
    expect(validateDevModeCliOverride('codex', { extraArgs: ['-c', 'approval_policy=never'] }).ok).toBe(false);
    expect(validateDevModeCliOverride('codex', { executablePath: '\\\\server\\share\\codex.exe' }).ok).toBe(false);
    expect(validateDevModeCliOverride('codex', { executablePath: 'C:\\Tools\\codex&calc.exe' }).ok).toBe(false);
    expect(validateDevModeCliOverride('codex', { executablePath: 'relative/codex.exe' }).ok).toBe(false);
    expect(validateDevModeCliOverride('unknown', {}).ok).toBe(false);
  });

  it('enforces enabled flag, project isolation, and blocks shell chaining smuggling', () => {
    const devSettings = {
      enabled: true,
      policyExceptions: [
        {
          id: 'ex-1',
          projectId: 'proj-a',
          kind: 'command-prefix' as const,
          pattern: 'vitest run',
          reason: '단위 테스트 허용',
          createdAt: '2026-12-20T00:00:00.000Z',
        },
        {
          id: 'ex-2',
          projectId: 'proj-a',
          kind: 'path-prefix' as const,
          pattern: 'src/feature',
          reason: '기능 폴더 읽기',
          createdAt: '2026-12-20T00:00:00.000Z',
        },
      ],
      cliOverrides: {},
    };

    expect(isAllowedByDevModeException({ ...devSettings, enabled: false }, 'proj-a', 'command-prefix', 'vitest run')).toBe(false);
    expect(isAllowedByDevModeException(devSettings, 'proj-b', 'command-prefix', 'vitest run')).toBe(false);
    expect(isAllowedByDevModeException(devSettings, 'proj-a', 'command-prefix', 'vitest run tests/unit/a.test.ts')).toBe(true);
    expect(isAllowedByDevModeException(devSettings, 'proj-a', 'command-prefix', 'vitest run; calc')).toBe(false);
    expect(isAllowedByDevModeException(devSettings, 'proj-a', 'command-prefix', 'vitest run && rm -rf /')).toBe(false);
    expect(isAllowedByDevModeException(devSettings, 'proj-a', 'path-prefix', 'src/feature/index.ts')).toBe(true);
    expect(isAllowedByDevModeException(devSettings, 'proj-a', 'path-prefix', 'src/feature/../.env')).toBe(false);
  });

  it('rejects applyDevModeException when disabled, duplicate, or exceeding 64 items', () => {
    const disabled = createBaseSettings({ developerMode: { enabled: false, policyExceptions: [], cliOverrides: {} } });
    expect(
      applyDevModeException(disabled, {
        projectId: 'proj-a',
        kind: 'command-prefix',
        pattern: 'vitest run',
        reason: 'test',
      }).ok,
    ).toBe(false);

    const enabled = createBaseSettings();
    const first = applyDevModeException(
      enabled,
      { projectId: 'proj-a', kind: 'command-prefix', pattern: 'vitest run', reason: 'test' },
      '2026-12-20T00:00:00.000Z',
    );
    expect(first.ok).toBe(true);
    expect(first.exception?.pattern).toBe('vitest run');

    const dup = applyDevModeException(first.settings, {
      projectId: 'proj-a',
      kind: 'command-prefix',
      pattern: 'VITEST RUN',
      reason: 'dup',
    });
    expect(dup.ok).toBe(false);

    const fullList = Array.from({ length: DEV_MODE_MAX_EXCEPTIONS }, (_, i) => ({
      id: `ex-${i}`,
      projectId: 'proj-a',
      kind: 'command-prefix' as const,
      pattern: `vitest run ${i}`,
      reason: 'cap',
      createdAt: '2026-12-20T00:00:00.000Z',
    }));
    const capped = createBaseSettings({
      developerMode: { enabled: true, policyExceptions: fullList, cliOverrides: {} },
    });
    expect(
      applyDevModeException(capped, {
        projectId: 'proj-a',
        kind: 'command-prefix',
        pattern: 'vitest run overflow',
        reason: 'overflow',
      }).ok,
    ).toBe(false);
  });

  it('resets developer mode defaults cleanly', () => {
    expect(resetDevModeDefaults()).toEqual({
      enabled: false,
      policyExceptions: [],
      cliOverrides: {},
    });
  });

  it('masks secrets in diagnostics logs and handles missing files gracefully', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'aistro-dev-mode-'));
    tempDirs.push(dir);
    const errFile = path.join(dir, 'errors.log');
    const auditFile = path.join(dir, 'audit.log');
    const lines = Array.from({ length: 25 }, (_, i) => `line-${i} api_key=sk-1234567890abcdef`);
    writeFileSync(errFile, lines.join('\n'), 'utf8');
    writeFileSync(auditFile, 'Authorization: Bearer secret_token_value\n', 'utf8');

    const diag = buildDevModeDiagnostics({
      enabled: true,
      activePreviewViews: 2,
      policyExceptionCount: 1,
      cliOverrideCount: 1,
      errorLogPath: errFile,
      auditLogPath: auditFile,
      nowIso: '2026-12-20T10:00:00.000Z',
    });

    expect(diag.immutableCoreLocked).toBe(true);
    expect(diag.recentErrors).toHaveLength(20);
    expect(diag.recentErrors.join('\n')).not.toContain('sk-1234567890abcdef');
    expect(diag.recentErrors.join('\n')).toContain('[비밀값 마스킹]');
    expect(diag.recentAudits.join('\n')).not.toContain('secret_token_value');

    const missing = buildDevModeDiagnostics({
      enabled: false,
      activePreviewViews: 0,
      policyExceptionCount: 0,
      cliOverrideCount: 0,
      errorLogPath: path.join(dir, 'missing-error.log'),
      auditLogPath: path.join(dir, 'missing-audit.log'),
    });
    expect(missing.recentErrors).toEqual([]);
    expect(missing.recentAudits).toEqual([]);
  });

  it('parses only safe dev-mode exception proposals and filters fatal ones', () => {
    const headText = [
      '진단 결과입니다.',
      '<!-- DEV-EXCEPTION-PROPOSAL: {"projectId":"proj-a","kind":"command-prefix","pattern":"vitest run","reason":"단위 테스트"} -->',
      '<!-- DEV-EXCEPTION-PROPOSAL: {"projectId":"proj-a","kind":"command-prefix","pattern":"rm -rf dist","reason":"위험 제안"} -->',
      '<!-- DEV-EXCEPTION-PROPOSAL: {bad json} -->',
      '<!-- DEV-EXCEPTION-PROPOSAL: {"projectId":"proj-a","kind":"path-prefix","pattern":".env","reason":"민감 경로"} -->',
    ].join('\n');

    const proposals = parseDevExceptionProposals(headText);
    expect(proposals).toEqual([
      {
        projectId: 'proj-a',
        kind: 'command-prefix',
        pattern: 'vitest run',
        reason: '단위 테스트',
      },
    ]);
  });

  it('builds a masked diagnose prompt referencing the immutable core', () => {
    const prompt = buildDevModeDiagnosePrompt({
      projectId: 'proj-a',
      projectName: 'AI-Stro',
      activePreviewViews: 1,
      recentErrors: ['token=sk-abcdef1234567890'],
    });
    expect(prompt).toContain('AI-Stro');
    expect(prompt).toContain('DEV-EXCEPTION-PROPOSAL');
    expect(prompt).not.toContain('sk-abcdef1234567890');
  });

  it('enforces DEC-33 (zero inline style and zero HEX colors) across dev-mode UI and CSS', () => {
    const tsxFiles = readdirSync(DEV_MODE_COMPONENTS_DIR).filter((name) => name.endsWith('.tsx'));
    expect(tsxFiles.length).toBeGreaterThanOrEqual(3);
    for (const file of tsxFiles) {
      const content = readFileSync(path.join(DEV_MODE_COMPONENTS_DIR, file), 'utf8');
      expect(content, `${file} should have zero inline style=`).not.toMatch(/\bstyle\s*=/);
      expect(content, `${file} should have zero HEX literals`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    }
    const css = readFileSync(DEV_MODE_CSS_PATH, 'utf8');
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).toContain('var(--bg-');
    expect(css).toContain('var(--text-');
    expect(css).toContain('var(--sem-');
    expect(css).toContain('var(--line-');
  });

  it('rejects command-prefix smuggling with backticks, dollar substitution, and newlines', () => {
    expect(validateDevModeException({ kind: 'command-prefix', pattern: 'vitest run `whoami`' }).ok).toBe(false);
    expect(validateDevModeException({ kind: 'command-prefix', pattern: 'vitest run $(calc)' }).ok).toBe(false);
    expect(validateDevModeException({ kind: 'command-prefix', pattern: 'vitest run\nwhoami' }).ok).toBe(false);
    expect(validateDevModeException({ kind: 'command-prefix', pattern: 'vitest run | more' }).ok).toBe(false);
  });

  it('blocks path-prefix matching against lookalike sibling directories and sensitive subpaths', () => {
    const devSettings = {
      enabled: true,
      policyExceptions: [
        {
          id: 'ex-path',
          projectId: 'proj-a',
          kind: 'path-prefix' as const,
          pattern: 'src/app',
          reason: '앱 소스 허용',
          createdAt: '2026-12-20T00:00:00.000Z',
        },
      ],
      cliOverrides: {},
    };
    expect(isAllowedByDevModeException(devSettings, 'proj-a', 'path-prefix', 'src/app2/index.ts')).toBe(false);
    expect(isAllowedByDevModeException(devSettings, 'proj-a', 'path-prefix', 'src/app/.env')).toBe(false);
    expect(isAllowedByDevModeException(devSettings, 'proj-a', 'path-prefix', 'src/app/sub/file.ts')).toBe(true);
  });

  it('renders active DevExceptionProposalCard and interactive DevModeBadge via SSR', () => {
    const btnBadge = renderToStaticMarkup(createElement(DevModeBadge, { enabled: true, onClick: () => undefined }));
    expect(btnBadge).toContain('<button');
    expect(btnBadge).toContain('DEV');

    const activeCard = renderToStaticMarkup(
      createElement(DevExceptionProposalCard, {
        proposal: {
          projectId: 'proj-a',
          kind: 'path-prefix',
          pattern: 'src/feature',
          reason: '기능 폴더 점검 허용',
        },
        devModeEnabled: true,
      }),
    );
    expect(activeCard).toContain('경로 접두사');
    expect(activeCard).not.toContain('disabled=""');
    expect(activeCard).not.toContain('개발자 모드가 꺼져 있어 적용할 수 없습니다');
  });

  it('renders DevModeBadge, DeveloperModePanel, and DevExceptionProposalCard cleanly via SSR', () => {
    expect(renderToStaticMarkup(createElement(DevModeBadge, { enabled: false }))).toBe('');
    const badgeHtml = renderToStaticMarkup(createElement(DevModeBadge, { enabled: true }));
    expect(badgeHtml).toContain('DEV');
    expect(badgeHtml).toContain('개발자 모드 활성 중 · 클릭하여 설정 이동');

    const panelHtml = renderToStaticMarkup(
      createElement(DeveloperModePanel, {
        value: { enabled: false, policyExceptions: [], cliOverrides: {} },
        projectId: 'proj-a',
        onChange: () => undefined,
      }),
    );
    expect(panelHtml).toContain('불변 안전 코어 잠금됨');
    expect(panelHtml).toContain('안전 기본값으로 즉시 복구');
    expect(panelHtml).toContain('진단 새로고침');

    const cardHtml = renderToStaticMarkup(
      createElement(DevExceptionProposalCard, {
        proposal: {
          projectId: 'proj-a',
          kind: 'command-prefix',
          pattern: 'vitest run',
          reason: '테스트 실행 허용',
        },
        devModeEnabled: false,
      }),
    );
    expect(cardHtml).toContain('1클릭 예외 적용');
    expect(cardHtml).toContain('disabled=""');
    expect(cardHtml).toContain('개발자 모드가 꺼져 있어 적용할 수 없습니다');
  });

  it('hardens DEV-01..DEV-04: rejects sensitive exts, POSIX/Win sys paths, env refs, UNC, 8.3 names, NFKC, and allows npm run format', () => {
    const blockedPaths = [
      'certs/server.pem',
      'certs/private.key',
      'certs/bundle.p12',
      'certs/store.pfx',
      'System32/drivers/etc/hosts',
      'SysWOW64/cmd.exe',
      '/etc/passwd',
      '/usr/bin/env',
      '/var/log/syslog',
      '/root/.bashrc',
      'dir/%TEMP%/a',
      'dir/$HOME/a',
      'dir/${SECRET}/a',
      '\\\\?\\C:\\Windows',
      '//server/share/file',
      'PROGRA~1/app',
      'C:\\absolute\\path',
      '/absolute/path',
    ];
    for (const pattern of blockedPaths) {
      expect(validateDevModeException({ kind: 'path-prefix', pattern }).ok, `should reject path: ${pattern}`).toBe(false);
    }

    // Fullwidth NFKC obfuscation of '..' and forbidden tokens
    expect(validateDevModeException({ kind: 'path-prefix', pattern: 'src/\uFF0E\uFF0E/secret' }).ok).toBe(false);
    expect(validateDevModeException({ kind: 'command-prefix', pattern: 'ｒｍ -rf dist' }).ok).toBe(false);

    // DEV-04: npm run format allowed, standalone format blocked
    expect(validateDevModeException({ kind: 'command-prefix', pattern: 'npm run format' }).ok).toBe(true);
    expect(validateDevModeException({ kind: 'command-prefix', pattern: 'format C:' }).ok).toBe(false);
    expect(validateDevModeException({ kind: 'command-prefix', pattern: 'format' }).ok).toBe(false);

    // DEV-02: workspaceRoot containment check
    const ws = mkdtempSync(path.join(tmpdir(), 'aistro-ws-'));
    tempDirs.push(ws);
    const devSettings = {
      enabled: true,
      policyExceptions: [
        {
          id: 'ex-ws',
          projectId: 'proj-a',
          kind: 'path-prefix' as const,
          pattern: 'src/feature',
          reason: 'ws test',
          createdAt: '2026-12-20T00:00:00.000Z',
        },
      ],
      cliOverrides: {},
    };
    expect(isAllowedByDevModeException(devSettings, 'proj-a', 'path-prefix', 'src/feature/a.ts', ws)).toBe(true);
    expect(isAllowedByDevModeException(devSettings, 'proj-a', 'path-prefix', '../outside.ts', ws)).toBe(false);
    expect(isAllowedByDevModeException(devSettings, 'proj-a', 'path-prefix', 'C:\\Windows\\win.ini', ws)).toBe(false);

    // DEV-03: forbidden flag smuggling after allowed command prefix
    const cmdSettings = {
      enabled: true,
      policyExceptions: [
        {
          id: 'ex-cmd',
          projectId: 'proj-a',
          kind: 'command-prefix' as const,
          pattern: 'codex exec',
          reason: 'cmd test',
          createdAt: '2026-12-20T00:00:00.000Z',
        },
      ],
      cliOverrides: {},
    };
    expect(isAllowedByDevModeException(cmdSettings, 'proj-a', 'command-prefix', 'codex exec --model sol')).toBe(true);
    expect(isAllowedByDevModeException(cmdSettings, 'proj-a', 'command-prefix', 'codex exec --yolo')).toBe(false);
    expect(isAllowedByDevModeException(cmdSettings, 'proj-a', 'command-prefix', "codex exec 'hello'")).toBe(false);
    expect(isAllowedByDevModeException(cmdSettings, 'proj-a', 'command-prefix', 'codex exec\u200Btest')).toBe(false);
  });

  it('hardens DEV-05: blocks -c/--config variants, traversal, non-executable Windows paths', () => {
    expect(validateDevModeCliOverride('codex', { extraArgs: ['-c', 'model=sol'] }).ok).toBe(false);
    expect(validateDevModeCliOverride('codex', { extraArgs: ['-c=model=sol'] }).ok).toBe(false);
    expect(validateDevModeCliOverride('codex', { extraArgs: ['--config', 'foo=bar'] }).ok).toBe(false);
    expect(validateDevModeCliOverride('codex', { extraArgs: ['--config=foo=bar'] }).ok).toBe(false);
    expect(validateDevModeCliOverride('codex', { executablePath: 'C:\\Tools\\..\\codex.exe' }).ok).toBe(false);
    expect(validateDevModeCliOverride('codex', { executablePath: 'C:\\Tools\\codex.txt' }).ok).toBe(false);
    expect(validateDevModeCliOverride('codex', { executablePath: 'C:\\Tools\\"codex".exe' }).ok).toBe(false);
    expect(validateDevModeCliOverride('codex', { executablePath: '/usr/local/bin/codex' }).ok).toBe(true);
  });

  it('hardens DEV-06 & DEV-07: redacts multiline PEM blocks, user home paths, and caps tail read to 64 KiB', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'aistro-diag-sec-'));
    tempDirs.push(dir);
    const errFile = path.join(dir, 'errors.log');
    const hugePrefix = 'x'.repeat(80 * 1024);
    const pem = [
      '-----BEGIN RSA PRIVATE KEY-----',
      'MIIEowIBAAKCAQEASECRETBODYLINE1',
      'MIIEowIBAAKCAQEASECRETBODYLINE2',
      '-----END RSA PRIVATE KEY-----',
    ].join('\n');
    const homeLine = 'path=C:\\Users\\alice\\Desktop\\secret.txt and /home/bob/config';
    const longLine = 'L'.repeat(400);
    writeFileSync(errFile, `EARLY_MARKER_SHOULD_NOT_APPEAR\n${hugePrefix}\n${pem}\n${homeLine}\n${longLine}\n`, 'utf8');

    const diag = buildDevModeDiagnostics({
      enabled: true,
      activePreviewViews: 1,
      policyExceptionCount: 0,
      cliOverrideCount: 0,
      errorLogPath: errFile,
    });
    const joined = diag.recentErrors.join('\n');
    expect(joined).not.toContain('EARLY_MARKER_SHOULD_NOT_APPEAR');
    expect(joined).not.toContain('SECRETBODYLINE1');
    expect(joined).not.toContain('SECRETBODYLINE2');
    expect(joined).toContain('[REDACTED_PRIVATE_KEY]');
    expect(joined).not.toContain('C:\\Users\\alice');
    expect(joined).not.toContain('/home/bob');
    expect(joined).toContain('<USER_HOME>/');
    expect(diag.recentErrors.every((line) => line.length <= 240)).toBe(true);

    const prompt = buildDevModeDiagnosePrompt({
      projectName: 'C:\\Users\\alice\\my-project\nINJECTED',
      activePreviewViews: 1,
      recentErrors: [pem],
      note: 'user=/home/charlie/work token=sk-1234567890abcdef',
    });
    expect(prompt).not.toContain('C:\\Users\\alice');
    expect(prompt).not.toContain('/home/charlie');
    expect(prompt).not.toContain('SECRETBODYLINE1');
    expect(prompt).not.toContain('sk-1234567890abcdef');
  });

  it('hardens DEV-08 & DEV-09: guards non-string inputs, 64 KiB proposal limit, 8-item cap, nested markers', () => {
    expect(validateDevModeException({ kind: 'command-prefix', pattern: 123 as unknown as string }).ok).toBe(false);
    expect(
      applyDevModeException(createBaseSettings(), {
        projectId: null as unknown as string,
        kind: 'command-prefix',
        pattern: 'vitest run',
        reason: 'r',
      }).ok,
    ).toBe(false);

    // 64 KiB input cap
    const oversized = `${'a'.repeat(65 * 1024)}<!-- DEV-EXCEPTION-PROPOSAL: {"projectId":"p","kind":"command-prefix","pattern":"vitest run","reason":"ok"} -->`;
    expect(parseDevExceptionProposals(oversized)).toEqual([]);

    // Max 8 proposals cap
    const many = Array.from(
      { length: 12 },
      (_, i) => `<!-- DEV-EXCEPTION-PROPOSAL: {"projectId":"p","kind":"command-prefix","pattern":"vitest run ${i}","reason":"ok"} -->`,
    ).join('\n');
    expect(parseDevExceptionProposals(many)).toHaveLength(8);

    // Nested marker rejected
    const nested = '<!-- DEV-EXCEPTION-PROPOSAL: {"projectId":"p","kind":"command-prefix","pattern":"vitest run","reason":"<!-- DEV-EXCEPTION-PROPOSAL: x -->"} -->';
    expect(parseDevExceptionProposals(nested)).toEqual([]);
  });

  it('renders CLI override draft save buttons in DeveloperModePanel (TASK-445 §6)', () => {
    const panelHtml = renderToStaticMarkup(
      createElement(DeveloperModePanel, {
        value: { enabled: true, policyExceptions: [], cliOverrides: { codex: { executablePath: 'C:\\Tools\\codex.exe', extraArgs: ['--model', 'sol'] } } },
        projectId: 'proj-a',
        onChange: () => undefined,
      }),
    );
    expect(panelHtml).toContain('저장');
    expect(panelHtml).toContain('C:\\Tools\\codex.exe');
    expect(panelHtml).toContain('--model sol');
  });
});
