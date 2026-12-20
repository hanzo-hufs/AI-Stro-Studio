/**
 * TASK-327: 버전 교체 감지 · 패치노트 추출 · Head 브리핑 지시문 포맷 순수 모듈 테스트.
 */
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  checkAppVersionUpgrade,
  extractVersionPatchNotes,
  formatVersionUpgradeHandover,
  markVersionBriefed,
} from '../../../src/main/restart/version-brief';

const manual = readFileSync(
  new URL('../../../src/renderer/content/guide-product-manual.md', import.meta.url),
  'utf8',
);

const temps: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'aistro-version-brief-'));
  temps.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('extractVersionPatchNotes', () => {
  it('Beta 1.12.0 패치노트를 다음 버전 직전까지 추출한다', () => {
    const notes = extractVersionPatchNotes(manual, '1.12.0', 100_000);
    expect(notes?.split('\n')[0]).toBe('### v1.12.0 (Beta 1.12.0 · 2026-12-21 · MINOR · 기준 정본)');
    expect(notes).toContain('**버그 수정:**');
    expect(notes).not.toContain('### v1.11.0');
    expect(extractVersionPatchNotes(manual, '1.11.0')?.split('\n')[0]).toBe('### v1.11.0 (2026-12-20 · MINOR)');
  });

  it('실제 사용설명서에서 v1.7.0 블록만 추출하고 다음 버전 블록은 제외한다', () => {
    const notes = extractVersionPatchNotes(manual, '1.7.0');
    expect(notes).not.toBeNull();
    expect(notes!.startsWith('### v1.7.0')).toBe(true);
    expect(notes).toContain('전체 권한 (위험)');
    expect(notes).not.toContain('### v1.6.0');
    expect(notes).not.toContain('## 목차');
  });

  it('선행 v 유무를 정규화하고 없는 버전·접두 일치는 null을 반환한다', () => {
    expect(extractVersionPatchNotes(manual, 'v1.7.0')).toBe(extractVersionPatchNotes(manual, '1.7.0'));
    expect(extractVersionPatchNotes(manual, '1.6.0')).toContain('인앱 통합 프리뷰어');
    expect(extractVersionPatchNotes(manual, '1.7')).toBeNull();
    expect(extractVersionPatchNotes(manual, '9.9.9')).toBeNull();
    expect(extractVersionPatchNotes('# 빈 문서', '1.7.0')).toBeNull();
  });

  it('maxChars를 넘으면 줄 경계에서 자르고 말줄임표를 붙인다', () => {
    const full = extractVersionPatchNotes(manual, '1.7.0')!;
    const cut = extractVersionPatchNotes(manual, '1.7.0', 300)!;
    expect(cut.length).toBeLessThanOrEqual(300);
    expect(cut.endsWith('…')).toBe(true);
    const body = cut.slice(0, -1);
    expect(full.startsWith(body)).toBe(true);
    expect(body.includes('\n')).toBe(true);
    expect(full.charCodeAt(body.length)).toBe('\n'.charCodeAt(0));
  });

  it('한 줄이 상한보다 길면 글자 경계에서 자르고, 상한 이내면 원문을 그대로 돌려준다', () => {
    const small = extractVersionPatchNotes(manual, '1.7.0', 20)!;
    expect(small.length).toBeLessThanOrEqual(20);
    expect(small.endsWith('…')).toBe(true);
    const exact = extractVersionPatchNotes(manual, '1.7.0', 100_000)!;
    expect(exact.endsWith('(106채널, 가산 호환)')).toBe(true);
    expect(exact.length).toBeGreaterThan(1_200);
    expect(extractVersionPatchNotes(manual, '1.7.0')!.endsWith('…')).toBe(true);
  });

  it('[PN] 섹션 밖의 같은 헤딩은 추출하지 않는다', () => {
    const md = ['## [PN] 패치노트', '### v2.0.0', '- 본문', '', '## [M-01]', '### v2.0.0', '- 섹션 본문'].join('\n');
    expect(extractVersionPatchNotes(md, '2.0.0')).toBe('### v2.0.0\n- 본문');
  });
});

