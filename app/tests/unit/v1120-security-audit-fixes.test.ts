/**
 * TASK-473: TASK-472 적대적 보안 교차 감사(SEC-01 ~ SEC-10) 공격·회귀 테스트.
 */
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OFFICIAL_PRESETS } from '../../src/main/mcp-toolbox/catalog';
import { writeMergedClaudeMcpConfig } from '../../src/main/mcp-toolbox/claude-config';
import { testMcpServerConnection } from '../../src/main/mcp-toolbox/connection-test';
import { MCP_SENSITIVE_STRIP_ENV_KEYS, sanitizeMcpChildEnv } from '../../src/main/mcp-toolbox/policy';
import { createAssetRegistry } from '../../src/main/preview/asset-registry';
import { createIsolatedViewManager, type ViewLike } from '../../src/main/preview/isolated-view';
import { readPreviewStaticAsset } from '../../src/main/preview/safe-path';
import { createHeadChatBridge, parseDiscordCallMarker } from '../../src/main/remote-approval/discord/head-chat-bridge';
import { extractResearchCitations } from '../../src/renderer/logic/deep-research-viewer';
// @ts-expect-error ESM .mjs 검증 스크립트 타입 선언 없음
import { verifyPublicHygiene as verifyPublicHygieneRaw } from '../../scripts/verify-public-hygiene.mjs';
import type { RemoteApprovalSettings } from '../../contracts/ipc-channels';

const verifyPublicHygiene = verifyPublicHygieneRaw as (
  repoRoot?: string,
  includedFiles?: readonly string[],
) => { ok: boolean; scannedFiles: number; violations: string[] };

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

