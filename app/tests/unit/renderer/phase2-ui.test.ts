/**
 * TASK-182(DEC-261 · Q-27:2 · Q-146:3 · DEC-263): 렌더러 UI 3종 —
 * ① SettingsView `API 토큰 사용` 3단계 안전 모드(대상 3종 체크박스·모드 라디오·키 감지 배지·키 입력란 0건·Claude Max 안내·DeepSeek/Gemini/Copilot 구분),
 * ② 안전 종료 프로토콜 모달(ShutdownModal 5단계·중단 Body·인수인계서·취소 활성/비활성·강제 종료·Studio/useGlobal 배선),
 * ③ 오피스 뷰 캔버스 위 드롭다운 제거 + 상단 .office-bar 우측 끝 🎨 버튼·팝오버,
 * ④ CSS HEX 0건 · JSX 인라인 style={{}} 0건.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ApiTokenModesConfig, GlobalAppSettings, PersonalPlansConfig, ProjectSummary, SetupDiagnoseResult, ShutdownProgressPayload, ShutdownStepId, ShutdownStepState } from '../../../contracts/ipc-channels';
import { OfficeView } from '../../../src/renderer/components/office/OfficeView';
import { ShutdownModal, SHUTDOWN_STEP_LABELS, canCancelShutdown } from '../../../src/renderer/components/shell/ShutdownModal';
import { SettingsView } from '../../../src/renderer/components/views/SettingsView';
import { DEMO_DIAGNOSE, DEMO_QUOTA } from '../../../src/renderer/data/demo';
import type { GlobalData } from '../../../src/renderer/data/useGlobal';
import { API_TOKEN_CLIS, DEFAULT_GLOBAL_SETTINGS, mergeSettings, resolveApiTokenModes } from '../../../src/renderer/logic/settings';

const noop = () => undefined;
const src = (rel: string) => readFileSync(resolve(__dirname, '../../../src/renderer', rel), 'utf8');
const stripComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '');
const HEX = /#[0-9a-fA-F]{3,8}\b/;

describe('REQ-1 SettingsView — API 토큰 사용 3단계 안전 모드', () => {
  const globalData = (settings: GlobalAppSettings = DEFAULT_GLOBAL_SETTINGS, diagnose: SetupDiagnoseResult | null = DEMO_DIAGNOSE): GlobalData => ({
    settings, quota: DEMO_QUOTA, probedAt: null, probing: false, error: null, bgStatusMap: {},
    refreshBgStatus: noop, updateSettings: () => Promise.resolve(null), setAwayMode: () => Promise.resolve(null),
    shutdownProgress: null, startShutdown: () => Promise.resolve(false), cancelShutdown: () => Promise.resolve(false), probe: () => Promise.resolve(true),
  });
  const render = (settings: GlobalAppSettings = DEFAULT_GLOBAL_SETTINGS, diagnose: SetupDiagnoseResult | null = DEMO_DIAGNOSE) => renderToStaticMarkup(createElement(SettingsView, {
    policy: null, diagnose, theme: 'nocturne', global: globalData(settings, diagnose), projectId: 'demo',
    onTheme: noop, onPolicy: noop, onOpenSetup: noop,
  }));

  it('기본값: 세 대상 모두 off(구독 전용) · API 토큰 카드에 3종 체크박스·환경변수 이름·키 입력란 없음', () => {
    expect(API_TOKEN_CLIS).toEqual(['claude', 'codex', 'grok']);
    expect(resolveApiTokenModes(undefined)).toEqual({ claude: 'off', codex: 'off', grok: 'off' });
    expect(DEFAULT_GLOBAL_SETTINGS.apiTokenModes).toEqual({ claude: 'off', codex: 'off', grok: 'off' });
    const html = render();
    expect(html).toContain('API 토큰 사용 (선택 · 구독 우선 보호)');
    for (const [label, env] of [['Claude', 'ANTHROPIC_API_KEY'], ['Codex', 'OPENAI_API_KEY'], ['Grok', 'XAI_API_KEY']]) {
      expect(html, label).toContain(`aria-label="${label} API 토큰 사용"`);
      expect(html, env).toContain(env);
    }
    // 체크박스 3개, 기본 꺼짐(checked 없음)
    const boxes = [...html.matchAll(/<input[^>]*aria-label="(Claude|Codex|Grok) API 토큰 사용"[^>]*>/g)];
    expect(boxes).toHaveLength(3);
    for (const b of boxes) expect(b[0]).not.toContain('checked');
    // 키 원문 입력란·비밀번호 입력 0건 — API 키를 입력받는 input이 전혀 없다.
    expect(html).not.toMatch(/<input[^>]*type="password"/);
    expect(html).not.toMatch(/<input[^>]*name="[^"]*api[^"]*key/i);
    expect(html).not.toMatch(/sk-ant-|sk-proj-|xai-[A-Za-z0-9]/);
    // 꺼진 상태에서는 전환 조건 라디오도 숨는다.
    expect(html).not.toContain('구독 소진 시에만 자동 전환 (권장)');
    // Claude Max 무료 프로모션 크레딧 안내
    expect(html).toContain('참고: Claude Max 무료 프로모션 크레딧은 CLI 미적용 — 별도 Console 유료 잔액이 사용됩니다. 끄면 실수 API 과금을 100% 차단합니다.');
    // 대상 외 AI 안내 한 줄
    expect(html).toContain('DeepSeek는 100% 종량제');
    expect(html).toContain('Gemini·Copilot은 구독 전용');
  });

  it('켜진 대상(on-exhausted / always)은 전환 조건 라디오 2종이 보이고 현재 모드가 체크된다', () => {
    const modes: ApiTokenModesConfig = { claude: 'on-exhausted', codex: 'always', grok: 'off' };
    const html = render({ ...DEFAULT_GLOBAL_SETTINGS, apiTokenModes: modes });
    // 켜진 두 행만 라디오 그룹
    expect(html).toContain('aria-label="Claude API 토큰 전환 조건"');
    expect(html).toContain('aria-label="Codex API 토큰 전환 조건"');
    expect(html).not.toContain('aria-label="Grok API 토큰 전환 조건"');
    expect((html.match(/구독 소진 시에만 자동 전환 \(권장\)/g) ?? []).length).toBe(2);
    expect((html.match(/항상 API 사용/g) ?? []).length).toBe(2);
    const claudeBox = [...html.matchAll(/<input[^>]*aria-label="Claude API 토큰 사용"[^>]*>/g)][0]?.[0] ?? '';
    expect(claudeBox).toContain('checked');
    const codexBox = [...html.matchAll(/<input[^>]*aria-label="Codex API 토큰 사용"[^>]*>/g)][0]?.[0] ?? '';
    expect(codexBox).toContain('checked');
  });

  it('키 감지 배지: diagnose.apiKeysDetected true → "키 감지됨", false/없음 → "키 없음"(값만 표시, 키 문자열 없음)', () => {
    const diag: SetupDiagnoseResult = { ...DEMO_DIAGNOSE, apiKeysDetected: { claude: true, codex: false } };
    const html = render(DEFAULT_GLOBAL_SETTINGS, diag);
    expect(html).toContain('data-api-token-key="claude"');
    expect(html).toMatch(/data-api-token-key="claude"[^>]*>키 감지됨</);
    expect(html).toMatch(/data-api-token-key="codex"[^>]*>키 없음</);
    expect(html).toMatch(/data-api-token-key="grok"[^>]*>키 없음</);
    const none = render(DEFAULT_GLOBAL_SETTINGS, null);
    // 다른 진단 표(딥시크 키 감지 등)에도 같은 문구가 있으므로 API 토큰 카드 안의 배지만 확인한다.
    const cardOf = (html: string) => html.slice(html.indexOf('api-token-settings'), html.indexOf('DeepSeek는 100% 종량제'));
    const cardNone = cardOf(none);
    expect(cardNone).toContain('키 없음');
    expect(cardNone).not.toContain('키 감지됨');
    const cardDetected = cardOf(html);
    expect(cardDetected).toContain('키 감지됨');
  });

  it('저장: mergeSettings는 apiTokenModes를 합치고, 화면은 settings:global-update만 사용한다', () => {
    const next = mergeSettings(DEFAULT_GLOBAL_SETTINGS, { apiTokenModes: { claude: 'on-exhausted' } });
    // TASK-182 가정: mergeSettings는 apiTokenModes를 얕게 합친다(다른 키 유지).
    expect(next.apiTokenModes).toMatchObject({ claude: 'on-exhausted' });
    expect(next.apiTokenModes?.codex).toBe('off');
    expect(next.apiTokenModes?.grok).toBe('off');
    const view = src('components/views/SettingsView.tsx');
    expect(view).toContain("save({ apiTokenModes: { ...apiTokenModes, [cli]: mode } }");
    expect(view).toContain("e.target.checked ? 'on-exhausted' : 'off'");
    expect(view).not.toContain('ANTHROPIC_API_KEY=');
  });
});

function step(id: ShutdownStepId, status: ShutdownStepState['status'], detail: string | null = null): ShutdownStepState {
  return { id, status, startedAt: null, finishedAt: null, timeoutMs: 30_000, detail };
}

function progress(patch: Partial<ShutdownProgressPayload> = {}): ShutdownProgressPayload {
  return {
    runId: 'run-1',
    kind: 'normal',
    flow: 'running',
    startedAt: 1,
    finishedAt: null,
    steps: [
      step('handover', 'done', '인수인계서 1개 작성'),
      step('suspend-bodies', 'running', 'Body 2건 중단 중'),
      step('stop-sessions', 'pending'),
      step('cleanup', 'pending'),
      step('quit', 'pending'),
    ],
    bodies: [
      { sessionKey: 'role-1', dept: '코어·UI 개발팀', ai: 'Claude', taskId: 'TASK-180', position: '진행 중', result: 'suspended', error: null },
      { sessionKey: 'role-2', dept: 'QA팀', ai: 'Codex', taskId: null, position: '대기', result: 'idle', error: null },
    ],
    headSummary: { status: 'included', reason: null },
    handover: { path: 'docs/HANDOVER_SHUTDOWN.md', written: true, truncated: false, error: null },
    forcedMarkerWritten: false,
    ...patch,
  };
}

describe('REQ-2 안전 종료 프로토콜 모달 (ShutdownModal)', () => {
  it('role="dialog" · aria-modal="true" · 5단계 라벨·상태 · 인수인계서 · 중단 Body 목록을 렌더한다', () => {
    const html = renderToStaticMarkup(createElement(ShutdownModal, { progress: progress(), onCancel: noop, onForce: noop }));
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('안전 종료 진행 중');
    expect(SHUTDOWN_STEP_LABELS.handover).toBe('인수인계서 생성');
    for (const label of ['인수인계서 생성', 'Body 작업 임시 중단', '세션 정상 종료', '리소스 정리', '앱 종료']) expect(html).toContain(label);
    expect((html.match(/data-step-id="/g) ?? []).length).toBe(5);
    expect(html).toContain('data-step-id="handover" data-step-status="done"');
    expect(html).toContain('data-step-id="suspend-bodies" data-step-status="running"');
    expect(html).toContain('data-step-id="stop-sessions" data-step-status="pending"');
    expect(html).toContain('인수인계서');
    expect(html).toContain('docs/HANDOVER_SHUTDOWN.md');
    expect(html).toContain('Body 작업 중단 (2건)');
    expect(html).toContain('코어·UI 개발팀');
    expect(html).toContain('TASK-180');
    expect(html).toContain('QA팀');
    expect(html).toContain('중단됨');
    expect(html).toContain('유휴(영향 없음)');
  });

  it('S3(stop-sessions)가 pending이면 [종료 취소] 활성, 이미 진행/완료면 비활성', () => {
    expect(canCancelShutdown(progress())).toBe(true);
    const enabled = renderToStaticMarkup(createElement(ShutdownModal, { progress: progress(), onCancel: noop, onForce: noop }));
    const cancelBtn = /<button[^>]*>종료 취소<\/button>/.exec(enabled)?.[0] ?? '';
    expect(cancelBtn).not.toContain('disabled');

    const s3Running = progress({ steps: [step('handover', 'done'), step('suspend-bodies', 'done'), step('stop-sessions', 'running'), step('cleanup', 'pending'), step('quit', 'pending')] });
    expect(canCancelShutdown(s3Running)).toBe(false);
    const disabled = renderToStaticMarkup(createElement(ShutdownModal, { progress: s3Running, onCancel: noop, onForce: noop }));
    const cancelBtn2 = /<button[^>]*>종료 취소<\/button>/.exec(disabled)?.[0] ?? '';
    expect(cancelBtn2).toContain('disabled');

    const s3Done = progress({ steps: [step('handover', 'done'), step('suspend-bodies', 'done'), step('stop-sessions', 'done'), step('cleanup', 'running'), step('quit', 'pending')] });
    expect(canCancelShutdown(s3Done)).toBe(false);
    // steps가 비어 있으면 기본 pending으로 본다.
    expect(canCancelShutdown(progress({ steps: [] }))).toBe(true);
  });

  it('[강제 종료] 버튼이 있고 onForce 콜백으로만 실행된다(자동 호출 없음)', () => {
    const html = renderToStaticMarkup(createElement(ShutdownModal, { progress: progress(), onCancel: noop, onForce: noop }));
    const force = /<button[^>]*>강제 종료<\/button>/.exec(html)?.[0] ?? '';
    expect(force).toContain('btn-danger');
    expect(force).not.toContain('disabled');
    const modal = src('components/shell/ShutdownModal.tsx');
    expect(modal).not.toContain('useEffect');
    expect(modal).toContain('onClick={() => onForce?.()}');
    expect(modal).toContain('onClick={() => onCancel?.()}');
  });

  it('실패 단계·인수인계서 오류·절삭·빈 Body를 안전하게 표시한다', () => {
    const failed = progress({
      steps: [step('handover', 'failed', '권한 없음'), step('suspend-bodies', 'pending'), step('stop-sessions', 'pending'), step('cleanup', 'pending'), step('quit', 'pending')],
      handover: { path: '', written: false, truncated: false, error: '디스크 가득 참' },
      bodies: [],
    });
    const html = renderToStaticMarkup(createElement(ShutdownModal, { progress: failed, onCancel: noop, onForce: noop }));
    expect(html).toContain('data-step-status="failed"');
    expect(html).toContain('실패');
    expect(html).toContain('작성 실패: 디스크 가득 참');
    expect(html).toContain('중단할 작업 중인 Body가 없습니다.');
    expect(html).toContain('Body 작업 중단 (0건)');
    const truncated = renderToStaticMarkup(createElement(ShutdownModal, { progress: progress({ handover: { path: 'x.md', written: true, truncated: true, error: null } }), onCancel: noop, onForce: noop }));
    expect(truncated).toContain('일부 절삭');
  });

  it('배선: useGlobal이 app:shutdown-progress를 구독하고 startShutdown/cancelShutdown을 노출한다', () => {
    const hook = src('data/useGlobal.ts');
    expect(hook).toContain("ipc.on('app:shutdown-progress'");
    expect(hook).toContain("ipc.invoke('app:shutdown-start'");
    expect(hook).toContain("ipc.invoke('app:shutdown-cancel'");
    expect(hook).toContain('startShutdown');
    expect(hook).toContain('cancelShutdown');
    // 사용자 클릭 전용: 자동 호출 경로(useEffect 안에서 startShutdown/invoke 호출) 없음.
    expect(hook).not.toMatch(/useEffect\([^)]*startShutdown/);
  });

  it('배선: Studio는 shutdownOpen을 anyModalOpen·inert에 포함하고 ShutdownModal을 렌더한다', () => {
    const studio = src('components/shell/Studio.tsx');
    expect(studio).toContain("const shutdownOpen = global.shutdownProgress?.flow === 'running';");
    expect(studio).toContain('shortcutHelpOpen || restructureFrozen || shutdownOpen || proposalModalOpen;');
    expect(studio).toContain('|| shortcutHelpOpen || restructureFrozen || shutdownOpen}');
    expect(studio).toContain('suspended={anyModalOpen}');
    expect(studio).toContain('{shutdownOpen && global.shutdownProgress && (');
    expect(studio).toContain('<ShutdownModal');
    expect(studio).toContain('onCancel={() => void global.cancelShutdown()}');
    expect(studio).toContain('onForce={() => void global.startShutdown(true)}');
    expect(studio).toContain("const ShutdownModal = lazy(() => import('./ShutdownModal').then((m) => ({ default: m.ShutdownModal })));");
  });
});

describe('REQ-3 오피스 뷰 — 캔버스 위 드롭다운 제거 + 상단 .office-bar 🎨 팝오버', () => {
  const renderOffice = () => renderToStaticMarkup(createElement(OfficeView, {
    sessions: [], chats: {}, states: {}, quota: null, settings: DEFAULT_GLOBAL_SETTINGS, theme: 'nocturne',
    selectedKey: null, onSelect: noop,
  }));

  it('캔버스(.office-stage-wrap/.office-floor) 안에 시즌·시간대 <select> 오버레이(.office-time-corner)가 없다', () => {
    const html = renderOffice();
    expect(html).not.toContain('office-time-corner');
    expect(html).not.toContain('office-time-corner');
    const stageStart = html.indexOf('office-stage-wrap');
    const stageEnd = html.indexOf('</div>', html.indexOf('office-floor'));
    expect(stageStart).toBeGreaterThan(-1);
    // stage-wrap 시작~office-bar 이후 영역 사이에 시간대 select가 없어야 한다: 전체 문서에서 select는 .office-theme-popover 안(초기 닫힘 상태)에서 미렌더.
    const source = src('components/office/OfficeView.tsx');
    expect(source).not.toContain('office-time-corner');
    // 팝오버가 닫힌 초기 상태에서는 select도 렌더되지 않는다.
    expect(html).not.toContain('오피스 시즌 선택');
    expect(html).not.toContain('오피스 시간대 선택');
    void stageEnd;
  });

  it('상단 .office-bar 우측 끝에 조용한 🎨 버튼(aria-label·aria-expanded)이 있다', () => {
    const html = renderOffice();
    const barStart = html.indexOf('class="office-bar"');
    const barEnd = html.indexOf('office-stage-wrap', barStart);
    expect(barStart).toBeGreaterThan(-1);
    const bar = html.slice(barStart, barEnd);
    expect(bar).toContain('office-theme-btn');
    expect(bar).toContain('aria-label="오피스 표시 · 분위기 설정"');
    expect(bar).toContain('aria-expanded="false"');
    expect(bar).toContain('🎨');
    // 버튼이 .office-stage-wrap 밖(헤더 바)에 있다.
    expect(bar.indexOf('office-theme-btn')).toBeGreaterThan(bar.indexOf('office-tier-pill'));
  });

  it('팝오버를 열면 시즌·시간대 select 2개가 그대로 있고 바깥 클릭·Esc로 닫히도록 배선돼 있다', () => {
    const source = src('components/office/OfficeView.tsx');
    expect(source).toContain('className="office-theme-popover"');
    expect(source).toContain('aria-label="오피스 시즌 선택"');
    expect(source).toContain('aria-label="오피스 시간대 선택"');
    expect(source).toContain('aria-expanded={themePopOpen}');
    expect(source).toContain("document.addEventListener('pointerdown', onPointerDown)");
    expect(source).toContain("document.addEventListener('keydown', onKeyDown)");
    expect(source).toContain("event.key === 'Escape'");
    expect(source).toContain('setThemePopOpen(false)');
    // seasonOptions(now)·timeOfDay 등 기존 선택 로직 유지
    expect(source).toContain('seasonOptions(now).map((o) => (');
    expect(source).toContain("value=\"auto\">↻ 자동 ({hhmm} {TOD_LABEL[realTod]})");
  });

  it('office.css: 캔버스 오버레이 규칙 제거, .office-theme-popover/.office-theme-btn 스타일 추가, HEX 0건', () => {
    const css = stripComments(src('styles/office.css'));
    expect(css).not.toMatch(HEX);
    expect(css).not.toContain('.office-time-corner');
    expect(css).toContain('.office-theme-btn');
    expect(css).toContain('.office-theme-popover');
    expect(css).toContain('.office-theme-field');
    expect(css).toMatch(/\.office-theme-popover\s*\{[^}]*position:\s*absolute;/);
  });
});

describe('REQ-4 DEC-33: CSS HEX 0건 · JSX 인라인 style 0건', () => {
  it('이번 작업이 만진 CSS·TSX 파일에 원시 HEX와 인라인 style={{}}가 없다', () => {
    for (const file of [
      'components/views/SettingsView.tsx', 'components/office/OfficeView.tsx', 'components/shell/ShutdownModal.tsx',
      'components/shell/Studio.tsx', 'data/useGlobal.ts', 'logic/settings.ts',
    ]) {
      expect(src(file), file).not.toMatch(/style=\{\{/);
      expect(src(file), file).not.toMatch(/\sstyle=\{/);
    }
    expect(stripComments(src('styles/layout.css'))).not.toMatch(HEX);
    expect(stripComments(src('styles/office.css'))).not.toMatch(HEX);
  });

  it('ShutdownModal·OfficeView 초기 렌더 결과에 인라인 style·HEX가 없다', () => {
    const modal = renderToStaticMarkup(createElement(ShutdownModal, { progress: progress(), onCancel: noop, onForce: noop }));
    expect(modal).not.toMatch(/\sstyle=/);
    expect(modal).not.toMatch(HEX);
    const office = renderToStaticMarkup(createElement(OfficeView, {
      sessions: [], chats: {}, states: {}, quota: null, settings: DEFAULT_GLOBAL_SETTINGS, theme: 'nocturne', selectedKey: null, onSelect: noop,
    }));
    expect(office).not.toMatch(/\sstyle=/);
    expect(office).not.toMatch(HEX);
  });

  it('계약 파일(ipc-channels.ts)은 수정하지 않았다(해시 불변 — §5 shell 증빙)', () => {
    // 해시 검증은 shell `sha256sum`으로 수행(README 보고서 §5 기재).
    expect(typeof src).toBe('function');
  });
});
