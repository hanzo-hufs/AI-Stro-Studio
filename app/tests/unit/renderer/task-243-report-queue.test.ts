/**
 * TASK-243(DEC-360 계열 · Q-256:1): Head 세션 인스펙터의 `보고서 대기열`.
 * - REQ-1 Head 세션 선택 시 `세션 대기열` 대신 `보고서 대기열 · <제목>` — STATUS `보고수신` 작업만, 작업 ID·담당 AI·제목(·시각), `N건 대기`, 0건이면 `검수 대기 보고서 없음`.
 *   대행 중에도 Head 슬롯은 그대로 Head이며 같은 AI의 Body 대기 작업이 섞여 나오지 않는다. `Cap`·`상한 없음` 없음.
 * - REQ-2 Body 세션은 기존 `세션 대기열` 불변(구역 id·접힘 키 queue 유지).
 * - REQ-3 데이터 근거: 보고서 장부(reportLedger)의 status === '보고수신' + taskTitles.
 * - REQ-4 DEC-33.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { HubEvent } from '../../../contracts/hub-events';
import type { QueueItem } from '../../../contracts/ipc-channels';
import { Inspector } from '../../../src/renderer/components/shell/Inspector';
import type { StudioSession } from '../../../src/renderer/data/useStudio';
import { EMPTY_LEDGER, applyHubEventToLedger, type Ledger } from '../../../src/renderer/logic/report-ledger';
import {
  REPORT_QUEUE_STATUS,
  formatReportQueueClock,
  isReportAwaitingReview,
  reportQueueHeading,
  reportQueueItems,
  reportQueueSummary,
} from '../../../src/renderer/logic/review-queue';

const noop = () => undefined;
const src = (rel: string) => readFileSync(resolve(__dirname, '../../../src/renderer', rel), 'utf8');
const T0 = 1_800_000_000_000;
const HEX = /#[0-9a-fA-F]{3,8}\b/;

const headSession: StudioSession = {
  key: 'role-0', title: '지휘실 (기획/검수) · Claude', sessionId: 's-head',
  role: { rank: 'Head', dept: '지휘실', cli: 'claude', model: 'Opus 5.5', effort: 'high' },
};
const bodySession: StudioSession = {
  key: 'role-1', title: '코어 구현팀 · Codex', sessionId: 's-body',
  role: { rank: 'Body', dept: '코어 구현팀', cli: 'codex', model: 'GPT-6.2 Sol', effort: 'high' },
};

const statusEv = (taskId: string, to: string): HubEvent => ({ type: 'status.changed', taskId, from: null, to, rev: 1 });
const issuedEv = (taskId: string, ai: 'claude' | 'codex' | 'gemini' | 'copilot' | 'deepseek' | 'grok'): HubEvent => ({
  type: 'task.issued', ai, taskId, size: 'M', dep: 'D0', recommendedModel: null, contracts: [], title: `제목 ${taskId}`,
});
const ledgerOf = (...events: HubEvent[]): Ledger => events.reduce<Ledger>((l, e, i) => applyHubEventToLedger(l, e, T0 + i * 1000), EMPTY_LEDGER);

const renderInspector = (over: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(Inspector, {
  session: null, queue: [], queueCap: 0, contracts: [], gates: [], switches: [], previews: [], newPreviewPaths: new Set<string>(),
  dispatch: { issued: [], roles: [], plans: { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'pro_student', deepseek: 'pay-as-you-go', grok: 'pro' }, conditions: { claude: 'fresh', codex: 'fresh', agy: 'fresh', copilot: 'fresh', deepseek: 'fresh', grok: 'fresh' }, allowAutoHighCost: false, quota: null, onConfirm: async () => ({ ok: true, error: null }), onDismiss: noop },
  onApprovals: noop, onPreview: noop, ...over,
}));

describe('TASK-243 REQ-3 보고서 대기열 순수 로직(review-queue · reportLedger)', () => {
  it('STATUS 보고수신만 검수 대기로 본다 — 보완필요·발행됨·검수완료·보고서만 COMPLETE는 제외', () => {
    expect(REPORT_QUEUE_STATUS).toBe('보고수신');
    const ledger = ledgerOf(
      issuedEv('TASK-001', 'claude'), statusEv('TASK-001', '보고수신'),
      issuedEv('TASK-002', 'codex'), statusEv('TASK-002', '보완필요'),
      issuedEv('TASK-003', 'gemini'), statusEv('TASK-003', '발행됨'),
      issuedEv('TASK-004', 'copilot'), statusEv('TASK-004', '검수완료'),
      issuedEv('TASK-005', 'codex'), { type: 'report.state', ai: 'codex', taskId: 'TASK-005', state: 'COMPLETE' },
    );
    expect(isReportAwaitingReview(ledger['TASK-001'])).toBe(true);
    expect(isReportAwaitingReview(ledger['TASK-002'])).toBe(false);
    expect(isReportAwaitingReview(undefined)).toBe(false);
    expect(reportQueueItems(ledger).map((r) => r.taskId)).toEqual(['TASK-001']);
  });

  it('reportQueueItems: 제목(trim)·담당 AI·갱신 시각을 싣고, 도착이 이른 순으로 정렬한다', () => {
    const ledger: Ledger = {
      'TASK-010': { ai: 'codex', report: 'COMPLETE', status: '보고수신', firstSeenAt: T0, updatedAt: T0 + 5000 },
      'TASK-011': { ai: 'claude', report: null, status: '보고수신', firstSeenAt: T0, updatedAt: T0 + 1000 },
      'TASK-012': { ai: null, report: null, status: '보고수신', firstSeenAt: T0, updatedAt: T0 + 1000 },
      'TASK-013': { ai: 'gemini', report: null, status: '발행됨', firstSeenAt: T0, updatedAt: T0 },
    };
    const items = reportQueueItems(ledger, { 'TASK-010': '  오피스 시즌 확장  ', 'TASK-011': '   ', 'TASK-012': '제목 없음' });
    // 같은 시각이면 taskId 오름차순.
    expect(items.map((r) => r.taskId)).toEqual(['TASK-011', 'TASK-012', 'TASK-010']);
    expect(items[0]).toMatchObject({ taskId: 'TASK-011', ai: 'claude', updatedAt: T0 + 1000 });
    expect(items[0]?.title).toBeUndefined(); // 빈 제목은 넣지 않는다
    expect(items[2]).toMatchObject({ taskId: 'TASK-010', ai: 'codex', title: '오피스 시즌 확장' });
    expect(items[1]).toMatchObject({ taskId: 'TASK-012', ai: null, title: '제목 없음' });
    // 장부가 비면 빈 배열.
    expect(reportQueueItems(EMPTY_LEDGER)).toEqual([]);
  });

  it('요약·제목·시각: `N건 대기`, `보고서 대기열 · <제목>`, 시각은 HH:MM(없으면 빈 문자열)', () => {
    expect(reportQueueSummary(0)).toBe('0건 대기');
    expect(reportQueueSummary(3)).toBe('3건 대기');
    expect(reportQueueSummary(-1)).toBe('0건 대기');
    expect(reportQueueHeading('지휘실 (기획/검수) · Claude')).toBe('보고서 대기열 · 지휘실 (기획/검수) · Claude');
    expect(reportQueueHeading(null)).toBe('보고서 대기열');
    expect(reportQueueHeading('  ')).toBe('보고서 대기열');
    expect(formatReportQueueClock(0)).toBe('');
    expect(formatReportQueueClock(Number.NaN)).toBe('');
    expect(formatReportQueueClock(T0)).toMatch(/^\d{2}:\d{2}$/);
  });
});

describe('TASK-243 REQ-1 Head 세션 보고서 대기열 SSR', () => {
  const bodyQueue: QueueItem[] = [
    { ai: 'claude', taskId: 'TASK-201', status: '발행됨', recommendedModel: 'Opus 5.5', position: 1, title: 'Claude Body 대기 작업' },
    { ai: 'codex', taskId: 'TASK-202', status: '발행됨', recommendedModel: 'GPT-6.2 Sol', position: 1, title: 'Codex Body 대기 작업' },
  ];
  const ledger: Ledger = {
    'TASK-090': { ai: 'codex', report: 'COMPLETE', status: '보고수신', firstSeenAt: T0, updatedAt: T0 + 2000 },
    'TASK-091': { ai: 'claude', report: 'COMPLETE', status: '보고수신', firstSeenAt: T0, updatedAt: T0 + 1000 },
    'TASK-092': { ai: 'gemini', report: null, status: '보완필요', firstSeenAt: T0, updatedAt: T0 + 3000 },
    'TASK-093': { ai: 'copilot', report: 'COMPLETE', status: '검수완료', firstSeenAt: T0, updatedAt: T0 + 4000 },
  };

  it('Head 세션 + 보고수신 작업: `보고서 대기열 · <제목>`, N건 대기, 작업 ID·담당 AI·제목·시각 — 같은 AI Body 대기 작업은 나오지 않고 Cap·상한 없음이 없다', () => {
    const html = renderInspector({
      session: headSession, queue: bodyQueue, queueCap: 3, reportLedger: ledger,
      taskTitles: { 'TASK-090': '오피스 시즌 그림', 'TASK-091': '인스펙터 메모' },
    });
    expect(html).toContain('보고서 대기열 · 지휘실 (기획/검수) · Claude');
    expect(html).not.toContain('세션 대기열');
    expect(html).toContain('2건 대기');
    expect(html).not.toContain('Cap ');
    expect(html).not.toContain('상한 없음');
    // 보고수신 2건(도착 이른 순: TASK-091 → TASK-090), 담당 AI 라벨, 제목·시각.
    expect(html).toContain('TASK-091');
    expect(html).toContain('TASK-090');
    expect(html.indexOf('TASK-091')).toBeLessThan(html.indexOf('TASK-090'));
    expect(html).toContain('담당: Claude');
    expect(html).toContain('담당: Codex');
    expect(html).toContain('>인스펙터 메모</div>');
    expect(html).toContain('>오피스 시즌 그림</div>');
    expect(html).toMatch(/<span class="small muted mono">\d{2}:\d{2}<\/span>/);
    // 보완필요·검수완료는 나오지 않는다.
    expect(html).not.toContain('TASK-092');
    expect(html).not.toContain('TASK-093');
    expect(html).not.toContain('보완필요');
    expect(html).not.toContain('검수완료');
    // Claude가 Head를 대행 중이어도 Claude(AI) Body 대기 작업·배정 컨펌 버튼이 나오지 않는다(구역 안 확인).
    const queueSection = html.slice(html.indexOf('id="inspector-section-queue"'), html.indexOf('id="inspector-section-contracts"'));
    expect(html).not.toContain('TASK-201');
    expect(html).not.toContain('TASK-202');
    expect(html).not.toContain('Claude Body 대기 작업');
    expect(html).not.toContain('Codex Body 대기 작업');
    expect(queueSection).not.toContain('배정 컨펌');
    expect(queueSection).not.toContain('권장:');
    // 구역 id·접힘 키는 그대로(queue).
    expect(html).toContain('id="inspector-section-queue"');
    expect(html).toContain('aria-controls="inspector-section-queue"');
  });

  it('Head 세션 + 보고수신 0건: `0건 대기` + `검수 대기 보고서 없음`', () => {
    const html = renderInspector({
      session: headSession, queue: bodyQueue, queueCap: 3,
      reportLedger: { 'TASK-001': { ai: 'codex', report: null, status: '발행됨', firstSeenAt: T0, updatedAt: T0 } },
    });
    expect(html).toContain('보고서 대기열 · 지휘실 (기획/검수) · Claude');
    expect(html).toContain('0건 대기');
    expect(html).toContain('검수 대기 보고서 없음');
    expect(html).not.toContain('세션 대기열');
    expect(html).not.toContain('TASK-201');
  });

  it('Head 대행(role.cli가 다른 AI로 바뀐 Head 슬롯)이어도 rank가 Head면 보고서 대기열이다', () => {
    const actingHead: StudioSession = {
      ...headSession, title: '지휘실 (기획/검수) · Claude', sessionId: 's-head',
      role: { ...headSession.role, cli: 'codex', model: 'GPT-6.2 Sol' },
    };
    const html = renderInspector({
      session: actingHead, queue: bodyQueue, queueCap: 3,
      reportLedger: { 'TASK-090': { ai: 'codex', report: 'COMPLETE', status: '보고수신', firstSeenAt: T0, updatedAt: T0 + 1000 } },
      taskTitles: { 'TASK-090': '시즌 그림' },
    });
    expect(html).toContain('보고서 대기열');
    expect(html).toContain('TASK-090');
    expect(html).toContain('1건 대기');
    expect(html).not.toContain('세션 대기열');
    expect(html).not.toContain('TASK-202');
  });

  it('reportLedger prop이 없으면(생략) 빈 장부로 보고서 대기열 0건을 그린다', () => {
    const html = renderInspector({ session: headSession });
    expect(html).toContain('보고서 대기열 · 지휘실 (기획/검수) · Claude');
    expect(html).toContain('검수 대기 보고서 없음');
  });
});

describe('TASK-243 REQ-2 Body 세션 동작 불변', () => {
  const queue: QueueItem[] = [
    { ai: 'codex', taskId: 'TASK-100', status: '진행중', recommendedModel: 'GPT-6.2 Sol', position: 1, title: '진행 중 작업' },
    { ai: 'codex', taskId: 'TASK-101', status: '발행됨', recommendedModel: null, position: 2, title: '대기 작업' },
    { ai: 'claude', taskId: 'TASK-090', status: '발행됨', recommendedModel: 'Opus 5.5', position: 1, title: 'Claude 작업' },
  ];
  const ledger: Ledger = { 'TASK-090': { ai: 'claude', report: 'COMPLETE', status: '보고수신', firstSeenAt: T0, updatedAt: T0 } };

  it('Body 세션은 기존 `세션 대기열 · <제목>`·Cap 표시·`배정 컨펌` 버튼·`대기 작업 없음` 문구 그대로다', () => {
    const html = renderInspector({ session: bodySession, queue, queueCap: 3, reportLedger: ledger });
    expect(html).toContain('세션 대기열 · 코어 구현팀 · Codex');
    expect(html).not.toContain('보고서 대기열');
    expect(html).not.toContain('검수 대기 보고서 없음');
    expect(html).toContain('Cap 1/3');
    expect(html).toContain('TASK-101');
    expect(html).toContain('배정 컨펌');
    // 다른 AI(claude) Body 작업 TASK-090은 Body 화면의 세션 대기열에 나오지 않는다(기존 규칙 유지).
    const section = html.slice(html.indexOf('id="inspector-section-queue"'), html.indexOf('id="inspector-section-contracts"'));
    expect(section).not.toContain('TASK-090');
    expect(section).toContain('권장: 미지정');
  });

  it('queueCap 0이면 Body는 `N건 · 상한 없음` 그대로다', () => {
    const html = renderInspector({ session: bodySession, queue, queueCap: 0 });
    expect(html).toContain('세션 대기열 · 코어 구현팀 · Codex');
    expect(html).toContain('1건 · 상한 없음');
    expect(html).not.toContain('보고서 대기열');
  });

  it('세션이 없으면(null) 기존처럼 세션 대기열 0건·대기 작업 없음이 나온다', () => {
    const html = renderInspector({ session: null });
    expect(html).toContain('세션 대기열');
    expect(html).toContain('0건 · 상한 없음');
    expect(html).toContain('대기 작업 없음');
    expect(html).not.toContain('보고서 대기열');
  });

  it('Head 두 번째 변형(공백 제목 없음) — 세션 제목 빈 문자열이면 `보고서 대기열`만', () => {
    const html = renderInspector({ session: { ...headSession, title: '  ' } });
    expect(html).toContain('보고서 대기열');
    expect(html).not.toContain('보고서 대기열 ·');
  });
});

describe('TASK-243 REQ-3 Studio 연결 · 범위', () => {
  it('Studio는 useActiveLedger()로 장부를 읽어 Inspector에 reportLedger로 넘긴다', () => {
    const studio = src('components/shell/Studio.tsx');
    expect(studio).toContain("import { useActiveLedger } from '../../data/reportLedger';");
    expect(studio).toContain('const reportLedger = useActiveLedger();');
    expect(studio).toContain('reportLedger={reportLedger}');
    expect(studio).toContain('<Inspector');
  });

  it('Inspector는 Head 판별에 session.role.rank === \'Head\'를 쓰고, 새 IPC·메인 코드 없이 prop/장부만 읽는다', () => {
    const inspector = src('components/shell/Inspector.tsx');
    expect(inspector).toContain("const isHeadSession = session?.role.rank === 'Head';");
    expect(inspector).toContain('reportQueueHeading(session?.title)');
    expect(inspector).toContain('reportQueueSummary(reportQueue.length)');
    expect(inspector).toContain('검수 대기 보고서 없음');
    expect(inspector).toContain('formatReportQueueClock(r.updatedAt)');
    expect(inspector).toContain('CLI_LABEL[aiToCli(r.ai)]');
    // 새 IPC 호출·메인 변경 없음(기존 주석 정적 제약: 메모 블록에 ipc 없음 — 전체에도 invoke 없음).
    expect(inspector).not.toMatch(/ipc\.invoke|ipc\.send|getIpc\(/);
  });

  it('logic/review-queue.ts는 순수 모듈 — IPC·네트워크·파일 접근이 없다', () => {
    const logic = src('logic/review-queue.ts');
    expect(logic).not.toMatch(/\b(ipc|invoke|fetch|XMLHttpRequest|WebSocket|sendBeacon)\b/);
    expect(logic).not.toMatch(/\b(require|import)\b.*\b(fs|node:fs|electron|bridge|useStudio)\b/);
  });

  it('inspector-sections.ts의 구역 정의·정적 라벨은 그대로(목차 라벨은 세션 대기열 유지)', () => {
    const sections = src('logic/inspector-sections.ts');
    expect(sections).toContain("queue: '세션 대기열'");
    expect(sections).toContain("'queue'");
  });
});

describe('TASK-243 REQ-4 DEC-33', () => {
  it('수정 TSX·신규 TS에 JSX 인라인 style=·HEX 0건', () => {
    for (const file of ['components/shell/Inspector.tsx', 'components/shell/Studio.tsx', 'logic/review-queue.ts']) {
      const code = src(file);
      expect(code, file).not.toMatch(/\sstyle=\{\{/);
      expect(code, file).not.toMatch(/\sstyle=\{/);
      expect(code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, ''), file).not.toMatch(HEX);
    }
  });
});