describe('SEC-01: MCP 민감 환경변수 확장 차단 및 실제 경로 연결', () => {
  it('확장된 클라우드·외부 서비스 비밀 키를 제거하되 requiredEnv는 보존한다', () => {
    const expectedAdded = [
      'AWS_ACCESS_KEY_ID',
      'AWS_SECRET_ACCESS_KEY',
      'AWS_SESSION_TOKEN',
      'NPM_TOKEN',
      'NODE_AUTH_TOKEN',
      'PERPLEXITY_API_KEY',
      'NOTION_API_KEY',
      'GITHUB_PERSONAL_ACCESS_TOKEN',
      'GOOGLE_OAUTH_CLIENT_SECRET',
      'AZURE_OPENAI_API_KEY',
      'SLACK_BOT_TOKEN',
    ];
    for (const key of expectedAdded) {
      expect(MCP_SENSITIVE_STRIP_ENV_KEYS).toContain(key);
    }

    const parentEnv = {
      PATH: 'C:\\Windows',
      AWS_SECRET_ACCESS_KEY: 'secret-aws',
      NPM_TOKEN: 'npm-secret',
      NODE_AUTH_TOKEN: 'node-secret',
      PERPLEXITY_API_KEY: 'pplx-secret',
      SLACK_BOT_TOKEN: 'xoxb-secret',
    };
    const sanitized = sanitizeMcpChildEnv(parentEnv, ['PERPLEXITY_API_KEY']);
    expect(sanitized.PATH).toBe('C:\\Windows');
    expect(sanitized.PERPLEXITY_API_KEY).toBe('pplx-secret');
    expect(sanitized.AWS_SECRET_ACCESS_KEY).toBeUndefined();
    expect(sanitized.NPM_TOKEN).toBeUndefined();
    expect(sanitized.NODE_AUTH_TOKEN).toBeUndefined();
    expect(sanitized.SLACK_BOT_TOKEN).toBeUndefined();
  });

  it('writeMergedClaudeMcpConfig는 외부 MCP에 비밀 원문 없이 빈 문자열로 덮어써 상속을 차단한다', async () => {
    const userDataDir = await makeTempDir('sec01-mcp-cfg-');
    const written = writeMergedClaudeMcpConfig({
      userDataDir,
      computerUse: false,
      estop: false,
      projectId: 'p1',
      roleKey: 'dev',
      state: {
        version: 1,
        enabled: { perplexity: true },
        customServers: [],
        roleBindings: { p1: { dev: ['perplexity'] } },
      },
      env: {
        PATH: 'C:\\Windows',
        PERPLEXITY_API_KEY: 'pplx-secret-val',
        AWS_SECRET_ACCESS_KEY: 'aws-secret-val',
        NPM_TOKEN: 'npm-secret-val',
      },
    });
    expect(written).not.toBeNull();
    const raw = await readFile(written!, 'utf8');
    expect(raw).not.toContain('pplx-secret-val');
    expect(raw).not.toContain('aws-secret-val');
    expect(raw).not.toContain('npm-secret-val');
    const parsed = JSON.parse(raw) as { mcpServers: Record<string, { env?: Record<string, string> }> };
    expect(parsed.mcpServers.perplexity?.env?.AWS_SECRET_ACCESS_KEY).toBe('');
    expect(parsed.mcpServers.perplexity?.env?.NPM_TOKEN).toBe('');
    expect(parsed.mcpServers.perplexity?.env?.PERPLEXITY_API_KEY).toBeUndefined();
  });

  it('testMcpServerConnection은 NODE_AUTH_TOKEN·NPM_TOKEN 상속을 차단한다', async () => {
    const cwd = await makeTempDir('sec01-mcp-conn-');
    let capturedEnv: Record<string, string | undefined> = {};
    const fakeSpawn = ((_cmd: string, _args: readonly string[], opts: { env?: NodeJS.ProcessEnv }) => {
      capturedEnv = { ...(opts.env ?? {}) };
      const emitter = {
        stdout: { on: () => emitter.stdout, setEncoding: () => emitter.stdout },
        stderr: { on: () => emitter.stderr, setEncoding: () => emitter.stderr },
        stdin: { write: () => true, end: () => {}, on: () => emitter.stdin },
        on: (ev: string, fn: (...args: unknown[]) => void) => {
          if (ev === 'close') setTimeout(() => fn(0, null), 10);
          return emitter;
        },
        kill: () => true,
        pid: 12345,
      };
      return emitter;
    }) as never;

    await testMcpServerConnection({
      serverId: 'context7',
      state: { version: 1, enabled: { context7: true }, customServers: [], roleBindings: {} },
      env: {
        PATH: 'C:\\Windows',
        NPM_TOKEN: 'npm-secret',
        NODE_AUTH_TOKEN: 'node-secret',
        AWS_SECRET_ACCESS_KEY: 'aws-secret',
      },
      estop: false,
      cwd,
      timeoutMs: 200,
      spawn: fakeSpawn,
      killTree: async () => {},
    });

    expect(capturedEnv.NPM_TOKEN).toBeUndefined();
    expect(capturedEnv.NODE_AUTH_TOKEN).toBeUndefined();
    expect(capturedEnv.AWS_SECRET_ACCESS_KEY).toBeUndefined();
  });
});

