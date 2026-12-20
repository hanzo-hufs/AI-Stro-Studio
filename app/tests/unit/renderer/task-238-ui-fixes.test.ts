/**
 * TASK-238(DEC-375 · DEC-376): UI 소규모 3건.
 * - REQ-1 권한대행 배너의 `다른 AI로 전환`·`지금 원래 AI로 복귀` 버튼을 이웃하게 묶어 오른쪽으로 모음(`margin-left:auto` 묶음).
 * - REQ-2 작업 트리 첫 진입 3상태(불러오는 중 / 비어 있음 / 실패 + 다시 시도), 새로고침 중 기존 목록 유지.
 * - REQ-3 앱 발 메시지(handover·chain·kickoff·approval-review)를 종류 라벨·줄 수와 함께 접음, user 입력은 비접힘, 기존 handover 접기 유지.
 * - REQ-4 tsc·렌더러 테스트·DEC-33(HEX·style= 0).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { RoleFailoverStatePayload, WorkTreeResponse } from '../../../contracts/ipc-channels';
import { NativeChatView } from '../../../src/renderer/components/session/NativeChatView';
import { RoleFailoverBanner } from '../../../src/renderer/components/shell/RoleFailoverBanner';
import { WorkTreeView, workTreePhase } from '../../../src/renderer/components/worktree/WorkTreeView';
import {
  APP_FOLDED_ORIGINS,
  appTurnKindLabel,
  emptyChatView,
  isAppFoldedOrigin,
  summarizeAppTurn,
  summarizeHandover,
  type ChatView,
  type ChatViewItem,
} from '../../../src/renderer/logic/chat-stream';
import type { TurnOrigin } from '../../../contracts/protocol-engine';

const src = (rel: string) => readFileSync(resolve(__dirname, '../../../src/renderer', rel), 'utf8');
const HEX = /#[0-9a-fA-F]{3,8}\b/;
const stripComments = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, '');
const noop = () => undefined;
const AT = '2026-12-18T00:00:00.000Z';

const actingState: RoleFailoverStatePayload = {
  projectId: 'p1', scope: 'Head', roleKey: 'role-0', status: 'acting', originalCli: 'claude', originalModel: null,
  actingCli: 'agy', actingModel: { model: 'gemini-4-neon', effort: 'high' }, actingProviderSessionKey: 'acting:role-0:agy',
  hotSwapped: true, reason: '사용자 전환', originalResetsAt: null, startedAt: AT, updatedAt: AT,
};

describe('TASK-238 REQ-1 권한대행 배너 버튼 우측 모으기', () => {
  it('acting 상태: 두 버튼이 한 묶음(.role-failover-actions) 안에 이웃해 있고 글 영역 뒤에 온다', () => {
    const html = renderToStaticMarkup(createElement(RoleFailoverBanner, { state: actingState, busy: false, onTakeover: noop, onReturn: noop, onSwitchAi: noop }));
    const textAt = html.indexOf('failover-text');
    const actionsAt = html.indexOf('class="role-failover-actions"');
    expect(textAt).toBeGreaterThan(-1);
    expect(actionsAt).toBeGreaterThan(textAt); // 글 영역이 왼쪽, 버튼 묶음이 그 뒤(오른쪽)
    const actions = html.slice(actionsAt, html.indexOf('</div>', actionsAt));
    const switchAt = actions.indexOf('다른 AI로 전환');
    const returnAt = actions.indexOf('지금 원래 AI로 복귀');
    expect(switchAt).toBeGreaterThan(-1);
    expect(returnAt).toBeGreaterThan(switchAt);
    // 두 버튼 사이에 다른 글 영역이 끼지 않는다(같은 묶음 안의 연속 버튼).
    expect(actions.replace(/<button[\s\S]*?<\/button>/g, '')).not.toContain('권한대행');
    // 묶음은 버튼 2개만 담는다(버튼 사이에 글 없음).
    expect((actions.match(/<button/g) ?? []).length).toBe(2);
  });

  it('CSS: .role-failover-actions는 margin-left:auto·flex-wrap:nowrap으로 오른쪽 끝에 붙어 줄바꿈 때도 두 버튼이 함께 움직인다', () => {
    const css = stripComments(src('styles/layout.css'));
    const rule = css.match(/\.role-failover-actions\s*\{[^}]*\}/)?.[0] ?? '';
    expect(rule).toContain('display: flex');
    expect(rule).toContain('gap: 6px');
    expect(rule).toContain('margin-left: auto');
    expect(rule).toContain('flex-wrap: nowrap');
    expect(css).toMatch(/\.role-failover-actions \.btn\s*\{[^}]*white-space:\s*nowrap/);
    expect(rule).not.toMatch(HEX);
  });

  it('버튼이 하나뿐인 takeover-pending은 묶음 없이 기존처럼 보인다', () => {
    const pending = renderToStaticMarkup(createElement(RoleFailoverBanner, { state: { ...actingState, status: 'takeover-pending' }, busy: false, onTakeover: noop, onReturn: noop, onSwitchAi: noop }));
    expect(pending).toContain('권한대행 시작');
    expect(pending).not.toContain('role-failover-actions');
    expect(pending).not.toContain('다른 AI로 전환');
  });
});

describe('TASK-238 REQ-2 작업 트리 3상태', () => {
  const emptyData: WorkTreeResponse = { ok: true, updatedAt: '2026-12-18T00:00:00.000Z', error: null, topics: [], nodes: [] };

  it('workTreePhase: 데이터 있음 → ready, 로딩 → loading, 실패 → error, 그 밖 → empty', () => {
    expect(workTreePhase(emptyData, true, null)).toBe('ready'); // 이미 데이터가 있으면 새로고침 중에도 목록 유지
    expect(workTreePhase(null, true, null)).toBe('loading');
    expect(workTreePhase(null, true, '실패')).toBe('loading'); // 로딩 중에는 실패보다 로딩 표시
    expect(workTreePhase(null, false, '네트워크 오류')).toBe('error');
    expect(workTreePhase(null, false, '   ')).toBe('empty');
    expect(workTreePhase(null, false, null)).toBe('empty');
  });

  it('첫 렌더(로딩 중)에는 "불러오는 중"이 보이고 "비어 있습니다"가 먼저 뜨지 않는다', () => {
    const html = renderToStaticMarkup(createElement(WorkTreeView, { projectId: 'p1', demo: false }));
    expect(html).toContain('작업 트리를 불러오는 중…');
    expect(html).toContain('class="wt-loading"');
    expect(html).toContain('role="status"');
    expect(html).not.toContain('작업 트리가 비어 있습니다.');
    expect(html).not.toContain('wt-error-state');
  });

  it('읽기 성공·0건이면 "조건에 맞는 작업이 없습니다." (정말 비어 있음)', () => {
    const html = renderToStaticMarkup(createElement(WorkTreeView, { projectId: 'p1', demo: false, initialData: emptyData }));
    expect(html).toContain('조건에 맞는 작업이 없습니다.');
    expect(html).not.toContain('wt-loading');
    expect(html).not.toContain('작업 트리가 비어 있습니다.');
  });

  it('실패 시 실패 문구·다시 시도 버튼·재조회 배선, 실패해도 기존 목록은 유지(초기 data가 있으면 목록을 가리지 않음)', () => {
    const view = src('components/worktree/WorkTreeView.tsx');
    expect(view).toContain('작업 트리를 불러오지 못했습니다.');
    expect(view).toContain('다시 시도');
    expect(view).toContain('setAttempt((n) => n + 1)');
    expect(view).toContain('}, [projectId, demo, attempt]);');
    // ok=false여도 기존 data를 지우지 않는다(setData(res)를 ok일 때만).
    expect(view).toContain('if (res.ok) {');
    expect(view).toContain('setError(res.error ??');
    // 기존 data가 있는 상태에서의 오류는 상단 띠로만 알리고 목록은 그대로 둔다.
    expect(view).toContain('{error && data !== null && (');
    // 첫 상태는 로딩 중(초기 false 금지).
    expect(view).toContain('useState(() => initialData === undefined && !demo)');
  });

  it('CSS에 로딩·실패 상태 클래스가 있고 HEX가 없다', () => {
    const css = stripComments(src('styles/layout.css'));
    for (const cls of ['.wt-loading', '.wt-error-state', '.wt-error-title', '.wt-error-detail', '.wt-retry']) {
      expect(css, cls).toContain(cls);
    }
    const block = css.slice(css.indexOf('TASK-238(DEC-375'));
    expect(block).not.toMatch(HEX);
  });
});

describe('TASK-238 REQ-3 앱 발 메시지 접기', () => {
  const userTurn = (id: string, origin: TurnOrigin, text: string): ChatViewItem => ({ kind: 'user', id, at: AT, turnId: `t-${id}`, text, origin });
  const render = (items: readonly ChatViewItem[]) => renderToStaticMarkup(createElement(NativeChatView, {
    view: { ...emptyChatView('IDLE_PROMPT'), items } as ChatView,
    aiName: 'Head', loadingMore: false, onLoadMore: noop, onDecide: noop, onRetry: noop, onOpenMedia: noop,
  }));

  it('접기 대상 origin 판별: handover·chain·kickoff·approval-review는 접고 user는 접지 않는다', () => {
    expect([...APP_FOLDED_ORIGINS]).toEqual(['handover', 'chain', 'kickoff', 'approval-review']);
    for (const origin of ['handover', 'chain', 'kickoff', 'approval-review']) expect(isAppFoldedOrigin(origin)).toBe(true);
    expect(isAppFoldedOrigin('user')).toBe(false);
    expect(isAppFoldedOrigin('system')).toBe(false);
    expect(isAppFoldedOrigin(null)).toBe(false);
  });

  it('종류 라벨: 문구 패턴 우선(자리비움 안내·복귀 안내·자동 배정·보고 검토 요청·보고서 마무리 알림) + 못 알아보면 origin 기본 라벨 폴백', () => {
    expect(appTurnKindLabel('chain', '[자리비움 모드 ON] 사용자가 자리를 비웠습니다.\n- 유지 기간: 직접 끌 때까지 유지')).toBe('자리비움 안내');
    expect(appTurnKindLabel('chain', '[자리비움 모드 OFF] 사용자가 복귀했습니다.\n- 브리핑해 주세요.')).toBe('복귀 안내');
    expect(appTurnKindLabel('chain', 'TASK-238 진행해')).toBe('자동 배정');
    expect(appTurnKindLabel('chain', 'TASK-052-H1 진행해 (우회 배정: 지시서 경로 _ai_hub/codex/tasks/TASK-052-H1.md)')).toBe('자동 배정');
    expect(appTurnKindLabel('chain', 'TASK-238 보고 확인해')).toBe('보고 검토 요청');
    expect(appTurnKindLabel('chain', 'APPROVAL-REVIEW\napprovalId: a1')).toBe('승인 검토');
    expect(appTurnKindLabel('chain', 'TASK-238 보고서 작성을 마무리해 주세요. 완료 마커까지 기록되어야 Head에게 전달됩니다.')).toBe('보고서 마무리 알림');
    // 폴백: 패턴을 못 알아보면 origin 기본 라벨
    expect(appTurnKindLabel('chain', '알 수 없는 자동 문구')).toBe('자동 안내');
    expect(appTurnKindLabel('kickoff', '무엇이든')).toBe('작업 시작');
    expect(appTurnKindLabel('approval-review', '무엇이든')).toBe('승인 검토');
    expect(appTurnKindLabel('handover', '제목 없는 인계')).toBe('권한대행 인계');
  });

  it('summarizeAppTurn: 줄 수는 끝의 빈 줄을 빼고 세며 CRLF·LF를 같게 본다', () => {
    expect(summarizeAppTurn('chain', 'TASK-238 진행해')).toEqual({ kindLabel: '자동 배정', lines: 1 });
    expect(summarizeAppTurn('chain', '한 줄\n두 줄\n\n')).toEqual({ kindLabel: '자동 안내', lines: 2 });
    expect(summarizeAppTurn('chain', 'a\r\nb\r\nc\r\n')).toEqual({ kindLabel: '자동 안내', lines: 3 });
  });

  it('표시만 접는다: chain·kickoff 턴이 각각 <details>로 접히고 라벨·줄 수가 보이며 본문은 그대로 들어 있다', () => {
    for (const item of [
      userTurn('c1', 'chain', 'TASK-238 진행해'),
      userTurn('k1', 'kickoff', 'START.md를 읽고 Head 킥오프를 진행해.'),
    ]) {
      const html = render([item]);
      if (item.kind !== 'user') throw new Error('Expected user item');
      expect(html, item.origin).toContain('<details class="handover-fold app-turn-fold"');
      expect(html, item.origin).not.toMatch(/<details[^>]*\sopen/);
      expect(html, item.origin).toContain('약 ');
      expect(html, item.origin).toContain('눌러서 펼치기');
      expect(html, item.origin).toContain(`data-session-find-target="${item.id}"`);
      if (item.kind === 'user') expect(html, item.origin).toContain(item.text.split('\n')[0]!);
    }
    const chainHtml = render([userTurn('c1', 'chain', 'TASK-238 진행해')]);
    expect(chainHtml).toContain('자동 배정');
    expect(chainHtml).toContain('약 1줄');
    const kickoffHtml = render([userTurn('k1', 'kickoff', 'START.md를 읽고 Head 킥오프를 진행해.')]);
    expect(kickoffHtml).toContain('작업 시작');
  });

  it('user 입력은 접지 않는다(말풍선·되돌리기 그대로)', () => {
    const html = render([userTurn('u1', 'user', '사용자가 직접 쓴 문장')]);
    expect(html).toContain('>사용자가 직접 쓴 문장<');
    expect(html).toContain('class="bubble"');
    expect(html).not.toContain('app-turn-fold');
    expect(html).not.toContain('handover-fold');
  });

  it('기존 handover 접기 회귀: 제목·줄 수·절삭 표시·본문이 그대로 유지된다', () => {
    const brief = '# Head 권한대행 취임 브리핑\n원래 담당: agy\n\n## 최근 대화\n[사용자] 안녕';
    const html = render([userTurn('h1', 'handover', brief)]);
    expect(html).toContain('<details class="handover-fold">');
    expect(html).toContain('Head 권한대행 취임 브리핑');
    expect(html).toContain('원래 담당: agy');
    expect(html).toContain('권한대행 인계');
    expect(html).not.toContain('app-turn-fold');
    expect(summarizeHandover(brief).lines).toBe(5);
  });

  it('승인 검토 묶음 요약에도 줄 수가 붙는다(승인 검토 N건 처리 · 약 M줄)', () => {
    const review = (id: string, turnId: string): ChatViewItem => ({ kind: 'user', id, at: AT, turnId, text: `검토 요청 ${id}\n요청 요약`, origin: 'approval-review' });
    const html = render([review('u1', 't1')]);
    expect(html).toMatch(/<details class="approval-review-fold"/);
    expect(html).toContain('승인 검토 1건 처리');
    expect(html).toContain('약 2줄');
  });

  it('DEC-33: 수정 TSX/CSS에 HEX·JSX 인라인 style= 0건', () => {
    for (const file of ['components/shell/RoleFailoverBanner.tsx', 'components/worktree/WorkTreeView.tsx', 'components/session/NativeChatView.tsx']) {
      expect(src(file), file).not.toMatch(/\sstyle=\{\{/);
      expect(src(file), file).not.toMatch(/\sstyle=\{/);
    }
    const css = stripComments(src('styles/layout.css')) + stripComments(src('styles/chat-extras.css'));
    expect(css).not.toMatch(HEX);
    expect(stripComments(src('styles/chat-extras.css'))).toContain('.app-turn-fold');
  });
});
