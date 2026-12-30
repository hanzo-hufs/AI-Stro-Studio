/**
 * TASK-258(DEC-443 · Q-285:1): 설정창 좌측 세로 목차 2단 레이아웃 + 7개 명확한 카테고리(LIGHT).
 * ① logic/settings 7개 카테고리(ID·라벨·힌트)와 기존 헬퍼 시그니처 불변
 * ② SettingsView 좌측 목차(role=tab · aria-selected · label+hint) + 우측 콘텐츠 2단 구조
 * ③ 각 카테고리별 핵심 설정 카드 무손실 재배치(Computer Use→security, OTP·자리비움→remote, 권한대행→dispatch, CLI 진단→system, 업데이트 카드→system)
 * ④ DEC-33: 신규 CSS HEX 0건 · TSX 인라인 style 0건
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { GlobalAppSettings } from '../../../contracts/ipc-channels';
import { SettingsView } from '../../../src/renderer/components/views/SettingsView';
import { GuideView } from '../../../src/renderer/components/views/GuideView';
import { DEMO_DIAGNOSE, DEMO_QUOTA } from '../../../src/renderer/data/demo';
import type { GlobalData } from '../../../src/renderer/data/useGlobal';
import {
  APP_VERSION,
  DEFAULT_GLOBAL_SETTINGS,
  SETTINGS_TABS,
  resolveApiTokenModes,
  resolveComputerUse,
  resolvePermissionMode,
  type SettingsTabId,
} from '../../../src/renderer/logic/settings';

const noop = () => undefined;
const src = (rel: string) => readFileSync(resolve(__dirname, '../../../src/renderer', rel), 'utf8');
const HEX = /#[0-9a-fA-F]{3,8}\b/;

const POLICY = {
  enabled: true,
  dryRun: true,
  a2: false,
  a1: true,
  gates: [{ id: 'G-01', label: '파괴적 명령', enabled: true, locked: true }],
};

function renderSettings(initialTab: SettingsTabId, over: Partial<GlobalAppSettings> = {}, scope: 'global' | 'project' = 'global'): string {
  const global: GlobalData = {
    settings: { ...DEFAULT_GLOBAL_SETTINGS, ...over },
    quota: DEMO_QUOTA,
    probedAt: null,
    probing: false,
    error: null,
    bgStatusMap: {},
    refreshBgStatus: noop,
    updateSettings: () => Promise.resolve(null),
    setAwayMode: () => Promise.resolve(null),
    shutdownProgress: null,
    startShutdown: () => Promise.resolve(false),
    cancelShutdown: () => Promise.resolve(false),
    probe: () => Promise.resolve(true),
  };
  return renderToStaticMarkup(
    createElement(SettingsView, {
      policy: POLICY,
      diagnose: DEMO_DIAGNOSE,
      theme: 'nocturne',
      global,
      projectId: 'demo',
      scope,
      onTheme: noop,
      onPolicy: noop,
      onOpenSetup: noop,
      initialTab,
    }),
  );
}

describe('TASK-258 REQ-1 / TASK-298 / TASK-461 / TASK-503 / TASK-672 / TASK-676 / TASK-696 — logic/settings 전역 12개 카테고리 정의', () => {
  it('전역 12개 카테고리의 id·label·hint가 정확하다(1번째 helper, 9번째 remote-pc, 11번째 labs, 12번째 guide)', () => {
    expect(SETTINGS_TABS).toEqual([
      { id: 'helper', label: '설정 도우미', hint: 'CLI 설치 · 로그인 · API 키 · 초기 안내' },
      { id: 'quota', label: 'AI 요금제 · API', hint: '6-AI 구독 · 한도 감지 · API 토큰' },
      { id: 'dispatch', label: '배정 · 권한대행', hint: '자동 배정 · 모델 추천 · 딥리서치 · 권한대행' },
      { id: 'security', label: '보안 · 기본 권한', hint: '기본 편집 권한 · AI 안전 심사 · 조작 · 개발자 모드' },
      { id: 'away', label: '자리비움', hint: '화면보호기·잠금 자동 감지 · 유휴 대기' },
      { id: 'display', label: '화면 · 오피스 · 알림', hint: '테마 · 글꼴 · 2D 오피스 · 알림' },
      { id: 'system', label: '시스템 · CLI · 업데이트', hint: 'CLI 진단 · 기본 폴더 · 업데이트 · 로컬 AI' },
      { id: 'remote-host', label: '원격 호스트 · 모바일', hint: 'Cloudflare 터널 · QR 페어링 · Android 화면' },
      { id: 'remote-pc', label: '다른 PC 연결 (PC ↔ PC)', hint: '노트북·보조 PC에서 집 메인 PC 접속 · 연결 해제' },
      { id: 'plugins', label: '플러그인 관리', hint: '전역 플러그인 다운로드 · PC 불러오기 · ON/OFF' },
      { id: 'labs', label: '실험실', hint: '커스텀 테마 · 용어 도우미 · 드라이브 백업 · Claude Code Mode' },
      { id: 'guide', label: '사용 가이드', hint: '시작 가이드 · 제품 사용설명서' },
    ]);
  });

  it('기존 헬퍼 시그니처·기본값은 그대로다', () => {
    expect(resolveApiTokenModes(undefined)).toEqual({ claude: 'off', codex: 'off', grok: 'off' });
    expect(resolveComputerUse(undefined)).toEqual({ claude: false, codex: false, grok: false, agy: false, copilot: false });
    expect(resolvePermissionMode(null, null, null)).toEqual({ mode: 'proactive', source: 'builtin' });
    expect(typeof APP_VERSION).toBe('string');
    expect(APP_VERSION).toMatch(/^\d+\.\d+\.\d+/);
  });
});

describe('TASK-258 REQ-2 — 좌측 세로 목차 2단 레이아웃', () => {
  it('좌측 .settings-nav(role=tablist)에 전역 12개와 프로젝트 5개 탭 버튼이 렌더되고 기본 선택은 quota다', () => {
    const html = renderSettings('quota');
    expect(html).toContain('class="settings-layout"');
    expect(html).toContain('class="settings-nav"');
    expect(html).toContain('class="settings-main"');
    expect(html).toMatch(/<nav class="settings-nav" role="tablist" aria-label="설정 목차" aria-orientation="vertical">/);
    expect(html.match(/role="tab"/g)).toHaveLength(17);
    for (const t of SETTINGS_TABS) {
      expect(html).toContain(`<span class="settings-nav-label">${t.label}</span>`);
      expect(html).toContain(`<span class="settings-nav-hint">${t.hint}</span>`);
    }
    expect(html).toMatch(/aria-selected="true"[^>]*class="settings-nav-item active"><span class="settings-nav-label">AI 요금제 · API<\/span>/);
    expect(html).toContain('role="tabpanel"');
    expect(html).not.toContain('class="tabbar"');
  });

  it('선택 탭에 따라 aria-selected가 하나만 true다', () => {
    const html = renderSettings('system');
    expect((html.match(/aria-selected="true"/g) ?? []).length).toBe(1);
    expect(html).toContain('aria-selected="true" aria-controls="');
    expect(html).toMatch(/aria-selected="true"[^>]*class="settings-nav-item active"><span class="settings-nav-label">시스템 · CLI · 업데이트<\/span>/);
  });

  it('layout.css에 .settings-layout*·.settings-nav*·.settings-main* 규칙과 <820px 반응형 1단 전환이 있다', () => {
    const css = src('styles/layout.css').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const cls of ['.settings-layout', '.settings-nav', '.settings-nav-item', '.settings-nav-label', '.settings-nav-hint', '.settings-main']) {
      expect(css, cls).toContain(cls);
    }
    expect(css).toMatch(/\.settings-layout\s*\{[^}]*grid-template-columns:\s*220px minmax\(0, 1fr\)/);
    expect(css).toContain('@media (max-width: 820px)');
    expect(css).not.toMatch(HEX);
  });
});

describe('TASK-258 REQ-2 — 7개 카테고리별 설정 카드 무손실 재배치', () => {
  it('quota: AI 요금제·실시간 한도 감지 + API 토큰 사용(3단계 안전 모드 · Claude Extra Usage 안내), Computer Use 없음', () => {
    const html = renderSettings('quota');
    expect(html).toContain('AI 요금제 · 실시간 한도 자동 감지');
    expect(html).toContain('API 토큰 사용 (선택 · 구독 우선 보호)');
    expect(html).toContain('aria-label="Claude API 토큰 사용"');
    expect(html).not.toMatch(/<input[^>]*aria-label="Claude API 토큰 사용"[^>]*disabled/);
    expect(html).toContain('Claude MAX 포함 추가 사용량(Extra Usage)은 별도 API 키 없이 기존 로그인으로 자동 연동됩니다.');
    expect(html).not.toContain('computer-use-settings');
  });

  it('dispatch: 자동 배정·한도 갱신 + 모델 추천·배분 정책 + Head/Body 권한대행', () => {
    const html = renderSettings('dispatch');
    expect(html).toContain('자동 배정 · 한도 갱신');
    expect(html).toContain('모델 추천 · 배분 정책');
    expect(html).toContain('Head · Body 권한대행 &amp; 자동 복귀');
    expect(html).toContain('aria-label="Head 권한대행 후보 우선순위"');
    // 다른 카테고리 카드는 나오지 않는다.
    expect(html).not.toContain('기본 편집 권한 모드');
    expect(html).not.toContain('computer-use-settings');
  });

  it('security: 기본 편집 권한 모드 + 자동 안전 보호 규칙 + Computer Use(고위험)', () => {
    const html = renderSettings('security');
    expect(html).toContain('기본 편집 권한 모드');
    expect(html).toContain('자동 안전 보호 규칙');
    expect(html).toContain('computer-use-settings');
    expect(html).toContain('computer-use-risk-badge');
    expect(html).toContain('aria-label="Claude Computer Use 활성화"');
    expect(html).toContain('aria-label="Codex Computer Use 활성화"');
    expect(html).not.toContain('Head · Body 권한대행 &amp; 자동 복귀');
  });

  it('원격 호스트에 OTP 등록을 표시하고 자리비움 설정을 분리한다', () => {
    expect(renderSettings('remote-host')).toContain('Google OTP 등록');
    const awayHtml = renderSettings('away');
    expect(awayHtml).toContain('자리비움 모드');
    expect(awayHtml).toContain('화면보호기·잠금 시 자동 자리비움 전환');
    expect(awayHtml).toContain('덮개를 닫으면 자리비움 자동 켜기');
    expect(awayHtml).not.toContain('캐릭터 이름표 숨기기');
  });

  it('display: 화면(테마·비상 터미널 글꼴) + 2D 오피스(시즌·시간대·애니메이션·이름표) + Windows 알림', () => {
    const html = renderSettings('display');
    expect(html).toContain('Nocturne Ink (다크)');
    expect(html).toContain('비상 터미널 글자 크기(10~24)');
    expect(html).toContain('2D 오피스');
    expect(html).toContain('시즌 배경');
    expect(html).toContain('캐릭터 이름표 숨기기');
    expect(html).toContain('호실 이름표 숨기기');
    expect(html).toContain('승인 대기 알림(승인 요청이 오면)');
    expect(html).toContain('한도 경보 알림(피곤·고열·방전이 되면)');
    expect(html).not.toContain('remote-approval-settings');
    expect(html).not.toContain('화면보호기·잠금 시 자동 자리비움 전환');
  });

  it('system: 공식 CLI·MinGit 진단 + 기본 프로젝트 저장 폴더 + 앱 업데이트 안내 카드', () => {
    const html = renderSettings('system');
    expect(html).toContain('공식 CLI · MinGit 진단');
    expect(html).toContain('첫 실행 진단 다시 열기');
    expect(html).toContain('새 프로젝트 기본 폴더');
    expect(html).toContain('v15-update-card');
    expect(html).toContain('업데이트');
    expect(html).toContain('현재 버전');
    expect(html).toContain(`v${APP_VERSION}`);
    expect(html).toContain('지금 업데이트 확인');
  });

  it('project-activity: 프로젝트 스코프에서 활동 기록 탭을 연다', () => {
    const original = console.error;
    console.error = noop; // ActivityView(useEffect) SSR 경고 억제
    try {
      const html = renderSettings('project-activity', {}, 'project');
      expect(html).toContain('activity-view');
    } finally {
      console.error = original;
    }
  });

  it('guide: 사용 가이드 탭에서 지연 로딩된 GuideView embedded를 연다', () => {
    const html = renderSettings('guide');
    // lazy GuideView는 동기 SSR에서 Suspense 폴백을 렌더하고, 가이드 탭은 선택 상태로 남는다.
    expect(html).toContain('사용 가이드를 불러오는 중입니다.');
    expect(html).toContain('aria-selected="true" aria-controls="');
    expect(html).toMatch(/aria-selected="true"[^>]*class="settings-nav-item active"><span class="settings-nav-label">사용 가이드<\/span>/);
    const guideHtml = renderToStaticMarkup(createElement(GuideView, { embedded: true }));
    expect(guideHtml).toContain('class="page guide-page is-embedded"');
    expect(guideHtml).toContain('data-guide-section="chapter-1"');
    expect(guideHtml).toContain('📖 사용 가이드');
  });
});

describe('TASK-258 REQ-2 — DEC-33 정적 점검', () => {
  it('SettingsView.tsx·logic/settings.ts에 인라인 style·HEX가 없고, layout.css 신규 규칙에 HEX가 없다', () => {
    const view = src('components/views/SettingsView.tsx');
    expect(view).not.toMatch(/\sstyle=\{/);
    expect(view).not.toMatch(HEX);
    expect(src('logic/settings.ts')).not.toMatch(/\sstyle=\{/);
    expect(src('styles/layout.css').replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(HEX);
  });
});
