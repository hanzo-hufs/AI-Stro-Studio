/**
 * TASK-466 · REQ-4 (DEC-551): v1.12.0 선별 보안 강화 + Apache-2.0 공개 거버넌스 회귀 테스트.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { OFFICIAL_PRESETS } from '../../src/main/mcp-toolbox/catalog';
import {
  MCP_SENSITIVE_STRIP_ENV_KEYS,
  sanitizeMcpChildEnv,
} from '../../src/main/mcp-toolbox/policy';

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const SEMVER_PINNED_RE = /^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*@\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
/** npm 레지스트리 E404로 미존재해 추측 버전 고정을 금지한 예외 프리셋 (`TASK-466` §6 기록). */
const NPM_UNPUBLISHED_PRESET_IDS = new Set<string>(['fetch']);

describe('TASK-466 REQ-1.1: catalog.ts npx 프리셋 버전 고정', () => {
  it('npm 레지스트리에 존재하는 모든 공식 npx 프리셋이 @<semver>로 고정되어 있다', () => {
    const npxPresets = OFFICIAL_PRESETS.filter((preset) => preset.command === 'npx');
    expect(npxPresets.length).toBeGreaterThanOrEqual(7);

    const verified = npxPresets.filter((preset) => !NPM_UNPUBLISHED_PRESET_IDS.has(preset.id));
    expect(verified).toHaveLength(7);

    for (const preset of verified) {
      const pkgArg = preset.args.find((arg) => arg !== '-y');
      expect(pkgArg, `${preset.id} 패키지 인자 존재`).toBeDefined();
      expect(pkgArg, `${preset.id} 버전 고정(${pkgArg})`).toMatch(SEMVER_PINNED_RE);
    }
  });
});

describe('TASK-466 REQ-1.2: policy.ts MCP 자식 환경변수 민감 키 제거 및 requiredEnv 예외 보존', () => {
  it('비요구 AI-Stro 내부 토큰 및 타 AI API 키를 대소문자 무시로 제거하고 일반 변수는 유지한다', () => {
    const baseEnv: Record<string, string | undefined> = {
      PATH: 'C:\\Windows\\System32',
      NODE_ENV: 'production',
      AISTRO_UPDATE_TOKEN: 'fixture-update-token',
      AISTRO_GROK_BRIDGE_TOKEN: 'fixture-bridge-token',
      DISCORD_BOT_TOKEN: 'fixture-discord-token',
      OPENAI_API_KEY: 'fixture-openai-key',
      ANTHROPIC_API_KEY: 'fixture-anthropic-key',
      GEMINI_API_KEY: 'fixture-gemini-key',
      XAI_API_KEY: 'fixture-xai-key',
      DEEPSEEK_API_KEY: 'fixture-deepseek-key',
      github_token: 'fixture-gh-lower',
      GH_TOKEN: 'fixture-gh-token',
      UNDEFINED_VAL: undefined,
    };

    const sanitized = sanitizeMcpChildEnv(baseEnv, []);
    expect(sanitized.PATH).toBe('C:\\Windows\\System32');
    expect(sanitized.NODE_ENV).toBe('production');
    expect(Object.hasOwn(sanitized, 'UNDEFINED_VAL')).toBe(false);

    for (const key of [
      'AISTRO_UPDATE_TOKEN',
      'AISTRO_GROK_BRIDGE_TOKEN',
      'DISCORD_BOT_TOKEN',
      'OPENAI_API_KEY',
      'ANTHROPIC_API_KEY',
      'GEMINI_API_KEY',
      'XAI_API_KEY',
      'DEEPSEEK_API_KEY',
      'github_token',
      'GH_TOKEN',
    ]) {
      expect(Object.hasOwn(sanitized, key), `${key} 제거`).toBe(false);
    }
    // 원본 객체 불변 확인
    expect(baseEnv.DISCORD_BOT_TOKEN).toBe('fixture-discord-token');
    expect(MCP_SENSITIVE_STRIP_ENV_KEYS).toContain('AISTRO_UPDATE_TOKEN');
    expect(MCP_SENSITIVE_STRIP_ENV_KEYS).toContain('DISCORD_BOT_TOKEN');
  });

  it('해당 MCP 서버가 requiredEnv로 명시 요구한 키는 보존하고 나머지 민감 키는 제거한다', () => {
    const env: Record<string, string> = {
      PATH: 'C:\\Windows',
      GITHUB_TOKEN: 'fixture-required-gh',
      DISCORD_BOT_TOKEN: 'fixture-unrequested-discord',
      OPENAI_API_KEY: 'fixture-unrequested-openai',
      PERPLEXITY_API_KEY: 'fixture-required-perplexity',
    };

    const sanitized = sanitizeMcpChildEnv(env, ['GITHUB_TOKEN', 'PERPLEXITY_API_KEY']);
    expect(sanitized.GITHUB_TOKEN).toBe('fixture-required-gh');
    expect(sanitized.PERPLEXITY_API_KEY).toBe('fixture-required-perplexity');
    expect(sanitized.DISCORD_BOT_TOKEN).toBeUndefined();
    expect(sanitized.OPENAI_API_KEY).toBeUndefined();
  });
});

describe('TASK-466 REQ-1.3 + DEC-588: index.ts 메인 세션 권한 요청 가드(영상 전용 카메라만 QR 스캔 허용)', () => {
  it('createMainWindow가 QR 스캔용 영상 카메라만 허용하고 마이크·위치·알림 등 나머지는 거부한다', () => {
    const indexPath = path.join(REPO_ROOT, 'app', 'src', 'main', 'index.ts');
    const source = readFileSync(indexPath, 'utf8');
    expect(source).toContain('win.webContents.session.setPermissionRequestHandler');
    expect(source).toContain("permission === 'media'");
    expect(source).toContain("mediaTypes.length === 1");
    expect(source).toContain("mediaTypes[0] === 'video'");
    expect(source).toContain('win.webContents.session.setPermissionCheckHandler');
    expect(source).toContain("mediaType === 'video'");
  });
});

describe('TASK-466 REQ-2 & REQ-3: Apache-2.0 거버넌스 키트 존재 및 공개 위생 검증 통과', () => {
  it('공개 표준 문서 및 GitHub 보안·릴리스 자동화 파일이 모두 존재한다', () => {
    const requiredFiles = [
      'LICENSE',
      'SECURITY.md',
      'docs/SECURITY_THREAT_MODEL.md',
      '.github/workflows/security.yml',
      '.github/workflows/release.yml',
      '.github/dependabot.yml',
      '.gitleaksignore',
      'app/scripts/verify-public-hygiene.mjs',
    ];
    for (const rel of requiredFiles) {
      const full = path.join(REPO_ROOT, rel);
      expect(existsSync(full), `${rel} 존재`).toBe(true);
    }

    const licenseText = readFileSync(path.join(REPO_ROOT, 'LICENSE'), 'utf8');
    expect(licenseText).toContain('Apache License');
    expect(licenseText).toContain('Version 2.0, January 2004');
  });

  it('verify-public-hygiene.mjs가 종료 코드 0으로 통과한다', () => {
    const scriptPath = path.join(REPO_ROOT, 'app', 'scripts', 'verify-public-hygiene.mjs');
    const output = execFileSync(process.execPath, [scriptPath], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    expect(output).toContain('[verify-public-hygiene] PASS');
  });
});