describe('SEC-02 & SEC-09: verifyPublicHygiene Allowlist 전수 스캔 및 일반 계정 경로 탐지', () => {
  it('docs/guides/ 및 .github/ 하위 위반과 일반 계정명 개인 경로를 모두 탐지한다', async () => {
    const root = await makeTempDir('sec02-hygiene-');
    await mkdir(path.join(root, 'docs', 'guides'), { recursive: true });
    await mkdir(path.join(root, '.github', 'workflows'), { recursive: true });
    await mkdir(path.join(root, 'app'), { recursive: true });
    await writeFile(path.join(root, 'app', 'package.json'), JSON.stringify({ license: 'Apache-2.0' }));
    const sampleAccount = 'other' + 'person';
    await writeFile(path.join(root, 'docs', 'guides', 'USER_GUIDE_KO.md'), `Write-Output "C:\\Us` + `ers\\${sampleAccount}\\secret.txt"\n`);
    await writeFile(path.join(root, '.github', 'workflows', 'security.yml'), 'env:\n  MAIL: real.person@company-internal.io\n');

    const res = verifyPublicHygiene(root);
    expect(res.ok).toBe(false);
    expect(res.violations.some((v) => v.includes('docs/guides/USER_GUIDE_KO.md') && v.includes('[LOCAL-PATH]'))).toBe(true);
    expect(res.violations.some((v) => v.includes('.github/workflows/security.yml') && v.includes('[EMAIL]'))).toBe(true);
  });

  it('includedFiles 전달 시에도 kit/·.github/ 위반을 놓치지 않는다', async () => {
    const root = await makeTempDir('sec02-included-');
    await mkdir(path.join(root, 'kit'), { recursive: true });
    await mkdir(path.join(root, 'app'), { recursive: true });
    await writeFile(path.join(root, 'app', 'package.json'), JSON.stringify({ license: 'Apache-2.0' }));
    await writeFile(path.join(root, 'kit', '.env'), 'SECRET=1\n');

    const res = verifyPublicHygiene(root, ['app/package.json', 'kit/.env']);
    expect(res.ok).toBe(false);
    expect(res.violations.some((v) => v.includes('[ENV]') && v.includes('kit/.env'))).toBe(true);
  });
});

describe('SEC-03 & SEC-10: Discord 호출 코드펜스 무시 · 부재중 정책 · 멘션 무력화', () => {
  const baseSettings: RemoteApprovalSettings = {
    enabled: true,
    chatBridgeEnabled: true,
    chatBridgeAwayOnly: true,
    channelId: '123456789012345678',
    allowedUserIds: ['987654321098765432'],
    autoRejectMinutes: 5,
  };

  it('코드펜스 및 4칸 들여쓰기 코드 블록 내부의 DISCORD-CALL 마커는 무시한다', () => {
    const fenced = '설명:\n```md\n<!-- DISCORD-CALL: {"reason":"인용 테스트"} -->\n```\n끝';
    expect(parseDiscordCallMarker(fenced)).toBeNull();
    const tilde = '~~~\n<!-- DISCORD-CALL: {"reason":"틸드 테스트"} -->\n~~~';
    expect(parseDiscordCallMarker(tilde)).toBeNull();
    const indented = '예시:\n    <!-- DISCORD-CALL: {"reason":"들여쓰기 테스트"} -->';
    expect(parseDiscordCallMarker(indented)).toBeNull();

    const real = '확인이 필요합니다.\n<!-- DISCORD-CALL: {"reason":"배포 승인 필요"} -->';
    expect(parseDiscordCallMarker(real)).toEqual({ reason: '배포 승인 필요', kind: 'explicit' });
  });

  it('chatBridgeAwayOnly=true && 자리비움 OFF 상태에서는 callUser를 차단하고 ON일 때만 발송한다', async () => {
    let away = false;
    const sent: Array<{ content: string; allowed_mentions: unknown }> = [];
    const bridge = createHeadChatBridge({
      settings: () => baseSettings,
      botUserId: () => '111111111111111111',
      isEstopActive: () => false,
      isAwayActive: () => away,
      askHead: async () => 'ok',
      rest: {
        createMessage: async (_ch, body) => {
          sent.push(body as { content: string; allowed_mentions: unknown });
          return { id: '1' } as never;
        },
      },
      now: () => 1_700_000_000_000,
      audit: () => {},
      onError: () => {},
    });

    const blocked = await bridge.callUser('테스트');
    expect(blocked).toBe(false);
    expect(sent).toHaveLength(0);

    away = true;
    const ok = await bridge.callUser('@\u200Beveryone <@&123456789012345678> <@222222222222222222> 확인');
    expect(ok).toBe(true);
    expect(sent).toHaveLength(1);
    const content = sent[0]!.content;
    expect(content).not.toContain('@everyone');
    expect(content).not.toContain('<@&123456789012345678>');
    expect(content).not.toContain('<@222222222222222222>');
    expect(content).toContain('<@987654321098765432>');
  });
});

