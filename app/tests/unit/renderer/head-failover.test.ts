/**
 * TASK-040 · v1.1 Phase 1 · TASK-239 — 권한대행(DEC-50 · DEC-51 · DEC-381) 렌더러 단위 테스트.
 * 순수 로직(logic/failover) · 상태 전이 · 단일 슬롯 배너/사이드바/오피스 서버 렌더 · 권한 4종 폴백 · 정적 가드.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { RoleFailoverStatePayload } from '../../../contracts/ipc-channels';
import { OfficeView } from '../../../src/renderer/components/office/OfficeView';
import { OrgSidebar } from '../../../src/renderer/components/shell/OrgSidebar';
import { RoleFailoverBanner } from '../../../src/renderer/components/shell/RoleFailoverBanner';
import { DEMO_PROJECTS, DEMO_QUOTA } from '../../../src/renderer/data/demo';
import type { StudioSession } from '../../../src/renderer/data/useStudio';
import {
  DEFAULT_HEAD_FAILOVER_SETTINGS,
  RETURN_BUBBLE_MS,
  acceptRoleFailoverState,
  clampHandoverTurns,
  isActingStatus,
  isReturnTransition,
  moveCandidatePriority,
  normalizePriority,
  resolveFailoverSettings,
  takeoverCandidates,
} from '../../../src/renderer/logic/failover';
import { DEFAULT_GLOBAL_SETTINGS, PERMISSION_MODE_OPTIONS, resolvePermissionMode, SESSION_PERMISSION_MODE_OPTIONS } from '../../../src/renderer/logic/settings';

const noop = () => undefined;

const PROJECT = DEMO_PROJECTS[0]!;

function roleState(over: Partial<RoleFailoverStatePayload> = {}): RoleFailoverStatePayload {
  return {
    projectId: 'p1',
    scope: 'Head',
    roleKey: 'role-0',
    status: 'acting',
    originalCli: 'claude',
    originalModel: null,
    actingCli: 'agy',
    actingModel: { model: 'gemini-4-neon', effort: 'high' },
    actingProviderSessionKey: 'acting:role-0:agy',
    hotSwapped: true,
    reason: null,
    originalResetsAt: '2026-12-15T14:30:00.000Z',
    startedAt: '2026-12-15T09:00:00.000Z',
    updatedAt: '2026-12-15T09:00:00.000Z',
    ...over,
  };
}
const roleActing = () => roleState();
const roleNormal = () => roleState({ status: 'normal', actingCli: null, actingModel: null, actingProviderSessionKey: null, hotSwapped: false, originalResetsAt: null });

function slots(): StudioSession[] {
  return PROJECT.roles.map((role, i) => ({ key: `role-${i}`, title: `${role.dept} · ${role.cli}`, role, sessionId: `s-${i}` }));
}

describe('REQ-1 failover 순수 로직', () => {
  it('기본 설정: 활성 · 확인 후 전환 · 자동 원대복귀 · 6-AI 우선순위(DEC-259) · 최근 10턴', () => {
    expect(DEFAULT_HEAD_FAILOVER_SETTINGS).toEqual({
      enabled: true,
      takeoverMode: 'confirm',
      autoReturnOnRecovery: true,
      candidatePriority: ['agy', 'claude', 'codex', 'copilot', 'deepseek', 'grok'],
      handoverRecentTurns: 10,
    });
    expect(DEFAULT_GLOBAL_SETTINGS.headFailover).toEqual(DEFAULT_HEAD_FAILOVER_SETTINGS);
    expect(DEFAULT_GLOBAL_SETTINGS.defaultPermissionMode).toBe('proactive');
  });

  it('isActingStatus: acting · return-pending만 대행 세션이 지휘 슬롯을 쥔다', () => {
    expect(isActingStatus('acting')).toBe(true);
    expect(isActingStatus('return-pending')).toBe(true);
    for (const s of ['normal', 'takeover-pending', 'all-exhausted', null, undefined] as const) expect(isActingStatus(s)).toBe(false);
  });

  it('moveCandidatePriority: 한 칸 이동, 양 끝에서는 그대로, 없는 AI는 무시', () => {
    const list = ['agy', 'claude', 'codex', 'copilot'] as const;
    expect(moveCandidatePriority(list, 'codex', 'up')).toEqual(['agy', 'codex', 'claude', 'copilot']);
    expect(moveCandidatePriority(list, 'claude', 'down')).toEqual(['agy', 'codex', 'claude', 'copilot']);
    expect(moveCandidatePriority(list, 'agy', 'up')).toBe(list);
    expect(moveCandidatePriority(list, 'copilot', 'down')).toBe(list);
    expect(moveCandidatePriority(['agy', 'claude'], 'codex', 'up')).toEqual(['agy', 'claude']);
    // 원본 배열은 바꾸지 않는다.
    expect(list).toEqual(['agy', 'claude', 'codex', 'copilot']);
  });

  it('normalizePriority·resolveFailoverSettings: 중복 제거, 누락 AI 보충(6-AI), 턴 수 1~30 클램프', () => {
    expect(normalizePriority(['codex', 'codex', 'agy'])).toEqual(['codex', 'agy', 'claude', 'copilot', 'deepseek', 'grok']);
    expect(normalizePriority(undefined)).toEqual(['agy', 'claude', 'codex', 'copilot', 'deepseek', 'grok']);
    expect(clampHandoverTurns(0)).toBe(1);
    expect(clampHandoverTurns(99)).toBe(30);
    expect(clampHandoverTurns(7.4)).toBe(7);
    expect(clampHandoverTurns(Number.NaN)).toBe(10);
    expect(resolveFailoverSettings(undefined)).toEqual(DEFAULT_HEAD_FAILOVER_SETTINGS);
    expect(resolveFailoverSettings({ takeoverMode: 'auto', handoverRecentTurns: 500 })).toMatchObject({ takeoverMode: 'auto', handoverRecentTurns: 30, enabled: true });
  });

  it('takeoverCandidates: 원래 Head 본인은 후보에서 빼고 6-AI(DeepSeek·Grok 포함) 후보를 반환한다', () => {
    expect(takeoverCandidates(['agy', 'claude', 'codex', 'copilot'], 'agy')).toEqual(['claude', 'codex', 'copilot', 'deepseek', 'grok']);
  });
});

describe('REQ-1 상태 전이 normal → takeover-pending → acting → return-pending → normal (RoleFailoverStatePayload 하나로)', () => {
  it('role:failover-changed 푸시를 순서대로 받아 즉시 반영하고, 다른 프로젝트·오래된 푸시는 버린다', () => {
    const seq: RoleFailoverStatePayload[] = [
      roleState({ status: 'takeover-pending', hotSwapped: false, updatedAt: '2026-12-15T09:00:01.000Z' }),
      roleState({ updatedAt: '2026-12-15T09:00:02.000Z' }),
      roleState({ status: 'return-pending', updatedAt: '2026-12-15T09:00:03.000Z' }),
      roleState({ status: 'normal', hotSwapped: false, updatedAt: '2026-12-15T09:00:04.000Z' }),
    ];
    let cur: Readonly<Record<string, RoleFailoverStatePayload>> = {};
    const seen: string[] = [];
    for (const next of seq) {
      cur = acceptRoleFailoverState(cur, next, 'p1');
      seen.push(cur['role-0']?.status ?? 'none');
    }
    expect(seen).toEqual(['takeover-pending', 'acting', 'return-pending', 'normal']);
    expect(acceptRoleFailoverState(cur, roleState({ updatedAt: '2026-12-15T08:00:00.000Z' }), 'p1')).toBe(cur);
    expect(acceptRoleFailoverState(cur, roleState({ projectId: 'other' }), 'p1')).toBe(cur);
    expect(acceptRoleFailoverState(cur, roleState(), null)).toBe(cur);
  });

  it('원대복귀 전이(acting/return-pending → normal)만 복귀 완료 말풍선 대상', () => {
    expect(isReturnTransition('acting', 'normal')).toBe(true);
    expect(isReturnTransition('return-pending', 'normal')).toBe(true);
    expect(isReturnTransition('normal', 'normal')).toBe(false);
    expect(isReturnTransition('takeover-pending', 'normal')).toBe(false);
    expect(isReturnTransition('acting', 'return-pending')).toBe(false);
    expect(isReturnTransition(null, 'normal')).toBe(false);
    expect(RETURN_BUBBLE_MS).toBe(12_000);
  });
});

describe('REQ-3 RoleFailoverBanner — Head도 같은 배너(옛 FailoverBanner 대체)', () => {
  const render = (state: RoleFailoverStatePayload, extra: Record<string, unknown> = {}) =>
    renderToStaticMarkup(createElement(RoleFailoverBanner, { state, busy: false, onTakeover: noop, onReturn: noop, ...extra }));

  it('normal이면 아무것도 그리지 않는다', () => {
    expect(render(roleNormal())).toBe('');
  });

  it('takeover-pending: 취임 제안 문장 + [권한대행 시작] 버튼 하나 + 최근 대화 전달 안내', () => {
    const state = roleState({ status: 'takeover-pending', hotSwapped: false, actingModel: null });
    const html = render(state);
    expect(html).toContain('Head 권한대행');
    expect(html).toContain('원래 Head(Claude) 역할을 Gemini가 대행할 준비가 되었습니다.');
    expect(html).toContain('권한대행 시작');
    expect(html).toContain('최근 대화 일부(설정한 턴 수)가 선택한 AI에 전달됩니다');
    expect(html).not.toContain('role-failover-actions');
  });

  it('acting: 대행 중 문장 + [다른 AI로 전환] · [지금 원래 AI로 복귀], return-pending: 복귀 예정, all-exhausted: 대행 AI 없음 경고', () => {
    const acting = render(roleActing(), { onSwitchAi: noop });
    expect(acting).toContain('Gemini가 Head 역할을 대행 중입니다.');
    expect(acting).toContain('다른 AI로 전환');
    expect(acting).toContain('지금 원래 AI로 복귀');
    expect(render(roleState({ status: 'return-pending' }))).toContain('현재 턴이 끝나면 Claude 역할로 복귀합니다.');
    expect(render(roleState({ status: 'all-exhausted', hotSwapped: false }))).toContain('현재 사용 가능한 대행 AI가 없습니다.');
  });
});

describe('REQ-2 OrgSidebar · OfficeView 서버 렌더 (단일 Head 슬롯)', () => {
  const sidebar = (sessions: readonly StudioSession[], roleFailovers: Readonly<Record<string, RoleFailoverStatePayload>>) =>
    renderToStaticMarkup(
      createElement(OrgSidebar, {
        project: PROJECT,
        sessions,
        states: {},
        activeKey: null,
        view: 'session',
        pendingCount: 0,
        previewCount: 0,
        estop: false,
        dryRun: true,
        onSession: noop,
        onView: noop,
        onApprovals: noop,
        onPreview: noop,
        onEstop: noop,
        roleFailovers,
        onTakeover: noop,
        onReturnOriginalRole: noop,
      }),
    );
  const headRows = (html: string) => (html.match(/nav-channel-shell/g) ?? []).length;

  it('대행 중: Head 줄은 그대로 하나, `대행 중: Gemini` 배지 + [원래 AI로 복귀], 두 번째 Head 줄은 없다', () => {
    const normalRows = headRows(sidebar(slots(), {}));
    const html = sidebar(slots(), { 'role-0': roleActing() });
    expect(headRows(html)).toBe(normalRows);
    expect(html).toContain('대행 중: Gemini');
    expect(html).toContain('원래 AI 복구 대기');
    expect(html).toContain('원래 AI로 복귀');
    expect(html).not.toContain('권한대행 시작');
    expect(html).not.toContain('수동 권한대행 전환');
    expect(html).not.toContain('[대행]');
  });

  it('takeover-pending: [권한대행 시작], 평소(상태 없음·normal): [수동 권한대행 전환]만', () => {
    const pending = sidebar(slots(), { 'role-0': roleState({ status: 'takeover-pending', hotSwapped: false }) });
    expect(pending).toContain('권한대행 시작');
    expect(pending).not.toContain('수동 권한대행 전환');
    for (const html of [sidebar(slots(), {}), sidebar(slots(), { 'role-0': roleNormal() })]) {
      expect(html).not.toContain('권한대행 시작');
      expect(html).not.toContain('원래 AI로 복귀');
      expect(html).not.toContain('대행 중:');
      expect(html).toContain('수동 권한대행 전환');
    }
  });

  const office = (sessions: readonly StudioSession[], over: Record<string, unknown> = {}) =>
    renderToStaticMarkup(
      createElement(OfficeView, {
        sessions,
        chats: {},
        states: {},
        quota: DEMO_QUOTA,
        settings: DEFAULT_GLOBAL_SETTINGS,
        theme: 'nocturne',
        selectedKey: null,
        onSelect: noop,
        ...over,
      }),
    );

  it('오피스: 대행 Head 봇에 [대행] 배지, 평소에는 배지 없음', () => {
    const html = office(slots(), { roleFailovers: { 'role-0': roleActing() } });
    expect(html).toContain('svg-acting-badge');
    expect(html).toContain('권한대행 중');
    expect(office(slots())).not.toContain('svg-acting-badge');
  });

  it('오피스: 원대복귀 직후 원래 Head 봇 머리 위 `복귀 완료!` 말풍선(12초 창)', () => {
    const html = office(slots(), { returnBubble: { roleKey: 'role-0', until: Date.now() + RETURN_BUBBLE_MS } });
    expect(html).toContain('복귀 완료!');
    expect(office(slots())).not.toContain('복귀 완료!');
    // 다른 봇 키면 띄우지 않는다.
    expect(office(slots(), { returnBubble: { roleKey: 'role-9', until: Date.now() + RETURN_BUBBLE_MS } })).not.toContain('복귀 완료!');
  });
});

// C-02 3.0.0에서 제거된 Head 전용 채널 접두사(리터럴로 적지 않는다).
const LEGACY_HEAD_CHANNEL = ['head', 'failover'].join(':');

describe('TASK-239 정적 가드 — 단일 슬롯 · Head 전용 failover 채널 미사용', () => {
  const read = (rel: string) => readFileSync(resolve(__dirname, '../../../src/renderer', rel), 'utf8');
  const office = (sessions: readonly StudioSession[], over: Record<string, unknown> = {}) =>
    renderToStaticMarkup(
      createElement(OfficeView, { sessions, chats: {}, states: {}, quota: DEMO_QUOTA, settings: DEFAULT_GLOBAL_SETTINGS, theme: 'nocturne', selectedKey: null, onSelect: noop, ...over }),
    );

  it('Studio는 모든 슬롯을 그대로 배정 컨펌 후보(dispatchRoles)로 쓰고 가짜 대행 슬롯 필터가 없다', () => {
    const src = read('components/shell/Studio.tsx');
    expect(src).toContain('data.sessions.map((s) => {');
    expect(src).not.toContain('isActingRoleKey');
    expect(src).not.toMatch(/\bFailoverBanner\b/);
    expect(read('components/session/SessionStage.tsx')).not.toContain('props.banner');
  });

  it('취임·복귀는 슬롯별로 한 번에 하나만 보낸다(roleFailoverBusyRef 가드, 버튼 비활성)', () => {
    const hook = read('data/useStudio.ts');
    expect(hook).toContain('roleFailoverBusyRef');
    expect(hook).toContain('const failoverBusy = headRoleKey !== null && roleFailoverBusy[headRoleKey] === true;');
    expect(read('components/shell/OrgSidebar.tsx')).toContain('disabled={props.failoverBusy}');
  });

  it('오피스 레이아웃은 세션 목록 그대로이고, 12초가 지난 복귀 말풍선은 띄우지 않는다', () => {
    const src = read('components/office/OfficeView.tsx');
    expect(src).toContain('officeLayout(activeSessions.length)');
    expect(office(slots(), { roleFailovers: { 'role-0': roleActing() } }).includes('floor-tabs')).toBe(office(slots()).includes('floor-tabs'));
    expect(office(slots(), { returnBubble: { roleKey: 'role-0', until: Date.now() - 1 } })).not.toContain('복귀 완료!');
  });

  it('모델·도구가 만든 경로·알림 문구도 sanitizeDisplayText를 거친다', () => {
    const src = read('components/session/NativeChatView.tsx');
    expect(src).toContain('<code>{sanitizeDisplayText(c.path, SHORT_CAP)}</code>');
    expect(src).toContain('<code>{sanitizeDisplayText(it.path, SHORT_CAP)}</code>');
    expect(src).toContain('{sanitizeDisplayText(it.text, DETAIL_CAP)}');
  });
});

describe('REQ-3 권한 모드 4종 · 프로젝트별 유지 표시 · 전역 설정', () => {
  it('4종 옵션 라벨과 순서(AI 안전 심사 1번 · 직접 확인 · 편집 자동 · 명령 확인 · 읽기 · 계획 전용)', () => {
    expect(PERMISSION_MODE_OPTIONS.map((o) => [o.id, o.label])).toEqual([
      ['proactive', 'AI 안전 심사'],
      ['ask', '직접 확인'],
      ['accept-edits', '편집 자동 · 명령 확인'],
      ['plan', '읽기 · 계획 전용'],
    ]);
    const proactiveHint = PERMISSION_MODE_OPTIONS.find((o) => o.id === 'proactive')?.hint ?? '';
    expect(proactiveHint).toContain('하드 치명 6종');
    expect(proactiveHint).toContain('.git·.claude·.codex·.agents·.aws');
    expect(proactiveHint).toContain('2단계 AI 안전 심사');
    expect(proactiveHint).not.toContain('크리티컬 이슈');
  });

  it('표시값 폴백: 세션 > 프로젝트 > 전역 기본 > 능동적 처리', () => {
    expect(resolvePermissionMode('plan', 'proactive', 'accept-edits')).toEqual({ mode: 'plan', source: 'session' });
    expect(resolvePermissionMode('ask', null, 'proactive')).toEqual({ mode: 'ask', source: 'session' });
    expect(resolvePermissionMode(null, 'ask', 'proactive')).toEqual({ mode: 'ask', source: 'project' });
    expect(resolvePermissionMode(null, 'proactive', 'accept-edits')).toEqual({ mode: 'proactive', source: 'project' });
    expect(resolvePermissionMode(undefined, undefined, 'accept-edits')).toEqual({ mode: 'accept-edits', source: 'global' });
    expect(resolvePermissionMode(null, null, 'ask')).toEqual({ mode: 'ask', source: 'global' });
    expect(resolvePermissionMode(null, null, null)).toEqual({ mode: 'proactive', source: 'builtin' });
    // 알 수 없는 값은 건너뛴다.
    expect(resolvePermissionMode('weird' as never, 'weird' as never, 'plan')).toEqual({ mode: 'plan', source: 'global' });
  });

  const read = (rel: string) => readFileSync(resolve(__dirname, '../../../src/renderer', rel), 'utf8');

  it('프로젝트 헤더는 5종 권한과 프로젝트 유지 표시를 제공하고 SessionStage는 역할 배너를 유지한다', () => {
    const src = read('components/session/SessionStage.tsx');
    const studio = read('components/shell/Studio.tsx');
    expect(SESSION_PERMISSION_MODE_OPTIONS.map((option) => option.id)).toEqual([
      'proactive', 'ask', 'accept-edits', 'plan', 'full-access',
    ]);
    expect(studio).toContain('SESSION_PERMISSION_MODE_OPTIONS.map((option) =>');
    expect(studio).toContain('resolveSessionPermissionMode(null, effectiveProjectPermissionMode, defaultPermissionMode)');
    expect(studio).toContain('이 프로젝트의 모든 AI 세션에 유지됨');
    expect(studio).toContain('onRequestFullAccess();');
    expect(src).toContain('return resolvePermissionMode(sessionMode, projectMode, globalMode);');
    expect(src).toContain('<RoleFailoverBanner');
    expect(src).not.toContain('매번 묻기');
  });

  it('SessionStage는 핫스왑 대행에 단일 대행 칩을 사용하고 모델 칩을 복원한다', () => {
    const src = read('components/session/SessionStage.tsx');
    expect(src).toContain('props.roleFailover?.hotSwapped === true');
    expect(src).toContain('대행 · {aiName}');
    expect(src).toContain('aria-label={`권한대행 중, ${aiName}`}');
    expect(src).not.toContain('[대행 · ${aiName}]');
  });

  it('Studio와 SessionStage는 애니메이션 끔 설정을 NativeChatView까지 전달한다', () => {
    const studio = read('components/shell/Studio.tsx');
    const stage = read('components/session/SessionStage.tsx');
    expect(studio).toContain("global.settings.officeAnimation !== 'static'");
    expect(stage).toContain('animationsEnabled={props.animationsEnabled}');
  });

  it('SettingsView에 기본 편집 권한 모드 · Head 권한대행 설정(토글 · 취임 방식 · 우선순위 ↑↓ · 최근 턴 수)이 있다', () => {
    const src = read('components/views/SettingsView.tsx');
    expect(src).toContain('기본 편집 권한 모드');
    expect(src).toContain('defaultPermissionMode');
    expect(src).toContain('Head · Body 권한대행 &amp; 자동 복귀');
    expect(src).toContain('autoReturnOnRecovery');
    expect(src).toContain('TAKEOVER_MODE_OPTIONS');
    expect(src).toContain('moveCandidatePriority');
    expect(src).toContain('handoverRecentTurns');
    // 부분 객체가 아니라 완전한 HeadFailoverSettings를 저장한다.
    expect(src).toContain('save({ headFailover: { ...failover, ...patch } }');
  });

  it('useStudio는 role:failover-state/changed만 구독하고 Head 취임·복귀도 role:failover-*로 보낸다(Head 전용 채널은 부르지 않는다)', () => {
    const src = read('data/useStudio.ts');
    expect(src).toContain("'role:failover-state'");
    expect(src).toContain("'role:failover-changed'");
    expect(src).toContain("'role:failover-trigger'");
    expect(src).toContain("'role:failover-return'");
    expect(src).not.toMatch(new RegExp(`ipc\\.(invoke|on)\\('${LEGACY_HEAD_CHANNEL}`));
    expect(src).toContain('triggerHeadFailover');
    expect(src).toContain('returnOriginalHead');
    // 표시 판단에 옛 Head 상태 필드를 쓰지 않는다.
    for (const file of ['data/useStudio.ts', 'components/shell/Studio.tsx', 'components/shell/OrgSidebar.tsx', 'components/office/OfficeView.tsx', 'components/session/SessionStage.tsx']) {
      expect(read(file), file).not.toMatch(new RegExp(['actingRoleKey', 'actingSessionId', 'activeHeadRoleKey', 'Head' + 'FailoverStatePayload'].join('|')));
    }
  });
});
