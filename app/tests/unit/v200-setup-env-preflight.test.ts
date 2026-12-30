/**
 * TASK-513 REQ-2/REQ-3 (DEC-568 · DEC-33 0위반) — Set-UP 통합 사전 환경 준비 카드 회귀 TDD
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  SetupEnvPreflightCard,
  USB_DEBUGGING_GUIDE_STEPS,
  detectProjectEnvNeeds,
} from '../../src/renderer/components/setup/SetupEnvPreflightCard';
import {
  SetupSessionView,
  type SetupViewState,
} from '../../src/renderer/components/setup/SetupSessionView';

const APP_ROOT = resolve(__dirname, '../..');

function readApp(relPath: string): string {
  return readFileSync(resolve(APP_ROOT, relPath), 'utf8');
}

function makeSetupState(overrides: {
  topic?: string;
  goal?: string;
  stackAndConstraints?: string;
  phase?: SetupViewState['phase'];
}): SetupViewState {
  return {
    step: 1,
    phase: overrides.phase ?? 'plan-review',
    locked: false,
    active: true,
    retired: false,
    projectName: '테스트 프로젝트',
    plans: { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'pro' },
    interview: {
      round: 2,
      clarityPct: 85,
      axes: { goal: true, audience: true, mvpFeatures: true, stackAndConstraints: true },
      planDraft: {
        topic: overrides.topic ?? '단순 메모 웹 앱',
        goal: overrides.goal ?? '빠른 메모 정리',
        audience: '개인 사용자',
        mvpFeatures: ['메모 작성', '검색'],
        stackAndConstraints: overrides.stackAndConstraints ?? 'React + TypeScript',
        outOfScope: '팀 협업',
      },
      revisionCount: 0,
      lastQuestion: null,
    },
    org: {
      mode: 'recommended',
      tradeoffsNote: '',
      roles: [
        { rank: 'Head', dept: '기획·지휘실', cli: 'agy', model: 'gemini-4-neon', effort: 'medium' },
      ],
      noticeAcknowledged: false,
    },
    applySteps: [],
    handoverPrompt: '',
    lastError: null,
  };
}

describe('TASK-513 REQ-2 — detectProjectEnvNeeds 순수 감지기', () => {
  it('Android 키워드(주제·요약·워크스페이스 힌트)를 감지해 SDK/에뮬레이터 항목을 생성한다', () => {
    const byTopic = detectProjectEnvNeeds({ topic: '안드로이드 가계부 앱' });
    expect(byTopic.needsAndroid).toBe(true);
    expect(byTopic.items.map((item) => item.id)).toEqual(['android-sdk', 'android-emulator']);

    const bySummary = detectProjectEnvNeeds({
      topic: '출퇴근 관리',
      summary: 'Capacitor + Kotlin 기반으로 APK 패키징',
    });
    expect(bySummary.needsAndroid).toBe(true);

    const byWorkspace = detectProjectEnvNeeds({
      topic: '사내 도구',
      workspaceHints: ['android/app/build.gradle'],
    });
    expect(byWorkspace.needsAndroid).toBe(true);
  });

  it('Playwright/Chrome DevTools · uvx(fetch) · API 키 MCP · 무료 예열 MCP를 정확히 분류한다', () => {
    const result = detectProjectEnvNeeds({
      topic: '웹 자동화 대시보드',
      mcpIds: ['playwright', 'chrome-devtools', 'fetch', 'github', 'perplexity', 'context7', 'playwright'],
    });
    expect(result.needsAndroid).toBe(false);
    expect(result.browserMcpIds).toEqual(['playwright', 'chrome-devtools']);
    expect(result.uvxMcpIds).toEqual(['fetch']);
    expect(result.envKeyMcpIds).toEqual(['github', 'perplexity']);
    expect(result.freeWarmupMcpIds).toEqual(['playwright', 'chrome-devtools', 'fetch', 'context7']);
    expect(result.items).toHaveLength(6);
    const githubItem = result.items.find((item) => item.id === 'mcp:github');
    expect(githubItem?.envVar).toBe('GITHUB_PERSONAL_ACCESS_TOKEN');
    expect(githubItem?.envSetupHint).toContain('GITHUB_PERSONAL_ACCESS_TOKEN');
  });

  it('일반 프로젝트(Android 키워드·MCP 없음)는 준비 항목 0건을 반환한다', () => {
    const result = detectProjectEnvNeeds({
      topic: '단순 Markdown 노트 편집기',
      summary: '로컬 텍스트 파일 편집',
      mcpIds: [],
    });
    expect(result.needsAndroid).toBe(false);
    expect(result.items).toHaveLength(0);
  });
});

describe('TASK-513 REQ-2 — SetupEnvPreflightCard SSR 및 DEC-33 0위반', () => {
  it('준비 항목이 0건이면 카드를 렌더링하지 않는다', () => {
    const needs = detectProjectEnvNeeds({ topic: '일반 문서 도구', mcpIds: [] });
    const html = renderToStaticMarkup(createElement(SetupEnvPreflightCard, { needs }));
    expect(html).toBe('');
  });

  it('Android + MCP 복합 프로젝트에서 설치 버튼 · USB 가이드 · MCP 예열 · 누락 환경변수 안내 · 건너뛰기 버튼을 렌더한다', () => {
    const needs = detectProjectEnvNeeds({
      topic: 'Flutter 모바일 앱',
      mcpIds: ['playwright', 'fetch', 'github'],
    });
    const html = renderToStaticMarkup(
      createElement(SetupEnvPreflightCard, {
        needs,
        envPresent: { GITHUB_PERSONAL_ACCESS_TOKEN: false },
        initialShowUsbGuide: true,
      }),
    );
    expect(html).toContain('📱 Android 빌드 도구 선택 설치 (~450MB)');
    expect(html).toContain('📲 에뮬레이터 선택 설치 (~1.8GB)');
    expect(html).toContain('❓ USB 연결 가이드');
    expect(html).toContain('갤럭시 · 픽셀 USB 디버깅 4단계 가이드');
    expect(USB_DEBUGGING_GUIDE_STEPS).toHaveLength(4);
    expect(html).toContain('⚡ 무료 도구 한 번에 연결 확인');
    expect(html).toContain('GITHUB_PERSONAL_ACCESS_TOKEN');
    expect(html).toContain('나중에 설정에서 설치');
    expect(html).toContain('⬜ 준비 필요');
    // API 키 입력 <input>을 절대 두지 않는다(비밀 값 0바이트).
    expect(html).not.toContain('<input');
  });

  it('envPresent가 true인 OS 환경변수 항목은 준비 완료 배지를 표시하고 누락 안내에서 제외한다', () => {
    const needs = detectProjectEnvNeeds({
      topic: 'GitHub PR 도우미',
      mcpIds: ['github'],
    });
    const html = renderToStaticMarkup(
      createElement(SetupEnvPreflightCard, {
        needs,
        envPresent: { GITHUB_PERSONAL_ACCESS_TOKEN: true },
      }),
    );
    expect(html).toContain('✅ 준비 완료');
    expect(html).not.toContain('누락 OS 환경변수 1줄 설정 안내');
  });

  it('SetupEnvPreflightCard SSR 출력과 소스에 DEC-33 인라인 스타일·문자열 이벤트가 0건이다', () => {
    const needs = detectProjectEnvNeeds({
      topic: 'Android Kotlin 앱',
      mcpIds: ['playwright', 'github'],
    });
    const html = renderToStaticMarkup(
      createElement(SetupEnvPreflightCard, { needs, initialShowUsbGuide: true }),
    );
    expect(html).not.toMatch(/\sstyle="/i);
    expect(html).not.toContain('dangerouslySetInnerHTML');

    const src = readApp('src/renderer/components/setup/SetupEnvPreflightCard.tsx');
    expect(src).not.toMatch(/\sstyle=\{/);
    expect(src).not.toMatch(/\sstyle="/);
    expect(src).not.toMatch(/\son[a-z]+="/i);
    expect(src).not.toContain('dangerouslySetInnerHTML');
  });
});

describe('TASK-513 REQ-2 — SetupSessionView 통합 마운트 회귀 검증', () => {
  it('Android 주제 또는 추천 MCP가 감지되면 SetupSessionView에 사전 환경 준비 카드를 표시한다', () => {
    const state = makeSetupState({ topic: 'Android Capacitor 모바일 앱' });
    const html = renderToStaticMarkup(
      createElement(SetupSessionView, {
        state,
        recommendedMcpIds: ['playwright'],
      }),
    );
    expect(html).toContain('사전 환경 준비 (선택)');
    expect(html).toContain('📱 Android 빌드 도구 선택 설치 (~450MB)');
    expect(html).toContain('⚡ 무료 도구 한 번에 연결 확인');
  });

  it('일반 프로젝트(사전 준비 항목 0건)에서는 SetupSessionView에 사전 환경 준비 카드를 표시하지 않는다', () => {
    const state = makeSetupState({ topic: '일반 텍스트 메모장' });
    const html = renderToStaticMarkup(createElement(SetupSessionView, { state }));
    expect(html).not.toContain('사전 환경 준비 (선택)');
  });
});
