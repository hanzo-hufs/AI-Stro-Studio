import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const script = path.join(root, 'app', 'scripts', 'export-public-repo.mjs');

function runScript(scriptPath: string, ...args: string[]) {
  const result = spawnSync(process.execPath, [scriptPath, ...args], { encoding: 'utf8' });
  if (result.error) throw result.error;
  return result;
}

function run(...args: string[]) {
  return runScript(script, ...args);
}

describe('공개 저장소 내보내기', () => {
  let temp: string;
  let output: string;

  beforeEach(() => {
    temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-stro-public-test-'));
    output = path.join(temp, 'public');
  });

  afterEach(() => {
    fs.rmSync(temp, { recursive: true, force: true });
  });

  it('필수 공개 파일만 허용 범위에서 복사하고 공개 문서의 내부 표식을 검증한다', () => {
    const result = run('--out', output);
    expect(result.status, result.stderr).toBe(0);
    for (const relative of [
      'LICENSE', 'SECURITY.md', 'README.md', 'README_KO.md', 'THIRD_PARTY_NOTICES.txt',
      'app/package.json', 'docs/SECURITY_THREAT_MODEL.md',
    ]) {
      expect(fs.statSync(path.join(output, relative)).isFile(), relative).toBe(true);
    }
    for (const relative of [
      '_ai_hub', 'docs/reports', 'docs/design', 'docs/MARKETING_LAUNCH_PLAN.md',
      'GEMINI.md', 'CLAUDE.md', 'GPT.md', 'AGENTS.md', 'app/release', '.claude', '.grok',
    ]) {
      expect(fs.existsSync(path.join(output, relative)), relative).toBe(false);
    }
    for (const name of ['README.md', 'README_KO.md', 'SECURITY.md']) {
      const document = fs.readFileSync(path.join(output, name), 'utf8');
      expect(document).not.toMatch(/\b(?:TASK-\d+|DEC-\d+|Q-\d+|C-02)\b/);
      expect(document).not.toMatch(/Beta 1\.|1\.12\./);
      expect(document).not.toContain(['C:', 'Users', 'user'].join('\\'));
      expect(document).not.toMatch(/OneDrive/i);
    }
    expect(fs.existsSync(path.join(output, 'docs/guides/v1.5'))).toBe(false);
    expect(fs.existsSync(path.join(output, 'docs/guides/TESTER_GUIDE_KO.md'))).toBe(false);
    expect(fs.existsSync(path.join(output, 'app/README_DEV.md'))).toBe(false);
  }, 30_000);

  it('--public-version 지정 시 내보낸 package.json과 package-lock.json 버전을 외부 버전으로 통일한다', () => {
    const result = run('--out', output, '--public-version', '1.0.0');
    expect(result.status, result.stderr).toBe(0);
    const pkg = JSON.parse(fs.readFileSync(path.join(output, 'app', 'package.json'), 'utf8'));
    const lock = JSON.parse(fs.readFileSync(path.join(output, 'app', 'package-lock.json'), 'utf8'));
    expect(pkg.version).toBe('1.0.0');
    expect(lock.version).toBe('1.0.0');
    expect(lock.packages[''].version).toBe('1.0.0');
  }, 30_000);

  it('원본 내부 경로를 --force로도 거부한다', () => {
    const result = run('--out', path.join(root, 'app'), '--force');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('원본 저장소');
  });

  it('원본을 가리키는 링크 아래로 내보내기를 거부한다', () => {
    const alias = path.join(temp, 'alias');
    fs.symlinkSync(root, alias, process.platform === 'win32' ? 'junction' : 'dir');
    const result = run('--out', path.join(alias, 'app'), '--force');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('원본 저장소');
  });

  it('dry-run은 대상 디렉터리를 생성하지 않는다', () => {
    const result = run('--out', output, '--dry-run');
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('포함 파일');
    expect(result.stdout).toContain('제외 경로');
    expect(result.stdout).toContain('[verify-public-hygiene] PASS');
    expect(fs.existsSync(output)).toBe(false);
  });

  it('임시 대상의 기존 파일은 --force가 있을 때만 교체한다', () => {
    fs.mkdirSync(output);
    const existingFile = path.join(output, 'existing.txt');
    fs.writeFileSync(existingFile, 'keep');
    expect(run('--out', output).status).toBe(1);
    expect(fs.existsSync(existingFile)).toBe(true);
    const result = run('--out', output, '--force');
    expect(result.status, result.stderr).toBe(0);
    expect(fs.existsSync(existingFile)).toBe(false);
  }, 30_000);

  it('.git 파일을 포함한 하위 작업 트리도 교체하지 않는다', () => {
    const nested = path.join(output, 'nested');
    fs.mkdirSync(nested, { recursive: true });
    const marker = path.join(nested, '.git');
    fs.writeFileSync(marker, 'gitdir: ../metadata');
    const result = run('--out', output, '--force');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('.git');
    expect(fs.existsSync(marker)).toBe(true);
  });

  it('허용 트리 안의 링크와 산출물을 제외하고 위생 검사 실패 시 기존 대상을 유지한다', () => {
    const fixture = path.join(temp, 'fixture');
    const scripts = path.join(fixture, 'app', 'scripts');
    const srcDir = path.join(fixture, 'app', 'src');
    fs.mkdirSync(scripts, { recursive: true });
    fs.mkdirSync(path.join(srcDir, 'mingit'), { recursive: true });
    for (const name of ['export-public-repo.mjs', 'verify-public-hygiene.mjs']) {
      fs.copyFileSync(path.join(path.dirname(script), name), path.join(scripts, name));
    }
    fs.writeFileSync(path.join(fixture, 'app', 'package.json'), '{"license":"Apache-2.0"}');
    fs.writeFileSync(path.join(srcDir, 'sample.ts'), 'export const ok = true;\n');
    fs.writeFileSync(path.join(srcDir, 'source.map'), '');
    fs.writeFileSync(path.join(srcDir, 'mingit', 'notice.txt'), '');
    fs.symlinkSync(temp, path.join(srcDir, 'outside'), process.platform === 'win32' ? 'junction' : 'dir');

    const fixtureScript = path.join(scripts, 'export-public-repo.mjs');
    const result = runScript(fixtureScript, '--out', output);
    expect(result.status, result.stderr).toBe(0);
    expect(fs.readdirSync(path.join(output, 'app', 'src'))).toEqual(['sample.ts']);

    fs.writeFileSync(path.join(fixture, 'README.md'), ['C:', 'Users', 'user', 'example'].join('\\'));
    const rejected = runScript(fixtureScript, '--out', output, '--force');
    expect(rejected.status).toBe(1);
    expect(rejected.stderr).toContain('[LOCAL-PATH]');
    expect(fs.existsSync(path.join(output, 'app', 'src', 'sample.ts'))).toBe(true);
    expect(fs.existsSync(path.join(output, 'README.md'))).toBe(false);
  });
});
