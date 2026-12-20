/**
 * TASK-207(DEC-276 · DEC-277 · DEC-306 후속): 화면 최적화 1차.
 * - REQ-1 최소화·숨김 중 화면 표시용 갱신 절약(visibility 순수 함수·적용 위치)
 * - REQ-2 오피스가 안 보일 때 오피스 애니메이션만 중지(사용자 설정 불변)
 * - REQ-3 화면에 보이는 대화 우선 복원 · 최근 본 제한(8) 개 유지 · 가장 오래 안 본 기록부터 정리 · 제외 조건 · 20세션 시나리오 수치
 * - REQ-4 단축키 안내 모델에 Ctrl+B · Ctrl+Shift+B 표시
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { OfficeView } from '../../../src/renderer/components/office/OfficeView';
import { ShortcutHelpModal } from '../../../src/renderer/components/common/ShortcutHelpModal';
import { DEMO_QUOTA } from '../../../src/renderer/data/demo';
import { emptyChatView, type ChatView } from '../../../src/renderer/logic/chat-stream';
import {
  ACTIVE_CHAT_STATES,
  CHAT_RETENTION_LIMIT,
  isActiveChatState,
  orderSessionsForRestore,
  retentionExclusionReason,
  selectChatKeysToEvict,
  trimChatView,
  type ChatRetentionCandidate,
} from '../../../src/renderer/logic/chat-retention';
import {
  isDocumentHidden,
  readDocumentHidden,
  shouldAnimateOffice,
  shouldPauseDisplayWork,
} from '../../../src/renderer/logic/visibility';
import { DEFAULT_GLOBAL_SETTINGS } from '../../../src/renderer/logic/settings';
import { SHORTCUT_REGISTRY } from '../../../src/renderer/logic/shortcuts';

const noop = () => undefined;
const src = (rel: string) => readFileSync(resolve(__dirname, '../../../src/renderer', rel), 'utf8');

describe('TASK-207 REQ-1 visibility 순수 함수', () => {
  it('isDocumentHidden · readDocumentHidden · shouldPauseDisplayWork', () => {
    expect(isDocumentHidden('hidden')).toBe(true);
    expect(isDocumentHidden('visible')).toBe(false);
    expect(isDocumentHidden(undefined)).toBe(false);
    expect(isDocumentHidden(null)).toBe(false);
    expect(readDocumentHidden({ visibilityState: 'hidden' })).toBe(true);
    expect(readDocumentHidden({ visibilityState: 'visible' })).toBe(false);
    expect(readDocumentHidden(null)).toBe(false);
    expect(readDocumentHidden(undefined)).toBe(false);
    expect(shouldPauseDisplayWork(true)).toBe(true);
    expect(shouldPauseDisplayWork(false)).toBe(false);
  });

  it('useStudio는 숨김 동안 표시용 타이머(작업 생명주기·말풍선·예약 재시도)를 멈추고 복귀 시 한 번에 갱신한다', () => {
    const hook = src('data/useStudio.ts');
    expect(hook).toContain("import { usePageVisible } from '../logic/visibility';");
    expect(hook).toContain('const pageVisible = usePageVisible();');
    // 작업 생명주기 타이머: 숨김 중 미가동, 복귀 시 즉시 최신 시각.
    expect(hook).toContain('if (nextLifecycleDeadline === null || !pageVisible) return;');
    expect(hook).toContain('if (pageVisible) setLifecycleNow(Date.now());');
    // 예약 재시도 타이머.
    expect(hook).toContain('if (nextWakeMs === null || !pageVisible) return;');
    expect(hook).toContain('if (pageVisible) setQueueRetryTick((n) => n + 1);');
    // 말풍선 소거 타이머.
    expect(hook).toContain('if (!pageVisible) return;');
    expect(hook).toContain('if (pageVisible && returnBubble !== null && returnBubble.until <= Date.now()) setReturnBubble(null);');
    // 이벤트 수신(chat:event)은 숨김과 무관하게 그대로 반영한다.
    expect(hook).toContain("ipc.on('chat:event', ({ sessionId, events }) => {");
    expect(hook).not.toMatch(/chat:event[\s\S]{0,120}pageVisible/);
  });
});

describe('TASK-207 REQ-2 오피스 애니메이션 일시 정지', () => {
  const head = { key: 'role-0', title: 'Head', sessionId: 's-0', role: { rank: 'Head' as const, dept: '지휘실', cli: 'codex' as const, model: 'm', effort: 'high' as const } };
  const render = (officeAnimation: '2fps' | 'static', officeVisible: boolean, states: Record<string, 'BUSY' | 'IDLE_PROMPT'> = { 'role-0': 'BUSY' }) =>
    renderToStaticMarkup(createElement(OfficeView, {
      sessions: [head], chats: {}, states, quota: DEMO_QUOTA,
      settings: { ...DEFAULT_GLOBAL_SETTINGS, officeAnimation }, theme: 'nocturne', selectedKey: null, onSelect: noop, officeVisible,
    }));

  it('shouldAnimateOffice: 설정 2fps + 오피스 보임 + 창 보임일 때만 true, 설정 값은 바꾸지 않는다', () => {
    expect(shouldAnimateOffice('2fps', true, true)).toBe(true);
    expect(shouldAnimateOffice('2fps', false, true)).toBe(false);
    expect(shouldAnimateOffice('2fps', true, false)).toBe(false);
    expect(shouldAnimateOffice('static', true, true)).toBe(false);
    expect(shouldAnimateOffice(undefined, true, true)).toBe(false);
  });

  it('오피스가 안 보이면(officeVisible=false) 애니메이션 클래스가 빠지고, 보이면 이어서 그린다', () => {
    const shown = render('2fps', true);
    const hidden = render('2fps', false);
    expect(shown).toContain('office-monitor-fx-scroll fx-phase-');
    expect(shown).toContain('is-animated');
    expect(shown).not.toContain('anim-static');
    expect(hidden).toContain('anim-static');
    expect(hidden).not.toContain('is-animated');
    // 설정 'static'은 오피스가 보여도 정지 상태 그대로다(사용자 선택 존중).
    expect(render('static', true)).toContain('anim-static');
  });

  it('Studio는 오피스 뷰와 자리비움 화면보호기에 officeVisible=true를 넘기고, OfficeView 시계 타이머는 숨김·비표시 중 멈춘다', () => {
    const studio = src('components/shell/Studio.tsx');
    expect(studio).toContain('officeVisible={officeVisible}');
    expect(studio).toContain("view === 'office' && !screensaverActive && renderOfficeViewNode(true)");
    expect(studio).toMatch(/screensaverActive && \([\s\S]*?<AwayScreensaverShell\b[^>]*officeContent=\{renderOfficeViewNode\(true\)\}/);
    const office = src('components/office/OfficeView.tsx');
    expect(office).toContain('usePageVisible()');
    expect(office).toContain('const displayActive = officeVisible && pageVisible;');
    expect(office).toContain('if (!displayActive) return;');
    expect(office).toContain('if (displayActive) setNow(new Date());');
    expect(office).not.toMatch(/settings\.officeAnimation\s*=/);
  });
});

describe('TASK-207 REQ-3 대화 기록 유지·정리 순수 함수', () => {
  const cand = (key: string, over: Partial<ChatRetentionCandidate> = {}): ChatRetentionCandidate => ({
    key, inMemory: true, lastViewedAt: 1_000, state: 'IDLE_PROMPT', hasOpenApproval: false, hasQueuedMessage: false, ...over,
  });

  it('상수: 유지 상한 8개, 실행 중 상태는 STARTING·BUSY·AWAITING_USER_TUI·SWITCHING_MODEL', () => {
    expect(CHAT_RETENTION_LIMIT).toBe(8);
    expect([...ACTIVE_CHAT_STATES].sort()).toEqual(['AWAITING_USER_TUI', 'BUSY', 'STARTING', 'SWITCHING_MODEL']);
    expect(isActiveChatState('BUSY')).toBe(true);
    expect(isActiveChatState('AWAITING_USER_TUI')).toBe(true);
    expect(isActiveChatState('IDLE_PROMPT')).toBe(false);
    expect(isActiveChatState('EXITED')).toBe(false);
    expect(isActiveChatState(undefined)).toBe(false);
  });

  it('제외 조건: 화면에 열림·권한대행·실행 중·승인 대기·예약 메시지는 정리하지 않는다', () => {
    expect(retentionExclusionReason(cand('a'), { visibleKeys: ['a'] })).toBe('visible');
    expect(retentionExclusionReason(cand('a'), { actingKeys: ['a'] })).toBe('acting');
    expect(retentionExclusionReason(cand('a', { state: 'BUSY' }))).toBe('active');
    expect(retentionExclusionReason(cand('a', { hasOpenApproval: true }))).toBe('approval');
    expect(retentionExclusionReason(cand('a', { hasQueuedMessage: true }))).toBe('queued');
    expect(retentionExclusionReason(cand('a'))).toBeNull();
    const keys = selectChatKeysToEvict([
      cand('visible', { lastViewedAt: 1 }),
      cand('acting', { lastViewedAt: 1 }),
      cand('busy', { lastViewedAt: 1, state: 'BUSY' }),
      cand('approval', { lastViewedAt: 1, hasOpenApproval: true }),
      cand('queued', { lastViewedAt: 1, hasQueuedMessage: true }),
      ...Array.from({ length: 10 }, (_, i) => cand(`idle-${i}`, { lastViewedAt: 100 + i })),
    ], { limit: 2, visibleKeys: ['visible'], actingKeys: ['acting'] });
    // 제외 대상은 절대 포함되지 않는다. 보호 세션 5개가 상한 2개를 이미 채우므로 idle 세션 10개는 모두 정리된다(보호 세션은 그대로 남는다).
    for (const excluded of ['visible', 'acting', 'busy', 'approval', 'queued']) expect(keys).not.toContain(excluded);
    expect(keys).toEqual(Array.from({ length: 10 }, (_, i) => `idle-${i}`));
    // 보호 세션이 적으면(1개) 상한 8개 중 나머지 7개를 최근 순으로 유지한다.
    const partial = selectChatKeysToEvict([
      cand('vis', { lastViewedAt: 9 }),
      ...Array.from({ length: 10 }, (_, i) => cand(`idle-${i}`, { lastViewedAt: 100 + i })),
    ], { limit: 8, visibleKeys: ['vis'] });
    expect(partial).toEqual(['idle-0', 'idle-1', 'idle-2']);
  });

  it('가장 오래 보지 않은 세션부터 정리하고, 같으면 키 순서로 결정적이다', () => {
    const keys = selectChatKeysToEvict([
      cand('c', { lastViewedAt: 300 }),
      cand('a', { lastViewedAt: 100 }),
      cand('d', { lastViewedAt: 100 }),
      cand('b', { lastViewedAt: 200 }),
    ], { limit: 1 });
    expect(keys).toEqual(['a', 'd', 'b']);
    // limit 0이면 메모리 내 나머지 전부를 정리한다(오래 안 본 순).
    expect(selectChatKeysToEvict([cand('b', { lastViewedAt: 2 }), cand('a', { lastViewedAt: 1 })], { limit: 0 })).toEqual(['a', 'b']);
    // limit 이상이면 정리 없음, 메모리에 없는 후보는 무시.
    expect(selectChatKeysToEvict([cand('a'), cand('b')], { limit: 2 })).toEqual([]);
    expect(selectChatKeysToEvict([cand('a', { inMemory: false })], { limit: 0 })).toEqual([]);
    // 보호 세션(화면에 열림)은 상한에 포함되므로, 나머지 정리 가능 세션은 (limit - 보호 수)만 남는다.
    expect(selectChatKeysToEvict([
      cand('vis', { lastViewedAt: 900 }),
      cand('new', { lastViewedAt: 800 }),
      cand('old', { lastViewedAt: 100 }),
    ], { limit: 2, visibleKeys: ['vis'] })).toEqual(['old']);
    // 비정상 limit은 기본 상한으로 되돌린다(10개 중 오래된 2개 정리 → 8개 유지).
    expect(selectChatKeysToEvict(Array.from({ length: 10 }, (_, i) => cand(`k${i}`, { lastViewedAt: i })), { limit: Number.NaN })).toEqual(['k0', 'k1']);
  });

  it('대표 시나리오(세션 20개 순차 열람): 전(全 유지) 20개 → 후(최근 8개 유지·화면 밖 12개 정리), 재열람 시 저장소 복원 대상', () => {
    // 세션 20개를 1→20 순서로 하나씩 열어 본다. 각 열람 시 화면에는 그 세션 1개만 열린다.
    const keys = Array.from({ length: 20 }, (_, i) => `role-${i}`);
    const viewedAt = new Map<string, number>();
    const visible = new Set<string>();
    let inMemory = new Set<string>();
    let lastEvicted: readonly string[] = [];
    for (let i = 0; i < 20; i += 1) {
      const key = keys[i]!;
      visible.clear();
      visible.add(key);
      viewedAt.set(key, (i + 1) * 1000);
      inMemory.add(key);
      lastEvicted = selectChatKeysToEvict(keys.map((k) => cand(k, {
        inMemory: inMemory.has(k), lastViewedAt: viewedAt.get(k) ?? 0,
      })), { limit: CHAT_RETENTION_LIMIT, visibleKeys: [...visible] });
      for (const evicted of lastEvicted) inMemory.delete(evicted);
    }
    // 마지막 시점: 화면에 role-19가 열려 있고, 본문을 가진 메모리 세션은 최대 8개(보호 role-19 + 최근 7개 role-12~role-18).
    const lastStepEvicted = selectChatKeysToEvict(keys.map((k) => cand(k, { lastViewedAt: viewedAt.get(k) ?? 0 })), { limit: CHAT_RETENTION_LIMIT, visibleKeys: ['role-19'] });
    expect(lastStepEvicted).toEqual(['role-0', 'role-1', 'role-2', 'role-3', 'role-4', 'role-5', 'role-6', 'role-7', 'role-8', 'role-9', 'role-10', 'role-11']);
    expect(inMemory.size).toBe(CHAT_RETENTION_LIMIT);
    expect([...inMemory].sort()).toEqual(keys.slice(-CHAT_RETENTION_LIMIT).sort());
    // 정리된 세션은 저장소에서 다시 불러온다(원본 삭제 아님 — useStudio는 chat:open start:false로 복원).
    expect(inMemory.has('role-0')).toBe(false);
    const hook = src('data/useStudio.ts');
    expect(hook).toContain('restoreChat(current, session.role, key, () => projectRef.current?.id === current.id)');
    expect(hook).toContain('trimmedChats.current.delete(scoped)');
    expect(hook).toContain('trimChatView(view)');
  });

  it('trimChatView: 본문 항목만 비우고 세션 상태·모델·권한 모드는 남긴다(상태 추적 유지)', () => {
    const view: ChatView = {
      ...emptyChatView('BUSY'), items: [], hasMore: true, lastSeq: 42, state: 'IDLE_PROMPT', model: 'm', effort: 'high', permissionMode: 'proactive', usage: null, exited: false,
    };
    const trimmed = trimChatView(view);
    expect(trimmed.items).toEqual([]);
    expect(trimmed.hasMore).toBe(false);
    expect(trimmed.state).toBe('IDLE_PROMPT');
    expect(trimmed.model).toBe('m');
    expect(trimmed.permissionMode).toBe('proactive');
    expect(trimmed.lastSeq).toBe(42);
    expect(view.hasMore).toBe(true); // 원본 불변
  });

  it('orderSessionsForRestore: 화면에 보이는 세션을 먼저, 나머지는 원래 순서대로(입력 불변)', () => {
    const sessions = ['role-0', 'role-1', 'role-2', 'role-3'].map((key) => ({ key }));
    expect(orderSessionsForRestore(sessions, ['role-2']).map((s) => s.key)).toEqual(['role-2', 'role-0', 'role-1', 'role-3']);
    expect(orderSessionsForRestore(sessions, ['role-3', 'role-1']).map((s) => s.key)).toEqual(['role-3', 'role-1', 'role-0', 'role-2']);
    expect(orderSessionsForRestore(sessions, []).map((s) => s.key)).toEqual(['role-0', 'role-1', 'role-2', 'role-3']);
    // 목록에 없는 키·중복 키는 무시한다.
    expect(orderSessionsForRestore(sessions, ['role-9', 'role-1', 'role-1']).map((s) => s.key)).toEqual(['role-1', 'role-0', 'role-2', 'role-3']);
    expect(sessions.map((s) => s.key)).toEqual(['role-0', 'role-1', 'role-2', 'role-3']);
  });

  it('useStudio·Studio 배선: 보이는 세션 먼저 복원·최근 본 시각 기록·정리 effect·제외 대상', () => {
    const hook = src('data/useStudio.ts');
    expect(hook).toContain('orderSessionsForRestore(restoreTargets, visibleStageRef?.current ?? stageKeysRef.current)');
    expect(hook).toContain('selectChatKeysToEvict(candidates, { limit: CHAT_RETENTION_LIMIT, visibleKeys: stageKeysRef.current, actingKeys })');
    expect(hook).toContain('const actingKeys = Object.values(roleFailovers).filter((state) => state.hotSwapped).map((state) => state.roleKey);');
    expect(hook).toContain('hasOpenApproval: (view?.openApprovals.length ?? 0) > 0');
    expect(hook).toContain('hasQueuedMessage: (queuedMessages[scoped]?.length ?? 0) > 0');
    expect(hook).toContain('markSessionsViewed,');
    const studio = src('components/shell/Studio.tsx');
    expect(studio).toContain('markSessionsViewed(visibleKeys)');
    expect(studio).toContain('visibleStageRef');
    expect(studio).toContain('useStudio(project, props.onProjectUpdated, visibleStageRef)');
  });
});

describe('TASK-207 REQ-4 단축키 안내 모달 Ctrl+B · Ctrl+Shift+B', () => {
  it('SHORTCUT_REGISTRY에 두 항목이 있고 안내 모달에 키·라벨이 표시된다', () => {
    const sidebar = SHORTCUT_REGISTRY.find((s) => s.id === 'toggle-sidebar');
    const inspector = SHORTCUT_REGISTRY.find((s) => s.id === 'toggle-inspector');
    expect(sidebar).toMatchObject({ keys: 'Ctrl+B', scope: 'global' });
    expect(inspector).toMatchObject({ keys: 'Ctrl+Shift+B', scope: 'global' });
    const html = renderToStaticMarkup(createElement(ShortcutHelpModal, { onClose: noop }));
    expect(html).toContain('Ctrl+B');
    expect(html).toContain('Ctrl+Shift+B');
    expect(html).toContain('사이드바 접기/펼치기');
    expect(html).toContain('인스펙터 접기/펼치기');
    expect(html).not.toMatch(/ style=/);
  });
});

describe('TASK-207 DEC-33', () => {
  it('수정·신규 TSX/TS에 인라인 style={} 0건 (CSS 파일은 수정하지 않음)', () => {
    for (const file of ['components/shell/Studio.tsx', 'components/office/OfficeView.tsx', 'data/useStudio.ts', 'logic/visibility.ts', 'logic/chat-retention.ts', 'logic/shortcuts.ts', 'components/common/ShortcutHelpModal.tsx']) {
      expect(src(file), file).not.toMatch(/\sstyle=\{\{/);
      expect(src(file), file).not.toMatch(/\sstyle=\{/);
    }
  });
});
