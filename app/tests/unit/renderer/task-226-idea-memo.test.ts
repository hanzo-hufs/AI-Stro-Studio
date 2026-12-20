/**
 * TASK-226(DEC-336): 아이디어 메모 입력칸 자동 확장 + Head에게 보내기.
 * ① 자동 확장 높이 계산(순수 함수) ② 직접 크기 조절(userHeight 보존) ③ 줄바꿈·글자 수(2000) 정규화 ·
 * ④ 보내기 가능/불가 판단 ⑤ 중복 전송 방지(2초) ⑥ 기존 저장 데이터 호환 ⑦ Inspector SSR( textarea·버튼·이유·전달됨 ) ·
 * ⑧ Studio 연결(sendChat 재사용) ⑨ DEC-33(HEX·style= 0건).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Inspector } from '../../../src/renderer/components/shell/Inspector';
import {
  addIdeaMemo,
  canSendIdeaMemo,
  computeIdeaMemoHeight,
  decideIdeaMemoSend,
  evaluateIdeaMemoHeadTarget,
  formatIdeaMemoHeadMessage,
  IDEA_MEMO_DUPLICATE_NOTICE,
  IDEA_MEMO_HEAD_DEDUPE_MS,
  IDEA_MEMO_HEAD_PREFIX,
  IDEA_MEMO_MAX_HEIGHT_RATIO,
  IDEA_MEMO_MAX_TEXT,
  IDEA_MEMO_MIN_HEIGHT_PX,
  IDEA_MEMO_REJECTED_NOTICE,
  IDEA_MEMO_SENT_NOTICE,
  IDEA_MEMO_STORAGE_KEY,
  ideaMemoMaxHeight,
  ideaMemoSummary,
  loadIdeaMemoStore,
  markIdeaMemoSent,
  nextIdeaMemoUserHeight,
  normalizeIdeaMemoText,
  performIdeaMemoSend,
  serializeIdeaMemoStore,
  type IdeaMemoHeadTargetState,
} from '../../../src/renderer/logic/idea-memo';

const noop = () => undefined;
const src = (rel: string) => readFileSync(resolve(__dirname, '../../../src/renderer', rel), 'utf8');
const HEX = /#[0-9a-fA-F]{3,8}\b/;
const OK_TARGET: IdeaMemoHeadTargetState = { hasHead: true, started: true, exited: false, startError: null };

const renderInspector = (over: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(Inspector, {
  session: null, queue: [], queueCap: 0, contracts: [], gates: [], switches: [], previews: [], newPreviewPaths: new Set<string>(),
  dispatch: { issued: [], roles: [], plans: { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'pro_student', deepseek: 'pay-as-you-go', grok: 'pro' }, conditions: { claude: 'fresh', codex: 'fresh', agy: 'fresh', copilot: 'fresh', deepseek: 'fresh', grok: 'fresh' }, allowAutoHighCost: false, quota: null, onConfirm: async () => ({ ok: true, error: null }), onDismiss: noop },
  onApprovals: noop, onPreview: noop, ...over,
}));

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('TASK-226 REQ-1·REQ-2 자동 확장 높이 계산(순수 함수)', () => {
  it('최대 높이는 화면 높이의 약 40%, 화면 높이를 모르면 최소 높이', () => {
    expect(IDEA_MEMO_MAX_HEIGHT_RATIO).toBe(0.4);
    expect(IDEA_MEMO_MIN_HEIGHT_PX).toBe(34);
    expect(ideaMemoMaxHeight(1000)).toBe(400);
    expect(ideaMemoMaxHeight(800)).toBe(320);
    expect(ideaMemoMaxHeight(0)).toBe(IDEA_MEMO_MIN_HEIGHT_PX);
    expect(ideaMemoMaxHeight(Number.NaN)).toBe(IDEA_MEMO_MIN_HEIGHT_PX);
    expect(ideaMemoMaxHeight(-50)).toBe(IDEA_MEMO_MIN_HEIGHT_PX);
  });

  it('computeIdeaMemoHeight: 최소·내용·사용자 높이 중 가장 큰 값, 최대 높이에서 멈춘다', () => {
    const maxHeight = 400;
    expect(computeIdeaMemoHeight({ contentHeight: 20, maxHeight })).toBe(34); // 최소 높이
    expect(computeIdeaMemoHeight({ contentHeight: 80, maxHeight })).toBe(80); // 내용만큼
    expect(computeIdeaMemoHeight({ contentHeight: 1200, maxHeight })).toBe(400); // 최대에서 멈춤(이후 스크롤)
    // REQ-2: 사용자가 키운 높이(userHeight)는 내용이 더 작아도 유지, 내용이 더 크면 그만큼 키운다.
    expect(computeIdeaMemoHeight({ contentHeight: 50, userHeight: 120, maxHeight })).toBe(120);
    expect(computeIdeaMemoHeight({ contentHeight: 180, userHeight: 120, maxHeight })).toBe(180);
    expect(computeIdeaMemoHeight({ contentHeight: 50, userHeight: 120, maxHeight: 100 })).toBe(100); // 최대가 더 작으면 최대
    // 글을 지우면(userHeight 없음) 최소 높이까지 다시 줄어든다.
    expect(computeIdeaMemoHeight({ contentHeight: 20, userHeight: null, maxHeight })).toBe(34);
    expect(computeIdeaMemoHeight({ contentHeight: Number.NaN, maxHeight })).toBe(34);
  });

  it('nextIdeaMemoUserHeight: ResizeObserver 높이가 우리가 적용한 높이와 다르면 사용자가 정한 높이로 본다', () => {
    expect(nextIdeaMemoUserHeight(150, 150, null)).toBeNull(); // 같은 높이 → 사용자 조절 아님
    expect(nextIdeaMemoUserHeight(149, 150, null)).toBeNull(); // 허용 오차 1px
    expect(nextIdeaMemoUserHeight(170, 150, null)).toBe(170); // 모서리를 끌어 키움
    expect(nextIdeaMemoUserHeight(170, 150, 160)).toBe(170); // 이미 정한 높이 위로 더 키움
    expect(nextIdeaMemoUserHeight(170, 150, 170)).toBe(170); // 동일 유지
    expect(nextIdeaMemoUserHeight(170, 150, null, 0)).toBe(170); // 오차 0
    expect(nextIdeaMemoUserHeight(170, null, null)).toBeNull(); // 최초 관찰은 사용자 조절로 보지 않는다
  });

  it('Inspector: textarea · resize: vertical CSS · --idea-memo-height · ResizeObserver 정리 배선', () => {
    const inspector = src('components/shell/Inspector.tsx');
    expect(inspector).toContain('<textarea');
    expect(inspector).toContain('className="input textarea idea-memo-input"');
    expect(inspector).not.toContain('type="text"\n                className="input idea-memo-input"');
    expect(inspector).toContain("el.style.setProperty('--idea-memo-height', `${next}px`)");
    expect(inspector).toContain('new ResizeObserver(');
    expect(inspector).toContain('observer.disconnect()');
    expect(inspector).toContain('nextIdeaMemoUserHeight(observed, memoAppliedHeightRef.current, memoUserHeightRef.current)');
    const css = src('styles/chat-extras.css').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).toContain('.idea-memo-input');
    expect(css).toMatch(/\.idea-memo-input\s*\{[^}]*resize:\s*vertical;/);
    expect(css).toMatch(/\.idea-memo-input\s*\{[^}]*max-height:\s*40vh;/);
    expect(css).toMatch(/\.idea-memo-input\s*\{[^}]*min-height:\s*34px;/);
    expect(css).toMatch(/\.idea-memo-input\s*\{[^}]*height:\s*var\(--idea-memo-height, auto\);/);
  });
});

describe('TASK-226 REQ-3 줄바꿈 · 글자 수 · 입력 동작', () => {
  it('상한 2000 · 저장 키 유지 · 줄바꿈 보존 · 앞뒤 공백만 다듬는다', () => {
    expect(IDEA_MEMO_MAX_TEXT).toBe(2000);
    expect(IDEA_MEMO_STORAGE_KEY).toBe('ai-stro.idea-memo.v1');
    const multi = '  첫 줄\n둘째 줄\n\n  들여쓴 셋째 줄  ';
    expect(normalizeIdeaMemoText(multi)).toBe('첫 줄\n둘째 줄\n\n  들여쓴 셋째 줄');
    const added = addIdeaMemo([], multi, '2026-12-18T00:00:00Z');
    expect(added[0]?.text).toBe('첫 줄\n둘째 줄\n\n  들여쓴 셋째 줄');
    expect(normalizeIdeaMemoText('가'.repeat(2500))).toHaveLength(2000);
  });

  it('저장 목록은 줄바꿈을 공백으로 접지 않고 그대로 표시한다(white-space: pre-wrap)', () => {
    const css = src('styles/chat-extras.css').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).toMatch(/\.idea-memo-text\s*\{[^}]*white-space:\s*pre-wrap;/);
    expect(ideaMemoSummary('첫 줄\n둘째 줄')).toBe('첫 줄 둘째 줄');
    expect(ideaMemoSummary('가'.repeat(40), 10)).toHaveLength(10);
    expect(ideaMemoSummary('가'.repeat(40), 10).endsWith('…')).toBe(true);
  });

  it('IME 가드와 Enter=추가 · Shift+Enter=줄바꿈이 유지된다', () => {
    const inspector = src('components/shell/Inspector.tsx');
    expect(inspector).toContain('createImeGuard()');
    expect(inspector).toContain('memoGuard.shouldSubmit({ key: e.key, shiftKey: e.shiftKey, isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode })');
    expect(inspector).toContain('onCompositionStart={() => memoGuard.compositionStart()}');
    expect(inspector).toContain('onCompositionEnd={() => memoGuard.compositionEnd()}');
    expect(inspector).toContain('maxLength={IDEA_MEMO_MAX_TEXT}');
  });

  it('기존 저장 데이터 호환: 옛 형식(sentAt 없음·500자 초과 메모)도 오류 없이 읽는다', () => {
    const legacy = JSON.stringify({
      p1: [
        { id: 'memo-old-1', text: '옛 메모', done: true, createdAt: '2026-12-17T00:00:00.000Z' },
        { id: 'memo-old-2', text: '가'.repeat(800), done: false, createdAt: '2026-12-17T01:00:00.000Z' },
      ],
    });
    const store = loadIdeaMemoStore(legacy);
    const items = store.p1 ?? [];
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ id: 'memo-old-1', text: '옛 메모', done: true });
    expect(items[0]?.sentAt).toBeUndefined();
    expect(items[1]?.text).toHaveLength(800); // 500 → 2000 상향 후에도 기존 긴 메모 보존
    // 손상된 sentAt은 조용히 무시하고 나머지는 유지.
    const dirty = loadIdeaMemoStore(JSON.stringify({ p1: [{ id: 'a', text: '메모', done: false, createdAt: '', sentAt: 'not-a-date' }] }));
    expect(dirty.p1?.[0]?.sentAt).toBeUndefined();
    // sentAt 라운드트립.
    const sent = markIdeaMemoSent(items, 'memo-old-1', '2026-12-18T09:00:00.000Z');
    expect(sent[0]?.sentAt).toBe('2026-12-18T09:00:00.000Z');
    expect(loadIdeaMemoStore(serializeIdeaMemoStore({ p1: sent })).p1?.[0]?.sentAt).toBe('2026-12-18T09:00:00.000Z');
    // 없는 ID는 원본 그대로.
    expect(markIdeaMemoSent(items, '없는-id', 1)).toBe(items);
  });
});

describe('TASK-226 REQ-4·REQ-5 Head에게 보내기 판단·중복 방지', () => {
  it('본문 앞에 [아이디어 메모] 한 줄을 붙이고 줄바꿈을 보존한다', () => {
    expect(IDEA_MEMO_HEAD_PREFIX).toBe('[아이디어 메모]');
    expect(formatIdeaMemoHeadMessage('두 줄\n메모')).toBe('[아이디어 메모]\n두 줄\n메모');
    expect(formatIdeaMemoHeadMessage('   ')).toBe('');
  });

  it('보내기 가능/불가 판단: Head 없음 → 시작 오류 → 종료 → 미시작 우선순위, 모두 정상이면 가능', () => {
    expect(evaluateIdeaMemoHeadTarget(OK_TARGET)).toEqual({ canSend: true, reason: '', blockReason: null });
    expect(evaluateIdeaMemoHeadTarget({ hasHead: false, started: false, exited: false, startError: null })).toMatchObject({ canSend: false, blockReason: 'no-head' });
    expect(evaluateIdeaMemoHeadTarget({ hasHead: true, started: false, exited: false, startError: 'spawn ENOENT' })).toMatchObject({ canSend: false, blockReason: 'start-error' });
    expect(evaluateIdeaMemoHeadTarget({ hasHead: true, started: true, exited: true, startError: null })).toMatchObject({ canSend: false, blockReason: 'exited' });
    expect(evaluateIdeaMemoHeadTarget({ hasHead: true, started: false, exited: false, startError: null })).toMatchObject({ canSend: false, blockReason: 'not-started' });
    for (const t of [
      { hasHead: false, started: false, exited: false, startError: null },
      { hasHead: true, started: false, exited: false, startError: 'x' },
      { hasHead: true, started: true, exited: true, startError: null },
      { hasHead: true, started: false, exited: false, startError: null },
    ] as const) {
      const r = evaluateIdeaMemoHeadTarget(t);
      expect(r.canSend).toBe(false);
      expect(r.reason.length).toBeGreaterThan(0);
      expect(r.reason).not.toContain('\n');
    }
    // 시작 오류여도 세션 ID가 있고 오류 문자열이 공백뿐이면 정상 취급.
    expect(evaluateIdeaMemoHeadTarget({ ...OK_TARGET, startError: '   ' }).canSend).toBe(true);
  });

  it('중복 전송 방지: 같은 메모를 2초 안에 다시 보내지 않는다', () => {
    expect(IDEA_MEMO_HEAD_DEDUPE_MS).toBe(2000);
    expect(canSendIdeaMemo(null, 10_000)).toBe(true);
    expect(canSendIdeaMemo(undefined, 10_000)).toBe(true);
    expect(canSendIdeaMemo(10_000, 11_999)).toBe(false);
    expect(canSendIdeaMemo(10_000, 12_000)).toBe(true); // 정확히 2초 후부터 허용
    expect(canSendIdeaMemo(10_000, 10_500)).toBe(false);
  });

  it('decideIdeaMemoSend: blocked·duplicate·send 분기', () => {
    expect(decideIdeaMemoSend({ text: '메모', target: OK_TARGET, lastSentAt: null, now: 5000 })).toEqual({ action: 'send', message: '[아이디어 메모]\n메모' });
    expect(decideIdeaMemoSend({ text: '  ', target: OK_TARGET, lastSentAt: null, now: 5000 }).action).toBe('blocked');
    expect(decideIdeaMemoSend({ text: '메모', target: { hasHead: false, started: false, exited: false, startError: null }, lastSentAt: null, now: 5000 })).toMatchObject({ action: 'blocked' });
    expect(decideIdeaMemoSend({ text: '메모', target: OK_TARGET, lastSentAt: 4000, now: 5000 })).toMatchObject({ action: 'duplicate' });
    expect(decideIdeaMemoSend({ text: '메모', target: OK_TARGET, lastSentAt: 3000, now: 5000 })).toMatchObject({ action: 'send' });
  });

  it('performIdeaMemoSend: 성공 시 sentAt·전달됨 안내, 거부(sendChat=false)·예외 시 메모 유지·실패 안내, 불가/중복은 send 호출 안 함', () => {
    const sentMessages: string[] = [];
    const ok = performIdeaMemoSend({ text: '메모\n본문', target: OK_TARGET, lastSentAt: null, now: 1000, send: (m) => { sentMessages.push(m); return true; } });
    expect(ok).toEqual({ status: 'sent', notice: IDEA_MEMO_SENT_NOTICE, sentAt: 1000 });
    expect(sentMessages).toEqual(['[아이디어 메모]\n메모\n본문']);

    const calls: string[] = [];
    const rejected = performIdeaMemoSend({ text: '메모', target: OK_TARGET, lastSentAt: null, now: 1000, send: () => false });
    expect(rejected).toEqual({ status: 'rejected', notice: IDEA_MEMO_REJECTED_NOTICE, sentAt: null });
    const thrown = performIdeaMemoSend({ text: '메모', target: OK_TARGET, lastSentAt: null, now: 1000, send: () => { throw new Error('boom'); } });
    expect(thrown).toMatchObject({ status: 'rejected', sentAt: null });

    const blocked = performIdeaMemoSend({ text: '메모', target: { hasHead: false, started: false, exited: false, startError: null }, lastSentAt: null, now: 1000, send: (m) => { calls.push(m); return true; } });
    expect(blocked.status).toBe('blocked');
    expect(blocked.sentAt).toBeNull();
    const dup = performIdeaMemoSend({ text: '메모', target: OK_TARGET, lastSentAt: 900, now: 1000, send: (m) => { calls.push(m); return true; } });
    expect(dup).toEqual({ status: 'duplicate', notice: IDEA_MEMO_DUPLICATE_NOTICE, sentAt: null });
    expect(calls).toEqual([]); // 불가·중복은 send를 부르지 않는다
  });
});

describe('TASK-226 REQ-4·REQ-5·REQ-6 Inspector SSR · Studio 연결', () => {
  const stubMemos = (store: Record<string, unknown>) => {
    const storage = new Map<string, string>([[IDEA_MEMO_STORAGE_KEY, JSON.stringify(store)]]);
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (k: string) => storage.get(k) ?? null,
        setItem: (k: string, v: string) => { storage.set(k, v); },
      },
      innerHeight: 900,
    });
  };

  it('입력칸이 textarea로 바뀌고 안내 문구가 새 문구로 표시된다(기본: Head 보낼 수 없음 → 버튼 비활성·이유 한 줄)', () => {
    stubMemos({ default: [] });
    const html = renderInspector({ memoScope: 'default' });
    expect(html).toContain('<textarea');
    expect(html).toContain('class="input textarea idea-memo-input"');
    expect(html).toContain('aria-label="새 아이디어 메모"');
    // React 19 SSR은 maxLength를 camelCase 속성으로 출력한다.
    expect(html).toContain('maxLength="2000"');
    expect(html).toContain('메모는 이 PC에만 저장되며, Head에게 보내기를 누른 메모만 Head에게 전달됩니다');
    expect(html).not.toContain('앱 로컬 전용 · AI 비연동');
    // Head 상태를 넘기지 않으면 보낼 수 없는 상태로 본다.
    expect(html).toContain('idea-memo-head-blocked');
    expect(html).toContain('활성 Head 세션이 없어 보낼 수 없습니다.');
  });

  it('저장된 메모마다 Head에게 보내기 버튼 · 보낼 수 있으면 활성, 전달됨 표시, 줄바꿈 본문 유지', () => {
    stubMemos({
      p1: [
        { id: 'm1', text: '첫 줄\n둘째 줄', done: false, createdAt: '2026-12-18T00:00:00.000Z', sentAt: '2026-12-18T01:00:00.000Z' },
        { id: 'm2', text: '아직 안 보낸 메모', done: false, createdAt: '2026-12-18T00:00:00.000Z' },
      ],
    });
    const html = renderInspector({ memoScope: 'p1', headTarget: OK_TARGET, onSendMemoToHead: () => true });
    expect(html).toContain('Head에게 보내기');
    expect(html).toContain('aria-label="첫 줄 둘째 줄 Head에게 보내기"');
    expect(html).toContain('첫 줄\n둘째 줄'); // 줄바꿈 그대로
    expect(html).toContain('idea-memo-sent');
    expect(html).toContain('>전달됨</span>');
    expect(html).not.toContain('idea-memo-head-blocked');
    expect(html).not.toContain('매 버튼이 disabled');
    // 활성 상태에서는 보내기 버튼에 disabled가 붙지 않는다.
    const sendButtons = html.match(/<button[^>]*class="link-btn idea-memo-send"[^>]*>/g) ?? [];
    expect(sendButtons.length).toBe(2);
    for (const b of sendButtons) expect(b).not.toContain('disabled');
  });

  it('Head 세션 미시작·종료·시작 오류면 버튼 비활성 + 이유 한 줄을 표시', () => {
    stubMemos({ p1: [{ id: 'm1', text: '메모', done: false, createdAt: '' }] });
    for (const [target, reason] of [
      [{ hasHead: true, started: false, exited: false, startError: null }, 'Head 세션이 아직 시작되지 않아 보낼 수 없습니다.'],
      [{ hasHead: true, started: true, exited: true, startError: null }, 'Head 세션이 종료되어 보낼 수 없습니다.'],
      [{ hasHead: true, started: false, exited: false, startError: 'spawn 실패' }, 'Head 세션 시작에 실패해 보낼 수 없습니다.'],
    ] as const) {
      const html = renderInspector({ memoScope: 'p1', headTarget: target, onSendMemoToHead: () => true });
      expect(html).toContain(reason);
      const button = html.match(/<button[^>]*class="link-btn idea-memo-send"[^>]*>/)?.[0] ?? '';
      expect(button).toContain('disabled');
    }
  });

  it('Studio: 활성 Head(대행 Head 포함)를 찾아 sendChat으로 보내고, 새 IPC·새 채널 없이 기존 경로만 쓴다', () => {
    const studio = src('components/shell/Studio.tsx');
    // 활성 Head(대행 중에도 같은 슬롯 하나, TASK-239)를 공통으로 쓴다.
    expect(studio).toContain("const headSession = data.sessions.find((s) => s.role.rank === 'Head') ?? data.sessions[0] ?? null;");
    expect(studio).toContain('hasHead: headSession !== null,');
    expect(studio).toContain('started: headSession !== null && headSession.sessionId !== null,');
    expect(studio).toContain("exited: headState === 'EXITED' || headView?.exited === true,");
    expect(studio).toContain('startError: headStartError,');
    expect(studio).toContain('headTarget={memoHeadTarget}');
    expect(studio).toContain('onSendMemoToHead={(text) => (headSession ? data.sendChat(headSession.key, text) : false)}');
    // Inspector는 새 IPC 없이 부모 콜백만 부른다.
    const inspector = src('components/shell/Inspector.tsx');
    expect(inspector).toContain('onSendMemoToHead(message)');
    expect(inspector).not.toMatch(/chat:send|ipc\.invoke/);
    // 새 채널 없음: 이번 작업은 C-02를 건드리지 않았고, 메모 전달은 기존 sendChat(chat:send 경로) 재사용뿐이다.
    // (계약 파일은 다른 병렬 작업이 수시로 갱신하므로 이 테스트는 계약 파일 내용을 단언하지 않는다.)
    // 메모 전용 새 IPC 채널 이름(예: 'idea-memo:send')이 Studio·Inspector에 없다.
    for (const code of [studio, inspector]) {
      expect(code).not.toMatch(/invoke\(\s*['"]idea[-_:]?memo/i);
      expect(code).not.toMatch(/ipc\.send\(\s*['"]idea[-_:]?memo/i);
    }
    expect(inspector).not.toMatch(/ipc\.(invoke|send)|getIpc\(/);
    // Studio의 유일한 메모 전달 연결은 기존 data.sendChat 호출이다.
    expect(studio).toContain('onSendMemoToHead={(text) => (headSession ? data.sendChat(headSession.key, text) : false)}');
  });
});

describe('TASK-226 DEC-33', () => {
  it('chat-extras.css 추가분 HEX 0건, 수정 TSX/TS 인라인 style= 0건', () => {
    const css = src('styles/chat-extras.css').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).not.toMatch(HEX);
    for (const cls of ['.idea-memo-input', '.idea-memo-actions', '.idea-memo-send', '.idea-memo-sent', '.idea-memo-notice', '.idea-memo-head-blocked', '.idea-memo-add', '.idea-memo-edit-form', '.idea-memo-edit-input']) {
      expect(css, cls).toContain(cls);
    }
    for (const file of ['components/shell/Inspector.tsx', 'components/shell/Studio.tsx', 'logic/idea-memo.ts']) {
      const code = src(file);
      expect(code, file).not.toMatch(/\sstyle=\{\{/);
      expect(code, file).not.toMatch(/\sstyle=\{/);
      // TS 파일 전체에 HEX 리터럴 없음(색상은 CSS 변수만 — 테스트 주석 포함 검사).
      expect(code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, ''), file).not.toMatch(HEX);
    }
  });
});

describe('TASK-296 우클릭 인라인 수정', () => {
  const stubMemos = (store: Record<string, unknown>) => {
    const storage = new Map<string, string>([[IDEA_MEMO_STORAGE_KEY, JSON.stringify(store)]]);
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (k: string) => storage.get(k) ?? null,
        setItem: (k: string, v: string) => { storage.set(k, v); },
      },
      innerHeight: 900,
    });
  };

  it('Inspector: 우클릭 인라인 편집 배선(onContextMenu · editing 상태 · IME · Escape · 저장/취소)', () => {
    const inspector = src('components/shell/Inspector.tsx');
    expect(inspector).toContain('onContextMenu');
    expect(inspector).toContain('e.preventDefault()');
    expect(inspector).toContain('editingMemoId');
    expect(inspector).toContain('editingMemoDraft');
    expect(inspector).toContain('className="input textarea idea-memo-edit-input"');
    expect(inspector).toContain('aria-label="아이디어 메모 수정"');
    expect(inspector).toContain('title="우클릭하여 메모 수정"');
    expect(inspector).toContain('editIdeaMemo');
    expect(inspector).toContain("e.key === 'Escape'");
    expect(inspector).toContain('editMemoGuard.shouldSubmit({ key: e.key, shiftKey: e.shiftKey, isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode })');
    expect(inspector).toContain('onCompositionStart={() => editMemoGuard.compositionStart()}');
    expect(inspector).toContain('className="btn btn-sm btn-accent idea-memo-edit-save"');
    expect(inspector).toContain('className="link-btn idea-memo-edit-cancel"');
    expect(inspector).toContain("disabled={editingMemoDraft.trim() === ''}");
    expect(inspector).toContain('createImeGuard()');
    // 프로젝트 전환·목록에서 사라진 메모는 편집 상태를 비운다.
    expect(inspector).toContain('}, [memoScope]);');
    expect(inspector).toContain('if (memos.some((memo) => memo.id === editingMemoId)) return;');
  });

  it('SSR: 저장된 메모에 우클릭 툴팁이 있고 기존 안내 문구가 유지된다', () => {
    stubMemos({
      p1: [{ id: 'm1', text: '수정할 메모', done: false, createdAt: '2026-12-19T00:00:00.000Z' }],
    });
    const html = renderInspector({ memoScope: 'p1' });
    expect(html).toContain('title="우클릭하여 메모 수정"');
    expect(html).toContain('class="idea-memo-item"');
    expect(html).toContain('수정할 메모');
    expect(html).toContain('메모는 이 PC에만 저장되며, Head에게 보내기를 누른 메모만 Head에게 전달됩니다');
    expect(html).toContain('저장된 메모는 우클릭하여 수정할 수 있습니다');
    expect(html).toContain('Head에게 보내기');
    expect(html).not.toContain('idea-memo-edit-form');
    expect(html).not.toContain('aria-label="아이디어 메모 수정"');
  });

  it('DEC-33: 편집 UI CSS HEX 0건 · Inspector/idea-memo 인라인 style= 0건', () => {
    const css = src('styles/chat-extras.css').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).not.toMatch(HEX);
    for (const cls of ['.idea-memo-edit-form', '.idea-memo-edit-input', '.idea-memo-edit-actions', '.idea-memo-edit-save', '.idea-memo-edit-cancel']) {
      expect(css, cls).toContain(cls);
    }
    expect(css).toMatch(/\.idea-memo-edit-input\s*\{[^}]*resize:\s*vertical;/);
    expect(css).toMatch(/\.idea-memo-edit-input\s*\{[^}]*white-space:\s*pre-wrap;/);
    for (const file of ['components/shell/Inspector.tsx', 'logic/idea-memo.ts']) {
      const code = src(file);
      expect(code, file).not.toMatch(/\sstyle=\{\{/);
      expect(code, file).not.toMatch(/\sstyle=\{/);
      expect(code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, ''), file).not.toMatch(HEX);
    }
  });
});