describe('checkAppVersionUpgrade', () => {
  it('파일이 없고 기존 프로젝트가 있으면 업그레이드된 설치판으로 판정한다', () => {
    const file = path.join(tempDir(), 'version-brief.json');
    expect(checkAppVersionUpgrade({ stateFilePath: file, currentVersion: '1.7.0', hasExistingProjects: true }))
      .toEqual({ upgraded: true, previousVersion: null, currentVersion: '1.7.0' });
  });

  it('파일이 없고 기존 프로젝트도 없으면 완전 첫 설치로 판정한다', () => {
    const file = path.join(tempDir(), 'version-brief.json');
    expect(checkAppVersionUpgrade({ stateFilePath: file, currentVersion: '1.7.0', hasExistingProjects: false }))
      .toEqual({ upgraded: false, previousVersion: null, currentVersion: '1.7.0' });
  });

  it('저장된 버전이 다르면 업그레이드, 같으면 아니다', () => {
    const dir = tempDir();
    const file = path.join(dir, 'version-brief.json');
    writeFileSync(file, JSON.stringify({ lastVersion: 'v1.6.0' }));
    expect(checkAppVersionUpgrade({ stateFilePath: file, currentVersion: '1.7.0', hasExistingProjects: true }))
      .toEqual({ upgraded: true, previousVersion: 'v1.6.0', currentVersion: '1.7.0' });
    writeFileSync(file, JSON.stringify({ lastVersion: '1.7.0' }));
    expect(checkAppVersionUpgrade({ stateFilePath: file, currentVersion: 'v1.7.0', hasExistingProjects: true }))
      .toEqual({ upgraded: false, previousVersion: '1.7.0', currentVersion: 'v1.7.0' });
  });

  it('손상 JSON이나 형식이 어긋난 값은 예외 없이 previousVersion null로 처리한다', () => {
    const dir = tempDir();
    const file = path.join(dir, 'version-brief.json');
    for (const raw of ['{깨진', 'null', '{}', '{"lastVersion":123}', '{"lastVersion":"  "}']) {
      writeFileSync(file, raw);
      expect(checkAppVersionUpgrade({ stateFilePath: file, currentVersion: '1.7.0', hasExistingProjects: false }))
        .toEqual({ upgraded: false, previousVersion: null, currentVersion: '1.7.0' });
      expect(checkAppVersionUpgrade({ stateFilePath: file, currentVersion: '1.7.0', hasExistingProjects: true }).upgraded)
        .toBe(true);
    }
  });
});

describe('markVersionBriefed', () => {
  it('없는 부모 디렉터리를 만들고 원자적으로 저장해 재조회 시 upgraded false가 된다', () => {
    const file = path.join(tempDir(), 'nested', 'state', 'version-brief.json');
    markVersionBriefed(file, '1.7.0');
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ lastVersion: '1.7.0' });
    expect(readdirSync(path.dirname(file))).toEqual(['version-brief.json']);
    expect(checkAppVersionUpgrade({ stateFilePath: file, currentVersion: '1.7.0', hasExistingProjects: true }).upgraded)
      .toBe(false);
  });

  it('쓰기가 불가능한 경로에서도 예외를 던지지 않는다', () => {
    const dir = tempDir();
    const blocker = path.join(dir, 'blocker');
    writeFileSync(blocker, 'not a directory');
    const file = path.join(blocker, 'version-brief.json');
    expect(() => markVersionBriefed(file, '1.7.0')).not.toThrow();
    expect(existsSync(file)).toBe(false);
  });
});

describe('formatVersionUpgradeHandover', () => {
  it('이전 버전이 있으면 버전 헤더·브리핑 지시·패치노트 요약을 담는다', () => {
    const text = formatVersionUpgradeHandover({
      previousVersion: 'v1.6.0',
      currentVersion: '1.7.0',
      patchNotes: '### v1.7.0\n- 신규 기능: 전체 권한 모드',
    });
    expect(text).toContain('v1.6.0 → v1.7.0');
    expect(text).toContain('방금 앱이 새 버전으로 업데이트되었습니다. 이번 첫 응답에서 사용자에게 새롭게 바뀐 핵심 기능을 쉬운 한국어 3~5줄로 간략히 브리핑해 주세요.');
    expect(text).toContain('- 신규 기능: 전체 권한 모드');
  });

  it('이전 버전을 모르면 단일 버전 헤더를 쓰고, 패치노트가 없으면 교체 사실만 간결히 안내한다', () => {
    const text = formatVersionUpgradeHandover({ previousVersion: null, currentVersion: 'v1.7.0', patchNotes: null });
    expect(text).toContain('v1.7.0 업데이트');
    expect(text).not.toContain('→');
    expect(text).toContain('방금 앱이 새 버전으로 업데이트되었습니다.');
    expect(text.length).toBeLessThan(400);
  });
});
