import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { RemoteApprovalChallengePayload, RemoteApprovalSettings, RemoteApprovalStatusPayload } from '../../../contracts/ipc-channels';
import { SettingsView } from '../../../src/renderer/components/views/SettingsView';
import { DEFAULT_GLOBAL_SETTINGS, mergeSettings } from '../../../src/renderer/logic/settings';
import {
  DEFAULT_REMOTE_APPROVAL_SETTINGS,
  describeRemoteApprovalStatus,
  isUnifiedConfirmEnabled,
  formatTotpEnrollmentKey,
  normalizeAllowedUserIds,
  normalizeAutoRejectMinutes,
  normalizeChannelId,
  remoteApprovalBadgeEnabled,
  remoteApprovalBadgeVisible,
  remainingRemoteApprovalSeconds,
  applyChallengeEvent,
  visibleChallenges,
  remoteApprovalTargetText,
} from '../../../src/renderer/logic/remote-approval';

// SSR에서 실제 설정 화면의 '원격 승인 · 자리비움' 탭(TASK-258)을 선택한다. 기타 훅은 원래대로 실행한다.
vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>();
  return {
    ...react,
    useState: (initial: unknown) => react.useState(initial === 'quota' ? 'remote' : initial),
  };
});

const enabled: RemoteApprovalSettings = { ...DEFAULT_REMOTE_APPROVAL_SETTINGS, enabled: true };
const connected: RemoteApprovalStatusPayload = {
  state: 'connected', channelId: '555566667777888899', hasToken: true, updatedAt: '2026-12-17T00:00:00Z',
};

describe('TASK-157 디스코드 연결 상태 및 통합 컨펌함', () => {
  it('원격 승인 꺼짐이 우선이며 상태 미수신과 토큰 없음은 구분한다', () => {
    expect(describeRemoteApprovalStatus(connected, undefined)).toMatchObject({ label: '꺼짐', tone: 'muted' });
    expect(describeRemoteApprovalStatus(null, enabled)).toMatchObject({ label: '상태 대기 중', tone: 'muted' });
    expect(describeRemoteApprovalStatus({ ...connected, state: 'disabled', hasToken: false }, enabled))
      .toMatchObject({ label: '봇 토큰 없음', detail: expect.stringContaining('AISTRO_DISCORD_BOT_TOKEN'), tone: 'warn' });
  });

  it.each([
    ['connected', '연결됨', 'done'], ['connecting', '연결 중…', 'warn'], ['reconnecting', '재연결 중…', 'warn'],
    ['fatal', '연결 오류', 'err'], ['disabled', '꺼짐', 'muted'],
  ] as const)('%s 상태를 %s 및 %s 톤으로 표시한다', (state, label, tone) => {
    expect(describeRemoteApprovalStatus({ ...connected, state }, enabled)).toMatchObject({ label, tone });
  });

  it('연결 시 채널 ID 끝 네 자리만 필요하며 미설정 채널을 안내한다', () => {
    const detail = describeRemoteApprovalStatus(connected, enabled).detail;
    expect(detail).toContain('8899');
    expect(detail).not.toContain(connected.channelId);
    expect(describeRemoteApprovalStatus({ ...connected, channelId: null }, enabled).detail).toContain('설정');
  });

  it('통합 컨펌함은 생략·true일 때 켜지고 false일 때 꺼진다', () => {
    expect(isUnifiedConfirmEnabled(undefined)).toBe(true);
    expect(isUnifiedConfirmEnabled(DEFAULT_REMOTE_APPROVAL_SETTINGS)).toBe(true);
    expect(isUnifiedConfirmEnabled({ ...enabled, unifiedConfirm: true })).toBe(true);
    expect(isUnifiedConfirmEnabled({ ...enabled, unifiedConfirm: false })).toBe(false);
  });

  it('설정 화면 SSR에 상태 점과 통합 토글이 렌더링되며 토큰 입력과 인라인 스타일이 없다', () => {
    const render = (remoteApproval: RemoteApprovalSettings, remoteApprovalStatus: RemoteApprovalStatusPayload) => renderToStaticMarkup(
      createElement(SettingsView, {
        policy: null, diagnose: null, theme: 'nocturne', projectId: 'demo', remoteApprovalStatus,
        scope: 'project', initialTab: 'project-discord',
        global: {
          setAwayMode: async () => null,
          settings: { ...DEFAULT_GLOBAL_SETTINGS, remoteApproval }, quota: null, probedAt: null, probing: false, error: null,
          bgStatusMap: {}, refreshBgStatus: () => undefined, updateSettings: async () => null, shutdownProgress: null, startShutdown: async () => false, cancelShutdown: async () => false, probe: async () => true,
        },
        onTheme: () => undefined, onPolicy: () => undefined, onOpenSetup: () => undefined,
      }),
    );
    const markup = render(enabled, connected);
    expect(markup).toContain('role="status"');
    expect(markup).toContain('remote-status-dot');
    expect(markup).toContain('remote-status-done');
    expect(markup).toContain('연결됨');
    expect(markup).toContain('끝 4자리 8899');
    const toggle = (html: string) => html.match(/통합 컨펌함.*?<\/label>/)?.[0] ?? '';
    expect(toggle(markup)).toMatch(/type="checkbox"[^>]* checked=""/);
    expect(toggle(render({ ...enabled, unifiedConfirm: false }, connected))).toMatch(/type="checkbox"/);
    expect(toggle(render({ ...enabled, unifiedConfirm: false }, connected))).not.toContain('checked=');
    const remoteSection = markup.split('remote-approval-settings')[1]!;
    expect(remoteSection).toContain('AISTRO_DISCORD_BOT_TOKEN');
    expect(remoteSection).not.toMatch(/<input\b[^>]*(?:token|type="password")[^>]*>/i);
    expect(remoteSection).not.toContain('style=');

    const css = readFileSync(resolve(__dirname, '../../../src/renderer/styles/layout.css'), 'utf8');
    const statusRules = [...css.matchAll(/\.remote-status-[\w-]+\s*\{[^}]*\}/g)].map(([rule]) => rule);
    expect(statusRules).toHaveLength(7);
    expect(statusRules.join('\n')).not.toMatch(/#[0-9a-f]{3,8}\b/i);
  });
});

