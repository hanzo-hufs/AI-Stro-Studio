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
  it('Beta 2.6.1 공식 패치노트를 다음 버전 직전까지 추출한다', () => {
    const version = '2.6.1';
    const preview = extractVersionPatchNotes(manual, version);
    const notes = extractVersionPatchNotes(manual, version, 100_000);

    expect(preview?.split('\n')[0]).toBe('### v2.6.1 (Beta 2.6.1 · 2026-12-30 · PATCH · 기준 정본)');
    expect(preview).toContain('환경설정 독립 `실험실` 목차 신설 (전역 12탭)');
    expect(notes).toContain('AI 커스텀 테마 4구역 배경 이미지 · 내장 감성 장면 6종 · AI SVG 배경 생성 · 실사 확장 슬롯');
    expect(notes).toContain('IPC 계약 `3.25.0` 유지(184채널 · 하위 호환 100%).');
    expect(notes).not.toMatch(/### v2\.6\.0|(?:TASK|DEC|Q)-\d/);
  });

  it('Beta 2.6.0 공식 패치노트를 다음 버전 직전까지 추출한다', () => {
    const version = '2.6.0';
    const preview = extractVersionPatchNotes(manual, version);
    const notes = extractVersionPatchNotes(manual, version, 100_000);

    expect(preview?.split('\n')[0]).toBe('### v2.6.0 (Beta 2.6.0 · 2026-12-29 · MINOR)');
    expect(preview).toContain('실험실 `AI 커스텀 테마 스튜디오` (기본 OFF)');
    expect(notes).toContain('호스트 ⇄ 보조 PC 양방향 제어 및 원격 휴대폰 1클릭 APK 패치');
    expect(notes).toContain('PC ↔ PC 버전 일치 게이트 및 메인 PC → 보조 PC 원클릭 Windows 업데이트');
    expect(notes).toContain('모바일 데이터 원격 접속 끊김 영구 수정');
    expect(notes).toContain('클립보드 복사 전역 복구 · 도움말 반폭 조절 · 원격 상태 점/예약 메시지 동기화');
    expect(notes).toContain('IPC 계약 `3.25.0` (184채널');
    expect(notes).not.toMatch(/### v2\.5\.1|(?:TASK|DEC|Q)-\d/);
  });

  it('Beta 2.5.1 공식 패치노트를 다음 버전 직전까지 추출한다', () => {
    const version = '2.5.1';
    const preview = extractVersionPatchNotes(manual, version);
    const notes = extractVersionPatchNotes(manual, version, 100_000);

    expect(preview?.split('\n')[0]).toBe('### v2.5.1 (Beta 2.5.1 · 2026-12-29 · PATCH)');
    expect(preview).toContain('PC ↔ PC 원격 풀 지휘실 · 조건부 모드 전환 · 로컬 동일 UI/UX');
    expect(notes).toContain('환경설정 우측 `설정 도우미 · 도움말 세션` 전용화');
    expect(notes).toContain('모바일·태블릿 무선 업데이트 최종 결과 수신 복구');
    expect(notes).toContain('IPC 계약 `3.24.0` 유지(하위 호환 100%).');
    expect(notes).not.toMatch(/### v2\.5\.0|(?:TASK|DEC|Q)-\d/);
  });

  it('Beta 2.5.0 공식 패치노트를 다음 버전 직전까지 추출한다', () => {
    const version = '2.5.0';
    const preview = extractVersionPatchNotes(manual, version);
    const notes = extractVersionPatchNotes(manual, version, 100_000);

    expect(preview?.split('\n')[0]).toBe('### v2.5.0 (Beta 2.5.0 · 2026-12-29 · MINOR)');
    expect(preview).toContain('클라이언트 설정 도우미 세션 & 첫 실행 우선 진입');
    expect(notes).toContain('PC ↔ PC 원격 연결 독립 탭 분리');
    expect(notes).toContain('신규 PC 셋업 · 5종 드라이버 · 지시서 자동배정 · Head 역할 전면 하드닝');
    expect(notes).toContain('IPC 계약 `3.24.0` (177채널');
    expect(notes).not.toMatch(/### v2\.4\.3|(?:TASK|DEC|Q)-\d/);
  });

  it('Beta 2.4.3 공식 패치노트를 다음 버전 직전까지 추출한다', () => {
    const version = '2.4.3';
    const preview = extractVersionPatchNotes(manual, version);
    const notes = extractVersionPatchNotes(manual, version, 100_000);

    expect(preview?.split('\n')[0]).toBe('### v2.4.3 (Beta 2.4.3 · 2026-12-29 · PATCH)');
    expect(preview).toContain('대용량 파일 드라이브 백업 실험실 이관 (기본 OFF)');
    expect(notes).toContain('공식 사용가이드 2종 전면 현행화');
    expect(notes).toContain('실화면 슬라이드 4종 추가 (총 18장)');
    expect(notes).toContain('계약 · 마이그레이션** — 없음.');
    expect(notes).not.toMatch(/### v2\.4\.2|(?:TASK|DEC|Q)-\d/);
  });

  it('Beta 2.4.2 공식 패치노트를 다음 버전 직전까지 추출한다', () => {
    const version = '2.4.2';
    const preview = extractVersionPatchNotes(manual, version);
    const notes = extractVersionPatchNotes(manual, version, 100_000);

    expect(preview?.split('\n')[0]).toBe('### v2.4.2 (Beta 2.4.2 · 2026-12-28 · PATCH · 기준 정본)');
    expect(preview).toContain('프로젝트 완전 내보내기');
    expect(notes).toContain('태블릿 세로(Portrait) 전용 2D 오피스 자동 전환');
    expect(notes).toContain('PackageInstaller');
    expect(notes).toContain('무선 APK 업데이트 설치기 안정화');
    expect(notes).toContain('release/mobile');
    expect(notes).toContain('IPC 계약 3.23.0 (172채널 · 프로젝트 내보내기/불러오기 6채널 추가 · 기존 호환 100%)');
    expect(notes).not.toMatch(/### v2\.4\.1|(?:TASK|DEC|Q)-\d/);
  });

  it('Beta 2.4.1 공식 패치노트를 다음 버전 직전까지 추출한다', () => {
    const version = '2.4.1';
    const preview = extractVersionPatchNotes(manual, version);
    const notes = extractVersionPatchNotes(manual, version, 100_000);

    expect(preview?.split('\n')[0]).toBe('### v2.4.1 (Beta 2.4.1 · 2026-12-27 · PATCH · 기준 정본)');
    expect(preview).toContain('총 349종');
    expect(notes).toContain('보고서·차트(50종)');
    expect(notes).toContain('기본 3팩 172종 + 확장 6팩 177종');
    expect(notes).toContain('계약 · 마이그레이션** — 없음.');
    expect(notes).not.toMatch(/### v2\.4\.0|(?:TASK|DEC|Q)-\d/);
  });

  it('Beta 2.4.0 공식 패치노트를 다음 버전 직전까지 추출한다', () => {
    const version = '2.4.0';
    const preview = extractVersionPatchNotes(manual, version);
    const notes = extractVersionPatchNotes(manual, version, 100_000);

    expect(preview?.split('\n')[0]).toBe('### v2.4.0 (Beta 2.4.0 · 2026-12-27 · MINOR · 기준 정본)');
    expect(preview).toContain('태블릿 PC 동일 UI 프로젝트 개설');
    expect(notes).toContain('원격 제어 전용 앱 일원화');
    expect(notes).toContain('아이디어 노트');
    expect(notes).toContain('계약 · 마이그레이션** — 없음.');
    expect(notes).not.toMatch(/### v2\.3\.0|(?:TASK|DEC|Q)-\d/);
  });

  it('Beta 2.3.0 공식 패치노트를 다음 버전 직전까지 추출한다', () => {
    const version = '2.3.0';
    const preview = extractVersionPatchNotes(manual, version);
    const notes = extractVersionPatchNotes(manual, version, 100_000);

    expect(preview?.split('\n')[0]).toBe('### v2.3.0 (Beta 2.3.0 · 2026-12-27 · MINOR · 기준 정본)');
    expect(preview).toContain('디자인·전문 용어 실시간 도우미');
    expect(notes).toContain('모바일 음성 브레인스토밍');
    expect(notes).toContain('계약 · 마이그레이션** — 없음.');
    expect(notes).not.toMatch(/### v2\.2\.1|(?:TASK|DEC|Q)-\d/);
  });

  it('Beta 2.2.1 공식 패치노트를 다음 버전 직전까지 추출한다', () => {
    const version = '2.2.1';
    const preview = extractVersionPatchNotes(manual, version);
    const notes = extractVersionPatchNotes(manual, version, 100_000);

    expect(preview?.split('\n')[0]).toBe('### v2.2.1 (Beta 2.2.1 · 2026-12-26 · PATCH · 기준 정본)');
    expect(preview).toContain('새 AI 모델 자동 감지');
    expect(notes).toContain('계약 · 마이그레이션** — 없음.');
    expect(notes).not.toMatch(/### v2\.2\.0|(?:TASK|DEC|Q)-\d/);
  });

  it('Beta 2.1.0 공식 패치노트를 다음 버전 직전까지 추출한다', () => {
    const preview = extractVersionPatchNotes(manual, '2.1.0');
    const notes = extractVersionPatchNotes(manual, '2.1.0', 100_000);
    expect(preview?.split('\n')[0]).toBe('### v2.1.0 (Beta 2.1.0 · 2026-12-24 · MINOR · 기준 정본)');
    expect(preview).toContain('Tailscale');
    expect(notes).toContain('Tailscale');
    expect(notes).toContain('계약 · 마이그레이션');
    expect(notes).not.toMatch(/### v2\.0\.2|(?:TASK|DEC|Q)-\d/);
  });

  it('Beta 2.0.0 패치노트를 다음 버전 직전까지 추출한다', () => {
    const notes = extractVersionPatchNotes(manual, '2.0.0', 100_000);
    expect(notes?.split('\n')[0]).toBe('### v2.0.0 (Beta 2.0.0 · 2026-12-21 · MAJOR · 기준 정본)');
    expect(notes).toContain('원격 호스트 · 랩탑 원격 모드 · Android 모바일 앱');
    expect(notes).toContain('로컬 AI 어댑터 & Body 보조 MCP');
    expect(notes).toContain('전역·프로젝트 플러그인 관리 & 첫 실행 PC 불러오기');
    expect(notes).toContain('선택적 Android 빌드 · 에뮬레이터 · USB 실기기에 바로 설치');
    expect(notes).toContain('채팅 UX & CLI 안정화');
    expect(notes).not.toContain('### v1.12.0');
  });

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
