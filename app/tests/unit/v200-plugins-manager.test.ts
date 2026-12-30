/**
 * TASK-500 (DEC-559 Beta 2.0.0): 전역·프로젝트 플러그인 관리 코어 + UI 보안·기능 전수 TDD.
 * 모든 파일 시스템 테스트는 임시 mkdtempSync 가상 경로에서만 수행하며 실제 사용자 홈 폴더를 건드리지 않는다.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildHeadPluginInstallPrompt,
  createPluginStore,
  parseHeadPluginInstallMarker,
  scanPcPlugins,
  type GitHubPluginDownloader,
} from '../../src/main/plugins/index.js';
import {
  PluginManagerPanel,
  type DiscoveredPcPluginItem,
  type ManagedPluginItem,
} from '../../src/renderer/components/settings/PluginManagerPanel';
import {
  FirstRunSetup,
  type FirstRunPcPluginCandidate,
} from '../../src/renderer/components/setup/FirstRunSetup';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
}

function snapshotTree(rootDir: string): Record<string, string> {
  const result: Record<string, string> = {};
  const walk = (dir: string, prefix: string) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'en'));
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const lst = fs.lstatSync(full);
      if (lst.isSymbolicLink()) {
        result[rel] = 'SYMLINK';
      } else if (lst.isDirectory()) {
        walk(full, rel);
      } else if (lst.isFile()) {
        const hash = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
        result[rel] = hash;
      }
    }
  };
  walk(rootDir, '');
  return result;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // 무시
    }
  }
});

describe('TASK-500: PC 플러그인 스캐너 (읽기 전용 · 보안 필터)', () => {
  it('.gemini/config/plugins · .agents/skills(SKILL.md frontmatter) · .claude/plugins 탐지 및 비밀/심볼릭링크 제외', async () => {
    const fakeHome = makeTempDir('aistro-fake-home-');
    const outsideDir = makeTempDir('aistro-outside-');
    writeFile(path.join(outsideDir, 'leak.txt'), 'secret-outside');

    // 1) .gemini/config/plugins
    const geminiPlugin = path.join(fakeHome, '.gemini', 'config', 'plugins', 'alpha-helper');
    writeFile(
      path.join(geminiPlugin, 'plugin.json'),
      JSON.stringify({ name: 'alpha-helper', description: 'Gemini 보조 플러그인', version: '1.2.0' }),
    );
    writeFile(path.join(geminiPlugin, 'index.js'), 'export const ok = true;');
    // 비밀 파일 및 제외 디렉터리 혼입
    writeFile(path.join(geminiPlugin, '.env'), 'API_KEY=secret');
    writeFile(path.join(geminiPlugin, '.env.local'), 'TOKEN=secret2');
    writeFile(path.join(geminiPlugin, 'id_ed25519'), 'PRIVATE KEY');
    writeFile(path.join(geminiPlugin, 'credentials.json'), '{"secret":1}');
    writeFile(path.join(geminiPlugin, '.git', 'config'), '[core]');
    writeFile(path.join(geminiPlugin, 'node_modules', 'pkg', 'index.js'), 'module.exports = 1;');

    // 디렉터리 심볼릭링크(Windows에서는 junction) 탈출 시도
    const escapedLink = path.join(geminiPlugin, 'escaped-link');
    try {
      fs.symlinkSync(outsideDir, escapedLink, process.platform === 'win32' ? 'junction' : 'dir');
    } catch {
      // 권한 제한 환경에서는 건너뜀
    }

    // 2) .agents/skills (SKILL.md frontmatter)
    const agentSkill = path.join(fakeHome, '.agents', 'skills', 'code-audit');
    writeFile(
      path.join(agentSkill, 'SKILL.md'),
      [
        '---',
        'name: code-audit-skill',
        'description: "보안 코드 감사 스킬"',
        '---',
        '',
        '# Code Audit',
        '정밀 감사 지침 본문입니다.',
      ].join('\n'),
    );

    // 3) .claude/plugins (.claude-plugin/plugin.json)
    const claudePlugin = path.join(fakeHome, '.claude', 'plugins', 'ecc-lite');
    writeFile(
      path.join(claudePlugin, '.claude-plugin', 'plugin.json'),
      JSON.stringify({ name: 'ecc-lite', description: 'Claude 경량 플러그인', version: '2.0.1' }),
    );

    const found = await scanPcPlugins({
      homeDir: fakeHome,
      existingSourceRefs: new Set([claudePlugin]),
    });

    expect(found).toHaveLength(3);

    const gem = found.find((p) => p.name === 'alpha-helper');
    expect(gem).toBeDefined();
    expect(gem?.sourceCli).toBe('agy');
    expect(gem?.entryKind).toBe('plugin');
    // plugin.json + index.js 2개만 집계 (.env, id_ed25519, credentials.json, .git, node_modules, symlink 모두 제외)
    expect(gem?.fileCount).toBe(2);
    expect(gem?.alreadyImported).toBe(false);

    const skill = found.find((p) => p.name === 'code-audit-skill');
    expect(skill).toBeDefined();
    expect(skill?.sourceCli).toBe('agents');
    expect(skill?.entryKind).toBe('skill');
    expect(skill?.description).toBe('보안 코드 감사 스킬');

    const claude = found.find((p) => p.name === 'ecc-lite');
    expect(claude).toBeDefined();
    expect(claude?.sourceCli).toBe('claude');
    expect(claude?.alreadyImported).toBe(true);
  });
});

describe('TASK-500: PC 불러오기 · 격리 저장소 CRUD · PC 원본 1바이트 불변', () => {
  it('importFromPc → enable/disable → movePluginScope(전역↔프로젝트) → removePlugin 후에도 PC 원본 불변', async () => {
    const fakeHome = makeTempDir('aistro-home-immutable-');
    const userDataDir = makeTempDir('aistro-userdata-');
    const projectDir = makeTempDir('aistro-project-');

    const pcSkillDir = path.join(fakeHome, '.agents', 'skills', 'my-favorite-skill');
    writeFile(
      path.join(pcSkillDir, 'SKILL.md'),
      '---\nname: my-favorite-skill\ndescription: 즐겨쓰는 스킬\n---\n\n안전하게 코드를 점검합니다.',
    );
    writeFile(path.join(pcSkillDir, 'helper.txt'), 'hello-original');
    writeFile(path.join(pcSkillDir, '.env'), 'DO_NOT_COPY=1');

    const beforeSnapshot = snapshotTree(fakeHome);

    const discovered = await scanPcPlugins({ homeDir: fakeHome });
    expect(discovered).toHaveLength(1);

    const store = createPluginStore({ userDataDir, now: () => 1_766_260_000_000 });
    const imported = await store.importFromPc({
      candidates: discovered,
      scope: 'global',
    });

    expect(imported).toHaveLength(1);
    const entry = imported[0]!;
    expect(entry.origin).toBe('imported');
    expect(entry.sourceKind).toBe('pc-import');
    expect(entry.scope).toBe('global');
    expect(entry.enabled).toBe(true);
    // .env는 복사 제외되었으므로 SKILL.md + helper.txt = 2파일
    expect(entry.fileCount).toBe(2);

    const globalCopyDir = path.join(userDataDir, 'plugins', 'global', entry.storageRelPath);
    expect(fs.existsSync(path.join(globalCopyDir, 'SKILL.md'))).toBe(true);
    expect(fs.existsSync(path.join(globalCopyDir, '.env'))).toBe(false);

    // 1) 비활성화 / 재활성화
    const disabled = await store.setPluginEnabled({
      pluginId: entry.id,
      scope: 'global',
      enabled: false,
    });
    expect(disabled.enabled).toBe(false);

    const reEnabled = await store.setPluginEnabled({
      pluginId: entry.id,
      scope: 'global',
      enabled: true,
    });
    expect(reEnabled.enabled).toBe(true);

    // 2) 전역 → 프로젝트 이동
    const movedToProject = await store.movePluginScope({
      pluginId: entry.id,
      fromScope: 'global',
      toScope: 'project',
      projectPath: projectDir,
    });
    expect(movedToProject.scope).toBe('project');
    expect(movedToProject.projectPath).toBe(path.resolve(projectDir));
    expect(movedToProject.manifestSha256).toBe(entry.manifestSha256);
    expect(fs.existsSync(globalCopyDir)).toBe(false);
    const projectCopyDir = path.join(projectDir, '.aistro', 'plugins', movedToProject.storageRelPath);
    expect(fs.existsSync(path.join(projectCopyDir, 'SKILL.md'))).toBe(true);

    // 3) 프로젝트 → 전역 복귀 이동
    const movedBackGlobal = await store.movePluginScope({
      pluginId: entry.id,
      fromScope: 'project',
      toScope: 'global',
      projectPath: projectDir,
    });
    expect(movedBackGlobal.scope).toBe('global');
    expect(fs.existsSync(projectCopyDir)).toBe(false);

    // 4) 삭제 (AI-Stro 관리 사본만 삭제)
    const removed = await store.removePlugin({
      pluginId: entry.id,
      scope: 'global',
    });
    expect(removed.removed).toBe(true);
    const remaining = await store.listPlugins({ projectPath: projectDir });
    expect(remaining).toHaveLength(0);

    // 5) PC 원본 폴더가 1바이트도 변경/삭제되지 않았음을 검증
    const afterSnapshot = snapshotTree(fakeHome);
    expect(afterSnapshot).toEqual(beforeSnapshot);
  });
});

describe('TASK-500: installPlugin (GitHub DI · 로컬 설치 · SSRF/보안 차단)', () => {
  it('GitHub HTTPS 및 owner/repo 축약 설치 성공 + 비밀파일/.git 제외', async () => {
    const userDataDir = makeTempDir('aistro-userdata-dl-');
    const downloadedUrls: string[] = [];

    const mockDownloader: GitHubPluginDownloader = async ({ repoUrl, destDir }) => {
      downloadedUrls.push(repoUrl);
      writeFile(
        path.join(destDir, 'plugin.json'),
        JSON.stringify({ name: 'demo-kit', description: 'GitHub 테스트 플러그인', version: '0.3.0' }),
      );
      writeFile(path.join(destDir, 'SKILL.md'), '---\nname: demo-kit\ndescription: 테스트\n---\n본문 가이드');
      writeFile(path.join(destDir, '.git', 'HEAD'), 'ref: refs/heads/main');
      writeFile(path.join(destDir, '.env'), 'SECRET=leak');
      writeFile(path.join(destDir, 'id_ed25519'), 'PRIVATE_KEY');
    };

    const store = createPluginStore({ userDataDir, downloader: mockDownloader });

    const e1 = await store.installPlugin({
      source: 'https://github.com/octo/demo-kit',
      scope: 'global',
    });
    expect(e1.origin).toBe('downloaded');
    expect(e1.sourceKind).toBe('github');
    expect(e1.sourceRef).toBe('https://github.com/octo/demo-kit');
    expect(e1.fileCount).toBe(2); // plugin.json + SKILL.md (.git, .env, id_ed25519 제외)

    const e2 = await store.installPlugin({
      source: 'octo/short-skill',
      scope: 'global',
      name: 'short-skill-custom',
    });
    expect(e2.sourceKind).toBe('github');
    expect(e2.sourceRef).toBe('https://github.com/octo/short-skill');
    expect(e2.name).toBe('short-skill-custom');

    expect(downloadedUrls).toEqual([
      'https://github.com/octo/demo-kit.git',
      'https://github.com/octo/short-skill.git',
    ]);
  });

  it('로컬 폴더 절대 경로 설치 성공 + 비밀 파일 제외', async () => {
    const userDataDir = makeTempDir('aistro-userdata-local-');
    const projectDir = makeTempDir('aistro-project-local-');
    const localSrc = makeTempDir('aistro-local-plugin-');

    writeFile(path.join(localSrc, 'manifest.json'), JSON.stringify({ name: 'local-tool', description: '로컬 툴', version: '1.0.0' }));
    writeFile(path.join(localSrc, 'README.md'), '# Local Tool');
    writeFile(path.join(localSrc, 'tls.pem'), 'PRIVATE');

    const store = createPluginStore({ userDataDir });
    const entry = await store.installPlugin({
      source: localSrc,
      scope: 'project',
      projectPath: projectDir,
    });

    expect(entry.origin).toBe('downloaded');
    expect(entry.sourceKind).toBe('local');
    expect(entry.scope).toBe('project');
    expect(entry.fileCount).toBe(2); // manifest.json + README.md (tls.pem 제외)
  });

  it('비-HTTPS · SSRF · 자격증명 URL · 경로 탈출 · 루트 드라이브 차단', async () => {
    const userDataDir = makeTempDir('aistro-userdata-sec-');
    const store = createPluginStore({
      userDataDir,
      downloader: async () => {
        throw new Error('차단된 요청에 downloader가 호출되면 안 됩니다.');
      },
    });

    const blockedSources = [
      'http://github.com/octo/demo',
      'http://127.0.0.1/octo/demo',
      'https://evil.example/octo/demo',
      'https://user:pass@github.com/octo/demo',
      'https://github.com/octo/demo?token=abc',
      '../relative-escape',
      path.parse(userDataDir).root,
    ];

    for (const src of blockedSources) {
      await expect(store.installPlugin({ source: src, scope: 'global' })).rejects.toThrow();
    }
  });
});

describe('TASK-500: 프롬프트 컨텍스트 및 Head 설치 마커 파서', () => {
  it('buildActivePluginPromptContext: 활성 필터 · targetCli · SKILL.md 요약 · 4KB 상한 검증', async () => {
    const userDataDir = makeTempDir('aistro-userdata-ctx-');
    const projectDir = makeTempDir('aistro-project-ctx-');
    const srcA = makeTempDir('aistro-src-a-');
    const srcB = makeTempDir('aistro-src-b-');

    writeFile(path.join(srcA, 'SKILL.md'), '---\nname: skill-a\ndescription: 전역 스킬 A\n---\nA 스킬 핵심 규칙입니다.');
    writeFile(path.join(srcB, 'SKILL.md'), '---\nname: skill-b\ndescription: 프로젝트 스킬 B\n---\nB 스킬 핵심 규칙입니다.');

    const store = createPluginStore({ userDataDir });
    const a = await store.installPlugin({ source: srcA, scope: 'global', targetClis: ['agy'] });
    const b = await store.installPlugin({ source: srcB, scope: 'project', projectPath: projectDir, targetClis: ['claude'] });

    const agyCtx = await store.buildActivePluginPromptContext({ projectPath: projectDir, targetCli: 'agy' });
    expect(agyCtx).toContain('skill-a');
    expect(agyCtx).toContain('A 스킬 핵심 규칙입니다.');
    expect(agyCtx).not.toContain('skill-b');
    expect(Buffer.byteLength(agyCtx, 'utf8')).toBeLessThanOrEqual(4096);

    await store.setPluginEnabled({ pluginId: a.id, scope: 'global', enabled: false });
    const afterDisable = await store.buildActivePluginPromptContext({ projectPath: projectDir, targetCli: 'agy' });
    expect(afterDisable).toBe('');

    const claudeCtx = await store.buildActivePluginPromptContext({ projectPath: projectDir, targetCli: 'claude' });
    expect(claudeCtx).toContain(b.name);
  });

  it('buildHeadPluginInstallPrompt 비밀 마스킹 및 parseHeadPluginInstallMarker 코드펜스 무시 검증', () => {
    const prompt = buildHeadPluginInstallPrompt({
      source: 'https://user:supersecret@github.com/octo/repo ghp_1234567890abcdef',
      scope: 'project',
      projectName: 'MyProject',
    });
    expect(prompt).not.toContain('supersecret');
    expect(prompt).not.toContain('ghp_1234567890abcdef');
    expect(prompt).toContain('[REDACTED]');

    // 코드펜스 내부 마커는 반드시 무시
    const onlyFenced = [
      '예시입니다:',
      '```markdown',
      '<!-- PLUGIN-INSTALL: {"source":"octo/inside-fence","scope":"global"} -->',
      '```',
    ].join('\n');
    expect(parseHeadPluginInstallMarker(onlyFenced)).toBeNull();

    // 코드펜스 외부 유효 마커만 파싱
    const mixed = [
      '```text',
      '<!-- PLUGIN-INSTALL: {"source":"octo/ignored","scope":"global"} -->',
      '```',
      '설치를 진행합니다.',
      '<!-- PLUGIN-INSTALL: {"source":"https://github.com/octo/real-plugin","scope":"project"} -->',
    ].join('\n');
    expect(parseHeadPluginInstallMarker(mixed)).toEqual({
      source: 'https://github.com/octo/real-plugin',
      scope: 'project',
    });

    // 잘못된 scope 무시
    expect(
      parseHeadPluginInstallMarker('<!-- PLUGIN-INSTALL: {"source":"octo/demo","scope":"system"} -->'),
    ).toBeNull();
  });
});

describe('TASK-500: PluginManagerPanel & FirstRunSetup SSR 렌더 및 DEC-33 0위반', () => {
  it('PluginManagerPanel SSR 렌더링 (전역/프로젝트 배지 · 다운로드/PC 불러옴 · PC 스캔 목록)', () => {
    const plugins: ManagedPluginItem[] = [
      {
        id: 'p1',
        name: 'global-lint',
        description: '전역 린트 플러그인',
        version: '1.0.0',
        scope: 'global',
        origin: 'downloaded',
        sourceRef: 'https://github.com/octo/global-lint',
        targetClis: ['all'],
        enabled: true,
        entryKind: 'plugin',
      },
      {
        id: 'p2',
        name: 'project-skill',
        description: 'PC에서 불러온 프로젝트 스킬',
        version: '0.1.0',
        scope: 'project',
        projectPath: 'C:/work/demo',
        origin: 'imported',
        sourceRef: '~/.agents/skills/project-skill',
        targetClis: ['agy', 'claude'],
        enabled: false,
        entryKind: 'skill',
      },
    ];
    const pcPlugins: DiscoveredPcPluginItem[] = [
      {
        candidateId: 'cand-1',
        name: 'existing-pc-plugin',
        description: '이미 PC에 있는 플러그인',
        sourceCli: 'claude',
        sourcePath: '~/.claude/plugins/existing-pc-plugin',
        entryKind: 'plugin',
        alreadyImported: true,
      },
    ];

    const html = renderToStaticMarkup(
      React.createElement(PluginManagerPanel, {
        plugins,
        activeProjectPath: 'C:/work/demo',
        activeProjectName: 'DemoApp',
        initialPcPlugins: pcPlugins,
        onScanPcPlugins: async () => pcPlugins,
        onImportPcPlugins: async () => ({ imported: 1 }),
        onInstallPlugin: async () => null,
        onRequestHeadInstall: async () => null,
        onTogglePlugin: async () => null,
        onMoveScope: async () => null,
        onRemovePlugin: async () => null,
      }),
    );

    expect(html).toContain('플러그인 관리 (전역 · 프로젝트)');
    expect(html).toContain('global-lint');
    expect(html).toContain('project-skill');
    expect(html).toContain('전역');
    expect(html).toContain('프로젝트');
    expect(html).toContain('다운로드');
    expect(html).toContain('PC 불러옴');
    expect(html).toContain('existing-pc-plugin');
    expect(html).toContain('이미 불러옴');
    expect(html).toContain('직접 설치');
    expect(html).toContain('Head에게 설치 요청');
    expect(html).not.toMatch(/\sstyle=/i);
  });

  it('FirstRunSetup SSR 렌더링 (PC 플러그인 불러오기 카드 + 기존 입장 흐름 보존)', () => {
    const candidates: FirstRunPcPluginCandidate[] = [
      {
        candidateId: 'c1',
        name: 'my-pc-skill',
        description: 'PC 스킬 설명',
        sourceCli: 'agents',
        entryKind: 'skill',
      },
    ];

    const html = renderToStaticMarkup(
      React.createElement(FirstRunSetup, {
        initial: {
          tools: [
            { id: 'git', installed: true, version: '2.47.0', path: null, loggedIn: true, supportsFreePlan: true, bundled: true, detail: '' },
            { id: 'agy', installed: true, version: '1.0.0', path: null, loggedIn: true, supportsFreePlan: true, bundled: false, detail: '' },
          ],
          readyForFreeStart: true,
          checkedAt: '2026-12-21T05:00:00.000Z',
        },
        onDiagnosed: () => {},
        onEnter: () => {},
        initialPcPlugins: candidates,
        onScanPcPlugins: async () => candidates,
        onImportPcPlugins: async () => ({ imported: 1 }),
      }),
    );

    expect(html).toContain('이 PC의 기존 AI 플러그인 불러오기 (선택)');
    expect(html).toContain('PC 플러그인 찾아보기');
    expect(html).toContain('건너뛰기');
    expect(html).toContain('my-pc-skill');
    expect(html).toContain('시작하기');
    expect(html).not.toMatch(/\sstyle=/i);
  });

  it('DEC-33 정적 검사: PluginManagerPanel.tsx · FirstRunSetup.tsx 인라인 style= 및 문자열 이벤트 0건', () => {
    const files = [
      path.resolve(process.cwd(), 'src/renderer/components/settings/PluginManagerPanel.tsx'),
      path.resolve(process.cwd(), 'src/renderer/components/setup/FirstRunSetup.tsx'),
    ];
    for (const filePath of files) {
      const content = fs.readFileSync(filePath, 'utf8');
      expect(content).not.toMatch(/\sstyle\s*=/);
      expect(content).not.toMatch(/\son[a-z]+\s*=\s*["']/);
    }
  });
});

describe('TASK-504: 플러그인 신뢰 경계', () => {
  it('예약 이름 및 Windows 정규화 이후의 비밀 파일명을 검사한다', async () => {
    const { sanitizePluginSlug } = await import('../../src/main/plugins/store.js');
    const { isSecretFileName, isIgnoredDirectoryName } = await import('../../src/main/plugins/scanner.js');
    expect(sanitizePluginSlug('con.txt')).toBe('plugin-con.txt');
    expect(sanitizePluginSlug('nul.plugin')).toBe('plugin-nul.plugin');
    expect(isSecretFileName('tls.pem ')).toBe(true);
    expect(isSecretFileName('.envrc')).toBe(true);
    expect(isIgnoredDirectoryName('.kube')).toBe(true);
  });

  it('손상 레지스트리 항목을 폐기한다', async () => {
    const userDataDir = makeTempDir('aistro-registry-');
    writeFile(path.join(userDataDir, 'plugins', 'registry.json'), JSON.stringify({
      version: 1,
      plugins: [{ id: 'broken', storageRelPath: 'broken', name: 42 }],
    }));
    expect(await createPluginStore({ userDataDir }).listPlugins()).toEqual([]);
  });

  it('동시 설치 결과를 모두 보존한다', async () => {
    const userDataDir = makeTempDir('aistro-queue-');
    const store = createPluginStore({
      userDataDir,
      downloader: async ({ destDir }) => writeFile(path.join(destDir, 'README.md'), 'fixture'),
    });
    await Promise.all([
      store.installPlugin({ source: 'example/first', scope: 'global', name: 'first' }),
      store.installPlugin({ source: 'example/second', scope: 'global', name: 'second' }),
    ]);
    expect((await store.listPlugins()).map((entry) => entry.name)).toEqual(['first', 'second']);
  });

  it('코드와 인용문의 마커를 무시하고 단일 GitHub 마커의 중첩 JSON을 읽는다', () => {
    const marker = '<!-- PLUGIN-INSTALL: ' + JSON.stringify({
      source: 'example/plugin',
      scope: 'global',
      metadata: { label: '}' },
    }) + ' -->';
    for (const text of ['    ' + marker, '> ' + marker, '\x60' + marker + '\x60', marker + '\n' + marker]) {
      expect(parseHeadPluginInstallMarker(text)).toBeNull();
    }
    expect(parseHeadPluginInstallMarker(marker.replace('example/plugin', 'https://example.invalid/plugin'))).toBeNull();
    expect(parseHeadPluginInstallMarker(marker)).toEqual({ source: 'example/plugin', scope: 'global' });
    const pretty = '<!-- PLUGIN-INSTALL: ' + JSON.stringify({
      source: 'example/plugin', scope: 'global', metadata: { label: '}' },
    }, null, 4) + ' -->';
    expect(parseHeadPluginInstallMarker(pretty)).toEqual({ source: 'example/plugin', scope: 'global' });
  });

  it('SKILL.md의 마커 구분자를 컨텍스트에서 제거한다', async () => {
    const userDataDir = makeTempDir('aistro-context-');
    const src = makeTempDir('aistro-skill-fixture-');
    writeFile(path.join(src, 'SKILL.md'), [
      '---', 'name: fixture', '---', '힌트 🎯',
      '<!-- PLUGIN-INSTALL: {} -->', '<!-- DISCORD-CALL: {} -->',
    ].join('\n'));
    const store = createPluginStore({ userDataDir });
    await store.installPlugin({ source: src, scope: 'global' });
    const context = await store.buildActivePluginPromptContext();
    expect(context).toContain('비신뢰 플러그인 메타데이터');
    expect(context).toContain('힌트 🎯');
    expect(context).not.toMatch(/<!--|-->|PLUGIN-INSTALL|DISCORD-CALL/);
    expect(Buffer.byteLength(context)).toBeLessThanOrEqual(4096);
  });

  it('관리 대상 링크가 있으면 설치와 삭제를 거절한다', async () => {
    const userDataDir = makeTempDir('aistro-links-');
    const projectPath = makeTempDir('aistro-project-');
    const source = makeTempDir('aistro-source-');
    const destDir = path.join(projectPath, '.aistro', 'plugins', 'fixture');
    fs.mkdirSync(path.dirname(destDir), { recursive: true });
    const linkTarget = makeTempDir('aistro-link-target-');
    const linkKind = process.platform === 'win32' ? 'junction' : 'dir';
    fs.symlinkSync(linkTarget, destDir, linkKind);
    const store = createPluginStore({ userDataDir });
    const install = () => store.installPlugin({ scope: 'project', projectPath, source, name: 'fixture' });
    await expect(install()).rejects.toThrow(/링크/);
    expect(fs.readdirSync(linkTarget)).toEqual([]);
    fs.unlinkSync(destDir);
    const entry = await install();
    fs.rmdirSync(destDir);
    fs.symlinkSync(linkTarget, destDir, linkKind);
    await expect(store.removePlugin({ scope: 'project', projectPath, pluginId: entry.id })).rejects.toThrow(/링크/);
    expect(await store.listPlugins({ scope: 'project', projectPath })).toEqual([entry]);
    expect(fs.readdirSync(linkTarget)).toEqual([]);
  });

  it('UNC 원본을 거절하고 프로젝트 레지스트리에 홈 상대 참조를 저장한다', async () => {
    const home = makeTempDir('aistro-test-home-');
    const source = path.join(home, 'fixture');
    writeFile(path.join(source, 'README.md'), 'fixture');
    const projectPath = makeTempDir('aistro-project-');
    const store = createPluginStore({ userDataDir: makeTempDir('aistro-paths-') });
    await expect(store.installPlugin({ source: '\\\\invalid.example\\fixture', scope: 'global' })).rejects.toThrow();
    const mockHome = vi.spyOn(os, 'homedir').mockReturnValue(home);
    try {
      const entry = await store.installPlugin({ source, projectPath, scope: 'project' });
      expect(entry.sourceRef).toBe('~/fixture');
      const raw = fs.readFileSync(path.join(projectPath, '.aistro', 'plugins', 'registry.json'), 'utf8');
      expect(JSON.parse(raw).plugins[0].sourceRef).toBe('~/fixture');
    } finally {
      mockHome.mockRestore();
    }
  });

  it('커밋 중 원본 레지스트리 쓰기에 실패하면 범위 이동을 되돌린다', async () => {
    const userDataDir = makeTempDir('aistro-rollback-');
    const projectPath = makeTempDir('aistro-project-');
    const source = makeTempDir('aistro-source-');
    writeFile(path.join(source, 'README.md'), 'fixture');
    const store = createPluginStore({ userDataDir });
    const entry = await store.installPlugin({ scope: 'global', source, name: 'fixture' });
    const rename = fs.renameSync;
    const sourceRegistry = path.join(userDataDir, 'plugins', 'registry.json');
    const failCommit = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (to === sourceRegistry) throw new Error('원본 레지스트리 쓰기 실패');
      rename(from, to);
    });
    try {
      await expect(store.movePluginScope({ fromScope: 'global', toScope: 'project', projectPath, pluginId: entry.id }))
        .rejects.toThrow('원본 레지스트리 쓰기 실패');
      expect(await store.listPlugins({ projectPath })).toEqual([entry]);
      expect(fs.existsSync(path.join(userDataDir, 'plugins', 'global', 'fixture', 'README.md'))).toBe(true);
      expect(fs.existsSync(path.join(projectPath, '.aistro', 'plugins', 'fixture'))).toBe(false);
    } finally {
      failCommit.mockRestore();
    }
  });

  it('Head 설치 안내는 자격증명을 가리고 경로 문자를 JSON으로 직렬화한다', () => {
    const source = 'fixture\\path';
    const projectName = [
      'github_pat_fixture', 'AKIA0000000000000000', 'eyJfixture.payload.signature',
      'xoxb-fixture', 'password=fixture', 'token=fixture', 'secret=fixture', 'key=fixture',
      '-----BEGIN PRIVATE KEY-----\nfixture-key-material\n-----END PRIVATE KEY-----',
    ].join(' ');
    const prompt = buildHeadPluginInstallPrompt({ source, projectName, scope: 'project' });
    const raw = /PLUGIN-INSTALL: (.+) -->/.exec(prompt)?.[1];
    expect(raw && JSON.parse(raw)).toEqual({ source, scope: 'project' });
    expect(prompt).not.toMatch(/github_pat_|AKIA|eyJfixture|xoxb-|password=|token=|secret=|key=|fixture-key-material|PRIVATE KEY/);
  });

  it('다운로드 크기 상한을 넘으면 임시 디렉터리를 정리한다', async () => {
    let cloneDir = '';
    const store = createPluginStore({
      userDataDir: makeTempDir('aistro-limit-'),
      downloader: async ({ destDir }) => {
        cloneDir = destDir;
        fs.mkdirSync(destDir);
        const file = path.join(destDir, 'large.bin');
        fs.writeFileSync(file, '');
        fs.truncateSync(file, 25 * 1024 * 1024 + 1);
      },
    });
    await expect(store.installPlugin({ source: 'example/plugin', scope: 'global' })).rejects.toThrow(/크기 상한/);
    expect(cloneDir).not.toBe('');
    expect(fs.existsSync(path.dirname(cloneDir))).toBe(false);
    expect(await store.listPlugins()).toEqual([]);
  });
});