function challenge(partial: Partial<RemoteApprovalChallengePayload>): RemoteApprovalChallengePayload {
  return {
    sessionId: 'session-1',
    approvalId: 'approval-1',
    state: 'issued',
    code: '482610',
    expiresAt: '2026-12-16T13:00:30.000Z',
    attemptsLeft: 3,
    ...partial,
  };
}

describe('원격 승인 렌더러 로직', () => {
  it('OTP 설정에 등록 전 선택 제한, 수동 키 복사·입력·초기화 경로가 있다', () => {
    expect(formatTotpEnrollmentKey('ABCDEFGHJKLM')).toBe('ABCD EFGH JKLM');
    const source = readFileSync(resolve(__dirname, '../../../src/renderer/components/views/SettingsView.tsx'), 'utf8');
    for (const text of ['PC 확인 코드', 'Google OTP 등록', '등록 완료', '초기화', 'pending.uri', 'navigator.clipboard.writeText(pending.key)']) {
      expect(source).toContain(text);
    }
    expect(source).toContain('value="totp" disabled={!status.enrolled}');
    expect(source).toContain("remoteApproval.secondFactor ?? 'pc-code'");
  });

  it('허용 계정은 숫자 문자열을 고유화하고 최대 20개로 검증한다', () => {
    expect(normalizeAllowedUserIds('123 456,789')).toEqual({ ok: true, ids: ['123', '456', '789'] });
    expect(normalizeAllowedUserIds('123 abc')).toEqual({ ok: false, error: '사용자 ID는 쉼표 또는 공백으로 구분한 숫자 문자열이어야 합니다.' });
    expect(normalizeAllowedUserIds(Array.from({ length: 21 }, (_, i) => String(i)).join(',')).ok).toBe(false);
  });

  it('자동 거절 시간은 5~1440분 정수 범위를 강제한다', () => {
    expect(normalizeAutoRejectMinutes(30)).toBe(30);
    expect(normalizeAutoRejectMinutes(4)).toBeNull();
    expect(normalizeAutoRejectMinutes(1441)).toBeNull();
  });

  it('컨펌 채널 ID는 숫자 17~20자리만 받고 앞뒤 공백은 지운다(비어 있거나 모양이 다르면 저장하지 않는다)', () => {
    expect(normalizeChannelId('  555566667777888899 ')).toEqual({ ok: true, channelId: '555566667777888899' });
    expect(normalizeChannelId('12345678901234567').ok).toBe(true); // 17자리
    expect(normalizeChannelId('12345678901234567890').ok).toBe(true); // 20자리
    for (const bad of ['', '   ', '1234567890123456', '123456789012345678901', '55556666777788889a', '#컨펌함', '<#555566667777888899>', '5555 6666 7777 8888 99', '-555566667777888899']) {
      expect(normalizeChannelId(bad).ok, JSON.stringify(bad)).toBe(false);
    }
  });

  it('채널 ID는 설정 병합에서 보존되고 기본값(없음)은 기존 설정을 바꾸지 않는다', () => {
    const withChannel = mergeSettings(DEFAULT_GLOBAL_SETTINGS, { remoteApproval: { enabled: true, allowedUserIds: ['123'], autoRejectMinutes: 30, channelId: '555566667777888899' } });
    expect(withChannel.remoteApproval?.channelId).toBe('555566667777888899');
    expect(mergeSettings(withChannel, { officeAnimation: 'static' }).remoteApproval?.channelId).toBe('555566667777888899');
    expect(DEFAULT_REMOTE_APPROVAL_SETTINGS.channelId).toBeUndefined();
  });

  it('설정 화면에 컨펌 채널 ID 입력 칸과 개발자 모드 안내가 있다', () => {
    const source = readFileSync(resolve(__dirname, '../../../src/renderer/components/views/SettingsView.tsx'), 'utf8');
    expect(source).toContain('컨펌 채널 ID');
    expect(source).toContain('normalizeChannelId');
    expect(source).toMatch(/개발자 모드/);
  });

  it('설정 기본값은 꺼짐이며 부분 저장은 원격 설정을 합친다', () => {
    expect(DEFAULT_REMOTE_APPROVAL_SETTINGS).toEqual({ enabled: false, allowedUserIds: [], autoRejectMinutes: 30 });
    expect(DEFAULT_GLOBAL_SETTINGS.remoteApproval).toEqual(DEFAULT_REMOTE_APPROVAL_SETTINGS);
    expect(mergeSettings(DEFAULT_GLOBAL_SETTINGS, { remoteApproval: { enabled: true, allowedUserIds: ['123'], autoRejectMinutes: 30 } }).remoteApproval).toMatchObject({ enabled: true, allowedUserIds: ['123'] });
  });

  it('배지와 남은 시간은 설정과 만료 시각에 따라 계산한다', () => {
    expect(remoteApprovalBadgeEnabled({ enabled: true, allowedUserIds: [], autoRejectMinutes: 30 })).toBe(true);
    expect(remoteApprovalBadgeEnabled({ enabled: false, allowedUserIds: [], autoRejectMinutes: 30 })).toBe(false);
    expect(remainingRemoteApprovalSeconds(challenge({}), Date.parse('2026-12-16T13:00:00.000Z'))).toBe(30);
  });

  it('배지는 원격 가능한 종류와 설정 켜짐에서만 보인다', () => {
    const enabled = { enabled: true, allowedUserIds: [], autoRejectMinutes: 30 };
    const disabled = { ...enabled, enabled: false };
    for (const kind of ['command', 'file-change', 'tool'] as const) {
      expect(remoteApprovalBadgeVisible(enabled, kind)).toBe(true);
      expect(remoteApprovalBadgeVisible(disabled, kind)).toBe(false);
    }
    for (const kind of ['permissions', 'question', null] as const) {
      expect(remoteApprovalBadgeVisible(enabled, kind)).toBe(false);
    }
  });

  it('상태는 발급·오입력 갱신·종료 삭제를 순수 계산한다', () => {
    let current = new Map();
    current = new Map(applyChallengeEvent(current, challenge({ approvalId: 'a1' }), 1));
    expect(current.size).toBe(1);
    current = new Map(applyChallengeEvent(current, challenge({ approvalId: 'a1', state: 'wrong', code: null, attemptsLeft: 2 }), 2));
    expect(current.get('a1')?.code).toBe('482610');
    expect(current.get('a1')?.payload.attemptsLeft).toBe(2);
    current = new Map(applyChallengeEvent(current, challenge({ approvalId: 'a1', state: 'locked', code: null }), 3));
    expect(current.size).toBe(0);
  });

  it('동시 요청과 만료 요청 정리를 계산한다', () => {
    let current = new Map();
    current = new Map(applyChallengeEvent(current, challenge({ approvalId: 'older', code: '111111', expiresAt: '2026-12-16T13:00:30.000Z' }), 1));
    current = new Map(applyChallengeEvent(current, challenge({ approvalId: 'latest', code: '222222', expiresAt: '2026-12-16T13:00:30.000Z' }), 2));
    let visible = visibleChallenges(current, Date.parse('2026-12-16T13:00:00.000Z'));
    expect(visible.latest?.code).toBe('222222');
    expect(visible.pendingCount).toBe(1);
    visible = visibleChallenges(current, Date.parse('2026-12-16T13:00:31.000Z'));
    expect(visible.current.size).toBe(0);
    expect(visible.latest).toBeNull();

    const mixed = new Map(applyChallengeEvent(
      new Map(applyChallengeEvent(new Map(), challenge({ approvalId: 'expired', code: '111111', expiresAt: '2026-12-16T13:00:10.000Z' }), 1)),
      challenge({ approvalId: 'valid', code: '222222', expiresAt: '2026-12-16T13:00:30.000Z' }),
      2,
    ));
    const mixedVisible = visibleChallenges(mixed, Date.parse('2026-12-16T13:00:15.000Z'));
    expect(mixedVisible.current.has('expired')).toBe(false);
    expect(mixedVisible.latest?.code).toBe('222222');
  });

  it('종료와 코드 없는 발급은 상태를 바꾸지 않고 종료는 삭제한다', () => {
    let current = new Map();
    current = new Map(applyChallengeEvent(current, challenge({ approvalId: 'a1', code: null }), 1));
    expect(current.size).toBe(0);
    current = new Map(applyChallengeEvent(current, challenge({ approvalId: 'a1' }), 1));
    for (const state of ['locked', 'expired', 'closed'] as const) {
      current = new Map(applyChallengeEvent(current, challenge({ approvalId: 'a1', state, code: null }), 2));
      expect(current.size).toBe(0);
    }
  });

  it('대상 설명은 부서·제목을 찾고 없으면 승인 번호 끝 6자만 보인다', () => {
    expect(remoteApprovalTargetText([{ approvalId: 'abcdef123456', department: '코어', title: '파일 변경' }], 'abcdef123456')).toBe('코어 · 파일 변경');
    expect(remoteApprovalTargetText([], 'abcdef123456')).toBe('승인 123456');
    expect(remoteApprovalTargetText([{ approvalId: 'abcdef123456', department: '코어', title: '  ' }], 'abcdef123456')).toBe('코어 · 승인 제목 없음');
  });

  it('코드 값은 저장소·로그·title·접근성 이름 소스에 새지 않는다', () => {
    const root = resolve(__dirname, '../../../..');
    const files = [
      'app/src/renderer/components/remote-approval/RemoteApprovalChallengeCard.tsx',
      'app/src/renderer/logic/remote-approval.ts',
    ];
    for (const file of files) {
      const source = readFileSync(resolve(root, file), 'utf8');
      expect(source).not.toMatch(/localStorage|console\.(log|warn|error)|\btitle=\{.*latest\.code|\baria-label=\{.*latest\.code/);
    }
  });
});