describe('SEC-05: 프리뷰 정적 자산 민감 파일명 확장 차단', () => {
  it('secrets.json, service-account.json, client_secret.json, .mcp.json을 차단한다', async () => {
    const dir = await makeTempDir('sec05-preview-');
    const entryPath = path.join(dir, 'index.html');
    await writeFile(entryPath, '<html></html>');
    for (const name of ['secrets.json', 'service-account.json', 'client_secret.json', '.mcp.json', 'secrets.js']) {
      await writeFile(path.join(dir, name), '{}');
      const res = await readPreviewStaticAsset(entryPath, name, async () => true);
      expect(res.ok, name).toBe(false);
      if (!res.ok) expect(res.reason, name).toBe('not-allowed');
    }
  });
});

describe('SEC-06: deep-research-viewer ReDoS 선형 처리 검증', () => {
  it('대형 반복 경로 입력을 50ms 미만으로 처리한다', () => {
    const evil = `[1] ${'/a'.repeat(20_000)}.x`;
    const started = performance.now();
    const out = extractResearchCitations(evil);
    const elapsed = performance.now() - started;
    expect(out).toEqual([]);
    expect(elapsed).toBeLessThan(50);
  });

  it('정상 URL과 로컬 파일 출처 추출은 유지된다', () => {
    const md = '[1] 공식 문서: https://example.com/doc\n[2] src/main/index.ts:42';
    const out = extractResearchCitations(md);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ index: 1, kind: 'url', target: 'https://example.com/doc' });
    expect(out[1]).toMatchObject({ index: 2, kind: 'file', target: 'src/main/index.ts:42' });
  });
});

describe('SEC-07: catalog.ts fetch 프리셋 Python uvx 고정 버전 확인', () => {
  it('fetch 프리셋이 무버전 npx가 아니라 실측 uvx 고정 버전을 사용한다', () => {
    const fetchPreset = OFFICIAL_PRESETS.find((p) => p.id === 'fetch');
    expect(fetchPreset?.command).toBe('uvx');
    expect(fetchPreset?.args[0]).toMatch(/^mcp-server-fetch==\d+\.\d+\.\d+$/);
  });
});

describe('SEC-08: isolated-view 전환·종료 시 clearStorageData 호출', () => {
  it('show() 전환 및 close() 시 clearStorageData가 호출된다', async () => {
    const clearStorageData = vi.fn(async () => {});
    const views: ViewLike[] = [];
    const manager = createIsolatedViewManager({
      assets: createAssetRegistry(),
      clearStorageData,
      resolveFile: async (filePath) => ({ ok: true, resolved: filePath, kind: 'web' }),
      host: { addChildView: () => {}, removeChildView: () => {} },
      createView: () => {
        const view: ViewLike = {
          setBounds: () => {},
          webContents: {
            setWindowOpenHandler: () => {},
            on: () => {},
            loadURL: async () => {},
            close: () => {},
            isDestroyed: () => false,
          },
        };
        views.push(view);
        return view;
      },
    });

    await manager.show({ type: 'file', path: 'C:\\ws\\a.html' }, { x: 0, y: 0, width: 100, height: 100 });
    expect(clearStorageData).toHaveBeenCalledTimes(1);
    await manager.show({ type: 'file', path: 'C:\\ws\\b.html' }, { x: 0, y: 0, width: 100, height: 100 });
    expect(clearStorageData.mock.calls.length).toBeGreaterThanOrEqual(3);
    manager.close();
    expect(clearStorageData.mock.calls.length).toBeGreaterThanOrEqual(4);
  });
});
